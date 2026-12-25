import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

import {
  classifyProduct,
  matchManualOverride,
  normalize16688Product,
  normalizeAcgProduct,
  normalizeDujiaoProduct,
  normalizeLdxpProduct,
  sanitizeHttpUrl,
} from "../src/cleaning.mjs";
import {
  FallbackProxyContext,
  lookupDohIpv4,
  scrubErrorMessage,
  shouldProtectRefreshResult,
} from "../src/fallback-proxy.mjs";
import { writeJsonAtomic } from "../src/fs-atomic.mjs";
import {
  buildLdxpPlaywrightPayload,
  buildLocalWorkerArgs,
  buildSshWorkerCommand,
  fetchLdxpBatchViaPlaywright,
  fetchLdxpViaPlaywright,
  killActivePlaywrightWorkers,
  workerSource,
} from "../src/ldxp-playwright.mjs";
import {
  backfillHistoryFromBackups,
  updateWatchPriceHistory,
} from "../src/price-history.mjs";
import {
  disableDeadSources,
  isPrivateOrSpecialIp,
  reclassifyProductItem,
  requestJson,
  shouldDisableFailedSource,
} from "../src/refresh.mjs";
import {
  createStockWatchEntryFromUrl,
  findProductByUrl,
  normalizeProductUrl,
  processStockWatchNotifications,
  readStockWatch,
} from "../src/stock-watch.mjs";

const execFileAsync = promisify(execFile);
const root = new URL("../", import.meta.url);
const rules = JSON.parse(await readFile(new URL("data/rules.json", root), "utf8"));

// ============================================================================
// 1. Price History: backfill preservation, Set deduplication, async gunzip
// ============================================================================
{
  const tempDir = await mkdtemp(join(tmpdir(), "codex-history-fix-"));
  const backupDir = join(tempDir, "backups");
  const historyPath = join(tempDir, "price-history.json");
  try {
    await writeJsonAtomic(join(backupDir, "keep-marker.txt"), { ok: true }).catch(() => {});
    const { mkdir } = await import("node:fs/promises");
    await mkdir(backupDir, { recursive: true });

    const existingPoints = Array.from({ length: 10 }, (_, idx) => ({
      t: `2026-12-${String(14 + idx).padStart(2, "0")}T00:00:00.000Z`,
      p: 50 + idx,
      s: "in_stock",
      c: 5,
    }));

    // Existing watched item "sku-rich" already has 10 points (>= 8),
    // while "sku-new" has 1 point (< 8, triggers backfill).
    await writeJsonAtomic(historyPath, {
      version: 1,
      items: {
        "sku-rich": { points: existingPoints },
        "sku-new": {
          points: [
            { t: "2026-12-23T00:00:00.000Z", p: 25, s: "in_stock", c: 3 },
            // Out-of-order newer point to verify Set dedup catches earlier backup timestamps
            { t: "2026-12-24T00:00:00.000Z", p: 24, s: "in_stock", c: 2 },
          ],
        },
        "sku-unwatched": {
          points: [{ t: "2026-12-24T00:00:00.000Z", p: 99, s: "in_stock", c: 1 }],
        },
      },
    });

    // Write gzipped + plain backups including duplicate timestamp and expired >14d backup
    await writeFile(
      join(backupDir, "2026-12-01T00-00-00-000Z-products.json.gz"),
      gzipSync(JSON.stringify({
        items: [{ id: "sku-new", price: 1, stockStatus: "in_stock", stockCount: 1 }],
      })),
    );
    await writeFile(
      join(backupDir, "2026-12-21T00-00-00-000Z-products.json.gz"),
      gzipSync(JSON.stringify({
        items: [{ id: "sku-new", price: 30, stockStatus: "in_stock", stockCount: 8 }],
      })),
    );
    await writeFile(
      join(backupDir, "2026-12-23T00-00-00-000Z-products.json.gz"),
      gzipSync(JSON.stringify({
        items: [{ id: "sku-new", price: 25, stockStatus: "in_stock", stockCount: 3 }],
      })),
    );
    await writeFile(
      join(backupDir, "2026-12-22T00-00-00-000Z-products.json"),
      JSON.stringify({
        items: [{ id: "sku-new", price: 28, stockStatus: "low_stock", stockCount: 2 }],
      }),
    );

    const now = new Date("2026-12-25T05:00:00.000Z");
    const updated = await updateWatchPriceHistory({
      historyPath,
      backupDir: pathToFileURL(`${backupDir}/`),
      productIds: ["sku-rich", "sku-new"],
      products: [
        { id: "sku-rich", price: 62, stockStatus: "in_stock", stockCount: 4 },
        { id: "sku-new", price: 22, stockStatus: "in_stock", stockCount: 6 },
      ],
      now,
    });

    // P0 check: sku-rich MUST NOT be wiped when sku-new triggers backfill!
    assert.ok(updated.items["sku-rich"], "sku-rich history must be preserved");
    assert.equal(updated.items["sku-rich"].points.length, 11);
    assert.equal(updated.items["sku-rich"].points[0].p, 50);
    assert.equal(updated.items["sku-rich"].points[10].p, 62);

    // Unwatched item is pruned by updateWatchPriceHistory's single pruneHistory call
    assert.equal(updated.items["sku-unwatched"], undefined);

    // sku-new backfilled asynchronously from .gz + .json, deduplicated by timestamp Set, sorted chronologically, expired skipped
    assert.deepEqual(
      updated.items["sku-new"].points.map((pt) => [pt.t, pt.p]),
      [
        ["2026-12-21T00:00:00.000Z", 30],
        ["2026-12-22T00:00:00.000Z", 28],
        ["2026-12-23T00:00:00.000Z", 25],
        ["2026-12-24T00:00:00.000Z", 24],
        ["2026-12-25T05:00:00.000Z", 22],
      ],
    );

    // Direct backfillHistoryFromBackups call also preserves unrelated existing series
    const directFilled = await backfillHistoryFromBackups({
      history: {
        version: 1,
        items: {
          "sku-rich": { points: existingPoints },
        },
      },
      backupDir: pathToFileURL(`${backupDir}/`),
      productIds: ["sku-new"],
      now,
    });
    assert.equal(directFilled.items["sku-rich"].points.length, 10);
    assert.equal(directFilled.items["sku-new"].points.length, 3);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

// ============================================================================
// 2. Stock Watch: ENOENT vs parse throw, failed retry, query-string URLs
// ============================================================================
{
  const tempDir = await mkdtemp(join(tmpdir(), "codex-stockwatch-fix-"));
  try {
    const empty = await readStockWatch(join(tempDir, "missing.json"));
    assert.deepEqual(empty.items, []);

    const brokenPath = join(tempDir, "broken.json");
    await writeFile(brokenPath, "{not valid json");
    await assert.rejects(() => readStockWatch(brokenPath), SyntaxError);

    assert.equal(
      normalizeProductUrl("https://shop.example/goods?id=100&utm_source=x&sku=pro#sec"),
      "https://shop.example/goods?id=100&sku=pro",
    );
    assert.notEqual(
      normalizeProductUrl("https://shop.example/goods?id=100"),
      normalizeProductUrl("https://shop.example/goods?id=101"),
    );

    const p1 = { id: "s:100", title: "Pro A", sourceName: "Shop", price: 200, stockStatus: "in_stock", stockCount: 5, url: "https://shop.example/goods?id=100" };
    const p2 = { id: "s:101", title: "Pro B", sourceName: "Shop", price: 220, stockStatus: "in_stock", stockCount: 5, url: "https://shop.example/goods?id=101" };
    assert.equal(findProductByUrl([p1, p2], "https://shop.example/goods?id=101&utm_medium=wechat")?.id, "s:101");

    // Failed price_drop retry across unchanged products.json
    const watchPath = join(tempDir, "watch.json");
    const entry = createStockWatchEntryFromUrl({ products: [p1], url: p1.url, now: new Date("2026-12-25T00:00:00.000Z") });
    await writeJsonAtomic(watchPath, { version: 1, items: [entry] });
    const dropped = [{ ...p1, price: 160 }];

    await processStockWatchNotifications({
      watchPath,
      previousProducts: [p1],
      currentProducts: dropped,
      bridgeUrl: "http://127.0.0.1:5033/",
      target: "ops",
      now: new Date("2026-12-25T01:00:00.000Z"),
      fetchImpl: async () => new Response("error", { status: 502 }),
    });
    const savedFail = JSON.parse(await readFile(watchPath, "utf8"));
    assert.equal(savedFail.items[0].lastNotifyStatus, "failed");
    assert.equal(savedFail.items[0].pendingRetry.kind, "price_drop");

    let retried = false;
    await processStockWatchNotifications({
      watchPath,
      previousProducts: dropped,
      currentProducts: dropped,
      bridgeUrl: "http://127.0.0.1:5033/",
      target: "ops",
      now: new Date("2026-12-25T01:15:00.000Z"),
      fetchImpl: async (_url, opts) => {
        retried = JSON.parse(opts.body).text.includes("降价");
        return new Response("OK", { status: 200 });
      },
    });
    assert.equal(retried, true);
    const savedOk = JSON.parse(await readFile(watchPath, "utf8"));
    assert.equal(savedOk.items[0].lastNotifyStatus, "sent");
    assert.equal(savedOk.items[0].pendingRetry, undefined);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

// ============================================================================
// 3. Dead-Source 14-Day Auto-Disable & Attempted-Count Protective Cooldown
// ============================================================================
{
  const now = new Date("2026-12-25T05:00:00.000Z");
  assert.equal(
    shouldDisableFailedSource({
      message: "Proxy timeout (15s)",
      firstFailedAt: "2026-12-09T00:00:00.000Z",
      failedAt: "2026-12-25T04:00:00.000Z",
      lastSuccessAt: "2026-12-08T00:00:00.000Z",
      now,
    }),
    true,
  );
  assert.equal(
    disableDeadSources(
      [{ id: "spark", name: "Spark", adapter: "dujiao", enabled: true, url: "https://spark-zone.org/" }],
      {
        lastFailures: { spark: { at: "2026-12-25T03:57:54.000Z", message: "HTTP 521" } },
        lastSuccess: { spark: "2026-12-06T18:31:32.000Z" },
        now,
      },
    ).sources[0].enabled,
    false,
  );

  // 17 failed out of 47 attempted (36.2%) triggers protection; 17/90 (18.9%) did not!
  assert.equal(
    shouldProtectRefreshResult({
      previousItemCount: 2600,
      nextItemCount: 2200,
      sourceCount: 47,
      failureCount: 17,
      errors: [{ message: "HTTP 521" }],
    }),
    true,
  );
  assert.equal(
    shouldProtectRefreshResult({
      previousItemCount: 2600,
      nextItemCount: 2200,
      sourceCount: 90,
      failureCount: 17,
      errors: [{ message: "HTTP 521" }],
    }),
    false,
  );
}

// ============================================================================
// 4. Fallback Proxy: curl hardening, error scrubbing, DoH timeout
// ============================================================================
{
  const proxyCtx = new FallbackProxyContext({
    enabled: true,
    proxyUrl: "http://secretuser:secretpass@192.168.50.9:7898",
    requestAttempts: 2,
    retryDelayMs: 0,
    timeoutSec: 15,
  });

  const postArgs = proxyCtx.buildCurlArgs("https://shop.example/api", {
    method: "POST",
    body: "@/etc/passwd",
  });
  assert.equal(postArgs[postArgs.indexOf("--proto") + 1], "=http,https");
  assert.equal(postArgs[postArgs.indexOf("--proto-redir") + 1], "=http,https");
  assert.ok(postArgs.includes("--data-raw"), "curl must use --data-raw, never --data");
  assert.ok(!postArgs.includes("--data"), "curl must NEVER pass --data");

  // SSH fallback also uses --proto, --proto-redir, --data-raw and explicit timeout
  let capturedSshArgs = null;
  let capturedSshOpts = null;
  const sshCtx = new FallbackProxyContext({
    enabled: true,
    sshHost: "vps",
    requestAttempts: 1,
    retryDelayMs: 0,
    timeoutSec: 15,
  }, {
    execFileAsync: async (_cmd, args, opts) => {
      capturedSshArgs = args;
      capturedSshOpts = opts;
      return { stdout: '{"ok":true}\n__HTTP_STATUS__:200' };
    },
  });
  assert.deepEqual(
    await sshCtx.fetchJson("https://shop.example/api", { method: "POST", body: "@file" }),
    { ok: true },
  );
  assert.match(capturedSshArgs[1], /--proto.*=http,https/);
  assert.match(capturedSshArgs[1], /--proto-redir.*=http,https/);
  assert.match(capturedSshArgs[1], /--data-raw/);
  assert.ok(!capturedSshArgs[1].includes("'--data' "));
  assert.equal(capturedSshOpts.timeout, 20_000);
  assert.equal(capturedSshOpts.killSignal, "SIGKILL");

  // Scrubbed error messages NEVER leak proxy URL, credentials, LAN IP, or --connect-to
  const leakedErr = Object.assign(
    new Error(
      "Command failed: curl -sS -m 15 --connect-to acg.example:443:104.21.50.237:443 -x http://admin:pw@192.168.50.9:7898 https://acg.example/\ncurl: (28) Connection timed out after 15001 milliseconds",
    ),
    { stderr: "curl: (28) Connection timed out after 15001 milliseconds" },
  );
  const failingProxy = new FallbackProxyContext({
    enabled: true,
    proxyUrl: "http://admin:pw@192.168.50.9:7898",
    requestAttempts: 1,
    retryDelayMs: 0,
    timeoutSec: 15,
  }, {
    execFileAsync: async () => { throw leakedErr; },
    resolveDohIpv4: async () => null,
    wait: async () => {},
  });
  await assert.rejects(
    () => failingProxy.fetchJson("https://acg.example/"),
    (err) => {
      assert.equal(err.message, "Proxy timeout (15s)");
      assert.ok(!err.message.includes("192.168.50.9"));
      assert.ok(!err.message.includes("admin:pw"));
      assert.ok(!err.message.includes("--connect-to"));
      assert.ok(!err.message.includes("curl"));
      return true;
    },
  );

  // HTTP 521 scrubbed error preserves .status
  const http521Proxy = new FallbackProxyContext({
    enabled: true,
    proxyUrl: "http://192.168.50.9:7898",
    requestAttempts: 1,
    retryDelayMs: 0,
  }, {
    execFileAsync: async () => ({ stdout: "down\n__HTTP_STATUS__:521" }),
  });
  await assert.rejects(
    () => http521Proxy.fetchJson("https://spark-zone.org/"),
    (err) => err.message === "Proxy HTTP 521" && err.status === 521,
  );

  // General scrubErrorMessage strips internal IPs and proxy flags
  const scrubbed = scrubErrorMessage(
    "fetch failed via -x http://u:p@192.168.50.9:7898 --connect-to x:443:1.2.3.4:443 talking to 10.0.0.5:8080",
  );
  assert.ok(!scrubbed.includes("192.168.50.9"));
  assert.ok(!scrubbed.includes("u:p"));
  assert.ok(!scrubbed.includes("10.0.0.5"));
  assert.ok(!scrubbed.includes("--connect-to"));

  // lookupDohIpv4 aborts on timeout instead of hanging indefinitely
  let receivedSignal = null;
  const dohStart = Date.now();
  const dohIp = await lookupDohIpv4("slow.example", null, {
    timeoutMs: 80,
    fetchImpl: (_url, options) => new Promise((_resolve, reject) => {
      receivedSignal = options.signal;
      const keepAlive = setTimeout(() => reject(new Error("should have aborted earlier")), 5000);
      options.signal.addEventListener("abort", () => {
        clearTimeout(keepAlive);
        reject(options.signal.reason || new Error("aborted"));
      });
    }),
  });
  assert.equal(dohIp, null);
  assert.ok(receivedSignal, "lookupDohIpv4 must pass AbortSignal");
  assert.equal(receivedSignal.aborted, true);
  assert.ok(Date.now() - dohStart < 2000);
}

// ============================================================================
// 5. requestJson SSRF redirect blocking + cross-origin header stripping + body cancel
// ============================================================================
{
  // isPrivateOrSpecialIp thorough IPv4 & IPv6 coverage
  for (const blockedIp of [
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.50.39",
    "169.254.169.254",
    "100.64.0.1",
    "198.18.0.154",
    "0.0.0.0",
    "224.0.0.1",
    "[::1]",
    "::1",
    "::",
    "[::]",
    "[0:0:0:0:0:0:0:1]",
    "[::ffff:127.0.0.1]",
    "[::ffff:7f00:1]",
    "[::ffff:169.254.169.254]",
    "[::ffff:a9fe:a9fe]",
    "[64:ff9b::127.0.0.1]",
    "[64:ff9b::7f00:1]",
    "[fe80::1]",
    "[fe80::1%eth0]",
    "[fc00::1]",
    "[fd12:3456::1]",
    "[ff02::1]",
    "[100::1]",
    "[2001:db8::1]",
  ]) {
    assert.equal(isPrivateOrSpecialIp(blockedIp), true, `Expected ${blockedIp} to be private/special`);
  }
  for (const publicIp of ["8.8.8.8", "104.21.50.237", "1.1.1.1", "2606:4700:4700::1111", "[::ffff:8.8.8.8]"]) {
    assert.equal(isPrivateOrSpecialIp(publicIp), false, `Expected ${publicIp} to be public`);
  }

  // Test SSRF redirect blocking + NEVER falling back to proxy on SSRF block
  const secretServer = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ secret: "must-not-reach" }));
  });
  await new Promise((resolve) => secretServer.listen(0, "127.0.0.1", resolve));
  const secretPort = secretServer.address().port;

  let redirectLocation = `http://127.0.0.1:${secretPort}/secret`;
  const redirector = createServer((_req, res) => {
    res.writeHead(302, { location: redirectLocation });
    res.end("redirecting");
  });
  await new Promise((resolve) => redirector.listen(0, "127.0.0.1", resolve));
  const redirectorPort = redirector.address().port;

  let proxyCalledOnSsrf = false;
  const mockProxy = {
    enabled: true,
    fetchJson: async () => {
      proxyCalledOnSsrf = true;
      return { bypassed: true };
    },
  };

  try {
    for (const badTarget of [
      `http://127.0.0.1:${secretPort}/secret`,
      "http://[::1]:49174/api/recommendations",
      "http://[::ffff:127.0.0.1]:49174/api/recommendations",
      "http://169.254.169.254/latest/meta-data",
      "http://localhost:49174/",
      "file:///etc/passwd",
      "javascript:alert(1)",
    ]) {
      redirectLocation = badTarget;
      await assert.rejects(
        () => requestJson(`http://127.0.0.1:${redirectorPort}/start`, { fallbackProxy: mockProxy }),
        (err) => err.code === "SSRF_BLOCKED",
        `Expected redirect to ${badTarget} to be SSRF_BLOCKED`,
      );
    }
    assert.equal(proxyCalledOnSsrf, false, "SSRF-blocked redirects must never fall back to proxy");

    // Hostname resolving to private IP via DNS lookupFn is also blocked
    redirectLocation = "http://rebind.evil.example/internal";
    await assert.rejects(
      () => requestJson(`http://127.0.0.1:${redirectorPort}/start`, {
        fallbackProxy: mockProxy,
        lookupFn: async () => [{ address: "127.0.0.1", family: 4 }],
      }),
      (err) => err.code === "SSRF_BLOCKED",
    );
  } finally {
    redirector.close();
    secretServer.close();
  }

  // Cross-origin redirect strips cookie & authorization headers AND cancels unread redirect body
  const originalFetch = globalThis.fetch;
  let hop2Headers = null;
  let bodyCanceled = false;
  globalThis.fetch = async (targetUrl, init) => {
    if (String(targetUrl) === "https://origin-a.example/api") {
      return {
        status: 302,
        ok: false,
        headers: new Headers({ location: "https://origin-b.example/final" }),
        body: {
          cancel: async () => { bodyCanceled = true; },
        },
        text: async () => "",
      };
    }
    hop2Headers = init.headers;
    return {
      status: 200,
      ok: true,
      headers: new Headers({ "content-type": "application/json" }),
      text: async () => '{"ok":true}',
    };
  };
  try {
    const res = await requestJson("https://origin-a.example/api", {
      headers: {
        Cookie: "session=topsecret",
        Authorization: "Bearer supersecret",
        "X-Custom": "keep-me",
      },
      lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    assert.deepEqual(res, { ok: true });
    assert.equal(bodyCanceled, true, "Unread redirect response body should be canceled");
    assert.equal(hop2Headers.Cookie, undefined);
    assert.equal(hop2Headers.cookie, undefined);
    assert.equal(hop2Headers.Authorization, undefined);
    assert.equal(hop2Headers.authorization, undefined);
    assert.equal(hop2Headers["X-Custom"], "keep-me");
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// ============================================================================
// 6. Scraped javascript:/data:/vbscript: URL rejection + prototype-safe 16688 Map
// ============================================================================
{
  assert.equal(sanitizeHttpUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeHttpUrl("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(sanitizeHttpUrl("vbscript:msgbox(1)"), null);
  assert.equal(sanitizeHttpUrl("https://wzyp.cn/item/abc"), "https://wzyp.cn/item/abc");

  const safeShop = { id: "ldxp-safe", name: "SafeShop", url: "https://wzyp.cn/shop/safe", adapter: "ldxp" };
  const sanitizedItem = normalizeLdxpProduct({
    name: "ChatGPT Plus 成品号",
    price: 25,
    link: "javascript:alert(1)",
  }, safeShop, rules);
  assert.ok(sanitizedItem);
  assert.equal(sanitizedItem.url, "https://wzyp.cn/shop/safe");

  // Unsafe source.url is completely rejected
  const unsafeSourceItem = normalizeLdxpProduct({
    name: "ChatGPT Plus 成品号",
    price: 25,
    link: "javascript:alert(1)",
  }, { id: "ldxp-bad", name: "Bad", url: "javascript:alert(2)", adapter: "ldxp" }, rules);
  assert.equal(unsafeSourceItem, null);

  assert.equal(
    normalizeAcgProduct(
      { id: 1, name: "ChatGPT Plus 成品号", price: 20, stock: 5 },
      { id: "acg-bad", name: "Bad", url: "data:text/html,evil", adapter: "acg" },
      rules,
    ),
    null,
  );
  assert.equal(
    normalizeDujiaoProduct(
      { id: 1, title: "ChatGPT Plus 成品号", price: 20, stock: 5 },
      { id: "dujiao-bad", name: "Bad", url: "vbscript:evil", adapter: "dujiao" },
      rules,
    ),
    null,
  );

  // reclassifyProductItem drops items whose only URL is javascript:
  assert.equal(
    reclassifyProductItem({
      id: "x:1",
      title: "ChatGPT Plus 成品号",
      price: 25,
      url: "javascript:alert(1)",
      sourceUrl: "data:text/html,bad",
    }, rules),
    null,
  );

  // normalize16688Product uses Map cleanly and ignores prototype keys on plain object
  const catMap = new Map([["cat1", "Codex区"]]);
  const item16688 = normalize16688Product(
    { goods_no: "G1", goods_category_no: "cat1", name: "ChatGPT Plus 成品号", price: 25, stock_available_quantity: 3 },
    { id: "16688-t", name: "Shop", url: "https://www.16688.store/shop/S1", adapter: "16688" },
    rules,
    catMap,
  );
  assert.equal(item16688.sourceCategory, "Codex区");
  const protoSafe = normalize16688Product(
    { goods_no: "G2", goods_category_no: "constructor", name: "ChatGPT Plus 成品号", price: 25, stock_available_quantity: 3 },
    { id: "16688-t", name: "Shop", url: "https://www.16688.store/shop/S1", adapter: "16688" },
    rules,
    {},
  );
  assert.equal(protoSafe.sourceCategory, "");
}

// ============================================================================
// 7. Playwright Worker: headless default, mutex, batch context reuse, SSH IIFE syntax, cleanup
// ============================================================================
{
  const defaultPayload = buildLdxpPlaywrightPayload(
    { id: "s1", url: "https://wzyp.cn/shop/a", token: "a" },
    { id: "local", kind: "local" },
    {},
  );
  assert.equal(defaultPayload.headless, true);

  assert.ok(workerSource.includes("AbortSignal.timeout(15000)"), "workerSource must enforce 15s fetch timeout");
  assert.ok(workerSource.trim().startsWith("(async () => {"), "workerSource must wrap body in async IIFE");

  const localArgs = buildLocalWorkerArgs(defaultPayload);
  assert.equal(localArgs[0], "--input-type=module");
  assert.equal(localArgs[1], "-e");

  const sshCmd = buildSshWorkerCommand(defaultPayload);
  assert.match(sshCmd, /'--input-type=module'/);

  // Live-verify that the async IIFE eval form parses cleanly on Node (no top-level await SyntaxError!)
  const syntaxCheckCode = `new Function(${JSON.stringify(workerSource)})`;
  await execFileAsync("node", ["--input-type=module", "-e", syntaxCheckCode], { timeout: 5000 });

  // Verify mutex serializes concurrent fetchLdxpViaPlaywright calls (peak concurrency === 1)
  let activeWorkers = 0;
  let peakWorkers = 0;
  const mockExec = async (_cmd, args, opts) => {
    assert.equal(opts.killSignal, "SIGKILL");
    assert.ok(opts.timeout >= 120_000);
    activeWorkers += 1;
    peakWorkers = Math.max(peakWorkers, activeWorkers);
    await new Promise((resolve) => setTimeout(resolve, 25));
    activeWorkers -= 1;
    const payload = JSON.parse(Buffer.from(args[args.length - 1], "base64").toString("utf8"));
    return { stdout: JSON.stringify({ shop: { nickname: payload.source.id }, goods: [] }) };
  };
  const [r1, r2] = await Promise.all([
    fetchLdxpViaPlaywright({ id: "shop-a", url: "https://wzyp.cn/shop/a", token: "a" }, {}, { execFn: mockExec }),
    fetchLdxpViaPlaywright({ id: "shop-b", url: "https://catfk.com/shop/b", token: "b" }, {}, { execFn: mockExec }),
  ]);
  assert.equal(peakWorkers, 1, "Playwright mutex must serialize concurrent runs");
  assert.equal(r1.shop.nickname, "shop-a");
  assert.equal(r2.shop.nickname, "shop-b");

  // Verify batch mode runs multiple shops in a SINGLE worker process invocation
  let batchInvocations = 0;
  const batchRes = await fetchLdxpBatchViaPlaywright([
    { id: "w1", url: "https://wzyp.cn/shop/w1", token: "w1" },
    { id: "c1", url: "https://catfk.com/shop/c1", token: "c1" },
  ], {
    env: {},
    delayMinMs: 100,
    delayMaxMs: 200,
    execFn: async (_cmd, args) => {
      batchInvocations += 1;
      const payload = JSON.parse(Buffer.from(args[args.length - 1], "base64").toString("utf8"));
      assert.equal(payload.sources.length, 2);
      return {
        stdout: JSON.stringify({
          results: payload.sources.map((s) => ({ sourceId: s.id, ok: true, shop: { nickname: s.id }, goods: [] })),
        }),
      };
    },
  });
  assert.equal(batchInvocations, 1, "Batch mode should launch only 1 browser context worker");
  assert.equal(batchRes.results.length, 2);

  // killActivePlaywrightWorkers returns cleanly when idle
  assert.equal(killActivePlaywrightWorkers(), 0);
}

// ============================================================================
// 8. Cleaning.mjs: precompiled regexes, WeakMap override index & benchmark sanity
// ============================================================================
{
  // Precompiled regex boundary sanity for g2ok / grook / grk
  assert.equal(classifyProduct("G2ok Plus 1M 成品号", "", rules).category, "grok");
  assert.equal(classifyProduct("G2ok Plus 1M 成品号", "", rules).subtype, "plus");
  assert.equal(classifyProduct("Grook Super 15x 成品号", "", rules).subtype, "super");
  assert.equal(classifyProduct("Grk Ultra 50x 成品号", "", rules).subtype, "ultra");
  assert.equal(classifyProduct("abgrkcd 杂项商品", "", rules).category, "other");

  // WeakMap override index respects `other` priority over white-list even when matched by URL/ID
  const conflictRules = {
    ...rules,
    manualOverrides: {
      codex: {
        plus: ["冲突标题测试"],
      },
      other: {
        unknown: ["https://shop.example/conflict-item"],
      },
    },
  };
  const conflictRes = matchManualOverride("冲突标题测试", conflictRules, {
    url: "https://shop.example/conflict-item",
  });
  assert.equal(conflictRes.category, "other");

  // Benchmark sanity: classifying 1,500 items completes quickly without regex compilation churn
  const sampleTitles = [
    ["ChatGPT Plus 成品号 30天质保", "独享账号 含邮箱"],
    ["Gemini Pro 12个月 成品号", "Google AI Pro 2TB"],
    ["Grok Ultra 50x 成品号", "Heavy 独享"],
    ["Codex接码 美国实卡 单次接码", "包接到"],
    ["全新谷歌个人邮箱 2022年老号", "Gmail成品"],
    ["完全无关商品 网易云音乐会员", "普通杂货"],
  ];
  const started = performance.now();
  for (let i = 0; i < 1500; i += 1) {
    const [t, d] = sampleTitles[i % sampleTitles.length];
    classifyProduct(t, d, rules, { url: `https://wzyp.cn/item/${i}`, id: `src:${i}` });
  }
  const elapsedMs = performance.now() - started;
  assert.ok(elapsedMs < 2000, `Cleaning benchmark unexpectedly slow: ${elapsedMs.toFixed(1)}ms`);
}

console.log("price-history-and-proxy tests passed");
