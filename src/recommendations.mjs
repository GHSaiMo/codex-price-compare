import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { readFile } from "node:fs/promises";
import { writeJsonAtomic } from "./fs-atomic.mjs";

export const DEFAULT_RECOMMENDATIONS_DATA = { version: 1, items: [] };
export const MAX_IP_ENTRIES = 10_000;
export const MAX_RECOMMENDATION_ITEMS = 500;
export const MAX_CONCURRENT_METADATA_FETCHES = 5;
export const MAX_METADATA_BYTES = 256 * 1024;
export const METADATA_TIMEOUT_MS = 5000;

function createValidationError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function parseIpv4Parts(str) {
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(str)) return null;
  const segments = str.split(".");
  const parts = [];
  for (const seg of segments) {
    if (seg.length > 1 && seg.startsWith("0")) return null;
    const n = Number(seg);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    parts.push(n);
  }
  return parts;
}

function isPrivateOrSpecialIpv4Parts(a, b, c, _d) {
  if (a === 0) return true; // 0.0.0.0/8 "This network"
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 Loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 Link-Local / Cloud Metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF Protocol
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 Relay
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 Benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 Multicast & 240.0.0.0/4 Reserved
  return false;
}

export function parseIpv6Hextets(str) {
  if (typeof str !== "string" || !str.includes(":")) return null;
  const lower = str.toLowerCase();
  if (lower.includes(":::")) return null;

  const doubleColonParts = lower.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (sideStr, allowTrailingIpv4) => {
    if (!sideStr) return [];
    const tokens = sideStr.split(":");
    const result = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (!token) return null;
      if (token.includes(".")) {
        if (!allowTrailingIpv4 || i !== tokens.length - 1) return null;
        const v4 = parseIpv4Parts(token);
        if (!v4) return null;
        result.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        result.push(parseInt(token, 16));
      }
    }
    return result;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0], true);
    if (!groups || groups.length !== 8) return null;
    return groups;
  }

  const left = parseSide(doubleColonParts[0], false);
  const right = parseSide(doubleColonParts[1], true);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

export function isPrivateOrSpecialIp(ip) {
  if (!ip || typeof ip !== "string") return true;
  let target = ip.trim();
  if (!target) return true;

  if (target.startsWith("[") && target.endsWith("]")) {
    target = target.slice(1, -1).trim();
  }
  if (!target) return true;

  // Any IPv6 zone index (e.g. fe80::1%eth0) is interface-scoped / non-public
  if (target.includes("%")) return true;

  // Pure IPv4
  if (!target.includes(":")) {
    const v4 = parseIpv4Parts(target);
    if (!v4) return true;
    return isPrivateOrSpecialIpv4Parts(v4[0], v4[1], v4[2], v4[3]);
  }

  // IPv6 parsed into 8x16-bit hextets
  const h = parseIpv6Hextets(target);
  if (!h) return true;

  const [h0, h1, h2, h3, h4, h5, h6, h7] = h;

  // IPv4-mapped IPv6 ::ffff:0:0/96 (covers both ::ffff:127.0.0.1 and ::ffff:7f00:1)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return isPrivateOrSpecialIpv4Parts(h6 >> 8, h6 & 0xff, h7 >> 8, h7 & 0xff);
  }

  // IPv4-translated ::ffff:0:0:0/96 (RFC 2765 SIIT)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
    return true;
  }

  // Unspecified (::/128), Loopback (::1/128 & 0:0:0:0:0:0:0:1), and deprecated IPv4-compatible (::/96)
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return true;
  }

  // NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (h0 === 0x0064 && h1 === 0xff9b) {
    if (h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return true;
    if (h2 === 0x0001) return true;
  }

  // Discard-Only 100::/64
  if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) {
    return true;
  }

  // Teredo 2001:0000::/32
  if (h0 === 0x2001 && h1 === 0x0000) {
    return true;
  }

  // Benchmarking 2001:2::/48
  if (h0 === 0x2001 && h1 === 0x0002 && h2 === 0x0000) {
    return true;
  }

  // ORCHID / ORCHIDv2 2001:10::/28, 2001:20::/28
  if (h0 === 0x2001 && ((h1 & 0xfff0) === 0x0010 || (h1 & 0xfff0) === 0x0020)) {
    return true;
  }

  // Documentation 2001:db8::/32
  if (h0 === 0x2001 && h1 === 0x0db8) {
    return true;
  }

  // 6to4 2002::/16
  if (h0 === 0x2002) {
    return true;
  }

  // Unique Local Address (ULA) fc00::/7
  if ((h0 & 0xfe00) === 0xfc00) {
    return true;
  }

  // Link-Local fe80::/10
  if ((h0 & 0xffc0) === 0xfe80) {
    return true;
  }

  // Deprecated Site-Local fec0::/10
  if ((h0 & 0xffc0) === 0xfec0) {
    return true;
  }

  // Multicast ff00::/8
  if ((h0 & 0xff00) === 0xff00) {
    return true;
  }

  return false;
}

export async function validatePublicUrl(targetUrl, options = {}) {
  if (typeof targetUrl !== "string" || !targetUrl.trim()) {
    throw createValidationError("链接地址不能为空");
  }
  const trimmed = targetUrl.trim();
  const maxLength = Number.isInteger(options.maxLength) && options.maxLength > 0 ? options.maxLength : 300;
  if (trimmed.length > maxLength) {
    throw createValidationError(`链接地址长度超出限制 (最多 ${maxLength} 字符)`);
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createValidationError("无效的链接格式");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw createValidationError("仅支持 HTTP 或 HTTPS 链接");
  }

  const rawHostname = parsed.hostname.toLowerCase();
  const unbracketed = rawHostname.startsWith("[") && rawHostname.endsWith("]")
    ? rawHostname.slice(1, -1)
    : rawHostname;
  const hostNoTrailingDot = unbracketed.replace(/\.+$/, "");

  if (
    !hostNoTrailingDot
    || hostNoTrailingDot === "localhost"
    || hostNoTrailingDot.endsWith(".localhost")
  ) {
    throw createValidationError("禁止提交内网或本地主机地址");
  }

  let resolvedIp = "";
  let resolvedFamily = 4;

  const ipLiteralVersion = net.isIP(unbracketed);
  if (ipLiteralVersion !== 0 || /^[\d.]+$/.test(unbracketed) || unbracketed.includes(":")) {
    if (isPrivateOrSpecialIp(unbracketed)) {
      throw createValidationError("禁止提交内网或保留 IP 地址");
    }
    resolvedIp = unbracketed;
    resolvedFamily = ipLiteralVersion === 6 || unbracketed.includes(":") ? 6 : 4;
  } else {
    const lookupFn = typeof options.lookup === "function"
      ? options.lookup
      : (hostname, opts) => dns.lookup(hostname, opts);
    try {
      const rawAddresses = await lookupFn(hostNoTrailingDot, { all: true });
      const addresses = Array.isArray(rawAddresses)
        ? rawAddresses
        : (rawAddresses ? [rawAddresses] : []);
      if (addresses.length === 0) {
        throw createValidationError("域名无法解析");
      }
      for (const entry of addresses) {
        const addr = typeof entry === "string" ? entry : entry?.address;
        if (!addr || isPrivateOrSpecialIp(addr)) {
          throw createValidationError(`域名解析到保留或内网地址 (${addr || "unknown"})，已被系统拦截`);
        }
      }
      const primary = addresses[0];
      resolvedIp = typeof primary === "string" ? primary : primary.address;
      const inferredFamily = typeof primary === "object" && primary?.family
        ? Number(primary.family)
        : (net.isIP(resolvedIp) || (resolvedIp.includes(":") ? 6 : 4));
      resolvedFamily = inferredFamily === 6 ? 6 : 4;
    } catch (err) {
      if (err?.statusCode) {
        throw err;
      }
      if (err?.message && err.message.includes("已被系统拦截")) {
        throw createValidationError(err.message);
      }
      throw createValidationError(`域名解析失败: ${err?.message || "无法访问"}`);
    }
  }

  return {
    valid: true,
    url: parsed,
    href: parsed.href,
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    ip: resolvedIp,
    family: resolvedFamily,
  };
}

export function decodeHtmlEntities(text) {
  if (!text) return "";
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractMetadataFromHtml(html) {
  let title = "";
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch && titleMatch[1]) {
    title = decodeHtmlEntities(titleMatch[1].trim()).slice(0, 100);
  }

  let description = "";
  const descMatch =
    html.match(
      /<meta[^>]+(?:name=["']description["']|property=["']og:description["'])[^>]+content=["']([^"']*)["']/i
    ) ||
    html.match(
      /<meta[^>]+content=["']([^"']*)["'][^>]+(?:name=["']description["']|property=["']og:description["'])/i
    );
  if (descMatch && descMatch[1]) {
    description = decodeHtmlEntities(descMatch[1].trim()).slice(0, 200);
  }

  return { title, description };
}

function createPinnedLookup(ip, family) {
  const normalizedFamily = family === 6 || String(ip).includes(":") ? 6 : 4;
  return (_hostname, opts, callback) => {
    const cb = typeof opts === "function" ? opts : callback;
    const wantsAll = typeof opts === "object" && opts !== null && opts.all === true;
    if (wantsAll) {
      cb(null, [{ address: ip, family: normalizedFamily }]);
    } else {
      cb(null, ip, normalizedFamily);
    }
  };
}

function requestPinnedHop({ parsedUrl, ip, family, timeoutMs, maxBytes, requestFn }) {
  return new Promise((resolve, reject) => {
    const isHttps = parsedUrl.protocol === "https:";
    const hostWithoutBrackets = parsedUrl.hostname.replace(/^\[|\]$/g, "");
    const port = parsedUrl.port ? Number(parsedUrl.port) : (isHttps ? 443 : 80);
    const reqOptions = {
      protocol: parsedUrl.protocol,
      hostname: hostWithoutBrackets,
      port,
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      method: "GET",
      lookup: createPinnedLookup(ip, family),
      autoSelectFamily: false,
      headers: {
        Host: parsedUrl.host,
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Accept-Encoding": "identity",
      },
      ...(isHttps && net.isIP(hostWithoutBrackets) === 0 ? { servername: hostWithoutBrackets } : {}),
    };

    const transport = typeof requestFn === "function"
      ? requestFn
      : (isHttps ? https.request : http.request);

    let settled = false;
    let activeResponse = null;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };

    const req = transport(reqOptions, (res) => {
      activeResponse = res;
      const status = res.statusCode || 0;

      if (status >= 300 && status < 400) {
        const location = typeof res.headers?.location === "string" ? res.headers.location : "";
        res.resume();
        res.destroy();
        finish(null, { status, location, body: "" });
        return;
      }

      if (status < 200 || status >= 300) {
        res.resume();
        res.destroy();
        finish(null, { status, location: "", body: "" });
        return;
      }

      const chunks = [];
      let totalBytes = 0;

      res.on("data", (chunk) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const remaining = maxBytes - totalBytes;
        if (remaining <= 0) {
          res.destroy();
          finish(null, { status, location: "", body: Buffer.concat(chunks).toString("utf8") });
          return;
        }
        if (buf.length >= remaining) {
          chunks.push(buf.subarray(0, remaining));
          totalBytes += remaining;
          res.destroy();
          finish(null, { status, location: "", body: Buffer.concat(chunks).toString("utf8") });
          return;
        }
        chunks.push(buf);
        totalBytes += buf.length;
      });

      res.on("end", () => {
        finish(null, { status, location: "", body: Buffer.concat(chunks).toString("utf8") });
      });

      res.on("close", () => {
        if (!settled && chunks.length > 0) {
          finish(null, { status, location: "", body: Buffer.concat(chunks).toString("utf8") });
        }
      });

      res.on("error", (err) => {
        finish(err);
      });
    });

    const timer = setTimeout(() => {
      const timeoutErr = new Error("Metadata fetch timeout");
      req.destroy(timeoutErr);
      if (activeResponse) activeResponse.destroy();
      finish(timeoutErr);
    }, timeoutMs);

    req.on("error", (err) => {
      finish(err);
    });

    req.end();
  });
}

let activeMetadataFetches = 0;

export function getActiveMetadataFetchCountForTesting() {
  return activeMetadataFetches;
}

export async function fetchPageMetadata(targetUrl, options = {}) {
  const maxConcurrent = Number.isInteger(options.maxConcurrent) && options.maxConcurrent > 0
    ? options.maxConcurrent
    : MAX_CONCURRENT_METADATA_FETCHES;
  if (activeMetadataFetches >= maxConcurrent) {
    return {
      title: "",
      description: "",
      fetchError: "并发元数据探测已达上限",
    };
  }

  activeMetadataFetches += 1;
  try {
    let currentUrl = targetUrl;
    let redirects = 0;
    const maxRedirects = Number.isInteger(options.maxRedirects) && options.maxRedirects >= 0
      ? options.maxRedirects
      : 3;
    const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : MAX_METADATA_BYTES;
    const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : METADATA_TIMEOUT_MS;

    while (redirects <= maxRedirects) {
      const validated = redirects === 0 && options.resolved?.valid && options.resolved?.url && options.resolved?.ip
        ? options.resolved
        : await validatePublicUrl(currentUrl, { lookup: options.lookup });

      const hop = await requestPinnedHop({
        parsedUrl: validated.url,
        ip: validated.ip,
        family: validated.family,
        timeoutMs,
        maxBytes,
        requestFn: options.requestFn,
      });

      if (hop.status >= 300 && hop.status < 400) {
        if (!hop.location) break;
        currentUrl = new URL(hop.location, validated.url.href).href;
        redirects += 1;
        continue;
      }

      if (hop.status < 200 || hop.status >= 300) {
        return {
          title: "",
          description: "",
          status: hop.status,
        };
      }

      const { title, description } = extractMetadataFromHtml(hop.body);
      return {
        title,
        description,
        status: hop.status,
      };
    }

    return { title: "", description: "" };
  } catch (err) {
    return {
      title: "",
      description: "",
      fetchError: err?.message || "Metadata fetch failed",
    };
  } finally {
    activeMetadataFetches = Math.max(0, activeMetadataFetches - 1);
  }
}

const ipMap = new Map();
const MAX_PER_WINDOW = 3;
const WINDOW_MS = 60 * 60 * 1000; // 1 hour
const MIN_INTERVAL_MS = 30 * 1000; // 30 seconds
let lastRateLimitSweepAt = 0;

function evictRateLimitEntries(now, force = false) {
  if (!force && ipMap.size < MAX_IP_ENTRIES && (ipMap.size < 1000 || now - lastRateLimitSweepAt < 60_000)) {
    return;
  }
  lastRateLimitSweepAt = now;
  for (const [ip, record] of ipMap) {
    if (now - record.windowStart > WINDOW_MS) {
      ipMap.delete(ip);
    }
  }
  while (ipMap.size >= MAX_IP_ENTRIES) {
    const oldestKey = ipMap.keys().next().value;
    if (oldestKey === undefined) break;
    ipMap.delete(oldestKey);
  }
}

export function checkRateLimit(clientIp, now = Date.now()) {
  const record = ipMap.get(clientIp);
  if (!record) return { allowed: true };

  if (now - record.windowStart > WINDOW_MS) {
    ipMap.delete(clientIp);
    return { allowed: true };
  }

  if (now - record.lastSubmitted < MIN_INTERVAL_MS) {
    const waitSec = Math.ceil((MIN_INTERVAL_MS - (now - record.lastSubmitted)) / 1000);
    return {
      allowed: false,
      reason: `提交过于频繁，请等待 ${waitSec} 秒后再试`,
      retryAfterSeconds: waitSec,
    };
  }

  if (record.count >= MAX_PER_WINDOW) {
    const waitMin = Math.ceil((WINDOW_MS - (now - record.windowStart)) / 60000);
    return {
      allowed: false,
      reason: `已达到每小时提交次数上限，请等待 ${waitMin} 分钟后再试`,
      retryAfterSeconds: waitMin * 60,
    };
  }

  return { allowed: true };
}

export function recordSubmission(clientIp, now = Date.now()) {
  const record = ipMap.get(clientIp);
  if (!record || now - record.windowStart > WINDOW_MS) {
    if (record) ipMap.delete(clientIp);
    evictRateLimitEntries(now, ipMap.size >= MAX_IP_ENTRIES);
    ipMap.set(clientIp, {
      count: 1,
      windowStart: now,
      lastSubmitted: now,
    });
  } else {
    record.count += 1;
    record.lastSubmitted = now;
    // Refresh insertion order for LRU eviction
    ipMap.delete(clientIp);
    ipMap.set(clientIp, record);
    evictRateLimitEntries(now, false);
  }
}

export function clearRateLimitsForTesting() {
  ipMap.clear();
  lastRateLimitSweepAt = 0;
}

export function getRateLimitMapSizeForTesting() {
  return ipMap.size;
}

export async function readRecommendations(filePath) {
  try {
    const content = await readFile(filePath, "utf8");
    const parsed = JSON.parse(content);
    if (!parsed || !Array.isArray(parsed.items)) {
      return { version: 1, items: [] };
    }
    return parsed;
  } catch (err) {
    if (err.code === "ENOENT") {
      return { version: 1, items: [] };
    }
    throw err;
  }
}

export async function writeRecommendations(filePath, data) {
  const safeData = {
    version: 1,
    items: Array.isArray(data?.items) ? data.items : [],
  };
  await writeJsonAtomic(filePath, safeData);
}

function capRecommendationItems(items, maxItems = MAX_RECOMMENDATION_ITEMS) {
  while (items.length > maxItems) {
    // Drop oldest handled (ignored / accepted) entries first
    let dropIndex = -1;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i]?.status !== "pending") {
        dropIndex = i;
        break;
      }
    }
    if (dropIndex !== -1) {
      items.splice(dropIndex, 1);
    } else {
      items.pop();
    }
  }
}

export async function addRecommendation(
  filePath,
  { url, clientIp = "unknown", userAgent = "", title = "", description = "" },
  options = {},
) {
  const data = await readRecommendations(filePath);
  const parsed = new URL(url);
  const now = new Date().toISOString();
  const newEntry = {
    id: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    url: parsed.href,
    domain: parsed.hostname,
    title: String(title || "").slice(0, 100),
    description: String(description || "").slice(0, 200),
    clientIp: String(clientIp || "unknown").slice(0, 64),
    userAgent: String(userAgent || "").slice(0, 200),
    status: "pending",
    createdAt: now,
    updatedAt: now,
  };
  data.items.unshift(newEntry);
  const maxItems = Number.isInteger(options.maxItems) && options.maxItems > 0
    ? options.maxItems
    : MAX_RECOMMENDATION_ITEMS;
  capRecommendationItems(data.items, maxItems);
  await writeRecommendations(filePath, data);
  return newEntry;
}

export async function updateRecommendationStatus(filePath, id, status) {
  if (!["pending", "accepted", "ignored"].includes(status)) {
    const err = new Error(`无效的状态: ${status}`);
    err.statusCode = 400;
    throw err;
  }
  const data = await readRecommendations(filePath);
  const item = data.items.find((it) => it.id === id);
  if (!item) {
    const err = new Error("未找到对应推荐记录");
    err.statusCode = 404;
    throw err;
  }
  item.status = status;
  item.updatedAt = new Date().toISOString();
  await writeRecommendations(filePath, data);
  return item;
}

export async function deleteRecommendation(filePath, id) {
  const data = await readRecommendations(filePath);
  const index = data.items.findIndex((it) => it.id === id);
  if (index === -1) {
    const err = new Error("未找到对应推荐记录");
    err.statusCode = 404;
    throw err;
  }
  const [removed] = data.items.splice(index, 1);
  await writeRecommendations(filePath, data);
  return removed;
}
