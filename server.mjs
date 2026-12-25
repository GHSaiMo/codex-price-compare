import { appendFile, mkdir, readFile, rename, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import net from "node:net";
import { brotliCompress as brotliCb, constants as zlibConstants, gzip as gzipCb } from "node:zlib";
import { promisify } from "node:util";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const gzipAsync = promisify(gzipCb);
const brotliAsync = promisify(brotliCb);

import { loadDotEnv } from "./src/env.mjs";
import { writeJsonAtomic } from "./src/fs-atomic.mjs";
import {
  isPublicStaticPath,
  toAdminProductsDocument,
  toPublicMeta,
  toPublicProductsDocument,
  toPublicSourcesDocument,
} from "./src/public-payload.mjs";
import { readPriceHistory, summarizeHistory } from "./src/price-history.mjs";
import { reclassifyProductItems, refreshProducts } from "./src/refresh.mjs";
import { killActivePlaywrightWorkers } from "./src/ldxp-playwright.mjs";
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
  parseIpv6Hextets,
  readRecommendations,
  recordSubmission,
  updateRecommendationStatus,
  validatePublicUrl,
} from "./src/recommendations.mjs";

const PORT = 49173;
const ADMIN_PORT = 49174;
const ADMIN_BIND_HOST = process.env.ADMIN_BIND_HOST || "127.0.0.1";
const DEFAULT_ADMIN_LAN_CIDRS = "127.0.0.1/32,::1/128,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12";
const DEFAULT_LOOPBACK_CIDRS = "127.0.0.1/32,::1/128";
const DEFAULT_REFRESH_INTERVAL_MS = 30 * 60 * 1000;
const ROOT = fileURLToPath(new URL(".", import.meta.url));
const ROOT_RESOLVED = resolve(ROOT);
const ROOT_PREFIX = ROOT_RESOLVED.endsWith(sep) ? ROOT_RESOLVED : `${ROOT_RESOLVED}${sep}`;
const DEFAULT_DATA_DIR = join(ROOT, "data");
const sourcesPath = join(DEFAULT_DATA_DIR, "sources.json");
const metaPath = join(DEFAULT_DATA_DIR, "meta.json");
const productsPath = join(DEFAULT_DATA_DIR, "products.json");
const rulesPath = join(DEFAULT_DATA_DIR, "rules.json");
const refreshSettingsPath = join(DEFAULT_DATA_DIR, "refresh-settings.json");
const stockWatchPath = join(DEFAULT_DATA_DIR, "stock-watch.json");
const priceHistoryPath = join(DEFAULT_DATA_DIR, "price-history.json");
const recommendationsPath = join(DEFAULT_DATA_DIR, "recommendations.json");
const runtimeLogPath = join(DEFAULT_DATA_DIR, "runtime.log");
const RUNTIME_LOG_MAX_BYTES = 1024 * 1024; // 1 MB
const REQUEST_JSON_MAX_BYTES = 16 * 1024;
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

const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy": CONTENT_SECURITY_POLICY,
};

function withSecurityHeaders(headers = {}) {
  return {
    ...SECURITY_HEADERS,
    ...headers,
  };
}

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

let logWriteChain = Promise.resolve();

export function appendRuntimeLog(line, logPath = runtimeLogPath, maxBytes = RUNTIME_LOG_MAX_BYTES) {
  if (process.env.CODEX_DISABLE_FILE_LOG === "1" && logPath === runtimeLogPath) return Promise.resolve();
  const next = logWriteChain
    .then(async () => {
      const logStat = await stat(logPath).catch(() => null);
      if (logStat && logStat.size >= maxBytes) {
        await rename(logPath, `${logPath}.1`).catch(() => {});
      }
      await appendFile(logPath, `${line}\n`, "utf8");
    })
    .catch(() => {
      // Never allow log persistence failures to impact service operation
    });
  logWriteChain = next;
  return next;
}

function logWithTimestamp(level, message) {
  const line = `[${formatGmt8Timestamp()}] ${message}`;
  console[level](line);
  appendRuntimeLog(`[${level.toUpperCase()}] ${line}`);
}

const fileLocks = new Map();

export function withFileLock(filePath, fn) {
  const key = resolve(String(filePath));
  const previous = fileLocks.get(key) || Promise.resolve();
  const run = previous.catch(() => {}).then(() => fn());
  const cleanup = run.finally(() => {
    if (fileLocks.get(key) === cleanup) {
      fileLocks.delete(key);
    }
  });
  fileLocks.set(key, cleanup);
  return run;
}

function createHttpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export function resolvePath(requestUrl, defaultFile, port) {
  if (String(requestUrl).includes("\0")) {
    throw createHttpError(400, "Bad Request");
  }
  const { pathname } = new URL(requestUrl, `http://127.0.0.1:${port}`);
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    throw createHttpError(400, "Bad Request");
  }
  if (decodedPath.includes("\0")) {
    throw createHttpError(400, "Bad Request");
  }
  const normalizedPath = normalize(decodedPath).replace(/^(\.\.[/\\])+/, "");
  const relativePath = normalizedPath === "/" ? defaultFile : normalizedPath.replace(/^[/\\]+/, "");
  const resolved = resolve(ROOT_RESOLVED, relativePath);
  if (resolved !== ROOT_RESOLVED && !resolved.startsWith(ROOT_PREFIX)) {
    throw createHttpError(403, "Forbidden");
  }
  return resolved;
}

const ADMIN_STATIC_PATHS = new Set([
  "/",
  "/admin.html",
  "/admin.js",
  "/theme-init.js",
  "/theme.js",
  "/source-sort.js",
  "/styles.css",
  "/assets/logo.svg",
  "/data/products.json",
  "/data/sources.json",
  "/data/meta.json",
]);

function isAdminStaticPath(pathname) {
  return ADMIN_STATIC_PATHS.has(pathname);
}

async function resolveExistingFileStat(filePath, defaultFile) {
  try {
    const fileStat = await stat(filePath);
    if (fileStat.isFile()) return { filePath, fileStat };
  } catch {
    // Fall through to default file
  }
  const fallbackPath = join(ROOT, defaultFile);
  const fallbackStat = await stat(fallbackPath).catch(() => null);
  if (!fallbackStat || !fallbackStat.isFile()) return null;
  return { filePath: fallbackPath, fileStat: fallbackStat };
}

function normalizeEtagValue(tag) {
  return String(tag || "").trim().replace(/^W\//, "");
}

export function etagMatches(ifNoneMatchHeader, etag) {
  if (!ifNoneMatchHeader || !etag) return false;
  const header = String(ifNoneMatchHeader).trim();
  if (!header) return false;
  if (header === "*") return true;
  const target = normalizeEtagValue(etag);
  return header.split(",").some((part) => normalizeEtagValue(part) === target);
}

const COMPRESS_CACHE_MAX_ENTRIES = 64;
const compressCache = new Map();
const compressInFlight = new Map();

const STATIC_ASSET_CACHE_MAX_ENTRIES = 64;
const staticAssetCache = new Map();
const staticAssetInFlight = new Map();

function pickEncoding(acceptEncoding) {
  if (/\bbr\b/i.test(acceptEncoding)) return "br";
  if (/\bgzip\b/i.test(acceptEncoding)) return "gzip";
  return null;
}

async function compressBuffer(buffer, encoding) {
  if (encoding === "br") {
    return brotliAsync(buffer, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buffer.length,
      },
    });
  }
  return gzipAsync(buffer);
}

// 带 etag 的内容压缩一次后缓存，并发 miss 合并到同一个 Promise。
async function getCompressed(buffer, encoding, cacheKey) {
  const key = cacheKey ? `${encoding}:${cacheKey}` : null;
  if (key && compressCache.has(key)) return compressCache.get(key);
  if (key && compressInFlight.has(key)) return compressInFlight.get(key);

  const task = compressBuffer(buffer, encoding).then((compressed) => {
    if (key) {
      if (compressCache.size >= COMPRESS_CACHE_MAX_ENTRIES) {
        compressCache.delete(compressCache.keys().next().value);
      }
      compressCache.set(key, compressed);
    }
    return compressed;
  });

  if (key) {
    compressInFlight.set(key, task);
    task.finally(() => {
      if (compressInFlight.get(key) === task) {
        compressInFlight.delete(key);
      }
    });
  }

  return task;
}

async function sendCompressed(
  request,
  response,
  statusCode,
  content,
  contentType,
  extraHeaders = {},
  cacheKey = extraHeaders.etag,
) {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
  const isHead = request?.method === "HEAD";
  const headers = withSecurityHeaders({
    "content-type": contentType,
    ...extraHeaders,
  });

  const encoding = buffer.length >= 1024
    ? pickEncoding(String(request?.headers?.["accept-encoding"] || ""))
    : null;

  if (encoding) {
    const key = cacheKey ? `${encoding}:${cacheKey}` : null;
    if (isHead) {
      // Skip body compression work on HEAD unless already cached
      if (key && compressCache.has(key)) {
        const cachedCompressed = compressCache.get(key);
        headers["content-encoding"] = encoding;
        headers["content-length"] = cachedCompressed.length;
        headers.vary = extraHeaders.vary ? `${extraHeaders.vary}, Accept-Encoding` : "Accept-Encoding";
      } else {
        headers["content-length"] = buffer.length;
        headers.vary = extraHeaders.vary ? `${extraHeaders.vary}, Accept-Encoding` : "Accept-Encoding";
      }
      response.writeHead(statusCode, headers);
      response.end();
      return;
    }

    try {
      const compressed = await getCompressed(buffer, encoding, cacheKey);
      headers["content-encoding"] = encoding;
      headers["content-length"] = compressed.length;
      headers.vary = extraHeaders.vary ? `${extraHeaders.vary}, Accept-Encoding` : "Accept-Encoding";
      response.writeHead(statusCode, headers);
      response.end(compressed);
      return;
    } catch {
      // Fall back to uncompressed response
    }
  }

  headers["content-length"] = buffer.length;
  response.writeHead(statusCode, headers);
  if (isHead) {
    response.end();
    return;
  }
  response.end(buffer);
}

function sendJson(response, statusCode, payload, extraHeaders = {}) {
  const body = `${JSON.stringify(payload)}\n`;
  response.writeHead(statusCode, withSecurityHeaders({
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    ...extraHeaders,
  }));
  response.end(body);
}

function sendText(response, statusCode, text, extraHeaders = {}) {
  const body = String(text);
  response.writeHead(statusCode, withSecurityHeaders({
    "content-type": "text/plain; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    ...extraHeaders,
  }));
  response.end(body);
}

// Per-file JSON transform caches (no retained `.payload` object graph, with in-flight coalescing)
const transformedJsonCache = new Map();
const transformedJsonInFlight = new Map();

async function getCachedTransformedJson(cacheNamespace, filePath, transform, fallbackValue, errorLabel) {
  const cacheKey = `${cacheNamespace}:${filePath}`;
  const fileStat = await stat(filePath).catch(() => null);
  const mtimeMs = fileStat ? fileStat.mtimeMs : 0;
  const existing = transformedJsonCache.get(cacheKey);
  if (existing && existing.mtimeMs === mtimeMs) {
    return existing;
  }

  const inflightKey = `${cacheKey}:${mtimeMs}`;
  if (transformedJsonInFlight.has(inflightKey)) {
    return transformedJsonInFlight.get(inflightKey);
  }

  const task = (async () => {
    try {
      const rawText = await readFile(filePath, "utf8");
      const raw = JSON.parse(rawText);
      const transformed = transform(raw);
      const buffer = Buffer.from(JSON.stringify(transformed), "utf8");
      const hash = createHash("sha1").update(buffer).digest("hex");
      const entry = { buffer, etag: `W/"${hash}"`, mtimeMs };
      transformedJsonCache.set(cacheKey, entry);
      return entry;
    } catch (error) {
      logWithTimestamp("error", `${errorLabel}: ${error.message}`);
      const previous = transformedJsonCache.get(cacheKey);
      if (previous) return previous;
      const fallbackTransformed = transform(fallbackValue);
      const buffer = Buffer.from(JSON.stringify(fallbackTransformed), "utf8");
      const hash = createHash("sha1").update(buffer).digest("hex");
      const entry = { buffer, etag: `W/"${hash}"`, mtimeMs };
      transformedJsonCache.set(cacheKey, entry);
      return entry;
    }
  })();

  transformedJsonInFlight.set(inflightKey, task);
  task.finally(() => {
    if (transformedJsonInFlight.get(inflightKey) === task) {
      transformedJsonInFlight.delete(inflightKey);
    }
  });
  return task;
}

function getPublicProducts(targetProductsPath = productsPath) {
  return getCachedTransformedJson(
    "public-products",
    targetProductsPath,
    toPublicProductsDocument,
    { items: [] },
    "读取公共商品数据失败",
  );
}

function getPublicMeta(targetMetaPath = metaPath) {
  return getCachedTransformedJson(
    "public-meta",
    targetMetaPath,
    toPublicMeta,
    {},
    "读取公共元数据失败",
  );
}

function getPublicSources(targetSourcesPath = sourcesPath) {
  return getCachedTransformedJson(
    "public-sources",
    targetSourcesPath,
    toPublicSourcesDocument,
    { sources: [] },
    "读取公共店铺数据失败",
  );
}

function getAdminProducts(targetProductsPath = productsPath) {
  return getCachedTransformedJson(
    "admin-products",
    targetProductsPath,
    toAdminProductsDocument,
    { items: [] },
    "读取后台商品数据失败",
  );
}

const parsedProductsCache = new Map();
const parsedProductsInFlight = new Map();

async function readProducts(targetProductsPath = productsPath) {
  const fileStat = await stat(targetProductsPath).catch(() => null);
  const mtimeMs = fileStat ? fileStat.mtimeMs : 0;
  const cached = parsedProductsCache.get(targetProductsPath);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.items;
  }

  const inflightKey = `${targetProductsPath}:${mtimeMs}`;
  if (parsedProductsInFlight.has(inflightKey)) {
    return parsedProductsInFlight.get(inflightKey);
  }

  const task = readFile(targetProductsPath, "utf8").then((rawText) => {
    const products = JSON.parse(rawText);
    const items = Array.isArray(products.items) ? products.items : [];
    parsedProductsCache.set(targetProductsPath, { items, mtimeMs });
    return items;
  });

  parsedProductsInFlight.set(inflightKey, task);
  task.finally(() => {
    if (parsedProductsInFlight.get(inflightKey) === task) {
      parsedProductsInFlight.delete(inflightKey);
    }
  });
  return task;
}

async function getStaticAsset(filePath, fileStat, hostMode, contentType) {
  const cacheKey = `${filePath}:${fileStat.mtimeMs}:${hostMode}`;
  if (staticAssetCache.has(cacheKey)) {
    return staticAssetCache.get(cacheKey);
  }
  if (staticAssetInFlight.has(cacheKey)) {
    return staticAssetInFlight.get(cacheKey);
  }

  const task = (async () => {
    const etag = hostMode
      ? `W/"${fileStat.size}-${Math.floor(fileStat.mtimeMs)}-${hostMode}"`
      : `W/"${fileStat.size}-${Math.floor(fileStat.mtimeMs)}"`;
    const buffer = hostMode
      ? Buffer.from(renderHtmlForHostMode(await readFile(filePath, "utf8"), filePath, hostMode), "utf8")
      : await readFile(filePath);
    const entry = { buffer, etag, contentType, cacheKey: `${filePath}:${etag}` };
    if (staticAssetCache.size >= STATIC_ASSET_CACHE_MAX_ENTRIES) {
      staticAssetCache.delete(staticAssetCache.keys().next().value);
    }
    staticAssetCache.set(cacheKey, entry);
    return entry;
  })();

  staticAssetInFlight.set(cacheKey, task);
  task.finally(() => {
    if (staticAssetInFlight.get(cacheKey) === task) {
      staticAssetInFlight.delete(cacheKey);
    }
  });
  return task;
}

export function invalidatePublicCaches() {
  transformedJsonCache.clear();
  parsedProductsCache.clear();
  staticAssetCache.clear();
  compressCache.clear();
}

const PUBLIC_DATA_CACHE_CONTROL = "public, max-age=30, s-maxage=120, stale-while-revalidate=300";

async function sendPublicJson(response, method, filePath, transform, request = null, paths = null) {
  try {
    const pProducts = paths?.productsPath || productsPath;
    const pMeta = paths?.metaPath || metaPath;
    const pSources = paths?.sourcesPath || sourcesPath;

    let cached;
    if (filePath === pProducts) {
      cached = await getPublicProducts(filePath);
    } else if (filePath === pMeta) {
      cached = await getPublicMeta(filePath);
    } else if (filePath === pSources) {
      cached = await getPublicSources(filePath);
    } else {
      const payload = transform(JSON.parse(await readFile(filePath, "utf8")));
      const buffer = Buffer.from(JSON.stringify(payload), "utf8");
      const hash = createHash("sha1").update(buffer).digest("hex");
      cached = { buffer, etag: `W/"${hash}"` };
    }

    if (etagMatches(request?.headers?.["if-none-match"], cached.etag)) {
      response.writeHead(304, withSecurityHeaders({
        etag: cached.etag,
        "cache-control": PUBLIC_DATA_CACHE_CONTROL,
      }));
      response.end();
      return;
    }

    await sendCompressed(
      request,
      response,
      200,
      cached.buffer,
      "application/json; charset=utf-8",
      {
        etag: cached.etag,
        "cache-control": PUBLIC_DATA_CACHE_CONTROL,
      },
      `${filePath}:${cached.etag}`,
    );
  } catch {
    sendText(response, 404, "Not Found");
  }
}

async function sendAdminProductsJson(request, response, targetProductsPath) {
  try {
    const cached = await getAdminProducts(targetProductsPath);
    if (etagMatches(request?.headers?.["if-none-match"], cached.etag)) {
      response.writeHead(304, withSecurityHeaders({
        etag: cached.etag,
        "cache-control": "no-cache",
      }));
      response.end();
      return;
    }

    await sendCompressed(
      request,
      response,
      200,
      cached.buffer,
      "application/json; charset=utf-8",
      {
        etag: cached.etag,
        "cache-control": "no-cache",
      },
      `admin:${targetProductsPath}:${cached.etag}`,
    );
  } catch {
    sendText(response, 404, "Not Found");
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

async function readRequestJson(request, { maxBytes = REQUEST_JSON_MAX_BYTES } = {}) {
  const contentLengthHeader = request.headers?.["content-length"];
  if (contentLengthHeader !== undefined) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      request.pause();
      const err = createHttpError(413, "Payload Too Large");
      err.closeConnection = true;
      throw err;
    }
  }

  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      request.pause();
      const err = createHttpError(413, "Payload Too Large");
      err.closeConnection = true;
      throw err;
    }
    chunks.push(buf);
  }

  const rawText = Buffer.concat(chunks).toString("utf8").trim();
  if (!rawText) return {};
  try {
    const parsed = JSON.parse(rawText);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw createHttpError(400, "Invalid JSON body");
    }
    return parsed;
  } catch (error) {
    if (error?.statusCode) throw error;
    throw createHttpError(400, "Invalid JSON body");
  }
}

// --- IP / CIDR / Proxy / Auth / CSRF Helpers ---

function normalizeRemoteIp(rawIp) {
  if (!rawIp || typeof rawIp !== "string") return "";
  let ip = rawIp.trim();
  if (ip.startsWith("[") && ip.endsWith("]")) {
    ip = ip.slice(1, -1).trim();
  }
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);
  if (ip.includes(":")) {
    const hextets = parseIpv6Hextets(ip);
    if (
      hextets
      && hextets[0] === 0 && hextets[1] === 0 && hextets[2] === 0
      && hextets[3] === 0 && hextets[4] === 0 && hextets[5] === 0xffff
    ) {
      return `${hextets[6] >> 8}.${hextets[6] & 0xff}.${hextets[7] >> 8}.${hextets[7] & 0xff}`;
    }
  }
  return ip.toLowerCase();
}

function ipv4ToBigInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function ipv6ToBigInt(ip) {
  const hextets = parseIpv6Hextets(ip);
  if (!hextets) return null;
  let value = 0n;
  for (const h of hextets) {
    value = (value << 16n) | BigInt(h);
  }
  return value;
}

export function isIpInCidrList(rawIp, cidrListSpec) {
  const ip = normalizeRemoteIp(rawIp);
  if (!ip) return false;
  const entries = String(cidrListSpec || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (entries.length === 0) return false;

  const isV4 = !ip.includes(":");
  const ipNum = isV4 ? ipv4ToBigInt(ip) : ipv6ToBigInt(ip);
  if (ipNum === null) return false;
  const totalBits = isV4 ? 32n : 128n;

  for (const entry of entries) {
    const slashIdx = entry.indexOf("/");
    const baseRaw = slashIdx === -1 ? entry : entry.slice(0, slashIdx);
    const prefixRaw = slashIdx === -1 ? null : entry.slice(slashIdx + 1);
    const baseIp = normalizeRemoteIp(baseRaw);
    if (!baseIp) continue;

    const baseIsV4 = !baseIp.includes(":");
    if (baseIsV4 !== isV4) continue;
    const baseNum = baseIsV4 ? ipv4ToBigInt(baseIp) : ipv6ToBigInt(baseIp);
    if (baseNum === null) continue;

    const prefix = prefixRaw === null ? Number(totalBits) : Number(prefixRaw);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > Number(totalBits)) continue;
    if (prefix === 0) return true;
    const shift = totalBits - BigInt(prefix);
    if ((ipNum >> shift) === (baseNum >> shift)) return true;
  }
  return false;
}

function isLoopbackIp(rawIp) {
  return isIpInCidrList(rawIp, DEFAULT_LOOPBACK_CIDRS);
}

function isLoopbackBindHost(host) {
  const normalized = String(host || "").trim().toLowerCase();
  return normalized === "127.0.0.1" || normalized === "::1" || normalized === "localhost";
}

function isTrustedProxyIp(rawIp, options = {}) {
  if (isLoopbackIp(rawIp)) return true;
  const configured = options.trustedProxies ?? process.env.TRUSTED_PROXIES ?? "";
  return configured ? isIpInCidrList(rawIp, configured) : false;
}

export function getClientIp(request, options = {}) {
  const remoteRaw = request?.socket?.remoteAddress || "127.0.0.1";
  const remoteIp = normalizeRemoteIp(remoteRaw) || "127.0.0.1";
  if (!isTrustedProxyIp(remoteIp, options)) {
    return remoteIp;
  }

  const cfIp = normalizeRemoteIp(String(request?.headers?.["cf-connecting-ip"] || ""));
  if (cfIp && net.isIP(cfIp) !== 0) {
    return cfIp;
  }

  const forwarded = request?.headers?.["x-forwarded-for"];
  if (forwarded) {
    const hops = String(forwarded)
      .split(",")
      .map((part) => normalizeRemoteIp(part))
      .filter((hop) => hop && net.isIP(hop) !== 0);
    for (let i = hops.length - 1; i >= 0; i -= 1) {
      if (!isTrustedProxyIp(hops[i], options)) {
        return hops[i];
      }
    }
    if (hops.length > 0) {
      return hops[0];
    }
  }

  const realIp = normalizeRemoteIp(String(request?.headers?.["x-real-ip"] || ""));
  if (realIp && net.isIP(realIp) !== 0) {
    return realIp;
  }

  return remoteIp;
}

function timingSafeTokenEqual(candidate, expected) {
  if (!candidate || !expected || typeof candidate !== "string" || typeof expected !== "string") {
    return false;
  }
  const a = createHash("sha256").update(candidate, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

function extractAdminToken(request) {
  const xAdminToken = request.headers?.["x-admin-token"];
  if (typeof xAdminToken === "string" && xAdminToken.trim()) {
    return xAdminToken.trim();
  }
  const auth = request.headers?.authorization;
  if (typeof auth === "string") {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match && match[1].trim()) return match[1].trim();
  }
  return "";
}

function resolveAdminAllowedIps(options = {}) {
  const explicit = options.adminAllowedIps ?? process.env.ADMIN_ALLOWED_IPS ?? "";
  if (String(explicit).trim()) return String(explicit).trim();
  const bindHost = (options.adminBindHost ?? process.env.ADMIN_BIND_HOST) || ADMIN_BIND_HOST;
  return isLoopbackBindHost(bindHost) ? DEFAULT_LOOPBACK_CIDRS : DEFAULT_ADMIN_LAN_CIDRS;
}

function hasJsonContentType(request) {
  const ct = String(request.headers?.["content-type"] || "").toLowerCase().trim();
  return ct === "application/json" || ct.startsWith("application/json;");
}

function verifyAdminCsrf(request, { expectsJsonBody }) {
  const secFetchSite = request.headers?.["sec-fetch-site"];
  if (secFetchSite !== undefined) {
    const normalized = String(secFetchSite).trim().toLowerCase();
    if (normalized !== "same-origin" && normalized !== "none") {
      return { ok: false, statusCode: 403, message: "CSRF check failed" };
    }
  }

  const expectedHost = String(request.headers?.host || "").trim().toLowerCase();
  const origin = request.headers?.origin;
  if (origin !== undefined) {
    try {
      const parsedOrigin = new URL(String(origin));
      if (!expectedHost || parsedOrigin.host.toLowerCase() !== expectedHost) {
        return { ok: false, statusCode: 403, message: "CSRF check failed" };
      }
    } catch {
      return { ok: false, statusCode: 403, message: "CSRF check failed" };
    }
  } else if (request.headers?.referer !== undefined) {
    try {
      const parsedReferer = new URL(String(request.headers.referer));
      if (!expectedHost || parsedReferer.host.toLowerCase() !== expectedHost) {
        return { ok: false, statusCode: 403, message: "CSRF check failed" };
      }
    } catch {
      return { ok: false, statusCode: 403, message: "CSRF check failed" };
    }
  }

  if (expectsJsonBody) {
    if (!hasJsonContentType(request)) {
      return { ok: false, statusCode: 415, message: "Unsupported Media Type" };
    }
  } else if (origin !== undefined || secFetchSite !== undefined) {
    const xRequestedWith = String(request.headers?.["x-requested-with"] || "").trim();
    if (!xRequestedWith) {
      return { ok: false, statusCode: 403, message: "CSRF check failed" };
    }
  }

  return { ok: true };
}

function isJsonBodyAdminMutation(method, pathname) {
  if (method === "POST" && (
    pathname === "/api/sources"
    || pathname === "/api/refresh-settings"
    || pathname === "/api/stock-watch"
    || pathname === "/api/recommendations"
  )) {
    return true;
  }
  if (method === "PATCH" && (
    /^\/api\/sources\/[^/]+$/.test(pathname)
    || /^\/api\/recommendations\/[^/]+$/.test(pathname)
  )) {
    return true;
  }
  return false;
}

// --- Refresh Settings & Scheduler ---

async function loadRefreshSettings(targetPath = refreshSettingsPath) {
  try {
    const settings = JSON.parse(await readFile(targetPath, "utf8"));
    const intervalMs = Number(settings.intervalMs);
    if (Number.isFinite(intervalMs) && intervalMs >= 60 * 1000) {
      refreshIntervalMs = intervalMs;
    }
  } catch {
    await writeRefreshSettings(targetPath);
  }
}

async function writeRefreshSettings(targetPath = refreshSettingsPath) {
  await withFileLock(targetPath, async () => {
    await writeJsonAtomic(targetPath, { intervalMs: refreshIntervalMs });
  });
}

async function updateRefreshMeta(nextRefreshAt, targetMetaPath = metaPath) {
  try {
    await withFileLock(targetMetaPath, async () => {
      const raw = await readFile(targetMetaPath, "utf8").catch(() => null);
      if (!raw) return;
      const meta = JSON.parse(raw);
      meta.nextRefreshAt = nextRefreshAt;
      await writeJsonAtomic(targetMetaPath, meta);
    });
    transformedJsonCache.delete(`public-meta:${targetMetaPath}`);
  } catch (error) {
    logWithTimestamp("error", `刷新状态写入失败：${error.message}`);
  }
}

export function clearRefreshTimerForTesting() {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

function scheduleNextRefresh(delayMs = refreshIntervalMs, { syncMeta = true } = {}) {
  if (refreshTimer) clearTimeout(refreshTimer);
  const nextRefreshAt = new Date(Date.now() + delayMs).toISOString();
  let syncPromise = Promise.resolve();
  if (syncMeta) {
    syncPromise = updateRefreshMeta(nextRefreshAt).catch((error) => {
      logWithTimestamp("error", `刷新状态写入失败：${error.message}`);
    });
  }
  refreshTimer = setTimeout(runScheduledRefresh, delayMs);
  return { nextRefreshAt, syncPromise };
}

function formatRefreshCompletionSummary(meta) {
  const attempted = meta.attemptedCount ?? meta.sourceCount;
  const skippedText = meta.skippedCount ? `，轮休 ${meta.skippedCount}` : "";
  return `${meta.itemCount} 条商品，成功 ${meta.successCount}/${attempted}（总计 ${meta.sourceCount}${skippedText}）`;
}

async function runScheduledRefresh() {
  if (refreshInProgress) {
    scheduleNextRefresh(60 * 1000, { syncMeta: true });
    return;
  }

  refreshInProgress = true;
  try {
    const meta = await refreshProducts();
    logWithTimestamp("log", `自动刷新完成：${formatRefreshCompletionSummary(meta)}`);
    if (meta.protected) logWithTimestamp("log", `刷新保护生效：${meta.protectionReason || "冷却中，保留旧数据"}`);
    if (Array.isArray(meta.errors) && meta.errors.length > 0) {
      logWithTimestamp("log", JSON.stringify(meta.errors, null, 2));
    }
    invalidatePublicCaches();
    await Promise.allSettled([getPublicProducts(), getPublicMeta(), getPublicSources()]);
  } catch (error) {
    logWithTimestamp("error", `自动刷新失败：${error.message}`);
  } finally {
    refreshInProgress = false;
    scheduleNextRefresh(refreshIntervalMs, { syncMeta: true });
  }
}

async function refreshStatus(targetMetaPath = metaPath) {
  let meta = {};
  try {
    meta = JSON.parse(await readFile(targetMetaPath, "utf8"));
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

async function handleRefreshStatus(response, paths) {
  sendJson(response, 200, await refreshStatus(paths.metaPath));
}

async function handleRefreshSettings(request, response, paths, serverOptions) {
  try {
    const body = await readRequestJson(request);
    const intervalMinutes = Number(body.intervalMinutes);
    if (!Number.isFinite(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1440) {
      throw createHttpError(400, "刷新间隔需为 1 到 1440 分钟");
    }
    refreshIntervalMs = Math.round(intervalMinutes) * 60 * 1000;
    await writeRefreshSettings(paths.refreshSettingsPath);
    const nextRefreshAt = serverOptions?.disableScheduler
      ? new Date(Date.now() + refreshIntervalMs).toISOString()
      : scheduleNextRefresh(refreshIntervalMs, { syncMeta: false }).nextRefreshAt;
    await updateRefreshMeta(nextRefreshAt, paths.metaPath);
    sendJson(response, 200, await refreshStatus(paths.metaPath));
  } catch (error) {
    sendErrorJson(request, response, errorStatusCode(error, 400), error.message, {
      closeConnection: error?.closeConnection === true,
    });
  }
}

async function handleRefreshNow(response, paths, serverOptions) {
  if (refreshInProgress) {
    sendJson(response, 409, { message: "刷新正在进行中", ...(await refreshStatus(paths.metaPath)) });
    return;
  }

  refreshInProgress = true;
  try {
    const runRefresh = typeof serverOptions?.refreshProducts === "function"
      ? serverOptions.refreshProducts
      : refreshProducts;
    const meta = await runRefresh();
    logWithTimestamp("log", `手动刷新完成：${formatRefreshCompletionSummary(meta)}`);
    if (meta.protected) logWithTimestamp("log", `刷新保护生效：${meta.protectionReason || "冷却中，保留旧数据"}`);
    invalidatePublicCaches();
    await Promise.allSettled([
      getPublicProducts(paths.productsPath),
      getPublicMeta(paths.metaPath),
      getPublicSources(paths.sourcesPath),
    ]);
    refreshInProgress = false;
    const nextRefreshAt = serverOptions?.disableScheduler
      ? new Date(Date.now() + refreshIntervalMs).toISOString()
      : scheduleNextRefresh(refreshIntervalMs, { syncMeta: false }).nextRefreshAt;
    await updateRefreshMeta(nextRefreshAt, paths.metaPath);
    sendJson(response, 200, await refreshStatus(paths.metaPath));
  } catch (error) {
    refreshInProgress = false;
    const nextRefreshAt = serverOptions?.disableScheduler
      ? new Date(Date.now() + refreshIntervalMs).toISOString()
      : scheduleNextRefresh(refreshIntervalMs, { syncMeta: false }).nextRefreshAt;
    await updateRefreshMeta(nextRefreshAt, paths.metaPath);
    sendJson(response, 500, { message: error.message });
  } finally {
    refreshInProgress = false;
  }
}

async function addSource(request, response, paths, serverOptions) {
  try {
    const body = await readRequestJson(request);
    const name = String(body.name || "").trim();
    const rawUrl = String(body.url || "").trim();
    const adapter = String(body.adapter || "").trim();
    const rawApiBase = String(body.apiBase || "").trim();

    if (!name) throw createHttpError(400, "店铺名不能为空");
    if (!knownAdapters.has(adapter)) throw createHttpError(400, `未知适配器: ${adapter}`);

    const validatedUrl = await validatePublicUrl(rawUrl, { lookup: serverOptions?.lookup });
    const url = validatedUrl.url;

    let apiBase = "";
    if (rawApiBase) {
      const validatedApiBase = await validatePublicUrl(rawApiBase, { lookup: serverOptions?.lookup });
      apiBase = validatedApiBase.href;
    }

    const token = String(body.token || tokenFromUrl(url.href)).trim();
    if (adapter === "ldxp" && !token) throw createHttpError(400, "ldxp 店铺需要 token");

    const source = await withFileLock(paths.sourcesPath, async () => {
      const sourcesConfig = JSON.parse(await readFile(paths.sourcesPath, "utf8"));
      const id = `${adapter}-${slugify(`${url.hostname}-${token || name}`)}`;
      if (sourcesConfig.sources.some((entry) => entry.id === id || entry.url === url.href)) {
        throw createHttpError(400, "店铺已存在");
      }

      const nextSource = {
        id,
        name,
        adapter,
        enabled: true,
        url: url.href,
        ...(adapter === "ldxp" ? { token } : {}),
        ...(apiBase ? { apiBase } : {}),
        ...(adapter === "dujiao" && url.hostname === "kelaode.vip" ? { apiBase: "https://api.kelaode.vip/" } : {}),
      };
      sourcesConfig.sources.push(nextSource);
      await writeJsonAtomic(paths.sourcesPath, sourcesConfig);
      return nextSource;
    });

    transformedJsonCache.delete(`public-sources:${paths.sourcesPath}`);
    sendJson(response, 201, { source });
  } catch (error) {
    sendErrorJson(request, response, errorStatusCode(error, 400), error.message, {
      closeConnection: error?.closeConnection === true,
    });
  }
}

async function handleSourceUpdate(sourceId, request, response, paths) {
  try {
    const body = await readRequestJson(request);
    const source = await withFileLock(paths.sourcesPath, async () => {
      const sourcesConfig = JSON.parse(await readFile(paths.sourcesPath, "utf8"));
      const entry = sourcesConfig.sources.find((candidate) => candidate.id === sourceId);
      if (!entry) {
        throw createHttpError(404, "未找到店铺");
      }
      if (entry.adapter !== "ldxp") {
        throw createHttpError(400, "仅 ldxp 店铺支持设置核心店铺");
      }
      entry.core = body.core === true;
      await writeJsonAtomic(paths.sourcesPath, sourcesConfig);
      return entry;
    });
    transformedJsonCache.delete(`public-sources:${paths.sourcesPath}`);
    sendJson(response, 200, { source });
  } catch (error) {
    sendErrorJson(request, response, errorStatusCode(error), error.message, {
      closeConnection: error?.closeConnection === true,
    });
  }
}

async function handleStockWatchList(response, paths) {
  const watchData = await readStockWatch(paths.stockWatchPath);
  if (watchData.items.length === 0) {
    sendJson(response, 200, {
      digestEnabled: watchData.digestEnabled === true,
      lastDigestAt: watchData.lastDigestAt,
      items: [],
    });
    return;
  }

  const [products, history] = await Promise.all([
    readProducts(paths.productsPath),
    readPriceHistory(paths.priceHistoryPath),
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

async function handleStockWatchAdd(request, response, paths) {
  try {
    const body = await readRequestJson(request);
    const result = await withFileLock(paths.stockWatchPath, async () => {
      const watchData = await readStockWatch(paths.stockWatchPath);
      if (Object.hasOwn(body, "digestEnabled") && !body.url) {
        const nextData = updateStockWatchSettings(watchData, { digestEnabled: body.digestEnabled });
        await writeStockWatch(paths.stockWatchPath, nextData);
        return {
          statusCode: 200,
          payload: {
            ok: true,
            digestEnabled: nextData.digestEnabled === true,
          },
        };
      }
      const products = await readProducts(paths.productsPath);
      const entry = createStockWatchEntryFromUrl({
        products,
        url: body.url,
        targetPrice: body.targetPrice,
      });
      const nextData = upsertStockWatchEntry(watchData, entry);
      await writeStockWatch(paths.stockWatchPath, nextData);
      return {
        statusCode: 201,
        payload: { entry: buildStockWatchView([entry], products)[0] },
      };
    });
    sendJson(response, result.statusCode, result.payload);
  } catch (error) {
    sendErrorJson(request, response, errorStatusCode(error), error.message, {
      closeConnection: error?.closeConnection === true,
    });
  }
}

async function handleStockWatchDelete(productId, response, paths) {
  await withFileLock(paths.stockWatchPath, async () => {
    const watchData = await readStockWatch(paths.stockWatchPath);
    const nextData = removeStockWatchEntry(watchData, productId);
    await writeStockWatch(paths.stockWatchPath, nextData);
  });
  sendJson(response, 200, { ok: true });
}

async function handleStockWatchTest(productId, response, paths) {
  try {
    const watchData = await readStockWatch(paths.stockWatchPath);
    const entry = watchData.items.find((item) => item.productId === productId);
    if (!entry) {
      throw createHttpError(404, "未找到这个关注商品");
    }
    const products = await readProducts(paths.productsPath);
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

function sendErrorJson(request, response, statusCode, message, { closeConnection = false } = {}) {
  const extraHeaders = closeConnection ? { connection: "close" } : {};
  if (closeConnection) {
    request?.pause?.();
  }
  sendJson(response, statusCode, { message }, extraHeaders);
  if (closeConnection) {
    response.once("finish", () => {
      const destroyTimer = setTimeout(() => {
        request?.destroy?.();
      }, 250);
      destroyTimer.unref?.();
    });
  }
}

function errorStatusCode(error, fallback = 500) {
  const statusCode = Number(error?.statusCode || fallback);
  return Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 599 ? statusCode : fallback;
}

async function handlePublicRecommendationSubmit(request, response, paths, serverOptions) {
  try {
    const clientIp = getClientIp(request, serverOptions);
    const userAgent = request.headers["user-agent"] || "";

    // 1. Check IP rate limit BEFORE reading request body
    const rateCheck = checkRateLimit(clientIp);
    if (!rateCheck.allowed) {
      sendErrorJson(request, response, 429, rateCheck.reason || "请求过于频繁", { closeConnection: true });
      return;
    }

    if (!hasJsonContentType(request)) {
      sendErrorJson(request, response, 415, "Unsupported Media Type", { closeConnection: true });
      return;
    }

    const body = await readRequestJson(request, { maxBytes: REQUEST_JSON_MAX_BYTES });

    // 2. Honeypot check: if bot filled hidden field, return 200 silently
    if (body._hp && String(body._hp).trim()) {
      sendJson(response, 200, { ok: true });
      return;
    }

    // 3. Client render timestamp check (< 1500ms means automated submission)
    const renderTime = Number(body._t);
    if (!renderTime || Date.now() - renderTime < 1500) {
      sendJson(response, 400, { message: "提交过快，请稍后重试" });
      return;
    }

    // 4. URL format & SSRF validation
    const rawUrl = String(body.url || "").trim();
    const validatedUrl = await validatePublicUrl(rawUrl, { lookup: serverOptions?.lookup });

    // Record submission for rate limiting
    recordSubmission(clientIp);

    // 5. Probe page metadata (pinned to already-validated IP)
    let meta = { title: "", description: "" };
    try {
      const probeFn = typeof serverOptions?.fetchMetadata === "function"
        ? serverOptions.fetchMetadata
        : fetchPageMetadata;
      meta = await probeFn(validatedUrl.href, {
        resolved: validatedUrl,
        lookup: serverOptions?.lookup,
      });
    } catch {
      // Continue even if metadata probing fails
    }

    // 6. Save recommendation under per-file lock
    const newEntry = await withFileLock(paths.recommendationsPath, () =>
      addRecommendation(paths.recommendationsPath, {
        url: validatedUrl.href,
        clientIp,
        userAgent,
        title: meta.title || "",
        description: meta.description || "",
      }),
    );

    logWithTimestamp(
      "log",
      `用户推荐新增: ${validatedUrl.href} (IP: ${clientIp}, 标题: ${meta.title || "无"})`,
    );

    sendJson(response, 200, { ok: true, id: newEntry.id });
  } catch (error) {
    const status = errorStatusCode(error);
    const message = status >= 500 ? "提交失败" : (error.message || "提交失败");
    sendErrorJson(request, response, status, message, {
      closeConnection: error?.closeConnection === true || status === 413,
    });
  }
}

async function handleAdminRecommendationsList(_request, response, paths) {
  try {
    const data = await readRecommendations(paths.recommendationsPath);
    sendJson(response, 200, data);
  } catch (error) {
    sendJson(response, errorStatusCode(error), { message: error.message });
  }
}

async function handleAdminRecommendationStatus(id, request, response, paths) {
  try {
    const body = await readRequestJson(request);
    const status = String(body.status || "").trim();
    const updated = await withFileLock(paths.recommendationsPath, () =>
      updateRecommendationStatus(paths.recommendationsPath, id, status),
    );
    sendJson(response, 200, { item: updated });
  } catch (error) {
    sendErrorJson(request, response, errorStatusCode(error), error.message, {
      closeConnection: error?.closeConnection === true,
    });
  }
}

async function handleAdminRecommendationDelete(id, response, paths) {
  try {
    const removed = await withFileLock(paths.recommendationsPath, () =>
      deleteRecommendation(paths.recommendationsPath, id),
    );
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

const ALLOWED_SUBDOMAIN_HOST_RE = /^(?:gemini|codex|grok|index)\.jiuge\.space$/i;

export function resolveRequestHost(request, options = {}) {
  const trustProxy = options.trustProxy ?? (process.env.TRUST_PROXY === "1");
  const canTrustForwardedHost = trustProxy && isLoopbackIp(request?.socket?.remoteAddress);
  const raw = String(
    (canTrustForwardedHost && request?.headers?.["x-forwarded-host"])
    || request?.headers?.host
    || "",
  );
  const candidate = raw.split(",")[0].trim().toLowerCase().replace(/:\d+$/, "");
  if (!candidate || /[@/\\\s]/.test(candidate)) return "";
  return candidate;
}

export function resolveModeForHost(host) {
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

export function resolveLegacyModeRedirectUrl(requestUrl, host, port) {
  const normalizedHost = String(host || "").trim().toLowerCase();
  if (!ALLOWED_SUBDOMAIN_HOST_RE.test(normalizedHost)) return null;
  const baseDomain = "jiuge.space";
  const parsedUrl = new URL(requestUrl, `http://127.0.0.1:${port}`);
  if (parsedUrl.pathname !== "/" && parsedUrl.pathname !== "/index.html") return null;
  if (!parsedUrl.searchParams.has("mode")) return null;

  const rawMode = String(parsedUrl.searchParams.get("mode") || "").trim().toLowerCase();
  const targetMode = BRAND_HTML_CONFIGS[rawMode] ? rawMode : resolveModeForHost(normalizedHost);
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

export function renderHtmlForHostMode(html, filePath, mode) {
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
    )
    .replace(
      /<aside class="gemini-tip-widget" id="geminiTipWidget"(?![^>]*\bhidden\b)/,
      '<aside class="gemini-tip-widget" id="geminiTipWidget" hidden',
    );
}

function resolveDataPaths(dataDir = DEFAULT_DATA_DIR) {
  return {
    sourcesPath: join(dataDir, "sources.json"),
    metaPath: join(dataDir, "meta.json"),
    productsPath: join(dataDir, "products.json"),
    rulesPath: join(dataDir, "rules.json"),
    refreshSettingsPath: join(dataDir, "refresh-settings.json"),
    stockWatchPath: join(dataDir, "stock-watch.json"),
    priceHistoryPath: join(dataDir, "price-history.json"),
    recommendationsPath: join(dataDir, "recommendations.json"),
  };
}

function decodePathParam(rawParam) {
  try {
    return decodeURIComponent(rawParam);
  } catch {
    throw createHttpError(400, "Bad Request");
  }
}

export function createStaticServer(defaultFile, port, allowApi = false, options = {}) {
  const paths = options.dataDir ? resolveDataPaths(options.dataDir) : {
    sourcesPath,
    metaPath,
    productsPath,
    rulesPath,
    refreshSettingsPath,
    stockWatchPath,
    priceHistoryPath,
    recommendationsPath,
  };

  const server = createServer(async (request, response) => {
    let pathname = "/";
    try {
      if (!request.url) {
        sendText(response, 400, "Bad Request");
        return;
      }

      if (String(request.url).includes("\0")) {
        sendText(response, 400, "Bad Request");
        return;
      }

      let parsedRequestUrl;
      try {
        parsedRequestUrl = new URL(request.url, `http://127.0.0.1:${port}`);
      } catch {
        sendText(response, 400, "Bad Request");
        return;
      }
      pathname = parsedRequestUrl.pathname;

      // Admin access controls (IP allowlist + optional bearer/header token + CSRF protection)
      if (allowApi) {
        const remoteIp = request.socket?.remoteAddress || "";
        const allowedIps = resolveAdminAllowedIps(options);
        if (!isIpInCidrList(remoteIp, allowedIps)) {
          sendJson(response, 403, { message: "Forbidden" });
          return;
        }

        const adminToken = options.adminToken !== undefined
          ? String(options.adminToken || "")
          : String(process.env.ADMIN_TOKEN || "");
        if (adminToken && (pathname.startsWith("/api/") || pathname.startsWith("/data/"))) {
          const suppliedToken = extractAdminToken(request);
          if (!timingSafeTokenEqual(suppliedToken, adminToken)) {
            sendJson(response, 401, { message: "Unauthorized" }, {
              "www-authenticate": 'Bearer realm="admin"',
            });
            return;
          }
        }

        if (request.method === "POST" || request.method === "PATCH" || request.method === "DELETE") {
          const csrfCheck = verifyAdminCsrf(request, {
            expectsJsonBody: isJsonBodyAdminMutation(request.method, pathname),
          });
          if (!csrfCheck.ok) {
            sendJson(response, csrfCheck.statusCode, { message: csrfCheck.message });
            return;
          }
        }
      }

      // Public & Admin: submit recommendation
      if (request.method === "POST" && pathname === "/api/recommendations") {
        await handlePublicRecommendationSubmit(request, response, paths, options);
        return;
      }

      if (allowApi && request.method === "GET" && pathname === "/api/refresh") {
        await handleRefreshStatus(response, paths);
        return;
      }
      if (allowApi && request.method === "POST" && pathname === "/api/refresh") {
        await handleRefreshNow(response, paths, options);
        return;
      }
      if (allowApi && request.method === "POST" && pathname === "/api/refresh-settings") {
        await handleRefreshSettings(request, response, paths, options);
        return;
      }
      if (allowApi && request.method === "POST" && pathname === "/api/sources") {
        await addSource(request, response, paths, options);
        return;
      }
      const sourceUpdateMatch = pathname.match(/^\/api\/sources\/([^/]+)$/);
      if (allowApi && request.method === "PATCH" && sourceUpdateMatch) {
        await handleSourceUpdate(decodePathParam(sourceUpdateMatch[1]), request, response, paths);
        return;
      }
      if (allowApi && request.method === "GET" && pathname === "/api/stock-watch") {
        await handleStockWatchList(response, paths);
        return;
      }
      if (allowApi && request.method === "POST" && pathname === "/api/stock-watch") {
        await handleStockWatchAdd(request, response, paths);
        return;
      }
      const stockWatchTestMatch = pathname.match(/^\/api\/stock-watch\/([^/]+)\/test$/);
      if (allowApi && request.method === "POST" && stockWatchTestMatch) {
        await handleStockWatchTest(decodePathParam(stockWatchTestMatch[1]), response, paths);
        return;
      }
      const stockWatchDeleteMatch = pathname.match(/^\/api\/stock-watch\/([^/]+)$/);
      if (allowApi && request.method === "DELETE" && stockWatchDeleteMatch) {
        await handleStockWatchDelete(decodePathParam(stockWatchDeleteMatch[1]), response, paths);
        return;
      }

      if (allowApi && request.method === "GET" && pathname === "/api/recommendations") {
        await handleAdminRecommendationsList(request, response, paths);
        return;
      }
      const recMatch = pathname.match(/^\/api\/recommendations\/([^/]+)$/);
      if (allowApi && request.method === "PATCH" && recMatch) {
        await handleAdminRecommendationStatus(decodePathParam(recMatch[1]), request, response, paths);
        return;
      }
      if (allowApi && request.method === "DELETE" && recMatch) {
        await handleAdminRecommendationDelete(decodePathParam(recMatch[1]), response, paths);
        return;
      }

      if (allowApi && !pathname.startsWith("/api/") && !isAdminStaticPath(pathname)) {
        sendText(response, 404, "Not Found");
        return;
      }

      if (allowApi && pathname.startsWith("/api/")) {
        sendJson(response, 404, { message: "Not Found" });
        return;
      }

      if (!allowApi && !isPublicStaticPath(pathname)) {
        sendText(response, 404, "Not Found");
        return;
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        sendText(response, 405, "Method Not Allowed", { Allow: "GET, HEAD" });
        return;
      }

      if (!allowApi && pathname === "/data/products.json") {
        await sendPublicJson(response, request.method, paths.productsPath, toPublicProductsDocument, request, paths);
        return;
      }
      if (!allowApi && pathname === "/data/meta.json") {
        await sendPublicJson(response, request.method, paths.metaPath, toPublicMeta, request, paths);
        return;
      }
      if (!allowApi && pathname === "/data/sources.json") {
        await sendPublicJson(response, request.method, paths.sourcesPath, toPublicSourcesDocument, request, paths);
        return;
      }
      if (allowApi && pathname === "/data/products.json") {
        await sendAdminProductsJson(request, response, paths.productsPath);
        return;
      }

      const requestHost = resolveRequestHost(request, options);
      if (!allowApi) {
        const legacyRedirect = resolveLegacyModeRedirectUrl(request.url, requestHost, port);
        if (legacyRedirect) {
          response.writeHead(302, withSecurityHeaders({
            location: legacyRedirect,
            "cache-control": "no-cache",
            vary: "Host",
          }));
          response.end();
          return;
        }
      }

      // Allow admin `/data/sources.json` and `/data/meta.json` to resolve from options.dataDir when overridden
      let candidatePath;
      if (allowApi && options.dataDir && pathname === "/data/sources.json") {
        candidatePath = paths.sourcesPath;
      } else if (allowApi && options.dataDir && pathname === "/data/meta.json") {
        candidatePath = paths.metaPath;
      } else {
        candidatePath = resolvePath(request.url, defaultFile, port);
      }

      const resolvedFile = await resolveExistingFileStat(candidatePath, defaultFile);
      if (!resolvedFile) {
        sendText(response, 404, "Not Found");
        return;
      }
      const { filePath, fileStat } = resolvedFile;
      const contentType = contentTypes[extname(filePath)] || "application/octet-stream";
      const isHtml = filePath.endsWith(".html");
      const isTxt = filePath.endsWith(".txt");
      const hostMode = !allowApi && isHtml ? resolveModeForHost(requestHost) : "";
      const etag = hostMode
        ? `W/"${fileStat.size}-${Math.floor(fileStat.mtimeMs)}-${hostMode}"`
        : `W/"${fileStat.size}-${Math.floor(fileStat.mtimeMs)}"`;

      if (allowApi) {
        if (etagMatches(request.headers["if-none-match"], etag)) {
          response.writeHead(304, withSecurityHeaders({
            etag,
            "cache-control": "no-cache",
          }));
          response.end();
          return;
        }

        const asset = await getStaticAsset(filePath, fileStat, "", contentType);
        await sendCompressed(
          request,
          response,
          200,
          asset.buffer,
          asset.contentType,
          {
            etag: asset.etag,
            "cache-control": "no-cache",
          },
          asset.cacheKey,
        );
        return;
      }

      const cacheControl = isTxt
        ? "no-cache"
        : isHtml
          ? "public, max-age=0, s-maxage=60, stale-while-revalidate=300"
          : "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400";

      if (etagMatches(request.headers["if-none-match"], etag)) {
        response.writeHead(304, withSecurityHeaders({
          etag,
          "cache-control": cacheControl,
          ...(hostMode ? { vary: "Host" } : {}),
        }));
        response.end();
        return;
      }

      const asset = await getStaticAsset(filePath, fileStat, hostMode, contentType);
      await sendCompressed(
        request,
        response,
        200,
        asset.buffer,
        asset.contentType,
        {
          etag: asset.etag,
          "cache-control": cacheControl,
          ...(hostMode ? { vary: "Host" } : {}),
        },
        asset.cacheKey,
      );
    } catch (error) {
      if (response.headersSent || response.writableEnded) {
        if (!response.writableEnded) response.end();
        return;
      }
      if (error instanceof URIError || error?.statusCode === 400) {
        if (pathname.startsWith("/api/")) {
          sendJson(response, 400, { message: error?.message || "Bad Request" });
        } else {
          sendText(response, 400, "Bad Request");
        }
        return;
      }
      if (Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 500) {
        if (pathname.startsWith("/api/")) {
          sendJson(response, error.statusCode, { message: error.message || "Request Error" });
        } else {
          sendText(response, error.statusCode, error.message || "Request Error");
        }
        return;
      }
      logWithTimestamp("error", `HTTP 请求异常 (${request?.method || "?"} ${pathname}): ${error?.message || error}`);
      if (pathname.startsWith("/api/")) {
        sendJson(response, 500, { message: "Internal Server Error" });
      } else {
        sendText(response, 500, "Internal Server Error");
      }
    }
  });

  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 60_000;
  return server;
}

export async function syncClassifiedProductsOnStartup(
  targetProductsPath = productsPath,
  targetRulesPath = rulesPath,
) {
  if (refreshInProgress) return false;
  refreshInProgress = true;
  try {
    const [productsStat, rulesStat] = await Promise.all([
      stat(targetProductsPath).catch(() => null),
      stat(targetRulesPath).catch(() => null),
    ]);
    if (!productsStat || !rulesStat) return false;
    if (rulesStat.mtimeMs <= productsStat.mtimeMs) {
      logWithTimestamp("log", "启动重分类跳过：products.json 已不早于 rules.json");
      return false;
    }

    const [productsRaw, rulesRaw] = await Promise.all([
      readFile(targetProductsPath, "utf8").catch(() => null),
      readFile(targetRulesPath, "utf8").catch(() => null),
    ]);
    if (!productsRaw || !rulesRaw) return false;
    const products = JSON.parse(productsRaw);
    const rules = JSON.parse(rulesRaw);
    if (Array.isArray(products?.items)) {
      const reclassified = reclassifyProductItems(products.items, rules);
      products.items = sortProductsForDisplay(reclassified);
      await writeJsonAtomic(targetProductsPath, products, { compact: true });
      invalidatePublicCaches();
      await getPublicProducts(targetProductsPath).catch(() => {});
      logWithTimestamp("log", `启动重分类完成：${products.items.length} 条商品已同步最新规则`);
      return true;
    }
    return false;
  } catch (error) {
    logWithTimestamp("error", `启动重分类失败：${error.message}`);
    return false;
  } finally {
    refreshInProgress = false;
  }
}

function isDirectEntry() {
  if (!process.argv[1]) return false;
  try {
    return resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
  } catch {
    return false;
  }
}

if (isDirectEntry() && process.env.CODEX_NO_LISTEN !== "1") {
  await loadDotEnv();
  await mkdir(DEFAULT_DATA_DIR, { recursive: true }).catch(() => {});
  await loadRefreshSettings();

  const server = createStaticServer("index.html", PORT);
  const adminServer = createStaticServer("admin.html", ADMIN_PORT, true);

  process.on("unhandledRejection", (reason) => {
    logWithTimestamp("error", `未处理的 Promise Rejection: ${reason?.stack || reason}`);
  });

  process.on("uncaughtException", (error) => {
    logWithTimestamp("error", `未捕获的全局异常: ${error?.stack || error}`);
    process.exit(1);
  });

  const shutdown = (signal) => {
    logWithTimestamp("log", `收到 ${signal}，正在优雅关闭服务...`);
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    try {
      killActivePlaywrightWorkers();
    } catch {
      // ignore cleanup failures during shutdown
    }
    server.close();
    adminServer.close();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  // 1. 优先立即监听 HTTP 端口，确保外部健康检查（http://127.0.0.1:49173/）秒级通过
  server.listen(PORT, "0.0.0.0", () => {
    logWithTimestamp("log", `Codex Price Compare: http://127.0.0.1:${PORT}`);
  });

  const adminHost = process.env.ADMIN_BIND_HOST || ADMIN_BIND_HOST;
  adminServer.listen(ADMIN_PORT, adminHost, () => {
    logWithTimestamp("log", `Codex Price Compare Admin: http://${adminHost}:${ADMIN_PORT}`);
  });

  // 2. 后台异步执行全库启动重分类与首轮刷新，不阻塞 HTTP 端口就绪
  (async () => {
    await syncClassifiedProductsOnStartup();
    scheduleNextRefresh(5 * 1000, { syncMeta: true });
  })().catch((err) => {
    logWithTimestamp("error", `后台初始化失败: ${err.message}`);
  });
}
