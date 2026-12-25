import { execFile } from "node:child_process";
import dns from "node:dns/promises";
import { isIP } from "node:net";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const DEFAULT_LOCAL_HOST = "127.0.0.1";
const DEFAULT_LOCAL_PORT = 7891;
const DEFAULT_REQUEST_ATTEMPTS = 2;
const DEFAULT_RETRY_DELAY_MS = 1000;
const DEFAULT_REQUEST_TIMEOUT_SEC = 15;
const DEFAULT_MAX_REDIRECTS = 5;
const DOH_URL = "https://cloudflare-dns.com/dns-query";
const DOH_TIMEOUT_MS = 5000;
const CURL_ALLOWED_PROTOS = "=http,https";
const PINNED_ADDRESS_ERROR_PATTERNS = [
  /SSL_ERROR_SYSCALL/,
  /SSL_connect/,
  /Could not resolve/i,
  /Connection timed out/i,
  /Operation timed out/i,
  /timed out/i,
  /Failed to connect/i,
  /Connection reset/i,
  /empty reply/i,
  /TLS connect error/i,
  /DNS 解析结果不可用/,
];
const HTTP_FALLBACK_STATUSES = new Set([403, 408, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);
const PROTECTIVE_ERROR_PATTERNS = [
  /HTTP 4(?:03|08|29)\b/,
  /HTTP 5\d\d\b/,
  /WAF/i,
  /blocked/i,
  /http_bot/i,
  /http_custom/i,
  /非 JSON/,
  /fetch failed/i,
  /Proxy timeout/i,
];

export function buildFallbackProxyConfig(env = process.env) {
  const sshHost = String(env.FALLBACK_SSH_HOST || "").trim();
  const localHost = String(env.FALLBACK_PROXY_LOCAL_HOST || DEFAULT_LOCAL_HOST).trim();
  const localPort = Number(env.FALLBACK_PROXY_LOCAL_PORT || DEFAULT_LOCAL_PORT);
  const proxyUrl = String(env.FALLBACK_PROXY_URL || `socks5h://${localHost}:${localPort}`).trim();
  const requestAttempts = positiveInteger(env.FALLBACK_PROXY_REQUEST_ATTEMPTS, DEFAULT_REQUEST_ATTEMPTS);
  const retryDelayMs = nonNegativeInteger(env.FALLBACK_PROXY_RETRY_DELAY_MS, DEFAULT_RETRY_DELAY_MS);
  const timeoutSec = positiveInteger(env.FALLBACK_PROXY_TIMEOUT_SEC, DEFAULT_REQUEST_TIMEOUT_SEC);

  if (!sshHost && !env.FALLBACK_PROXY_URL) return { enabled: false };
  return {
    enabled: true,
    ...(sshHost ? { sshHost } : {}),
    localHost,
    localPort,
    proxyUrl,
    requestAttempts,
    retryDelayMs,
    timeoutSec,
  };
}

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function nonNegativeInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

export function shouldUseFallbackForError(error) {
  if (error?.noFallback) return false;
  if (Number.isInteger(error?.status)) {
    return HTTP_FALLBACK_STATUSES.has(error.status);
  }
  return true;
}

export function isUnusableAddress(address) {
  const ip = String(address || "").trim();
  if (!ip) return true;
  const version = isIP(ip);
  if (version === 4) {
    const [first] = ip.split(".").map(Number);
    return first === 0 || first === 127;
  }
  if (version === 6) {
    const normalized = ip.toLowerCase();
    return normalized === "::"
      || normalized === "::1"
      || normalized === "0:0:0:0:0:0:0:0"
      || normalized === "0:0:0:0:0:0:0:1"
      || normalized.startsWith("fe80:")
      || normalized.startsWith("::ffff:127.");
  }
  return true;
}

export function pickUsableIpv4(dohResponse) {
  return (dohResponse?.Answer || [])
    .filter((answer) => Number(answer.type) === 1 && answer.data)
    .map((answer) => String(answer.data).trim())
    .find((ip) => !isUnusableAddress(ip)) || null;
}

export function buildConnectTo(url, ip) {
  const parsed = new URL(url);
  const port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  const host = ip.includes(":") ? `[${ip}]` : ip;
  return `${parsed.hostname}:${port}:${host}:${port}`;
}

export function shouldRetryWithPinnedAddress(error) {
  if (Number.isInteger(error?.status)) return false;
  const message = String(error?.stderr || error?.message || "");
  return PINNED_ADDRESS_ERROR_PATTERNS.some((pattern) => pattern.test(message));
}

const DNS_CHECK_TTL_MS = 5 * 60 * 1000;
const dnsCheckCache = new Map();

export async function systemLookupLooksPoisoned(hostname) {
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") {
    return false;
  }
  const cached = dnsCheckCache.get(hostname);
  if (cached && cached.expiresAt > Date.now()) return cached.poisoned;
  let poisoned = false;
  try {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    poisoned = records.some((record) => isUnusableAddress(record.address));
  } catch {
    poisoned = false;
  }
  dnsCheckCache.set(hostname, { poisoned, expiresAt: Date.now() + DNS_CHECK_TTL_MS });
  return poisoned;
}

const dohCache = new Map();

export async function resolveDohIpv4(hostname, context = null) {
  const cached = dohCache.get(hostname);
  if (cached && cached.expiresAt > Date.now()) return cached.ip;
  const ip = await lookupDohIpv4(hostname, context);
  if (ip) dohCache.set(hostname, { ip, expiresAt: Date.now() + DNS_CHECK_TTL_MS });
  return ip;
}

export async function lookupDohIpv4(hostname, context = null, { fetchImpl = fetch, timeoutMs = DOH_TIMEOUT_MS } = {}) {
  const url = `${DOH_URL}?name=${encodeURIComponent(hostname)}&type=A`;
  try {
    const response = await fetchImpl(url, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok) {
      const ip = pickUsableIpv4(await response.json());
      if (ip) return ip;
    } else {
      await response.body?.cancel?.().catch(() => {});
    }
  } catch {
    // fall through to proxy curl
  }

  if (!context?.config?.proxyUrl || !context.execFileAsync) return null;
  const curlTimeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
  try {
    const { stdout } = await context.execFileAsync("curl", [
      "-sS",
      "--proto",
      CURL_ALLOWED_PROTOS,
      "--proto-redir",
      CURL_ALLOWED_PROTOS,
      "-m",
      String(curlTimeoutSec),
      "-x",
      context.config.proxyUrl,
      "-H",
      "accept: application/dns-json",
      url,
    ], {
      maxBuffer: 1024 * 1024,
      timeout: timeoutMs + 3000,
      killSignal: "SIGKILL",
    });
    return pickUsableIpv4(JSON.parse(stdout));
  } catch {
    return null;
  }
}

export function shouldProtectRefreshResult({
  previousItemCount = 0,
  nextItemCount = 0,
  sourceCount = 0,
  failureCount = 0,
  errors = [],
} = {}) {
  if (previousItemCount <= 0) return false;
  const failureRate = sourceCount > 0 ? failureCount / sourceCount : 0;
  const itemDropRate = nextItemCount / previousItemCount;
  const hasProtectiveError = errors.some((error) => (
    PROTECTIVE_ERROR_PATTERNS.some((pattern) => pattern.test(String(error.message || "")))
  ));

  return hasProtectiveError && (failureRate >= 0.35 || itemDropRate < 0.75);
}

export function createHttpError(status, url) {
  const error = new Error(`HTTP ${status}`);
  error.status = status;
  error.url = String(url);
  return error;
}

export function scrubErrorMessage(errorOrMessage, { timeoutSec = DEFAULT_REQUEST_TIMEOUT_SEC } = {}) {
  if (Number.isInteger(errorOrMessage?.status)) {
    return `HTTP ${errorOrMessage.status}`;
  }
  const rawMessage = typeof errorOrMessage === "string"
    ? errorOrMessage
    : `${errorOrMessage?.stderr || ""}\n${errorOrMessage?.message || String(errorOrMessage || "")}`;
  const text = rawMessage.trim();
  if (!text) return "请求失败";

  if (/Command failed:\s*(?:curl|ssh)\b/i.test(text) || /\bcurl:\s*\(\d+\)/i.test(text)) {
    if (errorOrMessage?.killed || /curl:\s*\(28\)|timed? ?out/i.test(text)) {
      return `Proxy timeout (${timeoutSec}s)`;
    }
    if (/curl:\s*\(6\)|Could not resolve/i.test(text)) {
      return "Proxy DNS error (ENOTFOUND)";
    }
    if (/curl:\s*\(7\)|Failed to connect/i.test(text)) {
      return "Proxy connection failed (ECONNREFUSED)";
    }
    if (/curl:\s*\((?:35|52|56)\)|SSL_ERROR_SYSCALL|SSL_connect|TLS connect error|Connection reset|empty reply/i.test(text)) {
      return "Proxy TLS/connection error (ECONNRESET)";
    }
    if (/curl:\s*\(47\)|Maximum \(\d+\) redirects/i.test(text)) {
      return "Proxy too many redirects";
    }
    return "Proxy request failed";
  }

  let cleaned = text
    .replace(/Command failed:[^\n]*/gi, "")
    .replace(/(?:-x|--proxy)\s+(?:'[^']*'|"[^"]*"|\S+)/gi, "[proxy-redacted]")
    .replace(/--connect-to\s+(?:'[^']*'|"[^"]*"|\S+)/gi, "[connect-to-redacted]")
    .replace(/\b(?:https?|socks5h?|socks4a?):\/\/[^/\s'"@]+@[^\s'"]+/gi, "[url-redacted]")
    .replace(/\b(?:socks5h?|socks4a?):\/\/[^\s'"]+/gi, "[proxy-redacted]")
    .replace(/\b(?:https?):\/\/(?:127\.0\.0\.1|localhost|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|\[::1\])(?::\d+)?[^\s'"]*/gi, "[internal-url-redacted]")
    .replace(/\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?::\d+)?\b/g, "[internal-ip]")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "请求失败";
  return cleaned.slice(0, 240);
}

function toScrubbedProxyError(error, timeoutSec) {
  if (Number.isInteger(error?.status)) {
    const wrapped = new Error(`Proxy HTTP ${error.status}`);
    wrapped.status = error.status;
    return wrapped;
  }
  const raw = `${error?.stderr || ""}\n${error?.message || String(error || "")}`;
  let message;
  if (error?.killed || /curl:\s*\(28\)|timed? ?out/i.test(raw)) {
    message = `Proxy timeout (${timeoutSec}s)`;
  } else if (/curl:\s*\(6\)|Could not resolve/i.test(raw)) {
    message = "Proxy DNS error (ENOTFOUND)";
  } else if (/curl:\s*\(7\)|Failed to connect/i.test(raw)) {
    message = "Proxy connection failed (ECONNREFUSED)";
  } else if (/curl:\s*\((?:35|52|56)\)|SSL_ERROR_SYSCALL|SSL_connect|TLS connect error|Connection reset|empty reply/i.test(raw)) {
    message = "Proxy TLS/connection error (ECONNRESET)";
  } else if (/fallback 返回非 JSON/.test(raw)) {
    message = "fallback 返回非 JSON";
  } else if (/fallback curl 缺少 HTTP 状态/.test(raw)) {
    message = "fallback curl 缺少 HTTP 状态";
  } else {
    message = scrubErrorMessage(error, { timeoutSec });
  }
  const wrapped = new Error(message);
  if (error?.code) wrapped.code = error.code;
  return wrapped;
}

function parseJsonResponse(responseBody) {
  try {
    return JSON.parse(responseBody);
  } catch {
    throw new Error("fallback 返回非 JSON");
  }
}

function wait(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function splitCurlOutput(output) {
  const marker = "\n__HTTP_STATUS__:";
  const markerIndex = output.lastIndexOf(marker);
  if (markerIndex === -1) throw new Error("fallback curl 缺少 HTTP 状态");
  return {
    body: output.slice(0, markerIndex),
    status: Number(output.slice(markerIndex + marker.length).trim()),
  };
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

export class FallbackProxyContext {
  constructor(config = buildFallbackProxyConfig(), dependencies = {}) {
    this.config = config;
    this.execFileAsync = dependencies.execFileAsync || execFileAsync;
    this.wait = dependencies.wait || wait;
    this.resolveDohIpv4 = dependencies.resolveDohIpv4 || ((hostname) => resolveDohIpv4(hostname, this));
  }

  get enabled() {
    return this.config.enabled === true;
  }

  get timeoutSec() {
    return positiveInteger(this.config?.timeoutSec, DEFAULT_REQUEST_TIMEOUT_SEC);
  }

  execOptions() {
    return {
      maxBuffer: 20 * 1024 * 1024,
      timeout: (this.timeoutSec + 5) * 1000,
      killSignal: "SIGKILL",
    };
  }

  async runCommand(command, args, options = this.execOptions()) {
    const attempts = positiveInteger(this.config.requestAttempts, DEFAULT_REQUEST_ATTEMPTS);
    const retryDelayMs = nonNegativeInteger(this.config.retryDelayMs, DEFAULT_RETRY_DELAY_MS);
    let lastError;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await this.execFileAsync(command, args, options);
      } catch (error) {
        lastError = error;
        if (attempt < attempts) await this.wait(retryDelayMs * attempt);
      }
    }

    throw lastError;
  }

  buildCurlArgs(url, {
    method = "GET",
    headers = {},
    body = null,
    connectTo = null,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
  } = {}) {
    const timeoutSec = this.timeoutSec;
    const redirects = nonNegativeInteger(maxRedirects, DEFAULT_MAX_REDIRECTS);
    const args = [
      "-sS",
      "--proto",
      CURL_ALLOWED_PROTOS,
      "--proto-redir",
      CURL_ALLOWED_PROTOS,
      "-m",
      String(timeoutSec),
    ];
    if (redirects > 0) {
      args.push("-L", "--max-redirs", String(redirects));
      if (method === "POST") args.push("--post301", "--post302");
    }
    if (connectTo) args.push("--connect-to", connectTo);
    args.push(
      "-x",
      this.config.proxyUrl,
      "-w",
      "\n__HTTP_STATUS__:%{http_code}",
    );
    for (const [name, value] of Object.entries(headers)) {
      args.push("-H", `${name}: ${value}`);
    }
    if (method !== "GET") args.push("-X", method);
    if (body !== null) args.push("--data-raw", body);
    args.push(String(url));
    return args;
  }

  async curlJson(url, options = {}, { attempts } = {}) {
    const args = this.buildCurlArgs(url, options);
    const execOptions = this.execOptions();
    const exec = attempts === 1
      ? (command, commandArgs, opts) => this.execFileAsync(command, commandArgs, opts)
      : (command, commandArgs, opts) => this.runCommand(command, commandArgs, opts);
    const { stdout } = await exec("curl", args, execOptions);
    const { body: responseBody, status } = splitCurlOutput(stdout);
    if (status < 200 || status >= 300) throw createHttpError(status, url);
    return parseJsonResponse(responseBody);
  }

  async resolveConnectTo(url) {
    const ip = await this.resolveDohIpv4(new URL(url).hostname);
    return ip ? buildConnectTo(url, ip) : null;
  }

  async fetchJson(url, { method = "GET", headers = {}, body = null, maxRedirects = DEFAULT_MAX_REDIRECTS } = {}) {
    try {
      if (this.config.sshHost) {
        return await this.fetchJsonOverSsh(url, { method, headers, body, maxRedirects });
      }

      const options = { method, headers, body, maxRedirects };
      try {
        return await this.curlJson(url, options, { attempts: 1 });
      } catch (error) {
        if (!shouldRetryWithPinnedAddress(error)) throw error;
        const connectTo = await this.resolveConnectTo(url);
        if (connectTo) return await this.curlJson(url, { ...options, connectTo });
        return await this.curlJson(url, options);
      }
    } catch (error) {
      throw toScrubbedProxyError(error, this.timeoutSec);
    }
  }

  async fetchJsonOverSsh(url, { method = "GET", headers = {}, body = null, maxRedirects = DEFAULT_MAX_REDIRECTS } = {}) {
    const timeoutSec = this.timeoutSec;
    const redirects = nonNegativeInteger(maxRedirects, DEFAULT_MAX_REDIRECTS);
    const args = [
      "curl",
      "--compressed",
      "-sS",
      "--proto",
      CURL_ALLOWED_PROTOS,
      "--proto-redir",
      CURL_ALLOWED_PROTOS,
      "-m",
      String(timeoutSec),
    ];
    if (redirects > 0) {
      args.push("-L", "--max-redirs", String(redirects));
      if (method === "POST") args.push("--post301", "--post302");
    }
    args.push(
      "-w",
      "\n__HTTP_STATUS__:%{http_code}",
    );
    for (const [name, value] of Object.entries(headers)) {
      args.push("-H", `${name}: ${value}`);
    }
    if (method !== "GET") args.push("-X", method);
    if (body !== null) args.push("--data-raw", body);
    args.push(String(url));

    const command = args.map(shellQuote).join(" ");
    const { stdout } = await this.runCommand("ssh", [this.config.sshHost, command], this.execOptions());
    const { body: responseBody, status } = splitCurlOutput(stdout);
    if (status < 200 || status >= 300) throw createHttpError(status, url);
    return parseJsonResponse(responseBody);
  }

  async close() {}
}
