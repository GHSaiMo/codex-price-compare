import dns from "node:dns/promises";
import { mkdir, open, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";
import { toFilePath, writeJsonAtomic } from "./fs-atomic.mjs";

const gzipAsync = promisify(gzipCb);

import {
  classifyProduct,
  isBlockedPrice,
  normalize16688Product,
  normalizeAcgProduct,
  normalizeDujiaoProducts,
  normalizeLdxpProduct,
  sanitizeHttpUrl,
  sortProductsForDisplay,
} from "./cleaning.mjs";
import {
  FallbackProxyContext,
  createHttpError,
  scrubErrorMessage,
  shouldProtectRefreshResult,
  shouldUseFallbackForError,
  systemLookupLooksPoisoned,
} from "./fallback-proxy.mjs";
import { fetchLdxpBatchViaPlaywright, fetchLdxpViaPlaywright } from "./ldxp-playwright.mjs";
import { updateWatchPriceHistory } from "./price-history.mjs";
import { processStockWatchNotifications, readStockWatch } from "./stock-watch.mjs";

export { sanitizeHttpUrl };

const root = new URL("../", import.meta.url);
const dataDir = new URL("data/", root);
const backupDir = new URL("backups/", dataDir);
const cooldownPath = new URL("refresh-cooldown.json", dataDir);
const ldxpSchedulerPath = new URL("ldxp-scheduler.json", dataDir);
const refreshLockPath = new URL(".refresh.lock", dataDir);
const PRODUCTS_PATH = "data/products.json";
const META_PATH = "data/meta.json";
const STOCK_WATCH_PATH = "data/stock-watch.json";
const PRICE_HISTORY_PATH = "data/price-history.json";
const COOLDOWN_MS = 2 * 60 * 60 * 1000;
const BACKUP_RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
const BACKUP_DENSE_WINDOW_MS = 48 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15 * 1000;
const LDXP_MAX_SOURCES_PER_RUN = 10;
const LDXP_DELAY_MIN_MS = 12 * 1000;
const LDXP_DELAY_MAX_MS = 25 * 1000;
const DEAD_SOURCE_STALE_MS = 14 * 24 * 60 * 60 * 1000;
const STALE_ITEM_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const REFRESH_LOCK_STALE_MS = 30 * 60 * 1000;
const DEFAULT_REFRESH_CONCURRENCY = 6;
const CONSECUTIVE_16688_TIMEOUT_LIMIT = 2;

export const DEFAULT_BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";

function parseIpv4Octets(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    octets.push(num);
  }
  return octets;
}

function isPrivateOrSpecialIpv4Octets([a, b, c], { allowBenchmarking = false } = {}) {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (!allowBenchmarking && a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & Reserved
  return false;
}

function parseIpv6Hextets(rawIp) {
  let ip = rawIp.toLowerCase();
  const zoneIndex = ip.indexOf("%");
  if (zoneIndex !== -1) ip = ip.slice(0, zoneIndex);

  const lastColon = ip.lastIndexOf(":");
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes(".")) {
    const octets = parseIpv4Octets(ip.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const doubleColonParts = ip.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side) => {
    if (!side) return [];
    const groups = side.split(":");
    const values = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      values.push(parseInt(group, 16));
    }
    return values;
  };

  if (doubleColonParts.length === 1) {
    const values = parseSide(doubleColonParts[0]);
    return values && values.length === 8 ? values : null;
  }

  const left = parseSide(doubleColonParts[0]);
  const right = parseSide(doubleColonParts[1]);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

export function isPrivateOrSpecialIp(ip, options = {}) {
  if (!ip || typeof ip !== "string") return true;
  let target = ip.trim();
  if (target.startsWith("[") && target.endsWith("]")) {
    target = target.slice(1, -1).trim();
  }
  const zoneIndex = target.indexOf("%");
  if (zoneIndex !== -1) {
    target = target.slice(0, zoneIndex);
  }
  if (!target) return true;

  const ipVersion = isIP(target);
  if (ipVersion === 4) {
    const octets = parseIpv4Octets(target);
    return !octets || isPrivateOrSpecialIpv4Octets(octets, options);
  }
  if (ipVersion === 6 || target.includes(":")) {
    const h = parseIpv6Hextets(target);
    if (!h) return true;
    const isAllZeroPrefix = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
    // ::/128 (unspecified) and ::1/128 (loopback)
    if (isAllZeroPrefix && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
      return true;
    }
    // ::ffff:0:0/96 (IPv4-mapped) or ::/96 (IPv4-compatible)
    if (isAllZeroPrefix && (h[5] === 0xffff || h[5] === 0)) {
      const mappedOctets = [(h[6] >> 8) & 0xff, h[6] & 0xff, (h[7] >> 8) & 0xff, h[7] & 0xff];
      return isPrivateOrSpecialIpv4Octets(mappedOctets, options);
    }
    // 64:ff9b::/96 (NAT64 well-known prefix)
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
      const mappedOctets = [(h[6] >> 8) & 0xff, h[6] & 0xff, (h[7] >> 8) & 0xff, h[7] & 0xff];
      return isPrivateOrSpecialIpv4Octets(mappedOctets, options);
    }
    // 64:ff9b:1::/48 (NAT64 local-use)
    if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) return true;
    // fc00::/7 (Unique local)
    if ((h[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-local)
    if ((h[0] & 0xffc0) === 0xfe80) return true;
    // ff00::/8 (Multicast)
    if ((h[0] & 0xff00) === 0xff00) return true;
    // 100::/64 (Discard-only)
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
    // 2001:db8::/32 (Documentation)
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true;
    return false;
  }

  return true;
}

function isBlockedInternalHostname(hostname) {
  const lower = String(hostname || "").trim().toLowerCase().replace(/\.+$/u, "");
  return !lower
    || lower === "localhost"
    || lower.endsWith(".localhost")
    || lower.endsWith(".local")
    || lower.endsWith(".internal");
}

function createSsrfBlockedError(message) {
  const error = new Error(message);
  error.code = "SSRF_BLOCKED";
  error.noFallback = true;
  return error;
}

async function validateRedirectTarget(nextParsed, { initialOrigin, lookupFn = dns.lookup } = {}) {
  if (nextParsed.protocol !== "http:" && nextParsed.protocol !== "https:") {
    throw createSsrfBlockedError(`重定向目标协议不受支持: ${nextParsed.protocol}`);
  }
  if (nextParsed.origin === initialOrigin) {
    return;
  }

  const rawHostname = nextParsed.hostname;
  const unbracketed = rawHostname.startsWith("[") && rawHostname.endsWith("]")
    ? rawHostname.slice(1, -1)
    : rawHostname;

  if (isBlockedInternalHostname(unbracketed)) {
    throw createSsrfBlockedError(`重定向目标指向本地或内网主机: ${rawHostname}`);
  }

  if (isIP(unbracketed) || rawHostname.includes(":")) {
    if (isPrivateOrSpecialIp(rawHostname)) {
      throw createSsrfBlockedError(`重定向目标指向保留或内网地址: ${rawHostname}`);
    }
    return;
  }

  let addresses = [];
  try {
    addresses = await lookupFn(unbracketed, { all: true, verbatim: true });
  } catch {
    return;
  }
  for (const record of addresses || []) {
    if (record?.address && isPrivateOrSpecialIp(record.address, { allowBenchmarking: true })) {
      throw createSsrfBlockedError(`重定向域名解析到保留或内网地址: ${unbracketed}`);
    }
  }
}

function stripCrossOriginSensitiveHeaders(headers) {
  const next = {};
  for (const [key, value] of Object.entries(headers || {})) {
    const lower = key.toLowerCase();
    if (lower === "cookie" || lower === "authorization") continue;
    next[key] = value;
  }
  return next;
}

export function isDomesticWafHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "wzyp.cn" || host.endsWith(".wzyp.cn") || host === "pay.ldxp.cn";
}

const ldxpSessionCache = new Map();
const LDXP_SESSION_TTL_MS = 10 * 60 * 1000;

export async function prewarmLdxpSession(source, options = {}) {
  // 同一店铺 URL 在 TTL 内复用 cookie（探测与刷新、重试之间），省一次 GET。
  const cacheKey = options.cache === false ? null : String(source.url);
  const cached = cacheKey ? ldxpSessionCache.get(cacheKey) : null;
  if (cached && cached.expiresAt > Date.now()) return { cookie: cached.cookie };
  try {
    const response = await fetch(source.url, {
      method: "GET",
      headers: {
        "user-agent": DEFAULT_BROWSER_UA,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(options.timeoutMs || 10000),
    });
    const rawCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie")].filter(Boolean);
    await response.body?.cancel?.().catch(() => {});
    const cookieHeader = rawCookies
      .map((c) => String(c).split(";")[0].trim())
      .filter(Boolean)
      .join("; ");
    if (cacheKey && cookieHeader) {
      ldxpSessionCache.set(cacheKey, { cookie: cookieHeader, expiresAt: Date.now() + LDXP_SESSION_TTL_MS });
    }
    return { cookie: cookieHeader };
  } catch {
    return { cookie: "" };
  }
}

const PERMANENT_SOURCE_FAILURE_PATTERNS = [
  /商家已被关闭/,
  /关闭交易/,
  /店铺.*不存在/,
  /商家不存在/,
  /店铺已关闭/,
];
const TRANSIENT_SOURCE_FAILURE_PATTERNS = [
  /同域名/,
  /冷却/,
  /WAF/i,
  /本轮跳过/,
  /HTTP 403\b/,
];
const DOMAIN_SKIP_ERROR_PATTERNS = [
  /HTTP 403\b/,
  /WAF/i,
  /blocked/i,
  /http_bot/i,
  /http_custom/i,
  /非 JSON/,
  /Playwright ldxp 采集失败/,
];

export function isNetworkTimeoutError(error) {
  if (!error) return false;
  if (Number.isInteger(error?.status)) return false;
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return true;
  const text = String(error?.message || error);
  return /timed? ?out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed/i.test(text);
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

export async function acquireRefreshLock(lockPath = refreshLockPath, {
  staleMs = REFRESH_LOCK_STALE_MS,
  now = new Date(),
  isPidAlive = isProcessAlive,
} = {}) {
  const filePath = toFilePath(lockPath);
  await mkdir(dirname(filePath), { recursive: true });

  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const payload = JSON.stringify({
    pid: process.pid,
    startedAt: now.toISOString(),
    token,
  }) + "\n";

  const tryCreate = async () => {
    const handle = await open(filePath, "wx");
    try {
      await handle.writeFile(payload, "utf8");
    } finally {
      await handle.close();
    }
    return { lockPath: filePath, token };
  };

  try {
    return await tryCreate();
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }

  let existing = null;
  let stale = false;
  try {
    existing = JSON.parse(await readFile(filePath, "utf8"));
    const startedMs = new Date(existing?.startedAt || 0).getTime();
    const expired = !Number.isFinite(startedMs) || (now.getTime() - startedMs >= staleMs);
    const dead = !isPidAlive(Number(existing?.pid));
    stale = expired || dead;
  } catch (readError) {
    if (readError?.code === "ENOENT") {
      stale = true;
    } else {
      const fileStat = await stat(filePath).catch(() => null);
      stale = !fileStat || (now.getTime() - fileStat.mtimeMs >= 5000);
    }
  }

  if (!stale) {
    const lockError = new Error(`已有刷新任务正在运行 (PID ${existing?.pid ?? "unknown"})`);
    lockError.code = "REFRESH_LOCKED";
    lockError.statusCode = 409;
    throw lockError;
  }

  await unlink(filePath).catch(() => {});
  try {
    return await tryCreate();
  } catch (retryError) {
    if (retryError?.code === "EEXIST") {
      const lockError = new Error("已有刷新任务正在运行");
      lockError.code = "REFRESH_LOCKED";
      lockError.statusCode = 409;
      throw lockError;
    }
    throw retryError;
  }
}

export async function releaseRefreshLock(lock) {
  if (!lock?.lockPath) return;
  try {
    const raw = await readFile(lock.lockPath, "utf8");
    const parsed = JSON.parse(raw);
    if (lock.token && parsed?.token && parsed.token !== lock.token) {
      return;
    }
  } catch (error) {
    if (error?.code === "ENOENT") return;
  }
  await unlink(lock.lockPath).catch(() => {});
}

async function readJson(path) {
  return JSON.parse(await readFile(new URL(path, root), "utf8"));
}

async function readJsonOrNull(path) {
  try {
    return await readJson(path);
  } catch {
    return null;
  }
}

function compactTimestamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, "-");
}

async function backupCurrentData(date = new Date()) {
  await mkdir(backupDir, { recursive: true });
  const stamp = compactTimestamp(date);
  const backups = {};
  for (const name of ["products", "meta"]) {
    try {
      const source = new URL(`data/${name}.json`, root);
      const raw = await readFile(source);
      const compressed = await gzipAsync(raw, { level: 6 });
      const filename = `${stamp}-${name}.json.gz`;
      const target = new URL(filename, backupDir);
      await writeFile(target, compressed);
      backups[name] = `data/backups/${filename}`;
    } catch {
      // 首次刷新时可能还没有历史文件。
    }
  }
  await pruneExpiredBackups({ now: date });
  return backups;
}

export function parseBackupFilenameDate(filename) {
  const match = String(filename || "").match(/^(\d{4}-\d{2}-\d{2}T)(\d{2})-(\d{2})-(\d{2})-(\d{3}Z)-/);
  if (!match) return null;
  const date = new Date(`${match[1]}${match[2]}:${match[3]}:${match[4]}.${match[5]}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseBackupKind(filename) {
  const stripped = String(filename || "")
    .replace(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-/, "")
    .replace(/\.gz$/, "");
  return stripped || null;
}

export async function pruneExpiredBackups({
  dir = backupDir,
  now = new Date(),
  retentionMs = BACKUP_RETENTION_MS,
  denseWindowMs = BACKUP_DENSE_WINDOW_MS,
} = {}) {
  const nowMs = now.getTime();
  const cutoff = nowMs - retentionMs;
  const denseCutoff = nowMs - denseWindowMs;
  let names = [];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }

  const removed = [];
  const tieredGroups = new Map();

  for (const name of names) {
    if (!name.endsWith(".json") && !name.endsWith(".json.gz")) continue;
    const createdAt = parseBackupFilenameDate(name);
    if (!createdAt) continue;

    const createdMs = createdAt.getTime();
    if (createdMs < cutoff) {
      try {
        await unlink(new URL(name, dir));
        removed.push(name);
      } catch {
        // 单个过期备份删除失败时继续清理其余文件。
      }
      continue;
    }

    if (createdMs >= denseCutoff) continue;

    const utcDay = createdAt.toISOString().slice(0, 10);
    const kind = parseBackupKind(name);
    if (!kind) continue;
    const groupKey = `${utcDay}:${kind}`;
    let group = tieredGroups.get(groupKey);
    if (!group) {
      group = [];
      tieredGroups.set(groupKey, group);
    }
    group.push({ name, createdMs });
  }

  for (const group of tieredGroups.values()) {
    if (group.length <= 1) continue;
    group.sort((a, b) => a.createdMs - b.createdMs || a.name.localeCompare(b.name));
    for (let i = 1; i < group.length; i += 1) {
      const { name } = group[i];
      try {
        await unlink(new URL(name, dir));
        removed.push(name);
      } catch {
        // 单个旧备份删除失败时继续清理其余文件。
      }
    }
  }

  return removed;
}

async function readCooldown() {
  try {
    const cooldown = JSON.parse(await readFile(cooldownPath, "utf8"));
    if (cooldown?.until && new Date(cooldown.until).getTime() > Date.now()) return cooldown;
    await unlink(cooldownPath).catch(() => {});
  } catch {
    return null;
  }
  return null;
}

async function readLdxpSchedulerState() {
  try {
    const state = JSON.parse(await readFile(ldxpSchedulerPath, "utf8"));
    return {
      version: 1,
      coreRound: Number.isInteger(state?.coreRound) ? state.coreRound : 0,
      hostCursor: Number.isInteger(state?.hostCursor) ? state.hostCursor : 0,
      nonCoreCursor: Number.isInteger(state?.nonCoreCursor) ? state.nonCoreCursor : 0,
      cursorByHost: state?.cursorByHost && typeof state.cursorByHost === "object" ? state.cursorByHost : {},
      cooldowns: state?.cooldowns && typeof state.cooldowns === "object" ? state.cooldowns : {},
      lastFailures: state?.lastFailures && typeof state.lastFailures === "object" ? state.lastFailures : {},
      lastSuccess: state?.lastSuccess && typeof state.lastSuccess === "object" ? state.lastSuccess : {},
      lastDisabledProbes: state?.lastDisabledProbes && typeof state.lastDisabledProbes === "object" ? state.lastDisabledProbes : {},
    };
  } catch {
    return {
      version: 1,
      coreRound: 0,
      hostCursor: 0,
      nonCoreCursor: 0,
      cursorByHost: {},
      cooldowns: {},
      lastFailures: {},
      lastSuccess: {},
      lastDisabledProbes: {},
    };
  }
}

async function writeLdxpSchedulerState(state) {
  await mkdir(dataDir, { recursive: true });
  await writeJsonAtomic(ldxpSchedulerPath, {
    version: 1,
    coreRound: state.coreRound ?? 0,
    hostCursor: state.hostCursor ?? 0,
    nonCoreCursor: state.nonCoreCursor ?? 0,
    cursorByHost: state.cursorByHost || {},
    cooldowns: state.cooldowns || {},
    lastFailures: state.lastFailures || {},
    lastSuccess: state.lastSuccess || {},
    lastDisabledProbes: state.lastDisabledProbes || {},
  });
}

async function writeCooldown(reason, date = new Date()) {
  const cooldown = {
    reason: scrubErrorMessage(reason),
    startedAt: date.toISOString(),
    until: new Date(date.getTime() + COOLDOWN_MS).toISOString(),
  };
  await writeJsonAtomic(cooldownPath, cooldown);
  return cooldown;
}

export function resolveLdxpFetchMode(env = process.env) {
  const mode = String(env.LDXP_FETCH_MODE || "").trim().toLowerCase();
  if (!mode && env.LDXP_PLAYWRIGHT_DISABLED === "1") return "fetch";
  if (!mode) return "playwright";
  if (mode === "playwright" || mode === "fetch") return mode;
  throw new Error("LDXP_FETCH_MODE 仅支持 playwright 或 fetch");
}

function numberFromEnv(value, fallback, { min = 0, integer = false } = {}) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return integer ? Math.round(parsed) : parsed;
}

export function resolveLdxpSchedulerConfig(env = process.env) {
  const maxSourcesPerRun = numberFromEnv(env.LDXP_MAX_SOURCES_PER_RUN, LDXP_MAX_SOURCES_PER_RUN, {
    min: 1,
    integer: true,
  });
  const domainCooldownHours = numberFromEnv(env.LDXP_DOMAIN_COOLDOWN_HOURS, 6, { min: 0 });
  const delayMinMs = numberFromEnv(env.LDXP_DELAY_MIN_MS, LDXP_DELAY_MIN_MS, { min: 0, integer: true });
  const delayMaxMs = numberFromEnv(env.LDXP_DELAY_MAX_MS, LDXP_DELAY_MAX_MS, { min: delayMinMs, integer: true });
  return {
    domainCooldownMs: domainCooldownHours * 60 * 60 * 1000,
    maxSourcesPerRun,
    delayMinMs,
    delayMaxMs,
  };
}

export function resolveDisabledSourceProbeIntervalMs(env = process.env) {
  const hours = numberFromEnv(env.DISABLED_SOURCE_PROBE_HOURS, 24, { min: 0 });
  return hours * 60 * 60 * 1000;
}

function sourceHost(source) {
  return new URL(source.url).host;
}

function safeSourceHost(source) {
  try {
    return sourceHost(source);
  } catch {
    return `invalid:${source?.id || "unknown"}`;
  }
}

function activeCooldownForHost(state, host, now) {
  const cooldown = state?.cooldowns?.[host];
  if (!cooldown?.until) return null;
  return new Date(cooldown.until).getTime() > now.getTime() ? cooldown : null;
}

function rotateSources(sources, cursor) {
  if (sources.length === 0) return [];
  const start = ((Number(cursor) || 0) % sources.length + sources.length) % sources.length;
  return [...sources.slice(start), ...sources.slice(0, start)];
}

function lastSuccessTimestamp(lastSuccessMap, sourceId) {
  const raw = lastSuccessMap?.[sourceId];
  if (!raw) return 0;
  const ts = new Date(raw).getTime();
  return Number.isFinite(ts) ? ts : 0;
}

export function buildLdxpRefreshPlan({
  sources,
  state = {},
  now = new Date(),
  maxSourcesPerRun = LDXP_MAX_SOURCES_PER_RUN,
} = {}) {
  const ldxpSources = sources.filter((source) => source.adapter === "ldxp");
  const coreSources = ldxpSources.filter((source) => source.core === true);
  const nonCoreSources = ldxpSources.filter((source) => source.core !== true);

  const skipped = [];
  const selected = [];
  const selectedIds = new Set();

  let nextCoreRound = 0;
  if (coreSources.length > 1) {
    const coreRound = Number(state.coreRound) || 0;
    const firstBatchSize = Math.ceil(coreSources.length / 2);
    const targetCoreSources = coreRound % 2 === 0
      ? coreSources.slice(0, firstBatchSize)
      : coreSources.slice(firstBatchSize);
    const restingCoreSources = coreRound % 2 === 0
      ? coreSources.slice(firstBatchSize)
      : coreSources.slice(0, firstBatchSize);

    for (const source of restingCoreSources) {
      skipped.push({ source, reason: "核心店铺隔轮轮休，保留旧数据" });
    }

    for (const source of targetCoreSources) {
      const host = sourceHost(source);
      const cooldown = activeCooldownForHost(state, host, now);
      if (cooldown) {
        skipped.push({ source, reason: `ldxp 域名 ${host} 冷却中，保留旧数据`, cooldown });
      } else if (selected.length < maxSourcesPerRun) {
        selected.push(source);
        selectedIds.add(source.id);
      } else {
        skipped.push({ source, reason: "ldxp 本轮未排到，保留旧数据" });
      }
    }
    nextCoreRound = (coreRound + 1) % 2;
  } else if (coreSources.length === 1) {
    const source = coreSources[0];
    const host = sourceHost(source);
    const cooldown = activeCooldownForHost(state, host, now);
    if (cooldown) {
      skipped.push({ source, reason: `ldxp 域名 ${host} 冷却中，保留旧数据`, cooldown });
    } else if (selected.length < maxSourcesPerRun) {
      selected.push(source);
      selectedIds.add(source.id);
    } else {
      skipped.push({ source, reason: "ldxp 本轮未排到，保留旧数据" });
    }
    nextCoreRound = 0;
  }

  const eligibleNonCore = [];
  for (const source of nonCoreSources) {
    const host = sourceHost(source);
    const cooldown = activeCooldownForHost(state, host, now);
    if (cooldown) {
      skipped.push({ source, reason: `ldxp 域名 ${host} 冷却中，保留旧数据`, cooldown });
    } else {
      eligibleNonCore.push(source);
    }
  }

  const knownHosts = new Set(ldxpSources.map((source) => sourceHost(source)));
  const cursorByHost = {};
  for (const [host, cursor] of Object.entries(state.cursorByHost || {})) {
    if (knownHosts.has(host)) {
      cursorByHost[host] = cursor;
    }
  }

  // 按最久未成功 (lastSuccess 最早) 优先轮转，避免小域名店铺刷新频率远高于大域名店铺；
  // lastSuccess 相同（如冷启动）时按全局平滑轮转游标保底，确保各店铺机会均等。
  const eligibleHosts = [...new Set(eligibleNonCore.map((source) => sourceHost(source)))];
  let startCursor = Number.isInteger(state.nonCoreCursor) ? state.nonCoreCursor : 0;
  if (
    !Number.isInteger(state.nonCoreCursor)
    && eligibleHosts.length === 1
    && Number.isInteger(cursorByHost[eligibleHosts[0]])
  ) {
    startCursor = cursorByHost[eligibleHosts[0]];
  }

  const rotatedNonCore = rotateSources(eligibleNonCore, startCursor);
  const lastSuccessMap = state.lastSuccess || {};
  const prioritizedNonCore = rotatedNonCore
    .map((source, index) => ({
      source,
      index,
      lastSuccessTs: lastSuccessTimestamp(lastSuccessMap, source.id),
    }))
    .sort((a, b) => a.lastSuccessTs - b.lastSuccessTs || a.index - b.index)
    .map((entry) => entry.source);

  const remainingSlots = Math.max(0, maxSourcesPerRun - selected.length);
  const pickedNonCore = prioritizedNonCore.slice(0, remainingSlots);
  const pickedByHostCount = new Map();
  for (const source of pickedNonCore) {
    selected.push(source);
    selectedIds.add(source.id);
    const host = sourceHost(source);
    pickedByHostCount.set(host, (pickedByHostCount.get(host) || 0) + 1);
  }

  const eligibleByHostCount = new Map();
  for (const source of eligibleNonCore) {
    const host = sourceHost(source);
    eligibleByHostCount.set(host, (eligibleByHostCount.get(host) || 0) + 1);
  }
  for (const [host, usedCount] of pickedByHostCount.entries()) {
    const hostTotal = eligibleByHostCount.get(host) || 1;
    cursorByHost[host] = ((Number(cursorByHost[host]) || 0) + usedCount) % hostTotal;
  }

  for (const source of eligibleNonCore) {
    if (!selectedIds.has(source.id)) {
      skipped.push({ source, reason: "ldxp 本轮未排到，保留旧数据" });
    }
  }

  const nextNonCoreCursor = eligibleNonCore.length > 0
    ? (startCursor + pickedNonCore.length) % eligibleNonCore.length
    : 0;

  const activeCooldowns = {};
  for (const [host, cooldown] of Object.entries(state.cooldowns || {})) {
    if (cooldown?.until && new Date(cooldown.until).getTime() > now.getTime()) {
      activeCooldowns[host] = cooldown;
    }
  }

  return {
    sources: selected,
    skipped,
    nextState: {
      ...state,
      version: 1,
      coreRound: nextCoreRound,
      hostCursor: Number.isInteger(state.hostCursor) ? state.hostCursor : 0,
      nonCoreCursor: nextNonCoreCursor,
      cursorByHost,
      cooldowns: activeCooldowns,
      lastFailures: state.lastFailures || {},
      lastSuccess: state.lastSuccess || {},
      lastDisabledProbes: state.lastDisabledProbes || {},
    },
  };
}

export function isPermanentSourceFailure(message) {
  return PERMANENT_SOURCE_FAILURE_PATTERNS.some((pattern) => pattern.test(String(message || "")));
}

export function isTransientSourceFailure(message) {
  return TRANSIENT_SOURCE_FAILURE_PATTERNS.some((pattern) => pattern.test(String(message || "")));
}

export function shouldDisableFailedSource({
  message,
  failedAt,
  firstFailedAt = null,
  lastSuccessAt = null,
  now = new Date(),
  staleMs = DEAD_SOURCE_STALE_MS,
} = {}) {
  if (isPermanentSourceFailure(message)) return true;
  if (isTransientSourceFailure(message)) return false;

  const msg = String(message || "");
  const isDisableEligibleError = /HTTP 5\d\d/.test(msg)
    || /timed? ?out|timeout|ENOTFOUND|ECONNREFUSED|ECONNRESET/i.test(msg);
  if (!isDisableEligibleError) return false;

  const nowMs = now.getTime();
  const lastSuccessTime = lastSuccessAt ? new Date(lastSuccessAt).getTime() : Number.NaN;

  if (firstFailedAt) {
    const firstFailedTime = new Date(firstFailedAt).getTime();
    if (!Number.isFinite(firstFailedTime) || firstFailedTime <= 0) return false;
    if (Number.isFinite(lastSuccessTime) && lastSuccessTime >= firstFailedTime) return false;
    return nowMs - firstFailedTime >= staleMs;
  }

  const failedTime = new Date(failedAt || 0).getTime();
  if (!Number.isFinite(failedTime) || failedTime <= 0) return false;
  if (Number.isFinite(lastSuccessTime) && lastSuccessTime >= failedTime) return false;

  // Legacy state without firstFailedAt: fall back to lastSuccessAt if currently failing after it.
  if (Number.isFinite(lastSuccessTime) && lastSuccessTime > 0 && nowMs - lastSuccessTime >= staleMs) {
    return true;
  }

  return nowMs - failedTime >= staleMs;
}

export function disableDeadSources(sources = [], {
  lastFailures = {},
  lastSuccess = {},
  now = new Date(),
} = {}) {
  let changed = false;
  const next = sources.map((source) => {
    if (source.enabled === false) return source;
    const failure = lastFailures[source.id];
    if (!failure) return source;
    if (!shouldDisableFailedSource({
      message: failure.message,
      failedAt: failure.at,
      firstFailedAt: failure.firstFailedAt,
      lastSuccessAt: lastSuccess[source.id],
      now,
    })) return source;
    changed = true;
    return {
      ...source,
      enabled: false,
      disabledAt: now.toISOString(),
      disabledReason: scrubErrorMessage(failure.message),
    };
  });
  return { sources: next, changed };
}

export async function probeSource(source, { fallbackProxy = null } = {}) {
  if (source.adapter === "ldxp") {
    const session = await prewarmLdxpSession(source);
    const base = new URL(source.url);
    const info = await postJson(
      new URL("/shopApi/Shop/info", base),
      { token: source.token },
      {
        fallbackProxy,
        headers: {
          ...(session.cookie ? { cookie: session.cookie } : {}),
          referer: source.url,
          origin: base.origin,
        },
      },
    );
    if (info.code !== 1) {
      throw new Error(info.msg || "店铺信息异常");
    }
    return true;
  }
  if (source.adapter === "acg") {
    const res = await getJson(
      new URL("/user/api/index/commodity", source.url),
      { fallbackProxy },
    );
    if (res.code !== 200) {
      throw new Error(res.msg || "商品接口异常");
    }
    return true;
  }
  if (source.adapter === "dujiao") {
    const res = await getJson(
      new URL("/api/v1/public/products", source.apiBase || source.url),
      { fallbackProxy },
    );
    if (res.status_code !== 0 && res.ok !== true) {
      throw new Error(res.msg || "商品接口异常");
    }
    return true;
  }
  if (source.adapter === "16688") {
    const base = new URL(source.url);
    const shopNo = source.token || (source.url.match(/\/shop\/([^\/\?#]+)/) || [])[1];
    const res = await postJson(
      new URL("/shopApi/shop/detail", base),
      { shop_no: shopNo },
      { fallbackProxy },
    );
    if (res.code !== 1) {
      throw new Error(res.msg || "店铺接口异常");
    }
    return true;
  }
  throw new Error(`未知或不支持探测的适配器: ${source.adapter}`);
}

export async function probeAndRecoverDisabledSources(sources, {
  schedulerState = {},
  fallbackProxy = null,
  now = new Date(),
  probeIntervalMs = 24 * 60 * 60 * 1000,
  probeFn = probeSource,
} = {}) {
  const disabledSources = sources.filter((s) => s.enabled === false);
  if (disabledSources.length === 0) {
    return { sources, recovered: [], changed: false };
  }

  const lastDisabledProbes = { ...(schedulerState.lastDisabledProbes || {}) };
  const lastFailures = { ...(schedulerState.lastFailures || {}) };
  const lastSuccess = { ...(schedulerState.lastSuccess || {}) };
  const recoveredMap = new Map();
  let changed = false;

  for (const source of disabledSources) {
    if (source.adapter === "ldxp") {
      try {
        const host = sourceHost(source);
        if (activeCooldownForHost(schedulerState, host, now)) {
          continue;
        }
      } catch {
        // invalid URL will be handled by probeFn
      }
    }

    const lastProbe = lastDisabledProbes[source.id];
    if (lastProbe?.at) {
      const elapsedMs = now.getTime() - new Date(lastProbe.at).getTime();
      if (elapsedMs < probeIntervalMs) {
        continue;
      }
    }

    try {
      await probeFn(source, { fallbackProxy });
      recoveredMap.set(source.id, {
        ...source,
        enabled: true,
      });
      delete recoveredMap.get(source.id).disabledAt;
      delete recoveredMap.get(source.id).disabledReason;

      delete lastFailures[source.id];
      if (source.adapter === "ldxp") {
        delete lastSuccess[source.id];
      } else {
        lastSuccess[source.id] = now.toISOString();
      }
      lastDisabledProbes[source.id] = {
        at: now.toISOString(),
        ok: true,
      };
      changed = true;
    } catch (error) {
      lastDisabledProbes[source.id] = {
        at: now.toISOString(),
        ok: false,
        error: scrubErrorMessage(error),
      };
    }
  }

  schedulerState.lastDisabledProbes = lastDisabledProbes;
  schedulerState.lastFailures = lastFailures;
  schedulerState.lastSuccess = lastSuccess;

  const nextSources = sources.map((source) => recoveredMap.get(source.id) || source);
  return {
    sources: nextSources,
    recovered: Array.from(recoveredMap.values()),
    changed,
  };
}

export function pruneUnknownSourceFailures(lastFailures = {}, sources = []) {
  const knownIds = new Set(sources.map((source) => source.id));
  const next = {};
  for (const [sourceId, failure] of Object.entries(lastFailures)) {
    if (knownIds.has(sourceId)) next[sourceId] = failure;
  }
  return next;
}

export function pruneLdxpSchedulerState(state = {}, sources = [], now = new Date()) {
  const knownIds = new Set(sources.map((source) => source.id));
  const knownLdxpHosts = new Set(
    sources
      .filter((source) => source.adapter === "ldxp")
      .map((source) => safeSourceHost(source)),
  );
  const nowMs = now.getTime();

  const pruneBySourceId = (mapObj = {}) => {
    const out = {};
    for (const [sourceId, value] of Object.entries(mapObj || {})) {
      if (knownIds.has(sourceId)) out[sourceId] = value;
    }
    return out;
  };

  const cooldowns = {};
  for (const [host, cooldown] of Object.entries(state.cooldowns || {})) {
    const untilMs = new Date(cooldown?.until || 0).getTime();
    if (Number.isFinite(untilMs) && untilMs > nowMs && knownLdxpHosts.has(host)) {
      cooldowns[host] = cooldown;
    }
  }

  const cursorByHost = {};
  for (const [host, cursor] of Object.entries(state.cursorByHost || {})) {
    if (knownLdxpHosts.has(host)) {
      cursorByHost[host] = cursor;
    }
  }

  return {
    ...state,
    version: 1,
    cursorByHost,
    cooldowns,
    lastFailures: pruneBySourceId(state.lastFailures),
    lastSuccess: pruneBySourceId(state.lastSuccess),
    lastDisabledProbes: pruneBySourceId(state.lastDisabledProbes),
  };
}

export function buildSourceHealth({
  sources = [],
  items = [],
  skipped = [],
  errors = [],
  lastSuccess = {},
  lastFailures = {},
  now = new Date(),
} = {}) {
  const skippedById = new Map(skipped.map((entry) => [entry.sourceId || entry.source?.id, entry]));
  const errorsById = new Map(errors.map((entry) => [entry.sourceId, entry]));
  const latestFetchedAt = new Map();
  const itemCountBySource = new Map();
  for (const item of items) {
    if (!item?.sourceId) continue;
    itemCountBySource.set(item.sourceId, (itemCountBySource.get(item.sourceId) || 0) + 1);
    if (item.fetchedAt && (!latestFetchedAt.has(item.sourceId) || item.fetchedAt > latestFetchedAt.get(item.sourceId))) {
      latestFetchedAt.set(item.sourceId, item.fetchedAt);
    }
  }

  return sources.map((source) => {
    const skip = skippedById.get(source.id);
    const error = errorsById.get(source.id);
    let status = "ok";
    let reason = null;
    if (error) {
      status = "failed";
      reason = error.message || null;
    } else if (skip) {
      status = String(skip.reason || "").includes("冷却") ? "cooldown" : "skipped";
      reason = skip.reason || null;
    }
    const lastSuccessAt = lastSuccess[source.id] || latestFetchedAt.get(source.id) || null;
    const ageMs = lastSuccessAt ? now.getTime() - new Date(lastSuccessAt).getTime() : null;
    const ageHours = Number.isFinite(ageMs) ? Math.round((ageMs / 36e5) * 10) / 10 : null;
    return {
      sourceId: source.id,
      sourceName: source.name,
      adapter: source.adapter,
      core: source.core === true,
      status,
      reason,
      lastSuccessAt,
      lastFailureAt: lastFailures[source.id]?.at || error?.at || null,
      lastError: lastFailures[source.id]?.message || error?.message || null,
      itemCount: itemCountBySource.get(source.id) || 0,
      ageHours,
    };
  });
}

export function reclassifyProductItem(item, rules, sources = null) {
  if (!item || !rules) return item;

  let url = item.url;
  let sourceUrl = item.sourceUrl;

  if (sources && item.sourceId) {
    const source = sources instanceof Map
      ? sources.get(item.sourceId)
      : (Array.isArray(sources) ? sources.find((s) => s.id === item.sourceId) : null);
    if (source) {
      if (!sourceUrl || /^https?:\/\/[^\/]+\/?$/i.test(sourceUrl)) {
        sourceUrl = source.url;
      }
      if (!url || /^https?:\/\/[^\/]+\/?$/i.test(url)) {
        url = source.url;
      }
    }
  }

  if (sourceUrl != null && sourceUrl !== "") {
    sourceUrl = sanitizeHttpUrl(sourceUrl);
  }
  if (url != null && url !== "") {
    const safeUrl = sanitizeHttpUrl(url, sourceUrl);
    if (!safeUrl) return null;
    url = safeUrl;
  }

  const classification = classifyProduct(item.title, item.descriptionText, rules, {
    url,
    id: item.id,
  });
  if (!classification || classification.category === "other") return null;
  if (
    typeof item.price === "number"
    && !classification.bypassPriceFloor
    && isBlockedPrice(item.price, classification.category, classification.subtype, rules)
  ) {
    return null;
  }

  return {
    ...item,
    brand: classification.brand || (classification.category === "grok" ? "grok" : (classification.category === "gemini" ? "gemini" : "codex")),
    category: classification.category,
    subtype: classification.subtype,
    confidence: classification.confidence,
    tags: classification.tags,
    matchReasons: classification.matchReasons,
    durationDays: classification.durationDays ?? null,
    durationLabel: classification.durationLabel || null,
    url,
    sourceUrl,
  };
}

export function reclassifyProductItems(items = [], rules = null, sources = null) {
  if (!rules) return items;
  const sourceLookup = Array.isArray(sources)
    ? new Map(sources.map((source) => [source.id, source]))
    : sources;
  return items
    .map((item) => reclassifyProductItem(item, rules, sourceLookup))
    .filter(Boolean);
}

export function mergeProductsWithStaleSourceItems({
  previousItems = [],
  currentItems = [],
  failedSourceIds = new Set(),
  rules = null,
  sources = null,
  now = null,
  maxStaleAgeMs = STALE_ITEM_MAX_AGE_MS,
  lastSuccess = null,
} = {}) {
  const currentSourceIds = new Set(currentItems.map((item) => item.sourceId).filter(Boolean));
  const sourceLookup = Array.isArray(sources)
    ? new Map(sources.map((source) => [source.id, source]))
    : sources;
  const nowMs = now instanceof Date
    ? now.getTime()
    : (now != null ? new Date(now).getTime() : Number.NaN);

  const staleItems = previousItems
    .filter((item) => {
      if (!item?.sourceId || !failedSourceIds.has(item.sourceId) || currentSourceIds.has(item.sourceId)) {
        return false;
      }
      if (Number.isFinite(nowMs) && Number.isFinite(maxStaleAgeMs) && maxStaleAgeMs >= 0) {
        const freshnessIso = lastSuccess?.[item.sourceId] || item.fetchedAt || null;
        if (freshnessIso) {
          const freshnessMs = new Date(freshnessIso).getTime();
          if (Number.isFinite(freshnessMs) && nowMs - freshnessMs > maxStaleAgeMs) {
            return false;
          }
        }
      }
      return true;
    })
    .map((item) => (rules ? reclassifyProductItem(item, rules, sourceLookup) : item))
    .filter(Boolean);
  return [...currentItems, ...staleItems];
}

function groupSourcesByHost(sources) {
  const groups = new Map();
  for (const source of sources) {
    const host = safeSourceHost(source);
    if (!groups.has(host)) groups.set(host, []);
    groups.get(host).push(source);
  }
  return [...groups.values()];
}

export function resolveRefreshConcurrency(env = process.env) {
  const value = Number(env.REFRESH_CONCURRENCY);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_REFRESH_CONCURRENCY;
}

export async function runHostGroups(groups, worker, concurrency = DEFAULT_REFRESH_CONCURRENCY) {
  const queue = [...groups];
  const runners = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length > 0) {
      await worker(queue.shift());
    }
  });
  await Promise.all(runners);
}

function randomLdxpDelayMs(env = process.env) {
  const config = resolveLdxpSchedulerConfig(env);
  return Math.round(config.delayMinMs + Math.random() * (config.delayMaxMs - config.delayMinMs));
}

export async function requestJson(url, {
  method = "GET",
  body = null,
  headers: extraHeaders = {},
  fallbackProxy = null,
  maxRedirects = 5,
  timeoutMs = REQUEST_TIMEOUT_MS,
  lookupFn = dns.lookup,
} = {}) {
  let requestHeaders = {
    "user-agent": DEFAULT_BROWSER_UA,
    ...(body !== null ? { "content-type": "application/json" } : {}),
    ...extraHeaders,
  };

  let currentUrl = String(url);
  const initialParsed = new URL(currentUrl);
  if (initialParsed.protocol !== "http:" && initialParsed.protocol !== "https:") {
    throw createSsrfBlockedError(`请求协议不受支持: ${initialParsed.protocol}`);
  }
  const initialOrigin = initialParsed.origin;
  let redirectsRemaining = maxRedirects;

  try {
    while (true) {
      const currentParsed = new URL(currentUrl);
      if (await systemLookupLooksPoisoned(currentParsed.hostname)) {
        throw new Error(`DNS 解析结果不可用: ${currentParsed.hostname}`);
      }
      const response = await fetch(currentUrl, {
        method,
        headers: requestHeaders,
        ...(body !== null ? { body: JSON.stringify(body) } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });

      if ([301, 302, 307, 308].includes(response.status) && response.headers.get("location")) {
        const location = response.headers.get("location");
        await response.body?.cancel?.().catch(() => {});
        if (redirectsRemaining <= 0) {
          throw new Error(`重定向次数过多: ${currentUrl}`);
        }
        const nextParsed = new URL(location, currentUrl);
        await validateRedirectTarget(nextParsed, { initialOrigin, lookupFn });
        if (nextParsed.origin !== currentParsed.origin) {
          requestHeaders = stripCrossOriginSensitiveHeaders(requestHeaders);
        }
        redirectsRemaining -= 1;
        currentUrl = nextParsed.href;
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        throw createHttpError(response.status, currentUrl);
      }
      const raw = await response.text();
      try {
        return JSON.parse(raw);
      } catch {
        throw new Error(`fetch 返回非 JSON: ${String(currentUrl)} ${raw.replace(/\s+/g, " ").slice(0, 120)}`);
      }
    }
  } catch (error) {
    if (
      !error?.noFallback
      && fallbackProxy?.enabled
      && !isDomesticWafHost(new URL(currentUrl).hostname)
      && shouldUseFallbackForError(error)
    ) {
      return fallbackProxy.fetchJson(currentUrl, {
        method,
        headers: requestHeaders,
        body: body !== null ? JSON.stringify(body) : null,
        maxRedirects: redirectsRemaining,
      });
    }
    throw error;
  }
}

async function postJson(url, body, options = {}) {
  return requestJson(url, { method: "POST", body, ...options });
}

async function getJson(url, options = {}) {
  return requestJson(url, options);
}

async function fetchLdxp(source, rules, options = {}) {
  const blockedHosts = options.blockedHosts || new Set();
  const host = new URL(source.url).host;
  if (blockedHosts.has(host)) {
    throw new Error(`同域名 ${host} 已触发 WAF/采集失败，本轮跳过`);
  }

  if ((options.ldxpFetchMode || resolveLdxpFetchMode()) === "playwright") {
    try {
      const { shop, goods } = await fetchLdxpViaPlaywright(source);
      return goods
        .map((raw) => normalizeLdxpProduct(raw, { ...source, name: shop.nickname || source.name }, rules))
        .filter(Boolean);
    } catch (error) {
      if (DOMAIN_SKIP_ERROR_PATTERNS.some((pattern) => pattern.test(error.message))) {
        blockedHosts.add(host);
      }
      throw error;
    }
  }

  try {
    const base = new URL(source.url);
    const session = await prewarmLdxpSession(source, options);
    const ldxpRequestHeaders = {
      ...(session.cookie ? { cookie: session.cookie } : {}),
      referer: source.url,
      origin: base.origin,
    };
    const requestOptions = {
      ...options,
      headers: {
        ...(options.headers || {}),
        ...ldxpRequestHeaders,
      },
    };

    const info = await postJson(new URL("/shopApi/Shop/info", base), {
      token: source.token,
    }, requestOptions);
    if (info.code !== 1) throw new Error(info.msg || "店铺信息读取失败");

    const shop = info.data;
    const goodsTypes = Array.isArray(shop.goods_type_sort) ? shop.goods_type_sort : ["card"];
    const items = [];

    for (const goodsType of goodsTypes) {
      let current = 1;
      while (current <= 20) {
        if (current > 1) {
          await sleep(1500);
        }
        const data = await postJson(new URL("/shopApi/Shop/goodsList", base), {
          token: source.token,
          keywords: "",
          category_id: 0,
          goods_type: goodsType,
          current,
          pageSize: 50,
        }, requestOptions);
        if (data.code !== 1) throw new Error(data.msg || "商品列表读取失败");
        const list = data.data?.list || [];
        for (const raw of list) {
          const normalized = normalizeLdxpProduct(raw, { ...source, name: shop.nickname || source.name }, rules);
          if (normalized) items.push(normalized);
        }
        if (list.length < 50) break;
        current += 1;
      }
    }

    return items;
  } catch (error) {
    if (DOMAIN_SKIP_ERROR_PATTERNS.some((pattern) => pattern.test(error.message))) {
      blockedHosts.add(host);
    }
    throw error;
  }
}

async function fetchAcg(source, rules, options = {}) {
  const base = new URL(source.url);
  const data = await getJson(new URL("/user/api/index/commodity", base), options);
  if (data.code !== 200) throw new Error(data.msg || "商品列表读取失败");
  return (data.data || [])
    .map((raw) => normalizeAcgProduct(raw, source, rules))
    .filter(Boolean);
}

async function fetchDujiao(source, rules, options = {}) {
  const apiBase = new URL(source.apiBase || source.url);
  const data = await getJson(new URL("/api/v1/public/products", apiBase), options);
  if (data.status_code !== 0 && data.ok !== true) throw new Error(data.msg || "商品列表读取失败");
  const list = Array.isArray(data.data)
    ? data.data
    : Array.isArray(data.items)
      ? data.items
      : Array.isArray(data.products)
        ? data.products
        : Array.isArray(data.data?.list)
          ? data.data.list
          : Array.isArray(data.data?.items)
            ? data.data.items
            : [];
  return list.flatMap((raw) => normalizeDujiaoProducts(raw, source, rules));
}

async function fetch16688(source, rules, options = {}) {
  const base = new URL(source.url);
  const shopNo = source.token || (source.url.match(/\/shop\/([^\/\?#]+)/) || [])[1];
  if (!shopNo) throw new Error(`无法从配置或 URL 中提取 16688 店铺编号: ${source.url}`);

  const requestOptions = {
    ...options,
    headers: {
      ...(options.headers || {}),
      referer: source.url,
      origin: base.origin,
    },
  };

  const [shopRes, catRes, goodsRes] = await Promise.all([
    postJson(new URL("/shopApi/shop/detail", base), { shop_no: shopNo }, requestOptions).catch(() => null),
    postJson(new URL("/shopApi/goodsCategory/list", base), { shop_no: shopNo }, requestOptions).catch(() => null),
    postJson(new URL("/shopApi/goods/list", base), { shop_no: shopNo }, requestOptions),
  ]);

  let shopName = source.name;
  if (shopRes?.code === 1 && shopRes.data?.name) {
    shopName = shopRes.data.name;
  }

  const categoryMap = new Map();
  if (catRes?.code === 1 && Array.isArray(catRes.data)) {
    for (const cat of catRes.data) {
      if (cat?.goods_category_no && cat?.name) {
        categoryMap.set(cat.goods_category_no, cat.name);
      }
    }
  }

  if (goodsRes.code !== 1) throw new Error(goodsRes.msg || "商品列表读取失败");

  const list = goodsRes.data?.list || [];
  return list
    .map((raw) => normalize16688Product(raw, { ...source, name: shopName }, rules, categoryMap))
    .filter(Boolean);
}

const adapters = {
  ldxp: fetchLdxp,
  acg: fetchAcg,
  dujiao: fetchDujiao,
  16688: fetch16688,
};

export async function refreshProducts({ nextRefreshAt = null, skipLock = false } = {}) {
  const lock = skipLock ? null : await acquireRefreshLock(refreshLockPath);
  try {
    const cooldown = await readCooldown();
    if (cooldown) {
      const previousMeta = await readJsonOrNull(META_PATH);
      const previousProducts = await readJsonOrNull(PRODUCTS_PATH);
      const meta = {
        ...(previousMeta || {}),
        nextRefreshAt,
        protected: true,
        skippedByCooldown: true,
        protectionReason: "刷新冷却中，保留现有 products.json",
        cooldown,
        itemCount: previousProducts?.items?.length ?? previousMeta?.itemCount ?? 0,
        lastErrors: previousMeta?.errors || [],
        errors: [],
      };
      await writeJsonAtomic(new URL(META_PATH, root), meta);
      return meta;
    }

    const [sourcesConfig, rules] = await Promise.all([
      readJson("data/sources.json"),
      readJson("data/rules.json"),
    ]);
    const previousProducts = await readJsonOrNull(PRODUCTS_PATH);
    const ldxpFetchMode = resolveLdxpFetchMode();
    const ldxpSchedulerConfig = resolveLdxpSchedulerConfig();
    const ldxpSchedulerState = await readLdxpSchedulerState();
    const probeIntervalMs = resolveDisabledSourceProbeIntervalMs();
    const fallbackProxy = new FallbackProxyContext();

    let enabledSources = [];
    let ldxpPlan;
    let staleSourceIds;
    let refreshSources = [];
    let nextLdxpState = ldxpSchedulerState;
    const errors = [];
    const items = [];
    const blockedHosts = new Set();
    const itemsBySource = new Map();

    const recordSourceSuccess = (source, fetchedItems, fetchedAt = new Date().toISOString()) => {
      itemsBySource.set(source.id, fetchedItems.map((item) => ({ ...item, fetchedAt })));
      nextLdxpState.lastSuccess = {
        ...(nextLdxpState.lastSuccess || {}),
        [source.id]: fetchedAt,
      };
      if (nextLdxpState.lastFailures?.[source.id]) {
        delete nextLdxpState.lastFailures[source.id];
      }
    };

    const recordSourceFailure = (source, error) => {
      staleSourceIds.add(source.id);
      const nowIso = new Date().toISOString();
      const rawMessage = error instanceof Error ? error.message : String(error || "采集失败");
      const safeMessage = scrubErrorMessage(error);
      const existingFailure = nextLdxpState.lastFailures?.[source.id];
      nextLdxpState.lastFailures = {
        ...(nextLdxpState.lastFailures || {}),
        [source.id]: {
          at: nowIso,
          firstFailedAt: existingFailure?.firstFailedAt || existingFailure?.at || nowIso,
          message: safeMessage,
        },
      };
      if (source.adapter === "ldxp") {
        const host = safeSourceHost(source);
        if (DOMAIN_SKIP_ERROR_PATTERNS.some((pattern) => pattern.test(rawMessage) || pattern.test(safeMessage))) {
          blockedHosts.add(host);
          nextLdxpState.cooldowns = {
            ...(nextLdxpState.cooldowns || {}),
            [host]: {
              reason: safeMessage,
              startedAt: nowIso,
              until: new Date(Date.now() + ldxpSchedulerConfig.domainCooldownMs).toISOString(),
            },
          };
        }
      }
      errors.push({
        sourceId: source.id,
        sourceName: source.name,
        adapter: source.adapter,
        message: safeMessage,
      });
    };

    const refreshOne = async (source) => {
      try {
        const adapter = adapters[source.adapter];
        if (!adapter) throw new Error(`未知适配器: ${source.adapter}`);
        const fetchedAt = new Date().toISOString();
        const fetchedItems = await adapter(source, rules, { fallbackProxy, blockedHosts, ldxpFetchMode });
        recordSourceSuccess(source, fetchedItems, fetchedAt);
        return { ok: true, isNetworkTimeout: false };
      } catch (error) {
        recordSourceFailure(source, error);
        return { ok: false, isNetworkTimeout: isNetworkTimeoutError(error) };
      }
    };

    try {
      const probeResult = await probeAndRecoverDisabledSources(sourcesConfig.sources, {
        schedulerState: ldxpSchedulerState,
        fallbackProxy,
        probeIntervalMs,
        now: new Date(),
      });
      if (probeResult.changed) {
        sourcesConfig.sources = probeResult.sources;
      }
      const deadSources = disableDeadSources(sourcesConfig.sources, {
        lastFailures: ldxpSchedulerState.lastFailures,
        lastSuccess: ldxpSchedulerState.lastSuccess,
      });
      if (deadSources.changed) {
        sourcesConfig.sources = deadSources.sources;
      }
      if (probeResult.changed || deadSources.changed) {
        await writeJsonAtomic(new URL("data/sources.json", root), sourcesConfig);
      }

      enabledSources = sourcesConfig.sources.filter((source) => source.enabled !== false);
      ldxpPlan = buildLdxpRefreshPlan({
        sources: enabledSources,
        state: ldxpSchedulerState,
        now: new Date(),
        maxSourcesPerRun: ldxpSchedulerConfig.maxSourcesPerRun,
      });
      const scheduledLdxpIds = new Set(ldxpPlan.sources.map((source) => source.id));
      staleSourceIds = new Set(ldxpPlan.skipped.map((entry) => entry.source.id));
      refreshSources = enabledSources.filter((source) => (
        source.adapter !== "ldxp" || scheduledLdxpIds.has(source.id)
      ));
      nextLdxpState = ldxpPlan.nextState;

      const playwrightLdxpSources = ldxpFetchMode === "playwright"
        ? refreshSources.filter((source) => source.adapter === "ldxp")
        : [];
      const hostGroupSources = ldxpFetchMode === "playwright"
        ? refreshSources.filter((source) => source.adapter !== "ldxp")
        : refreshSources;

      const tasks = [];
      if (playwrightLdxpSources.length > 0) {
        tasks.push((async () => {
          try {
            const batch = await fetchLdxpBatchViaPlaywright(playwrightLdxpSources, {
              delayMinMs: ldxpSchedulerConfig.delayMinMs,
              delayMaxMs: ldxpSchedulerConfig.delayMaxMs,
            });
            const byId = new Map((batch?.results || []).map((entry) => [entry.sourceId, entry]));
            for (const source of playwrightLdxpSources) {
              const entry = byId.get(source.id);
              if (!entry) {
                recordSourceFailure(source, new Error("Playwright ldxp 采集失败：缺少返回结果"));
                continue;
              }
              if (!entry.ok) {
                recordSourceFailure(source, new Error(entry.error || "Playwright ldxp 采集失败"));
                continue;
              }
              const fetchedAt = new Date().toISOString();
              const normalized = (entry.goods || [])
                .map((raw) => normalizeLdxpProduct(raw, { ...source, name: entry.shop?.nickname || source.name }, rules))
                .filter(Boolean);
              recordSourceSuccess(source, normalized, fetchedAt);
            }
          } catch (error) {
            for (const source of playwrightLdxpSources) {
              recordSourceFailure(source, error);
            }
          }
        })());
      }

      if (hostGroupSources.length > 0) {
        // 不同域名并行，同一域名内保持串行与限速，避免触发 WAF。
        tasks.push(runHostGroups(groupSourcesByHost(hostGroupSources), async (group) => {
          let previousWasLdxp = false;
          let consecutive16688Timeouts = 0;
          for (const source of group) {
            const host = safeSourceHost(source);
            if (source.adapter === "ldxp" && blockedHosts.has(host)) {
              // 域名已被拦截时直接跳过，避免无意义等待 12-25s。
              await refreshOne(source);
              continue;
            }
            if (source.adapter === "16688" && consecutive16688Timeouts >= CONSECUTIVE_16688_TIMEOUT_LIMIT) {
              recordSourceFailure(source, new Error(`同域名 ${host} 连续网络超时，本轮跳过`));
              continue;
            }
            if (source.adapter === "ldxp" && previousWasLdxp) await sleep(randomLdxpDelayMs());
            previousWasLdxp = source.adapter === "ldxp";
            const outcome = await refreshOne(source);
            if (source.adapter === "16688") {
              if (outcome.isNetworkTimeout) consecutive16688Timeouts += 1;
              else consecutive16688Timeouts = 0;
            }
          }
        }, resolveRefreshConcurrency()));
      }

      await Promise.all(tasks);

      for (const source of refreshSources) {
        items.push(...(itemsBySource.get(source.id) || []));
      }
    } finally {
      await fallbackProxy.close();
      nextLdxpState = pruneLdxpSchedulerState(nextLdxpState, sourcesConfig.sources, new Date());
      await writeLdxpSchedulerState(nextLdxpState);
    }

    const generatedAt = new Date().toISOString();
    const generatedDate = new Date(generatedAt);
    // 新抓取商品已在 adapter 归一化阶段分类，仅对保留的旧商品重分类并过滤过期死源旧数据。
    const mergedItems = mergeProductsWithStaleSourceItems({
      previousItems: previousProducts?.items || [],
      currentItems: items,
      failedSourceIds: staleSourceIds,
      rules,
      sources: sourcesConfig.sources,
      now: generatedDate,
      lastSuccess: nextLdxpState.lastSuccess || {},
    });
    const sortedItems = sortProductsForDisplay(mergedItems);
    const products = {
      generatedAt,
      brands: [
        {
          id: "gemini",
          name: "Gemini",
          subtypes: [
            { id: "gmail", label: "Gmail" },
            { id: "pro", label: "Pro" },
            { id: "family", label: "拼车" },
            { id: "ultra_5x", label: "5x" },
            { id: "ultra_20x", label: "20x" },
          ],
        },
        {
          id: "codex",
          name: "Codex",
          subtypes: [
            { id: "free", label: "Free" },
            { id: "plus", label: "Plus" },
            { id: "pro_5x", label: "5x" },
            { id: "pro_20x", label: "20x" },
            { id: "codex_sms", label: "SMS" },
          ],
        },
        {
          id: "grok",
          name: "Grok",
          subtypes: [
            { id: "free", label: "Free" },
            { id: "plus", label: "Plus" },
            { id: "premium", label: "Premium" },
            { id: "super", label: "Super" },
            { id: "ultra", label: "Ultra" },
          ],
        },
      ],
      categories: [
        { id: "gemini", name: "Gemini", subtypes: rules.geminiSubtypes || ["gmail", "pro", "family", "ultra_5x", "ultra_20x"] },
        { id: "codex", name: "Codex", subtypes: rules.codexSubtypes },
        { id: "sms", name: "接码", subtypes: [rules.smsSubtype] },
        { id: "grok", name: "Grok", subtypes: rules.grokSubtypes || ["free", "plus", "premium", "super", "ultra"] },
      ],
      items: sortedItems,
    };
    const meta = {
      generatedAt,
      nextRefreshAt,
      sourceCount: enabledSources.length,
      attemptedCount: refreshSources.length,
      successCount: refreshSources.length - errors.length,
      failureCount: errors.length,
      skippedCount: ldxpPlan.skipped.length,
      itemCount: sortedItems.length,
      errors,
      sources: buildSourceHealth({
        sources: enabledSources,
        items: sortedItems,
        skipped: ldxpPlan.skipped.map((entry) => ({
          sourceId: entry.source.id,
          sourceName: entry.source.name,
          reason: entry.reason,
        })),
        errors,
        lastSuccess: nextLdxpState.lastSuccess || {},
        lastFailures: nextLdxpState.lastFailures || {},
        now: generatedDate,
      }),
      ldxp: {
        fetchMode: ldxpFetchMode,
        maxSourcesPerRun: ldxpSchedulerConfig.maxSourcesPerRun,
        scheduledSourceCount: ldxpPlan.sources.length,
        staleSourceCount: staleSourceIds.size,
        cooldownHours: ldxpSchedulerConfig.domainCooldownMs / 60 / 60 / 1000,
        delayRangeMs: [ldxpSchedulerConfig.delayMinMs, ldxpSchedulerConfig.delayMaxMs],
        skipped: ldxpPlan.skipped.map((entry) => ({
          sourceId: entry.source.id,
          sourceName: entry.source.name,
          reason: entry.reason,
        })),
      },
    };

    const protectCurrentData = shouldProtectRefreshResult({
      previousItemCount: previousProducts?.items?.length ?? 0,
      nextItemCount: sortedItems.length,
      sourceCount: refreshSources.length,
      failureCount: errors.length,
      errors,
    });

    await mkdir(dataDir, { recursive: true });
    if (protectCurrentData) {
      const cooldown = await writeCooldown(errors[0]?.message || "刷新失败保护");
      meta.protected = true;
      meta.protectionReason = "刷新失败比例过高或商品数量骤降，已保留旧 products.json";
      meta.protectedItemCount = previousProducts?.items?.length ?? 0;
      meta.rejectedItemCount = sortedItems.length;
      meta.cooldown = cooldown;
    } else {
      const backup = await backupCurrentData(generatedDate);
      meta.protected = false;
      meta.backup = backup;
      await writeJsonAtomic(new URL("products.json", dataDir), products, { compact: true });
      try {
        meta.stockWatch = await processStockWatchNotifications({
          watchPath: new URL(STOCK_WATCH_PATH, root),
          previousProducts: previousProducts?.items || [],
          currentProducts: sortedItems,
        });
      } catch (error) {
        meta.stockWatch = {
          enabled: process.env.STOCK_NOTIFY_ENABLED !== "0",
          error: error instanceof Error ? error.message : String(error),
        };
      }
      try {
        const watchData = await readStockWatch(new URL(STOCK_WATCH_PATH, root));
        const watchIds = watchData.items.filter((item) => item.enabled !== false).map((item) => item.productId);
        const history = await updateWatchPriceHistory({
          historyPath: new URL(PRICE_HISTORY_PATH, root),
          backupDir,
          productIds: watchIds,
          products: sortedItems,
          now: generatedDate,
        });
        meta.priceHistory = {
          trackedCount: watchIds.length,
          pointCount: Object.values(history.items).reduce((sum, series) => sum + (series.points?.length || 0), 0),
        };
      } catch (error) {
        meta.priceHistory = {
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    await writeJsonAtomic(new URL("meta.json", dataDir), meta);

    return meta;
  } finally {
    await releaseRefreshLock(lock);
  }
}
