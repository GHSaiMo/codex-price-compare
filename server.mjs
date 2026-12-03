import { createReadStream } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { brotliCompress as brotliCb, constants as zlibConstants, gzip as gzipCb } from "node:zlib";
import { promisify } from "node:util";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const gzipAsync = promisify(gzipCb);
const brotliAsync = promisify(brotliCb);

import { loadDotEnv } from "./src/env.mjs";
import { writeJsonAtomic } from "./src/fs-atomic.mjs";
import {
  isPublicStaticPath,
  toPublicMeta,
  toPublicProductsDocument,
} from "./src/public-payload.mjs";
import { readPriceHistory, summarizeHistory } from "./src/price-history.mjs";
import { reclassifyProductItems, refreshProducts } from "./src/refresh.mjs";
import { sortProductsForDisplay } from "./src/cleaning.mjs";
import {
  buildStockWatchView,
  createStockWatchEntryFromUrl,
  readStockWatch,
  removeStockWatchEntry,
  updateStockWatchSettings,
  upsertStockWatchEntry,
  writeStockWatch,
} from "./src/stock-watch.mjs";
import { sendWeChatBridgeText } from "./src/wechatbridge.mjs";
import {
  addRecommendation,
  checkRateLimit,
  deleteRecommendation,
  fetchPageMetadata,
  readRecommendations,
  recordSubmission,
  updateRecommendationStatus,
  validatePublicUrl,
} from "./src/recommendations.mjs";

const PORT = 49173;
const ADMIN_PORT = 49174;
const DEFAULT_REFRESH_INTERVAL_MS = 30 * 60 * 1000;
const ROOT = fileURLToPath(new URL(".", import.meta.url));
const sourcesPath = join(ROOT, "data/sources.json");
const metaPath = join(ROOT, "data/meta.json");
const productsPath = join(ROOT, "data/products.json");
const refreshSettingsPath = join(ROOT, "data/refresh-settings.json");
const stockWatchPath = join(ROOT, "data/stock-watch.json");
const priceHistoryPath = join(ROOT, "data/price-history.json");
const recommendationsPath = join(ROOT, "data/recommendations.json");
const knownAdapters = new Set(["ldxp", "acg", "dujiao", "16688"]);
let refreshTimer = null;
let refreshInProgress = false;
let refreshIntervalMs = DEFAULT_REFRESH_INTERVAL_MS;

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function formatGmt8Timestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `GMT+8 ${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`;
}

function logWithTimestamp(level, message) {
  console[level](`[${formatGmt8Timestamp()}] ${message}`);
}

function resolvePath(requestUrl, defaultFile, port) {
  const { pathname } = new URL(requestUrl, `http://127.0.0.1:${port}`);
  const decodedPath = decodeURIComponent(pathname);
  const normalizedPath = normalize(decodedPath).replace(/^(\.\.[/\\])+/, "");
  const relativePath = normalizedPath === "/" ? defaultFile : normalizedPath.slice(1);
  return join(ROOT, relativePath);
}

function isAdminStaticPath(pathname) {
  return new Set([
    "/",
    "/admin.html",
    "/admin.js",
    "/source-sort.js",
    "/styles.css",
    "/assets/logo.svg",
    "/data/products.json",
    "/data/sources.json",
    "/data/meta.json",
  ]).has(pathname);
}

async function existingFileOrDefault(filePath, defaultFile) {
  try {
    const fileStat = await stat(filePath);
    if (fileStat.isFile()) return filePath;
  } catch {
    return join(ROOT, defaultFile);
  }
  return join(ROOT, defaultFile);
}

const COMPRESS_CACHE_MAX_ENTRIES = 64;
const compressCache = new Map();

function pickEncoding(acceptEncoding) {
  if (/\bbr\b/i.test(acceptEncoding)) return "br";
  if (/\bgzip\b/i.test(acceptEncoding)) return "gzip";
  return null;
}

async function compressBuffer(buffer, encoding) {
  if (encoding === "br") {
    return brotliAsync(buffer, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 9,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buffer.length,
      },
    });
  }
  return typeof Bun !== "undefined" && typeof Bun.gzipSync === "function"
    ? Bun.gzipSync(buffer)
    : gzipAsync(buffer);
}

// 带 etag 的内容压缩一次后缓存，etag 变化即自然失效。
async function getCompressed(buffer, encoding, cacheKey) {
  const key = cacheKey ? `${encoding}:${cacheKey}` : null;
  if (key && compressCache.has(key)) return compressCache.get(key);
  const compressed = await compressBuffer(buffer, encoding);
  if (key) {
    if (compressCache.size >= COMPRESS_CACHE_MAX_ENTRIES) {
      compressCache.delete(compressCache.keys().next().value);
    }
    compressCache.set(key, compressed);
  }
  return compressed;
}

async function sendCompressed(request, response, statusCode, content, contentType, extraHeaders = {}, cacheKey = extraHeaders.etag) {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
  const headers = {
    "content-type": contentType,
    ...extraHeaders,
  };

  const encoding = buffer.length >= 1024
    ? pickEncoding(String(request?.headers?.["accept-encoding"] || ""))
    : null;
  if (encoding) {
    try {
      const compressed = await getCompressed(buffer, encoding, cacheKey);
      headers["content-encoding"] = encoding;
      headers["content-length"] = compressed.length;
      headers["vary"] = extraHeaders.vary ? `${extraHeaders.vary}, Accept-Encoding` : "Accept-Encoding";
      response.writeHead(statusCode, headers);
      if (request?.method === "HEAD") {
        response.end();
        return;
      }
      response.end(compressed);
      return;
    } catch {
      // fallback
    }
  }

  headers["content-length"] = buffer.length;
  response.writeHead(statusCode, headers);
  if (request?.method === "HEAD") {
    response.end();
    return;
  }
  response.end(buffer);
}

function sendJson(response, statusCode, payload) {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  response.end(body);
}

let publicProductsCache = null;
let publicMetaCache = null;

async function getPublicProducts() {
  const fileStat = await stat(productsPath).catch(() => null);
  const mtimeMs = fileStat ? fileStat.mtimeMs : 0;
  if (!publicProductsCache || publicProductsCache.mtimeMs !== mtimeMs) {
    try {
      const rawText = typeof Bun !== "undefined"
        ? await Bun.file(productsPath).text()
        : await readFile(productsPath, "utf8");
      const raw = JSON.parse(rawText);
      const payload = toPublicProductsDocument(raw);
      const json = JSON.stringify(payload);
      const hash = createHash("sha1").update(json).digest("hex");
      publicProductsCache = { payload, json, etag: `W/"${hash}"`, mtimeMs };
    } catch (error) {
      logWithTimestamp("error", `读取公共商品数据失败: ${error.message}`);
      if (!publicProductsCache) {
        const payload = toPublicProductsDocument({ items: [] });
        const json = JSON.stringify(payload);
        const hash = createHash("sha1").update(json).digest("hex");
        publicProductsCache = { payload, json, etag: `W/"${hash}"`, mtimeMs };
      }
    }
  }
  return publicProductsCache;
}

async function getPublicMeta() {
  const fileStat = await stat(metaPath).catch(() => null);
  const mtimeMs = fileStat ? fileStat.mtimeMs : 0;
  if (!publicMetaCache || publicMetaCache.mtimeMs !== mtimeMs) {
    try {
      const rawText = typeof Bun !== "undefined"
        ? await Bun.file(metaPath).text()
        : await readFile(metaPath, "utf8");
      const raw = JSON.parse(rawText);
      const payload = toPublicMeta(raw);
      const json = JSON.stringify(payload);
      const hash = createHash("sha1").update(json).digest("hex");
      publicMetaCache = { payload, json, etag: `W/"${hash}"`, mtimeMs };
    } catch (error) {
      logWithTimestamp("error", `读取公共元数据失败: ${error.message}`);
      if (!publicMetaCache) {
        const payload = toPublicMeta({});
        const json = JSON.stringify(payload);
        const hash = createHash("sha1").update(json).digest("hex");
        publicMetaCache = { payload, json, etag: `W/"${hash}"`, mtimeMs };
      }
    }
  }
  return publicMetaCache;
}

function invalidatePublicCaches() {
  publicProductsCache = null;
  publicMetaCache = null;
}

const PUBLIC_DATA_CACHE_CONTROL = "public, max-age=30, s-maxage=120, stale-while-revalidate=300";

async function sendPublicJson(response, method, filePath, transform, request = null) {
  try {
    let cached;
    if (filePath === productsPath) {
      cached = await getPublicProducts();
    } else if (filePath === metaPath) {
      cached = await getPublicMeta();
    } else {
      const payload = transform(JSON.parse(await readFile(filePath, "utf8")));
      const json = JSON.stringify(payload);
      const hash = createHash("sha1").update(json).digest("hex");
      cached = { json, etag: `W/"${hash}"` };
    }

    if (request?.headers?.["if-none-match"] === cached.etag) {
      response.writeHead(304, {
        etag: cached.etag,
        "cache-control": PUBLIC_DATA_CACHE_CONTROL,
      });
      response.end();
      return;
    }

    await sendCompressed(
      request,
      response,
      200,
      cached.json,
      "application/json; charset=utf-8",
      {
        etag: cached.etag,
        "cache-control": PUBLIC_DATA_CACHE_CONTROL,
      }
    );
  } catch {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not Found");
  }
}

function slugify(value) {
  return value
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function tokenFromUrl(urlValue) {
  const url = new URL(urlValue);
  const match = url.pathname.match(/\/shop\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function readRequestJson(request) {
  const chunks = [];
  for await (const chunk of request) {
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

async function readProducts() {
  const products = JSON.parse(await readFile(productsPath, "utf8"));
  return Array.isArray(products.items) ? products.items : [];
}

async function loadRefreshSettings() {
  try {
    const settings = JSON.parse(await readFile(refreshSettingsPath, "utf8"));
    const intervalMs = Number(settings.intervalMs);
    if (Number.isFinite(intervalMs) && intervalMs >= 60 * 1000) {
      refreshIntervalMs = intervalMs;
    }
  } catch {
    await writeRefreshSettings();
  }
}

async function writeRefreshSettings() {
  await writeJsonAtomic(refreshSettingsPath, { intervalMs: refreshIntervalMs });
}

async function updateRefreshMeta(nextRefreshAt) {
  try {
    const raw = await readFile(metaPath, "utf8").catch(() => null);
    if (!raw) return;
    const meta = JSON.parse(raw);
    meta.nextRefreshAt = nextRefreshAt;
    await writeJsonAtomic(metaPath, meta);
  } catch (error) {
    logWithTimestamp("error", `刷新状态写入失败：${error.message}`);
  }
}

function scheduleNextRefresh(delayMs = refreshIntervalMs, { syncMeta = true } = {}) {
  if (refreshTimer) clearTimeout(refreshTimer);
  const nextRefreshAt = new Date(Date.now() + delayMs).toISOString();
  if (syncMeta) {
    updateRefreshMeta(nextRefreshAt).catch((error) => {
      logWithTimestamp("error", `刷新状态写入失败：${error.message}`);
    });
  }
  refreshTimer = setTimeout(runScheduledRefresh, delayMs);
  return nextRefreshAt;
}

async function runScheduledRefresh() {
  if (refreshInProgress) {
    scheduleNextRefresh(60 * 1000);
    return;
  }

  refreshInProgress = true;
  const nextRefreshAt = new Date(Date.now() + refreshIntervalMs).toISOString();
  try {
    const meta = await refreshProducts({ nextRefreshAt });
    logWithTimestamp("log", `自动刷新完成：${meta.itemCount} 条商品，成功 ${meta.successCount}/${meta.sourceCount} 个信息源`);
    if (meta.protected) logWithTimestamp("log", `刷新保护生效：${meta.protectionReason || "冷却中，保留旧数据"}`);
    if (meta.errors.length > 0) logWithTimestamp("log", JSON.stringify(meta.errors, null, 2));
    invalidatePublicCaches();
    await Promise.allSettled([getPublicProducts(), getPublicMeta()]);
  } catch (error) {
    logWithTimestamp("error", `自动刷新失败：${error.message}`);
    await updateRefreshMeta(nextRefreshAt);
  } finally {
    refreshInProgress = false;
    scheduleNextRefresh(refreshIntervalMs, { syncMeta: false });
  }
}

async function refreshStatus() {
  let meta = {};
  try {
    meta = JSON.parse(await readFile(metaPath, "utf8"));
  } catch {
    meta = {};
  }
  return {
    intervalMs: refreshIntervalMs,
    intervalMinutes: Math.round(refreshIntervalMs / 60000),
    nextRefreshAt: meta.nextRefreshAt || null,
    generatedAt: meta.generatedAt || null,
    refreshInProgress,
  };
}

async function handleRefreshStatus(response) {
  sendJson(response, 200, await refreshStatus());
}

async function handleRefreshSettings(request, response) {
  try {
    const body = await readRequestJson(request);
    const intervalMinutes = Number(body.intervalMinutes);
    if (!Number.isFinite(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1440) {
      throw new Error("刷新间隔需为 1 到 1440 分钟");
    }
    refreshIntervalMs = Math.round(intervalMinutes) * 60 * 1000;
    await writeRefreshSettings();
    scheduleNextRefresh(refreshIntervalMs);
    sendJson(response, 200, await refreshStatus());
  } catch (error) {
    sendJson(response, 400, { message: error.message });
  }
}

async function handleRefreshNow(response) {
  if (refreshInProgress) {
    sendJson(response, 409, { message: "刷新正在进行中", ...(await refreshStatus()) });
    return;
  }

  refreshInProgress = true;
  const nextRefreshAt = new Date(Date.now() + refreshIntervalMs).toISOString();
  try {
    const meta = await refreshProducts({ nextRefreshAt });
    logWithTimestamp("log", `手动刷新完成：${meta.itemCount} 条商品，成功 ${meta.successCount}/${meta.sourceCount} 个信息源`);
    if (meta.protected) logWithTimestamp("log", `刷新保护生效：${meta.protectionReason || "冷却中，保留旧数据"}`);
    invalidatePublicCaches();
    await Promise.allSettled([getPublicProducts(), getPublicMeta()]);
    refreshInProgress = false;
    scheduleNextRefresh(refreshIntervalMs, { syncMeta: false });
    sendJson(response, 200, await refreshStatus());
  } catch (error) {
    await updateRefreshMeta(nextRefreshAt);
    refreshInProgress = false;
    scheduleNextRefresh(refreshIntervalMs, { syncMeta: false });
    sendJson(response, 500, { message: error.message });
  } finally {
    refreshInProgress = false;
  }
}

async function addSource(request, response) {
  try {
    const body = await readRequestJson(request);
    const name = String(body.name || "").trim();
    const url = new URL(String(body.url || "").trim());
    const adapter = String(body.adapter || "").trim();
    const token = String(body.token || tokenFromUrl(url.href)).trim();
    const apiBase = String(body.apiBase || "").trim();

    if (!name) throw new Error("店铺名不能为空");
    if (!knownAdapters.has(adapter)) throw new Error(`未知适配器: ${adapter}`);
    if (adapter === "ldxp" && !token) throw new Error("ldxp 店铺需要 token");

    const sourcesConfig = JSON.parse(await readFile(sourcesPath, "utf8"));
    const id = `${adapter}-${slugify(`${url.hostname}-${token || name}`)}`;
    if (sourcesConfig.sources.some((source) => source.id === id || source.url === url.href)) {
      throw new Error("店铺已存在");
    }

    const source = {
      id,
      name,
      adapter,
      enabled: true,
      url: url.href,
      ...(adapter === "ldxp" ? { token } : {}),
      ...(apiBase ? { apiBase } : {}),
      ...(adapter === "dujiao" && url.hostname === "kelaode.vip" ? { apiBase: "https://api.kelaode.vip/" } : {}),
    };
    sourcesConfig.sources.push(source);
    await writeJsonAtomic(sourcesPath, sourcesConfig);
    sendJson(response, 201, { source });
  } catch (error) {
    sendJson(response, 400, { message: error.message });
  }
}

async function handleSourceUpdate(sourceId, request, response) {
  try {
    const body = await readRequestJson(request);
    const sourcesConfig = JSON.parse(await readFile(sourcesPath, "utf8"));
    const source = sourcesConfig.sources.find((entry) => entry.id === sourceId);
    if (!source) {
      const error = new Error("未找到店铺");
      error.statusCode = 404;
      throw error;
    }
    if (source.adapter !== "ldxp") throw new Error("仅 ldxp 店铺支持设置核心店铺");
    source.core = body.core === true;
    await writeJsonAtomic(sourcesPath, sourcesConfig);
    sendJson(response, 200, { source });
  } catch (error) {
    sendJson(response, errorStatusCode(error), { message: error.message });
  }
}

async function handleStockWatchList(response) {
  const [watchData, products, history] = await Promise.all([
    readStockWatch(stockWatchPath),
    readProducts(),
    readPriceHistory(priceHistoryPath),
  ]);
  sendJson(response, 200, {
    digestEnabled: watchData.digestEnabled === true,
    lastDigestAt: watchData.lastDigestAt,
    items: buildStockWatchView(watchData.items, products).map((entry) => {
      const points = history.items[entry.productId]?.points || [];
      return {
        ...entry,
        history: {
          ...summarizeHistory(points),
          points,
        },
      };
    }),
  });
}

async function handleStockWatchAdd(request, response) {
  try {
    const body = await readRequestJson(request);
    const watchData = await readStockWatch(stockWatchPath);
    if (Object.hasOwn(body, "digestEnabled") && !body.url) {
      const nextData = updateStockWatchSettings(watchData, { digestEnabled: body.digestEnabled });
      await writeStockWatch(stockWatchPath, nextData);
      sendJson(response, 200, {
        ok: true,
        digestEnabled: nextData.digestEnabled === true,
      });
      return;
    }
    const products = await readProducts();
    const entry = createStockWatchEntryFromUrl({
      products,
      url: body.url,
      targetPrice: body.targetPrice,
    });
    const nextData = upsertStockWatchEntry(watchData, entry);
    await writeStockWatch(stockWatchPath, nextData);
    sendJson(response, 201, { entry: buildStockWatchView([entry], products)[0] });
  } catch (error) {
    sendJson(response, errorStatusCode(error), { message: error.message });
  }
}

async function handleStockWatchDelete(productId, response) {
  const watchData = await readStockWatch(stockWatchPath);
  const nextData = removeStockWatchEntry(watchData, productId);
  await writeStockWatch(stockWatchPath, nextData);
  sendJson(response, 200, { ok: true });
}

async function handleStockWatchTest(productId, response) {
  try {
    const [watchData, products] = await Promise.all([
      readStockWatch(stockWatchPath),
      readProducts(),
    ]);
    const entry = watchData.items.find((item) => item.productId === productId);
    if (!entry) {
      const err = new Error("未找到这个关注商品");
      err.statusCode = 404;
      throw err;
    }
    const product = products.find((item) => item.id === productId) || entry;
    const price = typeof product.price === "number" ? `¥${product.price}` : "价格未知";
    const stockCount = typeof product.stockCount === "number" ? ` ${product.stockCount}` : "";
    const notifyText = [
      "价格/库存变动通知测试",
      `商品：${product.title || entry.title}`,
      `来源：${product.sourceName || entry.sourceName}`,
      `价格：${price}`,
      `库存：${product.stockStatus || entry.lastStockStatus || "unknown"}${stockCount}`,
      `链接：${product.url || entry.url}`,
    ].join("\n");
    const result = await sendWeChatBridgeText({ text: notifyText });
    sendJson(response, 200, {
      ok: true,
      target: result.target,
      bridge: result.response ? safeJson(result.response) : {},
    });
  } catch (error) {
    sendJson(response, errorStatusCode(error), { message: error.message });
  }
}

function safeJson(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return { raw };
  }
}

function errorStatusCode(error) {
  const statusCode = Number(error?.statusCode || 500);
  return Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 599 ? statusCode : 500;
}

function getClientIp(request) {
  const forwarded = request.headers["x-forwarded-for"];
  if (forwarded) {
    const first = String(forwarded).split(",")[0].trim();
    if (first) return first;
  }
  const realIp = request.headers["x-real-ip"];
  if (realIp) {
    return String(realIp).trim();
  }
  return request.socket?.remoteAddress || "127.0.0.1";
}

async function handlePublicRecommendationSubmit(request, response) {
  try {
    const clientIp = getClientIp(request);
    const userAgent = request.headers["user-agent"] || "";

    const body = await readRequestJson(request);

    // 1. Honeypot check: if bot filled hidden field, return 200 silently
    if (body._hp && String(body._hp).trim()) {
      sendJson(response, 200, { ok: true });
      return;
    }

    // 2. Client render timestamp check (< 1500ms means automated submission)
    const renderTime = Number(body._t);
    if (!renderTime || Date.now() - renderTime < 1500) {
      sendJson(response, 400, { message: "提交过快，请稍后重试" });
      return;
    }

    // 3. IP Rate limit check
    const rateCheck = checkRateLimit(clientIp);
    if (!rateCheck.allowed) {
      sendJson(response, 429, { message: rateCheck.reason || "请求过于频繁" });
      return;
    }

    // 4. URL format & SSRF validation
    const rawUrl = String(body.url || "").trim();
    const validatedUrl = await validatePublicUrl(rawUrl);

    // Record submission for rate limiting
    recordSubmission(clientIp);

    // 5. Probe page metadata
    let meta = { title: "", description: "" };
    try {
      meta = await fetchPageMetadata(validatedUrl.href);
    } catch {
      // Continue even if metadata probing fails
    }

    // 6. Save recommendation
    const newEntry = await addRecommendation(recommendationsPath, {
      url: validatedUrl.href,
      clientIp,
      userAgent,
      title: meta.title || "",
      description: meta.description || "",
    });

    logWithTimestamp(
      "log",
      `用户推荐新增: ${validatedUrl.href} (IP: ${clientIp}, 标题: ${meta.title || "无"})`
    );

    sendJson(response, 200, { ok: true, id: newEntry.id });
  } catch (error) {
    sendJson(response, errorStatusCode(error), { message: error.message || "提交失败" });
  }
}

async function handleAdminRecommendationsList(request, response) {
  try {
    const data = await readRecommendations(recommendationsPath);
    sendJson(response, 200, data);
  } catch (error) {
    sendJson(response, errorStatusCode(error), { message: error.message });
  }
}

async function handleAdminRecommendationStatus(id, request, response) {
  try {
    const body = await readRequestJson(request);
    const status = String(body.status || "").trim();
    const updated = await updateRecommendationStatus(recommendationsPath, id, status);
    sendJson(response, 200, { item: updated });
  } catch (error) {
    sendJson(response, errorStatusCode(error), { message: error.message });
  }
}

async function handleAdminRecommendationDelete(id, response) {
  try {
    const removed = await deleteRecommendation(recommendationsPath, id);
    sendJson(response, 200, { removed });
  } catch (error) {
    sendJson(response, errorStatusCode(error), { message: error.message });
  }
}

const BRAND_ORDER = ["gemini", "codex", "grok"];
const BRAND_HTML_CONFIGS = {
  gemini: {
    id: "gemini",
    label: "Gemini",
    title: "Gemini 比价",
    defaultSubtype: "pro",
    subtypes: [
      { id: "gmail", label: "Gmail" },
      { id: "pro", label: "Pro" },
      { id: "family", label: "拼车" },
      { id: "ultra_5x", label: "5x" },
      { id: "ultra_20x", label: "20x" },
    ],
  },
  codex: {
    id: "codex",
    label: "Codex",
    title: "Codex 比价",
    defaultSubtype: "plus",
    subtypes: [
      { id: "free", label: "Free" },
      { id: "plus", label: "Plus" },
      { id: "pro_5x", label: "5x" },
      { id: "pro_20x", label: "20x" },
      { id: "codex_sms", label: "SMS" },
    ],
  },
  grok: {
    id: "grok",
    label: "Grok",
    title: "Grok 比价",
    defaultSubtype: "plus",
    subtypes: [
      { id: "free", label: "Free" },
      { id: "plus", label: "Plus" },
      { id: "premium", label: "Premium" },
      { id: "super", label: "Super" },
      { id: "ultra", label: "Ultra" },
    ],
  },
};

function resolveRequestHost(request) {
  const raw = String(request?.headers?.["x-forwarded-host"] || request?.headers?.host || "");
  return raw.split(",")[0].trim().toLowerCase().replace(/:\d+$/, "");
}

function resolveModeForHost(host) {
  const normalized = String(host || "").toLowerCase();
  if (/(?:^|\.)codex(?:\.|$)/.test(normalized)) return "codex";
  if (/(?:^|\.)grok(?:\.|$)/.test(normalized)) return "grok";
  return "gemini";
}

function canonicalUrlSubtypeForMode(mode, rawType) {
  const value = String(rawType || "").trim().toLowerCase();
  if (!value) return null;
  if (mode === "gemini") {
    if (value === "gmail") return "gmail";
    if (value === "family" || value === "pinche" || value === "拼车") return "family";
    if (["5x", "ultra_5x", "ultra-5x", "ultra5x", "pro_5x"].includes(value)) return "5x";
    if (["20x", "ultra_20x", "ultra-20x", "ultra20x", "pro_20x"].includes(value)) return "20x";
    return null; // pro 及历史 m1/m3/m6/m12/m18/m24/y1/others 统一落回默认 pro（省略参数）
  }
  if (mode === "codex") {
    if (value === "free" || value === "go") return "free";
    if (["plus", "trial", "plus_trial", "ready", "plus_ready", "topup", "plus_topup"].includes(value)) return null;
    if (["pro", "5x", "pro_5x"].includes(value)) return "5x";
    if (["20x", "pro_20x"].includes(value)) return "20x";
    if (value === "sms" || value === "codex_sms") return "sms";
    return null;
  }
  if (mode === "grok") {
    if (value === "free") return "free";
    if (value === "premium" || value === "4x") return "premium";
    if (value === "super" || value === "15x") return "super";
    if (value === "ultra" || value === "heavy" || value === "50x") return "ultra";
    return null; // plus 及历史 m1/m3/m12/y1 统一落回默认 plus（省略参数）
  }
  return null;
}

function resolveLegacyModeRedirectUrl(requestUrl, host, port) {
  const match = String(host || "").match(/^(?:gemini|codex|grok|index)\.(.+)$/);
  if (!match) return null;
  const baseDomain = match[1];
  const parsedUrl = new URL(requestUrl, `http://127.0.0.1:${port}`);
  if (parsedUrl.pathname !== "/" && parsedUrl.pathname !== "/index.html") return null;
  if (!parsedUrl.searchParams.has("mode")) return null;

  const rawMode = String(parsedUrl.searchParams.get("mode") || "").trim().toLowerCase();
  const targetMode = BRAND_HTML_CONFIGS[rawMode] ? rawMode : resolveModeForHost(host);
  const nextParams = new URLSearchParams();

  const normalizedType = canonicalUrlSubtypeForMode(targetMode, parsedUrl.searchParams.get("type"));
  if (normalizedType) nextParams.set("type", normalizedType);

  const stock = String(parsedUrl.searchParams.get("stock") || "").trim().toLowerCase();
  if (stock === "all") nextParams.set("stock", "all");

  const sort = String(parsedUrl.searchParams.get("sort") || "").trim().toLowerCase();
  if (sort === "desc") nextParams.set("sort", "desc");

  const query = String(parsedUrl.searchParams.get("q") || "").trim();
  if (query) nextParams.set("q", query);

  const shop = String(parsedUrl.searchParams.get("shop") || "").trim();
  if (shop) nextParams.set("shop", shop);

  const search = nextParams.toString();
  return `https://${targetMode}.${baseDomain}/${search ? `?${search}` : ""}`;
}

function renderHtmlForHostMode(html, filePath, mode) {
  const config = BRAND_HTML_CONFIGS[mode] || BRAND_HTML_CONFIGS.gemini;
  if (filePath.endsWith("sources.html")) {
    return html.replace(/<title>[^<]*<\/title>/, `<title>店铺列表 - ${config.title}</title>`);
  }
  if (!filePath.endsWith("index.html") || config.id === "gemini") {
    return html;
  }

  const modeButtonsHtml = BRAND_ORDER.map((id) => {
    const item = BRAND_HTML_CONFIGS[id];
    const active = id === config.id;
    return `                  <button class="mode-button${active ? " is-active" : ""}" type="button" data-mode="${item.id}" aria-pressed="${active}">${item.label}</button>`;
  }).join("\n");

  const subtypeButtonsHtml = config.subtypes.map((sub) => {
    const active = sub.id === config.defaultSubtype;
    return `              <button class="subtype-button${active ? " is-active" : ""}" type="button" data-subtype="${sub.id}" aria-pressed="${active}">${sub.label}</button>`;
  }).join("\n");

  return html
    .replace(/<title id="documentTitle">[^<]*<\/title>/, `<title id="documentTitle">${config.title}</title>`)
    .replace(/data-mode="gemini"/, `data-mode="${config.id}"`)
    .replace(
      /(<fieldset class="mode-group" aria-label="品牌模式">)[\s\S]*?(<\/fieldset>)/,
      `$1\n${modeButtonsHtml}\n                $2`,
    )
    .replace(/<p class="eyebrow" id="brandEyebrow" hidden>[^<]*<\/p>/, `<p class="eyebrow" id="brandEyebrow" hidden>${config.label}</p>`)
    .replace(/<h1 id="pageTitle">[^<]*<\/h1>/, `<h1 id="pageTitle">${config.title}</h1>`)
    .replace(
      /(<fieldset class="subtype-group" id="subtypeGroup" aria-label="商品类型">)[\s\S]*?(<\/fieldset>)/,
      `$1\n${subtypeButtonsHtml}\n            $2`,
    );
}

function createStaticServer(defaultFile, port, allowApi = false) {
  return createServer(async (request, response) => {
    if (!request.url) {
      response.writeHead(400);
      response.end("Bad Request");
      return;
    }

    const { pathname } = new URL(request.url, `http://127.0.0.1:${port}`);

    // Public & Admin: submit recommendation
    if (request.method === "POST" && pathname === "/api/recommendations") {
      await handlePublicRecommendationSubmit(request, response);
      return;
    }

    if (allowApi && request.method === "GET" && pathname === "/api/refresh") {
      await handleRefreshStatus(response);
      return;
    }
    if (allowApi && request.method === "POST" && pathname === "/api/refresh") {
      await handleRefreshNow(response);
      return;
    }
    if (allowApi && request.method === "POST" && pathname === "/api/refresh-settings") {
      await handleRefreshSettings(request, response);
      return;
    }
    if (allowApi && request.method === "POST" && pathname === "/api/sources") {
      await addSource(request, response);
      return;
    }
    const sourceUpdateMatch = pathname.match(/^\/api\/sources\/([^/]+)$/);
    if (allowApi && request.method === "PATCH" && sourceUpdateMatch) {
      await handleSourceUpdate(decodeURIComponent(sourceUpdateMatch[1]), request, response);
      return;
    }
    if (allowApi && request.method === "GET" && pathname === "/api/stock-watch") {
      await handleStockWatchList(response);
      return;
    }
    if (allowApi && request.method === "POST" && pathname === "/api/stock-watch") {
      await handleStockWatchAdd(request, response);
      return;
    }
    const stockWatchTestMatch = pathname.match(/^\/api\/stock-watch\/([^/]+)\/test$/);
    if (allowApi && request.method === "POST" && stockWatchTestMatch) {
      await handleStockWatchTest(decodeURIComponent(stockWatchTestMatch[1]), response);
      return;
    }
    const stockWatchDeleteMatch = pathname.match(/^\/api\/stock-watch\/([^/]+)$/);
    if (allowApi && request.method === "DELETE" && stockWatchDeleteMatch) {
      await handleStockWatchDelete(decodeURIComponent(stockWatchDeleteMatch[1]), response);
      return;
    }

    if (allowApi && request.method === "GET" && pathname === "/api/recommendations") {
      await handleAdminRecommendationsList(request, response);
      return;
    }
    const recMatch = pathname.match(/^\/api\/recommendations\/([^/]+)$/);
    if (allowApi && request.method === "PATCH" && recMatch) {
      await handleAdminRecommendationStatus(decodeURIComponent(recMatch[1]), request, response);
      return;
    }
    if (allowApi && request.method === "DELETE" && recMatch) {
      await handleAdminRecommendationDelete(decodeURIComponent(recMatch[1]), response);
      return;
    }

    if (allowApi && !pathname.startsWith("/api/") && !isAdminStaticPath(pathname)) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not Found");
      return;
    }

    if (!allowApi && !isPublicStaticPath(pathname)) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not Found");
      return;
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD, POST, PATCH" });
      response.end("Method Not Allowed");
      return;
    }

    if (!allowApi && pathname === "/data/products.json") {
      await sendPublicJson(response, request.method, productsPath, toPublicProductsDocument, request);
      return;
    }
    if (!allowApi && pathname === "/data/meta.json") {
      await sendPublicJson(response, request.method, metaPath, toPublicMeta, request);
      return;
    }

    const requestHost = resolveRequestHost(request);
    if (!allowApi) {
      const legacyRedirect = resolveLegacyModeRedirectUrl(request.url, requestHost, port);
      if (legacyRedirect) {
        response.writeHead(302, {
          location: legacyRedirect,
          "cache-control": "no-cache",
          vary: "Host",
        });
        response.end();
        return;
      }
    }

    const filePath = await existingFileOrDefault(resolvePath(request.url, defaultFile, port), defaultFile);
    const contentType = contentTypes[extname(filePath)] || "application/octet-stream";
    const isHtml = filePath.endsWith(".html");
    const isTxt = filePath.endsWith(".txt");
    const fileStat = await stat(filePath).catch(() => null);
    if (!fileStat || !fileStat.isFile()) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not Found");
      return;
    }

    const hostMode = !allowApi && isHtml ? resolveModeForHost(requestHost) : "";
    const etag = hostMode
      ? `W/"${fileStat.size}-${Math.floor(fileStat.mtimeMs)}-${hostMode}"`
      : `W/"${fileStat.size}-${Math.floor(fileStat.mtimeMs)}"`;
    if (allowApi) {
      if (request.headers["if-none-match"] === etag) {
        response.writeHead(304, {
          etag: etag,
          "cache-control": "no-cache",
        });
        response.end();
        return;
      }

      const fileContent = typeof Bun !== "undefined"
        ? Buffer.from(await Bun.file(filePath).arrayBuffer())
        : await readFile(filePath);
      await sendCompressed(
        request,
        response,
        200,
        fileContent,
        contentType,
        {
          etag: etag,
          "cache-control": "no-cache",
        },
        `${filePath}:${etag}`
      );
      return;
    }

    const cacheControl = isTxt
      ? "no-cache"
      : isHtml
        ? "public, max-age=0, s-maxage=60, stale-while-revalidate=300"
        : "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400";

    if (request.headers["if-none-match"] === etag) {
      response.writeHead(304, {
        etag: etag,
        "cache-control": cacheControl,
        ...(hostMode ? { vary: "Host" } : {}),
      });
      response.end();
      return;
    }

    const fileContent = hostMode
      ? renderHtmlForHostMode(await readFile(filePath, "utf8"), filePath, hostMode)
      : (typeof Bun !== "undefined"
        ? Buffer.from(await Bun.file(filePath).arrayBuffer())
        : await readFile(filePath));
    await sendCompressed(
      request,
      response,
      200,
      fileContent,
      contentType,
      {
        etag: etag,
        "cache-control": cacheControl,
        ...(hostMode ? { vary: "Host" } : {}),
      },
      `${filePath}:${etag}`
    );
  });
}

async function syncClassifiedProductsOnStartup() {
  try {
    const [productsRaw, rulesRaw] = await Promise.all([
      readFile(productsPath, "utf8").catch(() => null),
      readFile(join(ROOT, "data/rules.json"), "utf8").catch(() => null),
    ]);
    if (!productsRaw || !rulesRaw) return;
    const products = JSON.parse(productsRaw);
    const rules = JSON.parse(rulesRaw);
    if (Array.isArray(products?.items)) {
      const reclassified = reclassifyProductItems(products.items, rules);
      products.items = sortProductsForDisplay(reclassified);
      await writeJsonAtomic(productsPath, products);
      invalidatePublicCaches();
      await getPublicProducts().catch(() => {});
      logWithTimestamp("log", `启动重分类完成：${products.items.length} 条商品已同步最新规则`);
    }
  } catch (error) {
    logWithTimestamp("error", `启动重分类失败：${error.message}`);
  }
}

const server = createStaticServer("index.html", PORT);
const adminServer = createStaticServer("admin.html", ADMIN_PORT, true);

await loadDotEnv();
await loadRefreshSettings();

process.on("unhandledRejection", (reason) => {
  logWithTimestamp("error", `未处理的 Promise Rejection: ${reason?.stack || reason}`);
});

process.on("uncaughtException", (error) => {
  logWithTimestamp("error", `未捕获的全局异常: ${error?.stack || error}`);
});

process.on("SIGINT", () => {
  process.exit(0);
});

process.on("SIGTERM", () => {
  process.exit(0);
});

// 1. 优先立即监听 HTTP 端口，确保 tmuxctl/外部健康检查（http://127.0.0.1:49173/）秒级通过
server.listen(PORT, "0.0.0.0", () => {
  logWithTimestamp("log", `Codex Price Compare: http://127.0.0.1:${PORT}`);
});

adminServer.listen(ADMIN_PORT, "0.0.0.0", () => {
  logWithTimestamp("log", `Codex Price Compare Admin: http://127.0.0.1:${ADMIN_PORT}`);
});

// 2. 后台异步执行全库启动重分类与首轮刷新，不阻塞 HTTP 端口就绪
(async () => {
  await syncClassifiedProductsOnStartup();
  scheduleNextRefresh(5 * 1000);
})().catch((err) => {
  logWithTimestamp("error", `后台初始化失败: ${err.message}`);
});


