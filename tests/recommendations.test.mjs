import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isPrivateOrSpecialIp,
  validatePublicUrl,
  fetchPageMetadata,
  checkRateLimit,
  recordSubmission,
  clearRateLimitsForTesting,
  getRateLimitMapSizeForTesting,
  MAX_IP_ENTRIES,
  readRecommendations,
  addRecommendation,
  updateRecommendationStatus,
  deleteRecommendation,
  extractMetadataFromHtml,
} from "../src/recommendations.mjs";

console.log("Testing recommendations module...");

const mockPublicLookup = async (hostname) => {
  if (hostname === "private.example.test") {
    return [{ address: "10.0.0.5", family: 4 }];
  }
  if (hostname === "ipv6-private.example.test") {
    return [{ address: "fd00::1234", family: 6 }];
  }
  if (hostname === "dual-mixed.example.test") {
    return [
      { address: "93.184.216.34", family: 4 },
      { address: "fe80::1", family: 6 },
    ];
  }
  if (hostname === "redirect-target.example.com") {
    return [{ address: "93.184.216.35", family: 4 }];
  }
  return [{ address: "93.184.216.34", family: 4 }];
};

// 1. IP checks for SSRF protection (IPv4 + IPv6)
assert.equal(isPrivateOrSpecialIp("127.0.0.1"), true, "127.0.0.1 should be private");
assert.equal(isPrivateOrSpecialIp("127.255.255.254"), true, "127.x.x.x should be private");
assert.equal(isPrivateOrSpecialIp("10.0.1.2"), true, "10.x.x.x should be private");
assert.equal(isPrivateOrSpecialIp("192.168.0.1"), true, "192.168.x.x should be private");
assert.equal(isPrivateOrSpecialIp("172.16.0.1"), true, "172.16.x.x should be private");
assert.equal(isPrivateOrSpecialIp("172.31.255.255"), true, "172.31.x.x should be private");
assert.equal(isPrivateOrSpecialIp("169.254.169.254"), true, "169.254.x.x (AWS metadata) should be private");
assert.equal(isPrivateOrSpecialIp("0.0.0.0"), true, "0.0.0.0 should be private");
assert.equal(isPrivateOrSpecialIp("198.18.0.154"), true, "198.18.0.0/15 benchmarking/Fake-IP should be private");
assert.equal(isPrivateOrSpecialIp("::1"), true, "::1 should be private");
assert.equal(isPrivateOrSpecialIp("[::1]"), true, "[::1] bracketed loopback should be private");
assert.equal(isPrivateOrSpecialIp("::"), true, ":: unspecified should be private");
assert.equal(isPrivateOrSpecialIp("[::]"), true, "[::] bracketed unspecified should be private");
assert.equal(isPrivateOrSpecialIp("0:0:0:0:0:0:0:1"), true, "expanded loopback should be private");
assert.equal(isPrivateOrSpecialIp("[0:0:0:0:0:0:0:1]"), true, "bracketed expanded loopback should be private");
assert.equal(isPrivateOrSpecialIp("fe80::1"), true, "fe80:: link-local should be private");
assert.equal(isPrivateOrSpecialIp("[fe80::1]"), true, "[fe80::1] link-local should be private");
assert.equal(isPrivateOrSpecialIp("fe80::1%eth0"), true, "scoped link-local should be private");
assert.equal(isPrivateOrSpecialIp("fc00::1"), true, "fc00:: unique local should be private");
assert.equal(isPrivateOrSpecialIp("[fc00::1]"), true, "[fc00::1] unique local should be private");
assert.equal(isPrivateOrSpecialIp("fd12:3456:789a::1"), true, "fd00::/8 unique local should be private");
assert.equal(isPrivateOrSpecialIp("::ffff:127.0.0.1"), true, "::ffff:127.0.0.1 should be private");
assert.equal(isPrivateOrSpecialIp("[::ffff:127.0.0.1]"), true, "[::ffff:127.0.0.1] should be private");
assert.equal(isPrivateOrSpecialIp("::ffff:7f00:1"), true, "::ffff:7f00:1 hex IPv4-mapped loopback should be private");
assert.equal(isPrivateOrSpecialIp("[::ffff:7f00:1]"), true, "[::ffff:7f00:1] should be private");
assert.equal(isPrivateOrSpecialIp("::ffff:169.254.169.254"), true, "mapped cloud metadata dotted should be private");
assert.equal(isPrivateOrSpecialIp("[::ffff:a9fe:a9fe]"), true, "mapped cloud metadata hex should be private");
assert.equal(isPrivateOrSpecialIp("::127.0.0.1"), true, "IPv4-compatible ::/96 should be private");
assert.equal(isPrivateOrSpecialIp("::7f00:1"), true, "IPv4-compatible hex ::/96 should be private");
assert.equal(isPrivateOrSpecialIp("64:ff9b::127.0.0.1"), true, "NAT64 64:ff9b::/96 dotted should be private");
assert.equal(isPrivateOrSpecialIp("[64:ff9b::7f00:1]"), true, "NAT64 64:ff9b::/96 hex should be private");
assert.equal(isPrivateOrSpecialIp("2002:7f00:1::"), true, "6to4 2002::/16 should be private");
assert.equal(isPrivateOrSpecialIp("2001:0000::1"), true, "Teredo 2001:0000::/32 should be private");
assert.equal(isPrivateOrSpecialIp("ff02::1"), true, "multicast ff00::/8 should be private");
assert.equal(isPrivateOrSpecialIp("100::1"), true, "discard 100::/64 should be private");
assert.equal(isPrivateOrSpecialIp("2001:db8::1"), true, "documentation 2001:db8::/32 should be private");

// Public IPv4 & IPv6 IPs should pass
assert.equal(isPrivateOrSpecialIp("8.8.8.8"), false, "8.8.8.8 should be public");
assert.equal(isPrivateOrSpecialIp("1.1.1.1"), false, "1.1.1.1 should be public");
assert.equal(isPrivateOrSpecialIp("114.114.114.114"), false, "114.114.114.114 should be public");
assert.equal(isPrivateOrSpecialIp("2606:4700:4700::1111"), false, "Cloudflare IPv6 should be public");
assert.equal(isPrivateOrSpecialIp("[2001:4860:4860::8888]"), false, "Google IPv6 bracketed should be public");
assert.equal(isPrivateOrSpecialIp("::ffff:8.8.8.8"), false, "IPv4-mapped public IPv4 should be public");
assert.equal(isPrivateOrSpecialIp("::ffff:0808:0808"), false, "IPv4-mapped hex public IPv4 should be public");

// 2. URL validation & SSRF protection
await assert.rejects(
  async () => await validatePublicUrl("javascript:alert(1)", { lookup: mockPublicLookup }),
  /仅支持 HTTP 或 HTTPS 链接/,
  "Should reject javascript scheme",
);
await assert.rejects(
  async () => await validatePublicUrl("data:text/html,test", { lookup: mockPublicLookup }),
  /仅支持 HTTP 或 HTTPS 链接/,
  "Should reject data scheme",
);
await assert.rejects(
  async () => await validatePublicUrl("file:///etc/passwd", { lookup: mockPublicLookup }),
  /仅支持 HTTP 或 HTTPS 链接/,
  "Should reject file scheme",
);
await assert.rejects(
  async () => await validatePublicUrl("http://127.0.0.1/admin", { lookup: mockPublicLookup }),
  /禁止提交内网或保留 IP 地址/,
  "Should reject loopback IP",
);
await assert.rejects(
  async () => await validatePublicUrl("http://localhost:49174/", { lookup: mockPublicLookup }),
  /禁止提交内网或本地主机地址/,
  "Should reject localhost",
);
await assert.rejects(
  async () => await validatePublicUrl("http://foo.localhost:49174/", { lookup: mockPublicLookup }),
  /禁止提交内网或本地主机地址/,
  "Should reject *.localhost",
);
await assert.rejects(
  async () => await validatePublicUrl("http://localhost.:49174/", { lookup: mockPublicLookup }),
  /禁止提交内网或本地主机地址/,
  "Should reject trailing-dot localhost.",
);
await assert.rejects(
  async () => await validatePublicUrl("http://sub.localhost./", { lookup: mockPublicLookup }),
  /禁止提交内网或本地主机地址/,
  "Should reject trailing-dot sub.localhost.",
);
await assert.rejects(
  async () => await validatePublicUrl("http://169.254.169.254/latest/meta-data", { lookup: mockPublicLookup }),
  /禁止提交内网或保留 IP 地址/,
  "Should reject cloud metadata",
);

// IPv6 SSRF URL bypasses (all must be rejected!)
for (const ipv6SsrfUrl of [
  "http://[::1]:49174/",
  "http://[::]:49174/",
  "http://[::ffff:127.0.0.1]:49174/",
  "http://[::ffff:7f00:1]:49174/",
  "http://[::ffff:169.254.169.254]/latest/meta-data",
  "http://[fe80::1]/",
  "http://[fc00::1]/",
  "http://[fd00::1]/",
  "http://[0:0:0:0:0:0:0:1]:49174/",
  "http://[64:ff9b::127.0.0.1]/",
  "http://[2002:7f00:1::]/",
  "http://[2001:0000::1]/",
  "http://[2001:db8::1]/",
  "http://[ff02::1]/",
  "http://[100::1]/",
  "http://[::127.0.0.1]/",
  "http://0x7f000001/",
  "http://2130706433/",
]) {
  await assert.rejects(
    async () => await validatePublicUrl(ipv6SsrfUrl, { lookup: mockPublicLookup }),
    /禁止提交内网或保留 IP 地址/,
    `Should reject IPv6 SSRF URL: ${ipv6SsrfUrl}`,
  );
}

// DNS resolving to private or mixed-private IPs must be rejected
await assert.rejects(
  async () => await validatePublicUrl("https://private.example.test/", { lookup: mockPublicLookup }),
  /已被系统拦截/,
);
await assert.rejects(
  async () => await validatePublicUrl("https://ipv6-private.example.test/", { lookup: mockPublicLookup }),
  /已被系统拦截/,
);
await assert.rejects(
  async () => await validatePublicUrl("https://dual-mixed.example.test/", { lookup: mockPublicLookup }),
  /已被系统拦截/,
);

// Valid public URL with deterministic mock DNS lookup (works offline / under Fake-IP TUN!)
const validResult = await validatePublicUrl("https://example.com/shop/item?id=123", {
  lookup: mockPublicLookup,
});
assert.equal(validResult.valid, true);
assert.equal(validResult.ip, "93.184.216.34");
assert.equal(validResult.family, 4);
assert.equal(validResult.url.protocol, "https:");
assert.equal(validResult.url.hostname, "example.com");
assert.equal(validResult.protocol, "https:");
assert.equal(validResult.hostname, "example.com");

// 2b. DNS Rebinding Pinning, Redirect SSRF blocking, Byte Cap & Concurrency Cap in fetchPageMetadata
{
  const observedLookups = [];
  const createMockRequestFn = (responses) => {
    let callIdx = 0;
    return (reqOpts, onResponse) => {
      const req = new EventEmitter();
      req.destroyed = false;
      req.destroy = (err) => {
        req.destroyed = true;
        if (err) queueMicrotask(() => req.emit("error", err));
      };
      req.end = () => {
        // Verify custom lookup callback works in both { all: false } and { all: true } modes
        reqOpts.lookup(reqOpts.hostname, { all: false }, (err, ip, family) => {
          assert.equal(err, null);
          observedLookups.push({ host: reqOpts.hostname, mode: "single", ip, family });
        });
        reqOpts.lookup(reqOpts.hostname, { all: true }, (err, list) => {
          assert.equal(err, null);
          assert.equal(Array.isArray(list), true);
          observedLookups.push({ host: reqOpts.hostname, mode: "all", ip: list[0].address, family: list[0].family });
        });

        const spec = responses[callIdx++];
        const res = new EventEmitter();
        res.statusCode = spec.status;
        res.headers = spec.headers || {};
        res.destroyed = false;
        res.resume = () => {};
        res.destroy = () => {
          res.destroyed = true;
          queueMicrotask(() => res.emit("close"));
        };
        queueMicrotask(() => {
          onResponse(res);
          if (spec.body) {
            for (const chunk of Array.isArray(spec.body) ? spec.body : [spec.body]) {
              if (res.destroyed) break;
              res.emit("data", Buffer.from(chunk));
            }
          }
          if (!res.destroyed) res.emit("end");
        });
      };
      return req;
    };
  };

  // Pinning + valid redirect to another public host
  const redirectMeta = await fetchPageMetadata("https://example.com/start", {
    lookup: mockPublicLookup,
    requestFn: createMockRequestFn([
      { status: 302, headers: { location: "https://redirect-target.example.com/final" } },
      {
        status: 200,
        body: "<html><head><title>Redirected Shop</title><meta name='description' content='Safe'></head></html>",
      },
    ]),
  });
  assert.equal(redirectMeta.title, "Redirected Shop");
  assert.equal(redirectMeta.description, "Safe");
  assert.equal(observedLookups[0].ip, "93.184.216.34");
  assert.equal(observedLookups[1].ip, "93.184.216.34");
  assert.equal(observedLookups[2].ip, "93.184.216.35");

  // Redirect to internal IPv6 SSRF target must be blocked!
  const ssrfRedirectMeta = await fetchPageMetadata("https://example.com/start", {
    lookup: mockPublicLookup,
    requestFn: createMockRequestFn([
      { status: 302, headers: { location: "http://[::1]:49174/api/recommendations" } },
      { status: 200, body: "<title>SECRET ADMIN</title>" },
    ]),
  });
  assert.equal(ssrfRedirectMeta.title, "");
  assert.match(ssrfRedirectMeta.fetchError || "", /禁止提交内网或保留 IP 地址/);

  // Byte cap enforcement
  const bigFiller = "A".repeat(400 * 1024);
  const cappedMeta = await fetchPageMetadata("https://example.com/big", {
    lookup: mockPublicLookup,
    maxBytes: 1024,
    requestFn: createMockRequestFn([
      { status: 200, body: [`<html><head><title>Capped Title</title></head><body>`, bigFiller, `</body></html>`] },
    ]),
  });
  assert.equal(cappedMeta.title, "Capped Title");

  // Concurrency cap enforcement
  let releasePending;
  const pendingGate = new Promise((r) => { releasePending = r; });
  const slowRequestFn = (_reqOpts, onResponse) => {
    const req = new EventEmitter();
    req.destroy = () => {};
    req.end = () => {
      pendingGate.then(() => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = {};
        res.resume = () => {};
        res.destroy = () => {};
        onResponse(res);
        res.emit("data", Buffer.from("<title>Slow OK</title>"));
        res.emit("end");
      });
    };
    return req;
  };
  const inFlight1 = fetchPageMetadata("https://example.com/slow1", {
    lookup: mockPublicLookup,
    maxConcurrent: 1,
    requestFn: slowRequestFn,
  });
  // Allow inFlight1 to enter active section
  await new Promise((r) => setTimeout(r, 10));
  const rejectedConcurrent = await fetchPageMetadata("https://example.com/slow2", {
    lookup: mockPublicLookup,
    maxConcurrent: 1,
    requestFn: slowRequestFn,
  });
  assert.match(rejectedConcurrent.fetchError || "", /并发/);
  releasePending();
  const finished1 = await inFlight1;
  assert.equal(finished1.title, "Slow OK");

  // Per-hop timeout enforcement
  const hangingRequestFn = () => {
    const req = new EventEmitter();
    req.destroy = (err) => {
      if (err) queueMicrotask(() => req.emit("error", err));
    };
    req.end = () => {};
    return req;
  };
  const timedOut = await fetchPageMetadata("https://example.com/hang", {
    lookup: mockPublicLookup,
    timeoutMs: 40,
    requestFn: hangingRequestFn,
  });
  assert.match(timedOut.fetchError || "", /timeout/i);
}

// 3. Rate limiting & bounded ipMap eviction
clearRateLimitsForTesting();
const testIp = "203.0.113.42";
const now = 10000000;

// First submission
assert.equal(checkRateLimit(testIp, now).allowed, true);
recordSubmission(testIp, now);

// Consecutive submission within 30s
const tooFast = checkRateLimit(testIp, now + 5000);
assert.equal(tooFast.allowed, false);
assert.match(tooFast.reason, /提交过于频繁/);

// Second submission after 31s
assert.equal(checkRateLimit(testIp, now + 31000).allowed, true);
recordSubmission(testIp, now + 31000);

// Third submission after another 31s
assert.equal(checkRateLimit(testIp, now + 62000).allowed, true);
recordSubmission(testIp, now + 62000);

// Fourth submission within the same hour
const exceeded = checkRateLimit(testIp, now + 95000);
assert.equal(exceeded.allowed, false);
assert.match(exceeded.reason, /已达到每小时提交次数上限/);

// After 1 hour, allowed again & expired entry evicted
assert.equal(checkRateLimit(testIp, now + 3600001).allowed, true);
assert.equal(getRateLimitMapSizeForTesting(), 0, "Expired IP entry should be evicted on check");

// Verify MAX_IP_ENTRIES cap
for (let i = 0; i < MAX_IP_ENTRIES + 50; i += 1) {
  recordSubmission(`198.51.${Math.floor(i / 256)}.${i % 256}`, now + i);
}
assert.ok(
  getRateLimitMapSizeForTesting() <= MAX_IP_ENTRIES,
  `ipMap size (${getRateLimitMapSizeForTesting()}) must not exceed ${MAX_IP_ENTRIES}`,
);
clearRateLimitsForTesting();

// 4. Persistence, CRUD & item cap in temporary file
const tempDir = await mkdtemp(join(tmpdir(), "rec-test-"));
const tempFile = join(tempDir, "recommendations.json");

try {
  // Empty file initially
  const initial = await readRecommendations(tempFile);
  assert.deepEqual(initial, { version: 1, items: [] });

  // Add recommendation
  const added = await addRecommendation(tempFile, {
    url: "https://shop.example.com/products/1",
    clientIp: "1.2.3.4",
    userAgent: "Mozilla/5.0",
    title: "优质测试店铺",
    description: "全网最低价",
  });
  assert.ok(added.id);
  assert.equal(added.url, "https://shop.example.com/products/1");
  assert.equal(added.domain, "shop.example.com");
  assert.equal(added.title, "优质测试店铺");
  assert.equal(added.status, "pending");

  const stored = await readRecommendations(tempFile);
  assert.equal(stored.items.length, 1);
  assert.equal(stored.items[0].id, added.id);

  // Update status to accepted
  const updated = await updateRecommendationStatus(tempFile, added.id, "accepted");
  assert.equal(updated.status, "accepted");

  // Invalid status should reject
  await assert.rejects(
    async () => await updateRecommendationStatus(tempFile, added.id, "invalid_status"),
    /无效的状态/,
  );

  // Delete recommendation
  const removed = await deleteRecommendation(tempFile, added.id);
  assert.equal(removed.id, added.id);

  const afterDelete = await readRecommendations(tempFile);
  assert.equal(afterDelete.items.length, 0);

  // Cap test: drops oldest handled item before pending items
  const r1 = await addRecommendation(tempFile, { url: "https://shop1.example.com/" }, { maxItems: 3 });
  await updateRecommendationStatus(tempFile, r1.id, "ignored");
  const r2 = await addRecommendation(tempFile, { url: "https://shop2.example.com/" }, { maxItems: 3 });
  const r3 = await addRecommendation(tempFile, { url: "https://shop3.example.com/" }, { maxItems: 3 });
  const r4 = await addRecommendation(tempFile, { url: "https://shop4.example.com/" }, { maxItems: 3 });
  const capped = await readRecommendations(tempFile);
  assert.equal(capped.items.length, 3);
  assert.deepEqual(
    capped.items.map((it) => it.id),
    [r4.id, r3.id, r2.id],
    "Oldest handled (ignored) recommendation should be dropped first when cap is exceeded",
  );
} finally {
  await rm(tempDir, { recursive: true, force: true });
}

// 5. HTML metadata extraction
const htmlSample = `
<!DOCTYPE html>
<html>
<head>
  <title>优选小店 &amp; 极速充值 - Codex Shop</title>
  <meta name="description" content="全网最优惠的Plus会员代充服务 &quot;诚信为本&quot;">
</head>
<body><h1>Shop</h1></body>
</html>
`;
const extracted = extractMetadataFromHtml(htmlSample);
assert.equal(extracted.title, "优选小店 & 极速充值 - Codex Shop");
assert.equal(extracted.description, '全网最优惠的Plus会员代充服务 "诚信为本"');

// OG Description fallback test
const ogHtml = `
<html>
<head>
  <title>OpenGraph Shop</title>
  <meta property="og:description" content="OG描述测试">
</head>
</html>
`;
const ogExtracted = extractMetadataFromHtml(ogHtml);
assert.equal(ogExtracted.title, "OpenGraph Shop");
assert.equal(ogExtracted.description, "OG描述测试");

// 6. End-to-End HTTP Server Integration Test (deterministic offline DNS lookup)
const httpTempDir = await mkdtemp(join(tmpdir(), "rec-http-test-"));
const httpRecFile = join(httpTempDir, "recommendations.json");

try {
  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, "http://127.0.0.1");
    const sendJson = (status, payload) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };

    if (req.method === "POST" && urlObj.pathname === "/api/recommendations") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");

      // Honeypot
      if (body._hp && String(body._hp).trim()) {
        sendJson(200, { ok: true });
        return;
      }

      // Timing
      const renderTime = Number(body._t);
      if (!renderTime || Date.now() - renderTime < 1500) {
        sendJson(400, { message: "提交过快，请稍后重试" });
        return;
      }

      // URL validation & SSRF
      try {
        const validated = await validatePublicUrl(String(body.url || ""), { lookup: mockPublicLookup });
        const newEntry = await addRecommendation(httpRecFile, {
          url: validated.href,
          clientIp: "127.0.0.1",
          userAgent: "TestAgent",
          title: "测试标题",
          description: "测试描述",
        });
        sendJson(200, { ok: true, id: newEntry.id });
      } catch (err) {
        sendJson(400, { message: err.message });
      }
      return;
    }

    if (req.method === "GET" && urlObj.pathname === "/api/recommendations") {
      const data = await readRecommendations(httpRecFile);
      sendJson(200, data);
      return;
    }

    const recMatch = urlObj.pathname.match(/^\/api\/recommendations\/([^/]+)$/);
    if (req.method === "PATCH" && recMatch) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      try {
        const updated = await updateRecommendationStatus(httpRecFile, decodeURIComponent(recMatch[1]), body.status);
        sendJson(200, { item: updated });
      } catch (err) {
        sendJson(err.statusCode || 400, { message: err.message });
      }
      return;
    }

    if (req.method === "DELETE" && recMatch) {
      try {
        const removed = await deleteRecommendation(httpRecFile, decodeURIComponent(recMatch[1]));
        sendJson(200, { removed });
      } catch (err) {
        sendJson(err.statusCode || 400, { message: err.message });
      }
      return;
    }

    sendJson(404, { message: "Not Found" });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  // Test 6.1: Honeypot drop
  const hpRes = await fetch(`${baseUrl}/api/recommendations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: "https://example.com/honeypot",
      _hp: "bot-payload",
      _t: Date.now() - 5000,
    }),
  });
  assert.equal(hpRes.status, 200);
  const hpData = await hpRes.json();
  assert.equal(hpData.ok, true);
  const hpSaved = await readRecommendations(httpRecFile);
  assert.equal(hpSaved.items.length, 0, "Honeypot submission must NOT be stored");

  // Test 6.2: Automated timing check (<1500ms)
  const timingRes = await fetch(`${baseUrl}/api/recommendations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: "https://example.com/timing",
      _hp: "",
      _t: Date.now() - 500,
    }),
  });
  assert.equal(timingRes.status, 400);

  // Test 6.3: SSRF blocked (IPv4 & IPv6)
  for (const blockedUrl of ["http://127.0.0.1:8080/secret", "http://[::1]:49174/admin"]) {
    const ssrfRes = await fetch(`${baseUrl}/api/recommendations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: blockedUrl,
        _hp: "",
        _t: Date.now() - 5000,
      }),
    });
    assert.equal(ssrfRes.status, 400);
  }

  // Test 6.4: Valid submission
  const validRes = await fetch(`${baseUrl}/api/recommendations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: "https://example.com/good-shop",
      _hp: "",
      _t: Date.now() - 5000,
    }),
  });
  assert.equal(validRes.status, 200);
  const validData = await validRes.json();
  assert.ok(validData.id);

  // Test 6.5: Admin GET list
  const listRes = await fetch(`${baseUrl}/api/recommendations`);
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.items.length, 1);
  assert.equal(listData.items[0].id, validData.id);

  // Test 6.6: Admin PATCH status
  const patchRes = await fetch(`${baseUrl}/api/recommendations/${validData.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "accepted" }),
  });
  assert.equal(patchRes.status, 200);
  const patchData = await patchRes.json();
  assert.equal(patchData.item.status, "accepted");

  // Test 6.7: Admin DELETE
  const delRes = await fetch(`${baseUrl}/api/recommendations/${validData.id}`, {
    method: "DELETE",
  });
  assert.equal(delRes.status, 200);
  const finalList = await readRecommendations(httpRecFile);
  assert.equal(finalList.items.length, 0);

  await new Promise((resolve) => server.close(resolve));
} finally {
  await rm(httpTempDir, { recursive: true, force: true });
}

console.log("All recommendation module tests passed!");
