import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

process.env.CODEX_NO_LISTEN = "1";
process.env.CODEX_DISABLE_FILE_LOG = "1";

import {
  isPublicStaticPath,
  safeHttpUrl,
  toAdminProductsDocument,
  toPublicMeta,
  toPublicProductItem,
  toPublicProductsDocument,
  toPublicSourcesDocument,
} from "../src/public-payload.mjs";
import { clearRateLimitsForTesting } from "../src/recommendations.mjs";
import {
  appendRuntimeLog,
  clearRefreshTimerForTesting,
  createStaticServer,
  etagMatches,
  getClientIp,
  invalidatePublicCaches,
  isIpInCidrList,
  resolveLegacyModeRedirectUrl,
  resolvePath,
  resolveRequestHost,
  syncClassifiedProductsOnStartup,
  withFileLock,
} from "../server.mjs";

console.log("Testing server security, hardening, and performance...");

function rawHttpRequest(port, { method = "GET", path = "/", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function assertSecurityHeaders(headers, label) {
  assert.equal(headers["x-content-type-options"], "nosniff", `${label}: missing nosniff`);
  assert.equal(headers["x-frame-options"], "DENY", `${label}: missing X-Frame-Options`);
  assert.equal(headers["referrer-policy"], "strict-origin-when-cross-origin", `${label}: missing Referrer-Policy`);
  assert.match(headers["permissions-policy"] || "", /camera=\(\)/, `${label}: missing Permissions-Policy`);
  assert.match(headers["content-security-policy"] || "", /default-src 'self'/, `${label}: missing CSP`);
  assert.match(headers["content-security-policy"] || "", /frame-ancestors 'none'/, `${label}: missing frame-ancestors`);
}

const mockPublicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

// ============================================================================
// 1. Public Payload Allowlisting & URL Sanitization Unit Tests
// ============================================================================
assert.equal(isPublicStaticPath("/theme-init.js"), true, "/theme-init.js must be allowed on public server");
assert.equal(safeHttpUrl("https://shop.example.com/item/1"), "https://shop.example.com/item/1");
assert.equal(safeHttpUrl("http://shop.example.com/"), "http://shop.example.com/");
assert.equal(safeHttpUrl("javascript:alert(1)"), null);
assert.equal(safeHttpUrl("data:text/html,<script>alert(1)</script>"), null);
assert.equal(safeHttpUrl("vbscript:msgbox(1)"), null);
assert.equal(safeHttpUrl("file:///etc/passwd"), null);
assert.equal(safeHttpUrl("not a url"), null);

const sanitizedItem = toPublicProductItem({
  id: "s1:1",
  title: "XSS Product",
  subtype: "plus",
  url: "javascript:alert(1)",
  sourceUrl: "data:text/html,evil",
  raw: { secret: true },
  descriptionText: "very long internal description",
});
assert.equal(Object.hasOwn(sanitizedItem, "url"), false, "javascript: url must be omitted");
assert.equal(Object.hasOwn(sanitizedItem, "sourceUrl"), false, "data: sourceUrl must be omitted");
assert.equal(Object.hasOwn(sanitizedItem, "raw"), false);
assert.equal(Object.hasOwn(sanitizedItem, "descriptionText"), false);

const publicProductsDoc = toPublicProductsDocument({
  generatedAt: "2026-12-25T00:00:00.000Z",
  brands: [],
  categories: [],
  items: [
    { id: "a:1", title: "Plus", subtype: "plus", url: "https://shop.example.com/1" },
    { id: "a:2", title: "Unknown Item", subtype: "unknown", url: "https://shop.example.com/2" },
  ],
});
assert.equal(publicProductsDoc.items.length, 1, "unknown subtype items must be excluded from public products");
assert.equal(publicProductsDoc.items[0].id, "a:1");

const publicMeta = toPublicMeta({
  generatedAt: "2026-12-25T00:00:00.000Z",
  itemCount: 123,
  sourceCount: 90,
  nextRefreshAt: "2026-12-25T01:00:00.000Z",
  errors: [{ sourceId: "x", message: "curl -x http://192.168.50.9:7898" }],
  ldxp: { fetchMode: "fetch", skipped: ["a"] },
  stockWatch: { enabled: true },
  backup: { products: "/vol1/..." },
  sources: [{ sourceId: "x" }],
  priceHistory: { trackedCount: 1 },
  cooldown: { until: "2026-12-25T02:00:00.000Z" },
});
assert.deepEqual(publicMeta, {
  generatedAt: "2026-12-25T00:00:00.000Z",
  itemCount: 123,
  sourceCount: 90,
});

const publicSources = toPublicSourcesDocument({
  version: 1,
  sources: [
    {
      id: "ldxp-shop1",
      name: "Shop 1",
      adapter: "ldxp",
      enabled: true,
      url: "https://wzyp.cn/shop/abc",
      token: "secret-token",
      apiBase: "https://internal.api/",
      core: true,
    },
    {
      id: "dujiao-disabled",
      name: "Dead Shop",
      adapter: "dujiao",
      enabled: false,
      url: "https://dead.example.com/",
      disabledReason: "HTTP 521",
    },
    {
      id: "bad-url-shop",
      name: "Bad Scheme",
      adapter: "acg",
      enabled: true,
      url: "javascript:alert(1)",
    },
  ],
});
assert.equal(publicSources.sources.length, 2);
assert.deepEqual(publicSources.sources[0], {
  id: "ldxp-shop1",
  name: "Shop 1",
  url: "https://wzyp.cn/shop/abc",
  adapter: "ldxp",
});
assert.equal(Object.hasOwn(publicSources.sources[0], "token"), false);
assert.equal(Object.hasOwn(publicSources.sources[0], "apiBase"), false);
assert.equal(Object.hasOwn(publicSources.sources[0], "core"), false);
assert.equal(Object.hasOwn(publicSources.sources[1], "url"), false, "invalid scheme url must be omitted");

const adminProductsDoc = toAdminProductsDocument({
  generatedAt: "2026-12-25T00:00:00.000Z",
  items: [
    {
      id: "s1:u1",
      brand: "codex",
      category: "codex",
      subtype: "unknown",
      title: "Mystery Item",
      price: 50,
      stockStatus: "in_stock",
      stockCount: 2,
      url: "https://shop.example.com/u1",
      sourceId: "s1",
      sourceName: "Shop 1",
      sourceUrl: "https://shop.example.com/",
      sourceCategory: "AI",
      matchReasons: ["未命中"],
      updatedAt: "2026-12-25T00:00:00.000Z",
      durationLabel: "1M",
      durationDays: 30,
      descriptionText: "HUGE UNUSED DESCRIPTION".repeat(50),
      raw: { nested: "HUGE UNUSED RAW PAYLOAD" },
    },
  ],
});
assert.equal(adminProductsDoc.items.length, 1, "Admin products must retain unknown subtype items");
assert.equal(adminProductsDoc.items[0].sourceCategory, "AI");
assert.deepEqual(adminProductsDoc.items[0].matchReasons, ["未命中"]);
assert.equal(adminProductsDoc.items[0].durationLabel, "1M");
assert.equal(adminProductsDoc.items[0].durationDays, 30);
assert.equal(Object.hasOwn(adminProductsDoc.items[0], "raw"), false);
assert.equal(Object.hasOwn(adminProductsDoc.items[0], "descriptionText"), false);

// ============================================================================
// 2. Helper Unit Tests (ETag, CIDR, Client IP, Host SSR, Path Safety, Mutex, Log Rotation)
// ============================================================================
assert.equal(etagMatches('W/"abc"', 'W/"abc"'), true);
assert.equal(etagMatches('"abc"', 'W/"abc"'), true);
assert.equal(etagMatches('"other", W/"abc", "third"', 'W/"abc"'), true);
assert.equal(etagMatches("*", 'W/"abc"'), true);
assert.equal(etagMatches('"xyz"', 'W/"abc"'), false);

assert.equal(isIpInCidrList("127.0.0.1", "127.0.0.1/32,::1/128"), true);
assert.equal(isIpInCidrList("::ffff:127.0.0.1", "127.0.0.1/32"), true);
assert.equal(isIpInCidrList("::ffff:192.168.50.9", "192.168.0.0/16"), true);
assert.equal(isIpInCidrList("8.8.8.8", "127.0.0.1/32,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12"), false);

// getClientIp proxy trust boundary
assert.equal(
  getClientIp({
    socket: { remoteAddress: "203.0.113.9" },
    headers: { "x-forwarded-for": "1.2.3.4", "cf-connecting-ip": "5.6.7.8" },
  }),
  "203.0.113.9",
  "Untrusted remote must NOT be able to spoof X-Forwarded-For or CF-Connecting-IP",
);
assert.equal(
  getClientIp({
    socket: { remoteAddress: "127.0.0.1" },
    headers: { "cf-connecting-ip": "198.51.100.77", "x-forwarded-for": "1.1.1.1, 198.51.100.77" },
  }),
  "198.51.100.77",
  "Loopback trusted proxy should honor CF-Connecting-IP",
);
assert.equal(
  getClientIp({
    socket: { remoteAddress: "::ffff:127.0.0.1" },
    headers: { "x-forwarded-for": "9.9.9.9, 198.51.100.88, 127.0.0.1" },
  }),
  "198.51.100.88",
  "Trusted proxy should pick rightmost non-trusted X-Forwarded-For hop",
);
assert.equal(
  getClientIp(
    {
      socket: { remoteAddress: "10.1.2.3" },
      headers: { "x-forwarded-for": "4.4.4.4, 8.8.4.4" },
    },
    { trustedProxies: "10.0.0.0/8" },
  ),
  "8.8.4.4",
  "Explicit TRUSTED_PROXIES should pick rightmost non-trusted X-Forwarded-For hop",
);

// Host header & open redirect allowlist
assert.equal(
  resolveRequestHost({
    socket: { remoteAddress: "127.0.0.1" },
    headers: { host: "gemini.jiuge.space", "x-forwarded-host": "codex.evil.com" },
  }),
  "gemini.jiuge.space",
  "X-Forwarded-Host must be ignored when TRUST_PROXY is not enabled",
);
assert.equal(
  resolveLegacyModeRedirectUrl("/?mode=codex", "gemini.evil.com", 49173),
  null,
  "Open redirect to evil domain must be blocked",
);
assert.equal(
  resolveLegacyModeRedirectUrl("/?mode=codex", "gemini.jiuge.space@evil.com", 49173),
  null,
  "Userinfo @ host injection must be blocked",
);
assert.equal(
  resolveLegacyModeRedirectUrl("/?mode=codex&type=5x", "gemini.jiuge.space", 49173),
  "https://codex.jiuge.space/?type=5x",
);

// resolvePath null-byte & traversal rejection
assert.throws(() => resolvePath("/%00index.html", "index.html", 49173), { statusCode: 400 });
assert.throws(() => resolvePath("/%E0%A4%A", "index.html", 49173), { statusCode: 400 });

// withFileLock serialization
{
  const order = [];
  await Promise.all([
    withFileLock("/tmp/test-lock-1", async () => {
      order.push("a-start");
      await new Promise((r) => setTimeout(r, 30));
      order.push("a-end");
    }),
    withFileLock("/tmp/test-lock-1", async () => {
      order.push("b-start");
      order.push("b-end");
    }),
  ]);
  assert.deepEqual(order, ["a-start", "a-end", "b-start", "b-end"]);
}

// ============================================================================
// 3. Real HTTP Integration Tests (Public Server + Admin Server)
// ============================================================================
const tempDataDir = await mkdtemp(join(tmpdir(), "codex-server-sec-test-"));

try {
  const sampleProducts = {
    generatedAt: "2026-12-25T00:00:00.000Z",
    brands: [],
    categories: [],
    items: Array.from({ length: 30 }, (_, idx) => ({
      id: `ldxp-shop1:${idx}`,
      brand: "codex",
      category: "codex",
      subtype: idx === 0 ? "unknown" : "plus",
      title: `ChatGPT Plus Item #${idx}`,
      price: 20 + idx,
      stockStatus: "in_stock",
      stockCount: 5,
      url: idx === 1 ? "javascript:alert(1)" : `https://wzyp.cn/item/${idx}`,
      sourceId: "ldxp-shop1",
      sourceName: "测试店铺",
      sourceUrl: "https://wzyp.cn/shop/test1",
      sourceCategory: "AI会员",
      matchReasons: ["命中测试规则"],
      descriptionText: "INTERNAL_SECRET_DESCRIPTION ".repeat(20),
      raw: { goodsKey: `k${idx}`, internal: true },
    })),
  };

  const sampleMeta = {
    generatedAt: "2026-12-25T00:00:00.000Z",
    nextRefreshAt: "2026-12-25T01:00:00.000Z",
    itemCount: 30,
    sourceCount: 2,
    attemptedCount: 1,
    successCount: 1,
    skippedCount: 1,
    errors: [{ sourceId: "bad", message: "curl -x http://192.168.50.9:7898 timeout" }],
    ldxp: { fetchMode: "fetch", skipped: ["a"] },
    stockWatch: { enabled: true },
    backup: { products: "/vol1/secret" },
  };

  const sampleSources = {
    version: 1,
    sources: [
      {
        id: "ldxp-shop1",
        name: "测试店铺",
        adapter: "ldxp",
        enabled: true,
        url: "https://wzyp.cn/shop/test1",
        token: "secret-ldxp-token",
        core: false,
      },
      {
        id: "dujiao-dead",
        name: "已停用店铺",
        adapter: "dujiao",
        enabled: false,
        url: "https://dead.example.com/",
        disabledReason: "HTTP 521",
      },
    ],
  };

  await writeFile(join(tempDataDir, "products.json"), JSON.stringify(sampleProducts, null, 2));
  await writeFile(join(tempDataDir, "meta.json"), JSON.stringify(sampleMeta, null, 2));
  await writeFile(join(tempDataDir, "sources.json"), JSON.stringify(sampleSources, null, 2));
  await writeFile(join(tempDataDir, "rules.json"), JSON.stringify({ version: 2, manualOverrides: {} }));
  await writeFile(join(tempDataDir, "refresh-settings.json"), JSON.stringify({ intervalMs: 1800000 }));
  await writeFile(join(tempDataDir, "recommendations.json"), JSON.stringify({ version: 1, items: [] }));

  // Startup reclassify skip check (rules.json older than products.json -> skips rewrite)
  const pastTime = new Date(Date.now() - 60_000);
  await utimes(join(tempDataDir, "rules.json"), pastTime, pastTime);
  const productsStatBefore = await stat(join(tempDataDir, "products.json"));
  const didReclassify = await syncClassifiedProductsOnStartup(
    join(tempDataDir, "products.json"),
    join(tempDataDir, "rules.json"),
  );
  assert.equal(didReclassify, false, "Should skip startup reclassification when rules.json is not newer than products.json");
  const productsStatAfter = await stat(join(tempDataDir, "products.json"));
  assert.equal(productsStatAfter.mtimeMs, productsStatBefore.mtimeMs);

  // Runtime log rotation check
  const testLogPath = join(tempDataDir, "runtime.log");
  await appendRuntimeLog("A".repeat(200), testLogPath, 150);
  await appendRuntimeLog("SECOND_LINE", testLogPath, 150);
  const rotatedContent = await readFile(`${testLogPath}.1`, "utf8");
  const currentContent = await readFile(testLogPath, "utf8");
  assert.ok(rotatedContent.includes("A".repeat(100)), "Old log should rotate to .1");
  assert.ok(currentContent.includes("SECOND_LINE"), "New log line should be written to fresh runtime.log");

  // Start Public Server
  const publicServer = createStaticServer("index.html", 0, false, {
    dataDir: tempDataDir,
    lookup: mockPublicLookup,
    fetchMetadata: async () => ({ title: "Mock Title", description: "Mock Desc" }),
  });
  assert.equal(publicServer.requestTimeout, 15_000);
  assert.equal(publicServer.headersTimeout, 10_000);
  assert.equal(publicServer.keepAliveTimeout, 60_000);

  await new Promise((r) => publicServer.listen(0, "127.0.0.1", r));
  const publicPort = publicServer.address().port;

  // Start Admin Server with ADMIN_TOKEN
  const ADMIN_SECRET = "test-admin-secret-98765";
  let mockRefreshFinishAt = 0;
  const adminServer = createStaticServer("admin.html", 0, true, {
    dataDir: tempDataDir,
    adminToken: ADMIN_SECRET,
    disableScheduler: true,
    lookup: mockPublicLookup,
    refreshProducts: async () => {
      await new Promise((r) => setTimeout(r, 120));
      mockRefreshFinishAt = Date.now();
      return {
        itemCount: 30,
        sourceCount: 2,
        attemptedCount: 1,
        successCount: 1,
        skippedCount: 1,
        errors: [],
        protected: false,
      };
    },
  });
  await new Promise((r) => adminServer.listen(0, "127.0.0.1", r));
  const adminPort = adminServer.address().port;

  // Start IP-restricted Admin Server (rejects 127.0.0.1!)
  const lockedAdminServer = createStaticServer("admin.html", 0, true, {
    dataDir: tempDataDir,
    adminAllowedIps: "10.0.0.0/8",
  });
  await new Promise((r) => lockedAdminServer.listen(0, "127.0.0.1", r));
  const lockedAdminPort = lockedAdminServer.address().port;

  try {
    // --- Public Server Checks ---
    // 1. Public /data/products.json (Brotli, ETag, 304, no unknown, no javascript: URL, no raw)
    const pubProductsBr = await rawHttpRequest(publicPort, {
      path: "/data/products.json",
      headers: { "accept-encoding": "br" },
    });
    assert.equal(pubProductsBr.status, 200);
    assertSecurityHeaders(pubProductsBr.headers, "public /data/products.json");
    assert.equal(pubProductsBr.headers["content-encoding"], "br");
    const pubProductsJson = JSON.parse(brotliDecompressSync(pubProductsBr.body).toString("utf8"));
    assert.equal(pubProductsJson.items.length, 29, "unknown item must be excluded");
    assert.equal(pubProductsJson.items.some((it) => it.id === "ldxp-shop1:0"), false);
    const xssItem = pubProductsJson.items.find((it) => it.id === "ldxp-shop1:1");
    assert.equal(Object.hasOwn(xssItem, "url"), false, "javascript: URL must be stripped");
    assert.equal(Object.hasOwn(xssItem, "raw"), false);
    assert.equal(Object.hasOwn(xssItem, "descriptionText"), false);

    // Gzip + ETag comma-separated & stripped W/ matching -> 304
    const etag = pubProductsBr.headers.etag;
    assert.ok(etag);
    const bareEtag = etag.replace(/^W\//, "");
    const pubProducts304 = await rawHttpRequest(publicPort, {
      path: "/data/products.json",
      headers: { "if-none-match": `"other", ${bareEtag}` },
    });
    assert.equal(pubProducts304.status, 304);
    assertSecurityHeaders(pubProducts304.headers, "public 304");

    // HEAD request returns 200 with empty body
    const pubProductsHead = await rawHttpRequest(publicPort, {
      method: "HEAD",
      path: "/data/products.json",
      headers: { "accept-encoding": "gzip" },
    });
    assert.equal(pubProductsHead.status, 200);
    assert.equal(pubProductsHead.body.length, 0);

    // 2. Public /data/meta.json strict allowlist
    const pubMetaRes = await rawHttpRequest(publicPort, { path: "/data/meta.json" });
    assert.equal(pubMetaRes.status, 200);
    assertSecurityHeaders(pubMetaRes.headers, "public /data/meta.json");
    assert.deepEqual(JSON.parse(pubMetaRes.body.toString("utf8")), {
      generatedAt: "2026-12-25T00:00:00.000Z",
      itemCount: 30,
      sourceCount: 2,
    });

    // 3. Public /data/sources.json filtered & allowlisted & NOT 7-day cached
    const pubSourcesRes = await rawHttpRequest(publicPort, { path: "/data/sources.json" });
    assert.equal(pubSourcesRes.status, 200);
    assertSecurityHeaders(pubSourcesRes.headers, "public /data/sources.json");
    assert.match(pubSourcesRes.headers["cache-control"] || "", /max-age=30/);
    assert.doesNotMatch(pubSourcesRes.headers["cache-control"] || "", /604800/);
    const pubSourcesData = JSON.parse(pubSourcesRes.body.toString("utf8"));
    assert.equal(pubSourcesData.sources.length, 1);
    assert.deepEqual(pubSourcesData.sources[0], {
      id: "ldxp-shop1",
      name: "测试店铺",
      url: "https://wzyp.cn/shop/test1",
      adapter: "ldxp",
    });

    // 4. Static 405 Allow header is "GET, HEAD" & blocked dotfiles return 404
    const static405 = await rawHttpRequest(publicPort, { method: "DELETE", path: "/index.html" });
    assert.equal(static405.status, 405);
    assert.equal(static405.headers.allow, "GET, HEAD");
    assertSecurityHeaders(static405.headers, "static 405");

    const env404 = await rawHttpRequest(publicPort, { path: "/.env" });
    assert.equal(env404.status, 404);
    assertSecurityHeaders(env404.headers, "env 404");

    // 5. Malformed percent-encoding returns 400 (never hangs!)
    const badUriRes = await rawHttpRequest(publicPort, { path: "/%E0%A4%A" });
    assert.equal(badUriRes.status, 404); // Not in PUBLIC_STATIC_PATHS -> cleanly 404 without throwing!
    const badAdminParam = await rawHttpRequest(adminPort, {
      method: "PATCH",
      path: "/api/sources/%E0%A4%A",
      headers: {
        "x-admin-token": ADMIN_SECRET,
        "content-type": "application/json",
      },
      body: JSON.stringify({ core: true }),
    });
    assert.equal(badAdminParam.status, 400);

    // 6. Host-aware SSR & Open Redirect / Cache Poisoning defense
    const codexSsr = await rawHttpRequest(publicPort, {
      path: "/",
      headers: { host: "codex.jiuge.space", "accept-encoding": "gzip" },
    });
    assert.equal(codexSsr.status, 200);
    assertSecurityHeaders(codexSsr.headers, "codex SSR");
    assert.match(codexSsr.headers.vary || "", /Host/i);
    const codexHtml = codexSsr.headers["content-encoding"] === "gzip"
      ? gunzipSync(codexSsr.body).toString("utf8")
      : codexSsr.body.toString("utf8");
    assert.match(codexHtml, /<title id="documentTitle">Codex 比价<\/title>/);
    assert.match(codexHtml, /<aside class="gemini-tip-widget" id="geminiTipWidget" hidden/);

    const grokSsr = await rawHttpRequest(publicPort, {
      path: "/",
      headers: { host: "grok.jiuge.space" },
    });
    assert.equal(grokSsr.status, 200);
    assert.match(grokSsr.body.toString("utf8"), /<title id="documentTitle">Grok 比价<\/title>/);
    assert.match(grokSsr.body.toString("utf8"), /<aside class="gemini-tip-widget" id="geminiTipWidget" hidden/);

    // Poisoning attempt via X-Forwarded-Host must be ignored
    const geminiPoisonAttempt = await rawHttpRequest(publicPort, {
      path: "/",
      headers: {
        host: "gemini.jiuge.space",
        "x-forwarded-host": "codex.jiuge.space",
      },
    });
    assert.equal(geminiPoisonAttempt.status, 200);
    const geminiHtml = geminiPoisonAttempt.body.toString("utf8");
    assert.match(geminiHtml, /<title id="documentTitle">Gemini 比价<\/title>/);
    assert.doesNotMatch(geminiHtml, /id="geminiTipWidget" hidden/);

    // Legacy redirect allowed for *.jiuge.space, blocked for evil.com
    const validRedirect = await rawHttpRequest(publicPort, {
      path: "/?mode=grok&type=super",
      headers: { host: "gemini.jiuge.space" },
    });
    assert.equal(validRedirect.status, 302);
    assert.equal(validRedirect.headers.location, "https://grok.jiuge.space/?type=super");
    assertSecurityHeaders(validRedirect.headers, "302 redirect");

    const evilRedirect = await rawHttpRequest(publicPort, {
      path: "/?mode=codex",
      headers: { host: "gemini.evil.com" },
    });
    assert.equal(evilRedirect.status, 200, "Must NOT redirect for non-jiuge.space host");

    // 7. Public POST /api/recommendations: DoS 413, bad JSON 400, wrong Content-Type 415, rate limit BEFORE body
    clearRateLimitsForTesting();
    const wrongCtRec = await rawHttpRequest(publicPort, {
      method: "POST",
      path: "/api/recommendations",
      headers: { "content-type": "text/plain", "cf-connecting-ip": "198.51.100.10" },
      body: JSON.stringify({ url: "https://example.com/", _t: Date.now() - 5000 }),
    });
    assert.equal(wrongCtRec.status, 415);

    const oversizedPayload = JSON.stringify({ url: "https://example.com/", pad: "x".repeat(20 * 1024) });
    // Chunked (no Content-Length) oversized body -> 413
    const tooLargeChunked = await rawHttpRequest(publicPort, {
      method: "POST",
      path: "/api/recommendations",
      headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.11" },
      body: oversizedPayload,
    });
    assert.equal(tooLargeChunked.status, 413);

    // Explicit oversized Content-Length -> rejected upfront with 413
    const tooLargeCl = await rawHttpRequest(publicPort, {
      method: "POST",
      path: "/api/recommendations",
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(oversizedPayload)),
        "cf-connecting-ip": "198.51.100.11",
      },
      body: oversizedPayload,
    });
    assert.equal(tooLargeCl.status, 413);

    const badJsonRec = await rawHttpRequest(publicPort, {
      method: "POST",
      path: "/api/recommendations",
      headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.12" },
      body: "{not valid json",
    });
    assert.equal(badJsonRec.status, 400);
    assert.equal(JSON.parse(badJsonRec.body.toString("utf8")).message, "Invalid JSON body");

    const validRec = await rawHttpRequest(publicPort, {
      method: "POST",
      path: "/api/recommendations",
      headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.13" },
      body: JSON.stringify({ url: "https://example.com/shop", _hp: "", _t: Date.now() - 5000 }),
    });
    assert.equal(validRec.status, 200);

    // Immediate second request from same IP hits 429 BEFORE reading oversized body!
    const rateLimitedOversized = await rawHttpRequest(publicPort, {
      method: "POST",
      path: "/api/recommendations",
      headers: { "content-type": "application/json", "cf-connecting-ip": "198.51.100.13" },
      body: "x".repeat(20 * 1024),
    });
    assert.equal(rateLimitedOversized.status, 429, "Rate limit must run BEFORE body read");

    // --- Admin Server Access Control & CSRF Checks ---
    // 8. IP Allowlist rejection (403)
    const ipDenied = await rawHttpRequest(lockedAdminPort, { path: "/api/refresh" });
    assert.equal(ipDenied.status, 403);
    assertSecurityHeaders(ipDenied.headers, "admin IP denied 403");

    // 9. ADMIN_TOKEN checks
    const adminIndexNoToken = await rawHttpRequest(adminPort, { path: "/" });
    assert.equal(adminIndexNoToken.status, 200, "GET / must return 200 even when ADMIN_TOKEN is set");
    assertSecurityHeaders(adminIndexNoToken.headers, "admin /");

    const adminApiNoToken = await rawHttpRequest(adminPort, { path: "/api/refresh" });
    assert.equal(adminApiNoToken.status, 401);
    assertSecurityHeaders(adminApiNoToken.headers, "admin 401");

    const adminDataNoToken = await rawHttpRequest(adminPort, { path: "/data/products.json" });
    assert.equal(adminDataNoToken.status, 401);

    const adminWrongToken = await rawHttpRequest(adminPort, {
      path: "/api/refresh",
      headers: { authorization: "Bearer wrong-token" },
    });
    assert.equal(adminWrongToken.status, 401);

    const adminBearerOk = await rawHttpRequest(adminPort, {
      path: "/api/refresh",
      headers: { authorization: `Bearer ${ADMIN_SECRET}` },
    });
    assert.equal(adminBearerOk.status, 200);

    // Admin slim /data/products.json with X-Admin-Token
    const adminProductsRes = await rawHttpRequest(adminPort, {
      path: "/data/products.json",
      headers: { "x-admin-token": ADMIN_SECRET, "accept-encoding": "br" },
    });
    assert.equal(adminProductsRes.status, 200);
    assert.equal(adminProductsRes.headers["cache-control"], "no-cache");
    const adminProductsData = JSON.parse(
      (adminProductsRes.headers["content-encoding"] === "br"
        ? brotliDecompressSync(adminProductsRes.body)
        : adminProductsRes.body).toString("utf8"),
    );
    assert.equal(adminProductsData.items.length, 30, "Admin products keeps unknown items");
    assert.equal(Object.hasOwn(adminProductsData.items[0], "raw"), false);
    assert.equal(Object.hasOwn(adminProductsData.items[0], "descriptionText"), false);
    assert.equal(adminProductsData.items[0].sourceCategory, "AI会员");
    assert.equal(Object.hasOwn(adminProductsData.items[1], "url"), false, "Admin products also strips javascript: URLs");

    // 10. Admin CSRF protections
    const csrfSecFetch = await rawHttpRequest(adminPort, {
      method: "POST",
      path: "/api/refresh-settings",
      headers: {
        "x-admin-token": ADMIN_SECRET,
        "content-type": "application/json",
        "sec-fetch-site": "cross-site",
      },
      body: JSON.stringify({ intervalMinutes: 30 }),
    });
    assert.equal(csrfSecFetch.status, 403);

    const csrfBadOrigin = await rawHttpRequest(adminPort, {
      method: "POST",
      path: "/api/refresh-settings",
      headers: {
        "x-admin-token": ADMIN_SECRET,
        "content-type": "application/json",
        origin: "https://evil.attacker.example",
      },
      body: JSON.stringify({ intervalMinutes: 30 }),
    });
    assert.equal(csrfBadOrigin.status, 403);

    const csrfBadReferer = await rawHttpRequest(adminPort, {
      method: "POST",
      path: "/api/refresh-settings",
      headers: {
        "x-admin-token": ADMIN_SECRET,
        "content-type": "application/json",
        referer: "https://evil.attacker.example/exploit.html",
      },
      body: JSON.stringify({ intervalMinutes: 30 }),
    });
    assert.equal(csrfBadReferer.status, 403);

    const csrfTextPlain = await rawHttpRequest(adminPort, {
      method: "POST",
      path: "/api/sources",
      headers: {
        "x-admin-token": ADMIN_SECRET,
        "content-type": "text/plain",
      },
      body: JSON.stringify({ name: "Evil", adapter: "dujiao", url: "https://example.com/" }),
    });
    assert.equal(csrfTextPlain.status, 415);

    // Bodyless POST /api/refresh with browser Origin but missing X-Requested-With -> 403
    const csrfBodylessMissingXrw = await rawHttpRequest(adminPort, {
      method: "POST",
      path: "/api/refresh",
      headers: {
        "x-admin-token": ADMIN_SECRET,
        origin: `http://127.0.0.1:${adminPort}`,
        "sec-fetch-site": "same-origin",
      },
    });
    assert.equal(csrfBodylessMissingXrw.status, 403);

    // Same bodyless POST /api/refresh WITH X-Requested-With -> 200 AND verifies nextRefreshAt drift fix!
    const refreshStart = Date.now();
    const refreshOk = await rawHttpRequest(adminPort, {
      method: "POST",
      path: "/api/refresh",
      headers: {
        "x-admin-token": ADMIN_SECRET,
        origin: `http://127.0.0.1:${adminPort}`,
        "sec-fetch-site": "same-origin",
        "x-requested-with": "fetch",
      },
    });
    assert.equal(refreshOk.status, 200);
    const refreshPayload = JSON.parse(refreshOk.body.toString("utf8"));
    const nextRefreshMs = new Date(refreshPayload.nextRefreshAt).getTime();
    assert.ok(mockRefreshFinishAt >= refreshStart + 100);
    assert.ok(
      nextRefreshMs >= mockRefreshFinishAt + refreshPayload.intervalMs - 50,
      `nextRefreshAt (${refreshPayload.nextRefreshAt}) must be computed AFTER refresh finishes, not before`,
    );

    // 11. Admin addSource SSRF validation
    for (const badSource of [
      { name: "File", adapter: "dujiao", url: "file:///etc/passwd" },
      { name: "Loopback", adapter: "dujiao", url: "http://127.0.0.1:49174/" },
      { name: "IPv6Loopback", adapter: "dujiao", url: "http://[::1]:49174/" },
      { name: "PrivateApiBase", adapter: "dujiao", url: "https://example.com/", apiBase: "http://169.254.169.254/" },
    ]) {
      const badRes = await rawHttpRequest(adminPort, {
        method: "POST",
        path: "/api/sources",
        headers: {
          "x-admin-token": ADMIN_SECRET,
          "content-type": "application/json",
        },
        body: JSON.stringify(badSource),
      });
      assert.equal(badRes.status, 400, `addSource must reject SSRF payload: ${badSource.name}`);
    }

    const goodSourceRes = await rawHttpRequest(adminPort, {
      method: "POST",
      path: "/api/sources",
      headers: {
        "x-admin-token": ADMIN_SECRET,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        name: "Valid Shop",
        adapter: "dujiao",
        url: "https://valid-shop.example.com/",
        apiBase: "https://api.valid-shop.example.com/",
      }),
    });
    assert.equal(goodSourceRes.status, 201);

    // 12. /api/stock-watch short-circuits when empty (doesn't read products.json!)
    await writeFile(join(tempDataDir, "stock-watch.json"), JSON.stringify({ version: 1, digestEnabled: false, lastDigestAt: null, items: [] }));
    await rm(join(tempDataDir, "products.json"));
    invalidatePublicCaches();
    const emptyWatchRes = await rawHttpRequest(adminPort, {
      path: "/api/stock-watch",
      headers: { "x-admin-token": ADMIN_SECRET },
    });
    assert.equal(emptyWatchRes.status, 200, "Empty /api/stock-watch must short-circuit without reading products.json");
    assert.deepEqual(JSON.parse(emptyWatchRes.body.toString("utf8")).items, []);
  } finally {
    clearRefreshTimerForTesting();
    await Promise.all([
      new Promise((r) => publicServer.close(r)),
      new Promise((r) => adminServer.close(r)),
      new Promise((r) => lockedAdminServer.close(r)),
    ]);
  }
} finally {
  clearRateLimitsForTesting();
  await rm(tempDataDir, { recursive: true, force: true });
}

console.log("All server security & performance tests passed!");
