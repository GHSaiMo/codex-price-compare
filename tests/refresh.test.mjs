import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

import {
  FallbackProxyContext,
  buildConnectTo,
  buildFallbackProxyConfig,
  createHttpError,
  isUnusableAddress,
  pickUsableIpv4,
  shouldProtectRefreshResult,
  shouldRetryWithPinnedAddress,
  shouldUseFallbackForError,
} from "../src/fallback-proxy.mjs";
import {
  acquireRefreshLock,
  buildLdxpRefreshPlan,
  buildSourceHealth,
  disableDeadSources,
  isDomesticWafHost,
  mergeProductsWithStaleSourceItems,
  parseBackupFilenameDate,
  prewarmLdxpSession,
  probeAndRecoverDisabledSources,
  pruneExpiredBackups,
  pruneLdxpSchedulerState,
  pruneUnknownSourceFailures,
  reclassifyProductItems,
  releaseRefreshLock,
  requestJson,
  resolveDisabledSourceProbeIntervalMs,
  resolveLdxpFetchMode,
  resolveLdxpSchedulerConfig,
  shouldDisableFailedSource,
} from "../src/refresh.mjs";
import { parseDotEnv } from "../src/env.mjs";
import {
  isPublicStaticPath,
  toPublicMeta,
  toPublicProductItem,
  toPublicProductsDocument,
} from "../src/public-payload.mjs";
import {
  buildLdxpPlaywrightPayload,
  buildLdxpPlaywrightRunners,
} from "../src/ldxp-playwright.mjs";
import {
  appendHistoryPoints,
  backfillHistoryFromBackups,
  pruneHistory,
  summarizeHistory,
} from "../src/price-history.mjs";

const root = new URL("../", import.meta.url);
const rules = JSON.parse(await readFile(new URL("data/rules.json", root), "utf8"));
const sources = JSON.parse(await readFile(new URL("data/sources.json", root), "utf8"));

assert.deepEqual(
  parseDotEnv([
    "LDXP_FETCH_MODE=fetch",
    "LDXP_PLAYWRIGHT_HEADLESS=0",
    "QUOTED=\"hello world\"",
    "COMMENTED=value # trailing comment",
    "# ignored",
    "",
  ].join("\n")),
  {
    LDXP_FETCH_MODE: "fetch",
    LDXP_PLAYWRIGHT_HEADLESS: "0",
    QUOTED: "hello world",
    COMMENTED: "value",
  },
);

assert.equal(buildFallbackProxyConfig({}).enabled, false);
assert.deepEqual(
  buildFallbackProxyConfig({ FALLBACK_SSH_HOST: "vps" }),
  {
    enabled: true,
    sshHost: "vps",
    localHost: "127.0.0.1",
    localPort: 7891,
    proxyUrl: "socks5h://127.0.0.1:7891",
    requestAttempts: 2,
    retryDelayMs: 1000,
    timeoutSec: 15,
  },
);
assert.deepEqual(
  buildFallbackProxyConfig({
    FALLBACK_PROXY_URL: "http://127.0.0.1:7890",
    FALLBACK_PROXY_REQUEST_ATTEMPTS: "5",
    FALLBACK_PROXY_RETRY_DELAY_MS: "250",
    FALLBACK_PROXY_TIMEOUT_SEC: "15",
  }),
  {
    enabled: true,
    localHost: "127.0.0.1",
    localPort: 7891,
    proxyUrl: "http://127.0.0.1:7890",
    requestAttempts: 5,
    retryDelayMs: 250,
    timeoutSec: 15,
  },
);
let fallbackCommandAttempts = 0;
const fallbackRetryWaits = [];
const retryingFallback = new FallbackProxyContext({
  enabled: true,
  proxyUrl: "http://127.0.0.1:7890",
  requestAttempts: 3,
  retryDelayMs: 100,
}, {
  execFileAsync: async () => {
    fallbackCommandAttempts += 1;
    if (fallbackCommandAttempts < 4) throw new Error("SSL_ERROR_SYSCALL");
    return { stdout: '{"ok":true}\n__HTTP_STATUS__:200' };
  },
  resolveDohIpv4: async () => null,
  wait: async (delayMs) => fallbackRetryWaits.push(delayMs),
});
assert.deepEqual(await retryingFallback.fetchJson("https://example.com/data"), { ok: true });
assert.equal(fallbackCommandAttempts, 4);
assert.deepEqual(fallbackRetryWaits, [100, 200]);
assert.equal(isUnusableAddress("::1"), true);
assert.equal(isUnusableAddress("127.0.0.1"), true);
assert.equal(isUnusableAddress("0.0.0.0"), true);
assert.equal(isUnusableAddress("104.21.50.237"), false);
assert.equal(pickUsableIpv4({
  Answer: [
    { type: 1, data: "127.0.0.1" },
    { type: 1, data: "104.21.50.237" },
  ],
}), "104.21.50.237");
assert.equal(
  buildConnectTo("https://ac-card.org/api/v1/public/products", "104.21.50.237"),
  "ac-card.org:443:104.21.50.237:443",
);
assert.equal(shouldRetryWithPinnedAddress(new Error("SSL_ERROR_SYSCALL")), true);
assert.equal(shouldRetryWithPinnedAddress(new Error("curl: (28) Operation timed out after 60001 milliseconds")), true);
assert.equal(shouldRetryWithPinnedAddress(createHttpError(404, "https://example.com")), false);
const pinnedCalls = [];
const pinningFallback = new FallbackProxyContext({
  enabled: true,
  proxyUrl: "http://127.0.0.1:7890",
  requestAttempts: 1,
  retryDelayMs: 0,
}, {
  execFileAsync: async (_command, args) => {
    pinnedCalls.push(args);
    if (!args.includes("--connect-to")) throw new Error("SSL_ERROR_SYSCALL");
    return { stdout: '{"ok":true}\n__HTTP_STATUS__:200' };
  },
  resolveDohIpv4: async () => "104.21.50.237",
  wait: async () => {},
});
assert.deepEqual(
  await pinningFallback.fetchJson("https://ac-card.org/api/v1/public/products"),
  { ok: true },
);
assert.equal(pinnedCalls.length, 2);
assert.ok(pinnedCalls[1].includes("--connect-to"));
assert.ok(pinnedCalls[1].includes("ac-card.org:443:104.21.50.237:443"));
let httpFallbackCalls = 0;
const httpFallback = new FallbackProxyContext({
  enabled: true,
  proxyUrl: "http://127.0.0.1:7890",
  requestAttempts: 3,
  retryDelayMs: 0,
}, {
  execFileAsync: async () => {
    httpFallbackCalls += 1;
    return { stdout: "nope\n__HTTP_STATUS__:404" };
  },
  resolveDohIpv4: async () => "1.2.3.4",
});
await assert.rejects(() => httpFallback.fetchJson("https://example.com/missing"), /HTTP 404/);
assert.equal(httpFallbackCalls, 1);

// Verify fallback curl args enable redirect following (preserving POST across 301/302)
{
  const redirectCtx = new FallbackProxyContext({
    enabled: true,
    proxyUrl: "http://127.0.0.1:7890",
    requestAttempts: 1,
    retryDelayMs: 0,
  });
  const getArgs = redirectCtx.buildCurlArgs("https://example.com/a");
  assert.ok(getArgs.includes("-L"));
  assert.equal(getArgs[getArgs.indexOf("--max-redirs") + 1], "5");
  assert.ok(!getArgs.includes("--post301"));

  const postArgs = redirectCtx.buildCurlArgs("https://example.com/a", {
    method: "POST",
    body: '{"shop_no":"S1"}',
  });
  assert.ok(postArgs.includes("-L"));
  assert.equal(postArgs[postArgs.indexOf("--max-redirs") + 1], "5");
  assert.ok(postArgs.includes("--post301"));
  assert.ok(postArgs.includes("--post302"));

  // End-to-end test: real curl via local HTTP proxy follows 301 redirect while preserving POST JSON body
  const targetServer = createServer(async (req, res) => {
    if (req.url === "/old-api") {
      res.writeHead(301, { location: "/new-api" });
      res.end();
      return;
    }
    if (req.url === "/new-api") {
      let body = "";
      for await (const chunk of req) body += chunk;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ method: req.method, data: JSON.parse(body) }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => targetServer.listen(0, "127.0.0.1", resolve));
  const targetPort = targetServer.address().port;

  const proxyServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const upstream = await fetch(req.url, {
      method: req.method,
      headers: {
        "content-type": req.headers["content-type"] || "application/json",
      },
      ...(req.method !== "GET" && req.method !== "HEAD" ? { body } : {}),
      redirect: "manual",
    });
    const outHeaders = {};
    if (upstream.headers.get("location")) outHeaders.location = upstream.headers.get("location");
    if (upstream.headers.get("content-type")) outHeaders["content-type"] = upstream.headers.get("content-type");
    res.writeHead(upstream.status, outHeaders);
    res.end(Buffer.from(await upstream.arrayBuffer()));
  });
  await new Promise((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
  const proxyPort = proxyServer.address().port;

  try {
    const liveProxyFallback = new FallbackProxyContext({
      enabled: true,
      proxyUrl: `http://127.0.0.1:${proxyPort}`,
      requestAttempts: 1,
      retryDelayMs: 0,
      timeoutSec: 10,
    });
    const result = await liveProxyFallback.fetchJson(`http://127.0.0.1:${targetPort}/old-api`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ shop_no: "S686505" }),
    });
    assert.deepEqual(result, {
      method: "POST",
      data: { shop_no: "S686505" },
    });
  } finally {
    proxyServer.close();
    targetServer.close();
  }
}
assert.equal(shouldUseFallbackForError(Object.assign(new Error("HTTP 520"), { status: 520 })), true);
assert.equal(shouldUseFallbackForError(Object.assign(new Error("HTTP 403"), { status: 403 })), true);
assert.equal(shouldUseFallbackForError(Object.assign(new Error("HTTP 404"), { status: 404 })), false);
assert.equal(shouldUseFallbackForError(new Error("fetch failed")), true);
assert.equal(resolveLdxpFetchMode({}), "playwright");
assert.equal(resolveLdxpFetchMode({ LDXP_FETCH_MODE: "fetch" }), "fetch");
assert.equal(resolveLdxpFetchMode({ LDXP_FETCH_MODE: "playwright" }), "playwright");
assert.equal(resolveLdxpFetchMode({ LDXP_PLAYWRIGHT_DISABLED: "1" }), "fetch");
assert.throws(() => resolveLdxpFetchMode({ LDXP_FETCH_MODE: "curl" }), /LDXP_FETCH_MODE/);
assert.deepEqual(resolveLdxpSchedulerConfig({}), {
  domainCooldownMs: 21600000,
  maxSourcesPerRun: 10,
  delayMinMs: 12000,
  delayMaxMs: 25000,
});
assert.deepEqual(
  resolveLdxpSchedulerConfig({
    LDXP_MAX_SOURCES_PER_RUN: "12",
    LDXP_DOMAIN_COOLDOWN_HOURS: "3",
    LDXP_DELAY_MIN_MS: "1000",
    LDXP_DELAY_MAX_MS: "2000",
  }),
  {
    domainCooldownMs: 10800000,
    maxSourcesPerRun: 12,
    delayMinMs: 1000,
    delayMaxMs: 2000,
  },
);
assert.deepEqual(
  buildLdxpRefreshPlan({
    sources: [
      { id: "normal-1", adapter: "ldxp", url: "https://pay.ldxp.cn/shop/a" },
      { id: "core-1", adapter: "ldxp", core: true, url: "https://pay.ldxp.cn/shop/b" },
      { id: "normal-2", adapter: "ldxp", url: "https://pay.ldxp.cn/shop/c" },
      { id: "acg-1", adapter: "acg", url: "https://example.com/" },
    ],
    state: { cursorByHost: { "pay.ldxp.cn": 1 } },
    now: new Date("2026-05-30T00:00:00.000Z"),
    maxSourcesPerRun: 2,
  }).sources.map((source) => source.id),
  ["core-1", "normal-2"],
);
assert.deepEqual(
  buildLdxpRefreshPlan({
    sources: [
      { id: "core-1", adapter: "ldxp", core: true, url: "https://pay.ldxp.cn/shop/b" },
      { id: "normal-1", adapter: "ldxp", url: "https://pay.ldxp.cn/shop/a" },
    ],
    state: {
      cooldowns: {
        "pay.ldxp.cn": {
          until: "2026-05-30T06:00:00.000Z",
          reason: "WAF",
        },
      },
    },
    now: new Date("2026-05-30T00:00:00.000Z"),
  }).skipped.map((entry) => entry.source.id),
  ["core-1", "normal-1"],
);

// Test 4 core sources: alternating 2 each round, non-core filling remaining quota up to 10
const fourCoreSources = [
  { id: "c1", adapter: "ldxp", core: true, url: "https://host1.com/1" },
  { id: "c2", adapter: "ldxp", core: true, url: "https://host1.com/2" },
  { id: "c3", adapter: "ldxp", core: true, url: "https://host1.com/3" },
  { id: "c4", adapter: "ldxp", core: true, url: "https://host1.com/4" },
  ...Array.from({ length: 12 }, (_, i) => ({
    id: `n${i + 1}`,
    adapter: "ldxp",
    url: `https://host2.com/${i + 1}`,
  })),
];

const round0Plan4 = buildLdxpRefreshPlan({
  sources: fourCoreSources,
  state: { coreRound: 0 },
  maxSourcesPerRun: 10,
});
assert.deepEqual(round0Plan4.sources.map((s) => s.id), ["c1", "c2", "n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8"]);
assert.equal(round0Plan4.nextState.coreRound, 1);
assert.deepEqual(
  round0Plan4.skipped.filter((s) => s.reason === "核心店铺隔轮轮休，保留旧数据").map((s) => s.source.id),
  ["c3", "c4"],
);

const round1Plan4 = buildLdxpRefreshPlan({
  sources: fourCoreSources,
  state: round0Plan4.nextState,
  maxSourcesPerRun: 10,
});
assert.deepEqual(round1Plan4.sources.map((s) => s.id), ["c3", "c4", "n9", "n10", "n11", "n12", "n1", "n2", "n3", "n4"]);
assert.equal(round1Plan4.nextState.coreRound, 0);
assert.deepEqual(
  round1Plan4.skipped.filter((s) => s.reason === "核心店铺隔轮轮休，保留旧数据").map((s) => s.source.id),
  ["c1", "c2"],
);

// Test 5 core sources: round 0 picks 3, round 1 picks 2
const fiveCoreSources = [
  { id: "c1", adapter: "ldxp", core: true, url: "https://host1.com/1" },
  { id: "c2", adapter: "ldxp", core: true, url: "https://host1.com/2" },
  { id: "c3", adapter: "ldxp", core: true, url: "https://host1.com/3" },
  { id: "c4", adapter: "ldxp", core: true, url: "https://host1.com/4" },
  { id: "c5", adapter: "ldxp", core: true, url: "https://host1.com/5" },
  ...Array.from({ length: 12 }, (_, i) => ({
    id: `n${i + 1}`,
    adapter: "ldxp",
    url: `https://host2.com/${i + 1}`,
  })),
];

const round0Plan5 = buildLdxpRefreshPlan({
  sources: fiveCoreSources,
  state: { coreRound: 0 },
  maxSourcesPerRun: 10,
});
assert.deepEqual(round0Plan5.sources.map((s) => s.id), ["c1", "c2", "c3", "n1", "n2", "n3", "n4", "n5", "n6", "n7"]);
assert.equal(round0Plan5.nextState.coreRound, 1);
assert.deepEqual(
  round0Plan5.skipped.filter((s) => s.reason === "核心店铺隔轮轮休，保留旧数据").map((s) => s.source.id),
  ["c4", "c5"],
);

const round1Plan5 = buildLdxpRefreshPlan({
  sources: fiveCoreSources,
  state: round0Plan5.nextState,
  maxSourcesPerRun: 10,
});
assert.deepEqual(round1Plan5.sources.map((s) => s.id), ["c4", "c5", "n8", "n9", "n10", "n11", "n12", "n1", "n2", "n3"]);
assert.equal(round1Plan5.nextState.coreRound, 0);
assert.deepEqual(
  round1Plan5.skipped.filter((s) => s.reason === "核心店铺隔轮轮休，保留旧数据").map((s) => s.source.id),
  ["c1", "c2", "c3"],
);

// Test cooldown on active core shop: cooldown frees quota for non-core shops
const cooldownCorePlan = buildLdxpRefreshPlan({
  sources: fourCoreSources,
  state: {
    coreRound: 0,
    cooldowns: {
      "host1.com": { until: "2026-05-30T06:00:00.000Z", reason: "WAF" },
    },
  },
  now: new Date("2026-05-30T00:00:00.000Z"),
  maxSourcesPerRun: 10,
});
// Both c1 and c2 are in host1.com which is cooled down, c3 and c4 are resting, so non-core gets all 10 slots
assert.deepEqual(
  cooldownCorePlan.sources.map((s) => s.id),
  ["n1", "n2", "n3", "n4", "n5", "n6", "n7", "n8", "n9", "n10"],
);

// Test multi-host non-core sources: fair per-shop rotation (no small-host bias) and oldest-lastSuccess priority
const multiHostSources = [
  ...Array.from({ length: 10 }, (_, i) => ({
    id: `a${i + 1}`,
    adapter: "ldxp",
    url: `https://host-a.com/${i + 1}`,
  })),
  { id: "b1", adapter: "ldxp", url: "https://host-b.com/1" },
  { id: "b2", adapter: "ldxp", url: "https://host-b.com/2" },
];

const multiHostRound0 = buildLdxpRefreshPlan({
  sources: multiHostSources,
  state: {
    nonCoreCursor: 0,
    cursorByHost: {
      "host-a.com": 0,
      "host-b.com": 0,
      "obsolete-host.com": 99,
    },
  },
  maxSourcesPerRun: 4,
});
assert.deepEqual(multiHostRound0.sources.map((s) => s.id), ["a1", "a2", "a3", "a4"]);
assert.equal(multiHostRound0.nextState.nonCoreCursor, 4);
assert.equal(multiHostRound0.nextState.cursorByHost["obsolete-host.com"], undefined);

const multiHostRound1 = buildLdxpRefreshPlan({
  sources: multiHostSources,
  state: multiHostRound0.nextState,
  maxSourcesPerRun: 4,
});
assert.deepEqual(multiHostRound1.sources.map((s) => s.id), ["a5", "a6", "a7", "a8"]);

const multiHostRound2 = buildLdxpRefreshPlan({
  sources: multiHostSources,
  state: multiHostRound1.nextState,
  maxSourcesPerRun: 4,
});
assert.deepEqual(multiHostRound2.sources.map((s) => s.id), ["a9", "a10", "b1", "b2"]);
assert.equal(multiHostRound2.nextState.nonCoreCursor, 0);

// With lastSuccess populated, oldest-refreshed shops across hosts are prioritized fairly
const oldestPriorityPlan = buildLdxpRefreshPlan({
  sources: multiHostSources,
  state: {
    lastSuccess: {
      a1: "2026-05-30T05:00:00.000Z",
      a2: "2026-05-30T01:00:00.000Z",
      a3: "2026-05-30T05:00:00.000Z",
      a4: "2026-05-30T05:00:00.000Z",
      a5: "2026-05-30T05:00:00.000Z",
      a6: "2026-05-30T05:00:00.000Z",
      a7: "2026-05-30T02:00:00.000Z",
      a8: "2026-05-30T05:00:00.000Z",
      a9: "2026-05-30T05:00:00.000Z",
      a10: "2026-05-30T03:00:00.000Z",
      b1: "2026-05-30T05:30:00.000Z",
      b2: "2026-05-30T00:30:00.000Z",
    },
  },
  maxSourcesPerRun: 4,
});
assert.deepEqual(oldestPriorityPlan.sources.map((s) => s.id), ["b2", "a2", "a7", "a10"]);

assert.deepEqual(
  buildSourceHealth({
    sources: [
      { id: "core-1", name: "核心店", adapter: "ldxp", core: true },
      { id: "skip-1", name: "轮空店", adapter: "ldxp" },
      { id: "fail-1", name: "失败店", adapter: "ldxp" },
    ],
    items: [
      { sourceId: "core-1", fetchedAt: "2026-08-14T00:00:00.000Z" },
      { sourceId: "skip-1", fetchedAt: "2026-08-13T21:00:00.000Z" },
    ],
    skipped: [{ sourceId: "skip-1", reason: "ldxp 本轮未排到，保留旧数据" }],
    errors: [{ sourceId: "fail-1", message: "HTTP 522" }],
    lastSuccess: { "core-1": "2026-08-14T00:00:00.000Z" },
    lastFailures: { "fail-1": { at: "2026-08-14T00:00:00.000Z", message: "HTTP 522" } },
    now: new Date("2026-08-14T03:00:00.000Z"),
  }).map((entry) => ({ id: entry.sourceId, status: entry.status, ageHours: entry.ageHours })),
  [
    { id: "core-1", status: "ok", ageHours: 3 },
    { id: "skip-1", status: "skipped", ageHours: 6 },
    { id: "fail-1", status: "failed", ageHours: null },
  ],
);
assert.deepEqual(
  mergeProductsWithStaleSourceItems({
    previousItems: [
      { id: "ldxp-a:old", sourceId: "ldxp-a", title: "old-a" },
      { id: "ldxp-b:old", sourceId: "ldxp-b", title: "old-b" },
      { id: "acg-a:old", sourceId: "acg-a", title: "old-acg" },
    ],
    currentItems: [
      { id: "ldxp-a:new", sourceId: "ldxp-a", title: "new-a" },
      { id: "acg-a:new", sourceId: "acg-a", title: "new-acg" },
    ],
    failedSourceIds: new Set(["ldxp-b"]),
  }).map((item) => item.id),
  ["ldxp-a:new", "acg-a:new", "ldxp-b:old"],
);
assert.deepEqual(
  reclassifyProductItems([
    {
      id: "ldxp-pay-ldxp-cn-j2fbuhez:aw0gxk",
      sourceId: "ldxp-pay-ldxp-cn-j2fbuhez",
      title: "【Grok 普号】【帐密+sso】成品｜域名邮箱】无保---不支持grok build,量大联系",
      descriptionText: "GROK【 普号 |直登成品】域名邮箱 三段格式 帐号+密码+sso grok普号 没有会员 1个月 质保",
      brand: "grok",
      category: "grok",
      subtype: "m1",
      tags: ["grok", "m1"],
      matchReasons: ["命中时长: 1个月"],
    },
  ], rules).map((item) => ({
    id: item.id,
    subtype: item.subtype,
    tags: item.tags,
  })),
  [{
    id: "ldxp-pay-ldxp-cn-j2fbuhez:aw0gxk",
    subtype: "free",
    tags: ["grok", "free"],
  }],
);
assert.deepEqual(
  reclassifyProductItems([
    {
      id: "ldxp-ak:gemini-18m",
      sourceId: "ldxp-ak",
      title: "Gemini 18个月链接（无需绑卡，登陆即可领取）",
      descriptionText: "",
    },
  ], rules).map((item) => ({
    id: item.id,
    brand: item.brand,
    category: item.category,
    subtype: item.subtype,
  })),
  [{
    id: "ldxp-ak:gemini-18m",
    brand: "gemini",
    category: "gemini",
    subtype: "pro",
  }],
);
assert.deepEqual(
  mergeProductsWithStaleSourceItems({
    previousItems: [
      {
        id: "ldxp-apple:old",
        sourceId: "ldxp-apple",
        title: "土耳奇苹果ID｜未开通iCloud｜下载APP |",
        descriptionText: "土耳奇苹果Apple ID账号批发零售 GPT",
      },
      {
        id: "ldxp-go:old",
        sourceId: "ldxp-go",
        title: "ChatGPT GO 三个月！！！质保1个月！！！",
        descriptionText: "账号密码验证码登录",
      },
      {
        id: "ldxp-plus:old",
        sourceId: "ldxp-plus",
        title: "ChatGPT Plus 成品号",
        descriptionText: "",
      },
    ],
    currentItems: [],
    failedSourceIds: new Set(["ldxp-apple", "ldxp-go", "ldxp-plus"]),
    rules,
  }).map((item) => item.id),
  ["ldxp-go:old", "ldxp-plus:old"],
);
assert.deepEqual(
  mergeProductsWithStaleSourceItems({
    previousItems: [
      {
        id: "ldxp-maomao-ai:x5zl5e",
        sourceId: "ldxp-maomao-ai",
        title: "gpt free 优质货已接码 可升级plus",
        descriptionText: "质保首登 gptfree 接码号",
        category: "codex",
        subtype: "plus",
        confidence: 0.9,
        tags: ["plus"],
        matchReasons: ["命中套餐词: plus"],
      },
    ],
    currentItems: [],
    failedSourceIds: new Set(["ldxp-maomao-ai"]),
    rules,
  }).map((item) => ({
    id: item.id,
    category: item.category,
    subtype: item.subtype,
    tags: item.tags,
  })),
  [{
    id: "ldxp-maomao-ai:x5zl5e",
    category: "codex",
    subtype: "free",
    tags: ["free"],
  }],
);
assert.deepEqual(buildLdxpPlaywrightRunners({}), [{ id: "local", kind: "local" }]);
assert.deepEqual(
  buildLdxpPlaywrightRunners({
    FALLBACK_SSH_HOST: "vps",
    LDXP_WINDOWS_TAILSCALE_IP: "100.127.136.64",
  }),
  [
    { id: "local", kind: "local" },
    { id: "vps", kind: "ssh", host: "vps" },
    { id: "windows", kind: "windows-tailscale", host: "100.127.136.64" },
  ],
);
assert.deepEqual(
  buildLdxpPlaywrightPayload(
    { url: "https://pay.ldxp.cn/shop/echo_dream", token: "echo_dream" },
    { id: "local", kind: "local" },
    { LDXP_PLAYWRIGHT_MANUAL_WAIT_MS: "30000" },
  ),
  {
    source: { url: "https://pay.ldxp.cn/shop/echo_dream", token: "echo_dream" },
    channel: "chrome",
    headless: true,
    manualWaitMs: 30000,
    requestRetryAttempts: 4,
    requestRetryDelayMs: 3000,
    timeoutMs: 60000,
    remoteCwd: "/root/codex-price-compare",
    userDataDir: ".playwright-ldxp-profile",
  },
);
assert.equal(
  buildLdxpPlaywrightPayload(
    { url: "https://pay.ldxp.cn/shop/echo_dream", token: "echo_dream" },
    { id: "local", kind: "local" },
    { LDXP_PLAYWRIGHT_HEADLESS: "0" },
  ).headless,
  false,
);
assert.equal(
  buildLdxpPlaywrightPayload(
    { url: "https://pay.ldxp.cn/shop/echo_dream", token: "echo_dream" },
    { id: "local", kind: "local" },
    {
      LDXP_PLAYWRIGHT_REQUEST_RETRY_ATTEMPTS: "6",
      LDXP_PLAYWRIGHT_REQUEST_RETRY_DELAY_MS: "500",
    },
  ).requestRetryAttempts,
  6,
);
assert.equal(
  buildLdxpPlaywrightPayload(
    { url: "https://pay.ldxp.cn/shop/echo_dream", token: "echo_dream" },
    { id: "local", kind: "local" },
    {
      LDXP_PLAYWRIGHT_REQUEST_RETRY_ATTEMPTS: "6",
      LDXP_PLAYWRIGHT_REQUEST_RETRY_DELAY_MS: "500",
    },
  ).requestRetryDelayMs,
  500,
);
assert.equal(
  shouldProtectRefreshResult({
    previousItemCount: 200,
    nextItemCount: 52,
    sourceCount: 30,
    failureCount: 22,
    errors: [{ message: "HTTP 520" }],
  }),
  true,
);
assert.equal(
  shouldProtectRefreshResult({
    previousItemCount: 52,
    nextItemCount: 120,
    sourceCount: 30,
    failureCount: 2,
    errors: [{ message: "HTTP 404" }],
  }),
  false,
);

assert.equal(sources.version, 1);
assert.ok(sources.sources.some((source) => source.adapter === "ldxp"));
assert.ok(sources.sources.some((source) => source.adapter === "acg"));
assert.ok(sources.sources.some((source) => source.adapter === "dujiao"));
assert.ok(sources.sources.some((source) => source.adapter === "16688"));
assert.ok(
  sources.sources
    .filter((source) => source.adapter === "16688")
    .every((source) => new URL(source.url).host === "www.16688.store"),
);
assert.ok(sources.sources.length >= 30);
assert.ok(!sources.sources.some((source) => source.id === "acg-caowo" || source.url === "https://caowo.store/"));
assert.ok(!sources.sources.some((source) => source.id === "ldxp-kaka" || source.url === "https://pay.ldxp.cn/shop/D92VW084"));
assert.ok(sources.sources.some((source) => source.url === "https://wzyp.cn/shop/catcoder"));
assert.ok(sources.sources.some((source) => (
  source.id === "ldxp-doghubx"
  && source.name === "doghubx"
  && source.url === "https://wzyp.cn/shop/JBJJWNA5"
  && source.token === "JBJJWNA5"
)));
assert.ok(sources.sources.some((source) => (
  source.id === "ldxp-akkkk"
  && source.name === "Akkkk"
  && source.url === "https://wzyp.cn/shop/1PTC0Z1B"
  && source.token === "1PTC0Z1B"
)));
assert.ok(sources.sources.some((source) => (
  source.id === "ldxp-niuniushop"
  && source.name === "牛牛ai专卖店"
  && source.url === "https://wzyp.cn/shop/niuniushop"
  && source.token === "niuniushop"
)));
assert.ok(sources.sources.some((source) => (
  source.id === "ldxp-gpt-chengpin"
  && source.name === "gpt成品"
  && source.url === "https://wzyp.cn/shop/6YEJH8PE"
  && source.token === "6YEJH8PE"
)));
assert.ok(sources.sources.some((source) => (
  source.id === "ldxp-longteng"
  && source.name === "龙腾专卖店"
  && source.url === "https://wzyp.cn/shop/DEQLOPDB"
  && source.token === "DEQLOPDB"
)));
assert.ok(sources.sources.some((source) => (
  source.id === "ldxp-z7krwfir"
  && source.name === "AI最严厉的父亲"
  && source.url === "https://wzyp.cn/shop/Z7KRWFIR"
  && source.token === "Z7KRWFIR"
)));
assert.ok(sources.sources.some((source) => (
  source.id === "ldxp-haoai"
  && source.name === "Ai小店"
  && source.url === "https://wzyp.cn/shop/haoai"
  && source.token === "haoai"
)));
assert.ok(sources.sources.some((source) => (
  source.id === "ldxp-niceai"
  && source.name === "91ai小店"
  && source.url === "https://wzyp.cn/shop/niceai"
  && source.token === "niceai"
)));
assert.ok(
  sources.sources.some((source) => source.url === "https://mfhubs.com/" && source.adapter === "dujiao"),
);
assert.ok(
  sources.sources.some((source) => source.url === "https://kelaode.vip/" && source.apiBase === "https://api.kelaode.vip/"),
);
assert.ok(
  sources.sources.some((source) => (
    source.id === "dujiao-spark-zone"
    && source.name === "Spark-zone"
    && source.url === "https://spark-zone.org/"
    && source.adapter === "dujiao"
  )),
);

assert.equal(isPublicStaticPath("/"), true);
assert.equal(isPublicStaticPath("/index.html"), true);
assert.equal(isPublicStaticPath("/data/products.json"), true);
assert.equal(isPublicStaticPath("/1e0d4c727107206d37dc36faa6042ca5.txt"), true);
assert.equal(isPublicStaticPath("/.env"), false);
assert.equal(isPublicStaticPath("/src/refresh.mjs"), false);
assert.equal(isPublicStaticPath("/data/stock-watch.json"), false);
assert.equal(isPublicStaticPath("/data/backups/latest-products.json"), false);

const publicItem = toPublicProductItem({
  id: "ldxp-test:1",
  brand: "codex",
  category: "codex",
  subtype: "plus",
  title: "ChatGPT Plus 成品号",
  price: 12,
  currency: "CNY",
  stockStatus: "in_stock",
  stockCount: 3,
  url: "https://pay.ldxp.cn/item/1",
  sourceId: "ldxp-test",
  sourceName: "test",
  sourceUrl: "https://pay.ldxp.cn/shop/test",
  sourceAdapter: "ldxp",
  sourceCategory: "gpt",
  fetchedAt: "2026-08-14T01:00:00.000Z",
  confidence: 0.9,
  tags: ["plus"],
  matchReasons: ["命中套餐词: plus"],
  descriptionText: "内部描述",
  raw: { goodsKey: "1" },
});
assert.equal(publicItem.title, "ChatGPT Plus 成品号");
assert.equal(publicItem.subtype, "plus");
assert.equal(publicItem.sourceUrl, "https://pay.ldxp.cn/shop/test");
assert.equal(publicItem.stockCount, 3);
assert.equal(Object.hasOwn(publicItem, "fetchedAt"), false);
assert.equal(Object.hasOwn(publicItem, "sourceAdapter"), false);
assert.equal(Object.hasOwn(publicItem, "tags"), false);
assert.equal(Object.hasOwn(publicItem, "raw"), false);
assert.equal(Object.hasOwn(publicItem, "descriptionText"), false);
assert.equal(Object.hasOwn(publicItem, "matchReasons"), false);
assert.equal(Object.hasOwn(publicItem, "confidence"), false);
assert.deepEqual(
  toPublicMeta({
    itemCount: 10,
    backup: {
      products: "/Users/hal9000/Websites/codex-price-compare/data/backups/x-products.json",
      meta: "/Users/hal9000/Websites/codex-price-compare/data/backups/x-meta.json",
    },
    sources: [{ sourceId: "ldxp-test", lastError: "HTTP 522" }],
    priceHistory: { trackedCount: 3, pointCount: 40 },
  }),
  { itemCount: 10 },
);
assert.deepEqual(
  toPublicProductsDocument({
    generatedAt: "2026-08-14T00:00:00.000Z",
    brands: [{ id: "codex" }],
    categories: [{ id: "codex" }],
    items: [{
      id: "ldxp-test:1",
      title: "Plus",
      raw: { goodsKey: "1" },
      descriptionText: "secret",
    }],
  }).items.map((item) => Object.keys(item).sort()),
  [["id", "title"].sort()],
);


assert.equal(parseBackupFilenameDate("2026-08-01T00-00-00-000Z-products.json")?.toISOString(), "2026-08-01T00:00:00.000Z");
assert.equal(parseBackupFilenameDate("notes.txt"), null);

const backupDir = await mkdtemp(join(tmpdir(), "codex-price-compare-backups-"));
try {
  const keepName = "2026-08-10T00-00-00-000Z-products.json";
  const dropName = "2026-07-01T00-00-00-000Z-products.json";
  await writeFile(join(backupDir, keepName), "{}\n");
  await writeFile(join(backupDir, dropName), "{}\n");
  await writeFile(join(backupDir, "readme.txt"), "keep\n");
  const removed = await pruneExpiredBackups({
    dir: pathToFileURL(`${backupDir}/`),
    now: new Date("2026-08-14T00:00:00.000Z"),
    retentionMs: 14 * 24 * 60 * 60 * 1000,
  });
  assert.deepEqual(removed, [dropName]);
  assert.deepEqual((await readdir(backupDir)).sort(), ["readme.txt", keepName].sort());
} finally {
  await rm(backupDir, { recursive: true, force: true });
}

const tieredBackupDir = await mkdtemp(join(tmpdir(), "codex-price-compare-tiered-backups-"));
try {
  const expiredGz = "2026-07-01T00-00-00-000Z-products.json.gz";
  const oldDayFirst = "2026-08-10T01-00-00-000Z-products.json.gz";
  const oldDaySecond = "2026-08-10T09-00-00-000Z-products.json.gz";
  const oldDayMetaFirst = "2026-08-10T01-00-00-000Z-meta.json";
  const denseFirst = "2026-08-13T01-00-00-000Z-products.json.gz";
  const denseSecond = "2026-08-13T09-00-00-000Z-products.json.gz";
  for (const name of [expiredGz, oldDayFirst, oldDaySecond, oldDayMetaFirst, denseFirst, denseSecond]) {
    await writeFile(join(tieredBackupDir, name), "{}\n");
  }
  const removed = await pruneExpiredBackups({
    dir: pathToFileURL(`${tieredBackupDir}/`),
    now: new Date("2026-08-14T00:00:00.000Z"),
    retentionMs: 14 * 24 * 60 * 60 * 1000,
    denseWindowMs: 48 * 60 * 60 * 1000,
  });
  assert.deepEqual(removed.sort(), [expiredGz, oldDaySecond].sort());
  assert.deepEqual(
    (await readdir(tieredBackupDir)).sort(),
    [oldDayFirst, oldDayMetaFirst, denseFirst, denseSecond].sort(),
  );
} finally {
  await rm(tieredBackupDir, { recursive: true, force: true });
}

const deadNow = new Date("2026-08-14T00:00:00.000Z");
assert.equal(shouldDisableFailedSource({
  message: "商家已被关闭",
  failedAt: deadNow.toISOString(),
  now: deadNow,
}), true);
assert.equal(shouldDisableFailedSource({
  message: "店铺不存在",
  failedAt: deadNow.toISOString(),
  now: deadNow,
}), true);
assert.equal(shouldDisableFailedSource({
  message: "店铺链接不存在",
  failedAt: deadNow.toISOString(),
  now: deadNow,
}), true);
assert.equal(shouldDisableFailedSource({
  message: "WAF challenge",
  failedAt: "2026-07-01T00:00:00.000Z",
  now: deadNow,
}), false);
assert.equal(shouldDisableFailedSource({
  message: "HTTP 403",
  failedAt: "2026-07-01T00:00:00.000Z",
  now: deadNow,
}), false);
assert.equal(shouldDisableFailedSource({
  message: "HTTP 525",
  failedAt: "2026-08-13T00:00:00.000Z",
  now: deadNow,
}), false);
assert.equal(shouldDisableFailedSource({
  message: "HTTP 525",
  failedAt: "2026-07-20T00:00:00.000Z",
  now: deadNow,
}), true);
assert.equal(shouldDisableFailedSource({
  message: "HTTP 525",
  failedAt: "2026-07-20T00:00:00.000Z",
  lastSuccessAt: "2026-07-21T00:00:00.000Z",
  now: deadNow,
}), false);
assert.equal(shouldDisableFailedSource({
  message: "curl: (28) Operation timed out after 60001 milliseconds with 0 bytes received",
  failedAt: "2026-07-20T00:00:00.000Z",
  now: deadNow,
}), true);
assert.equal(shouldDisableFailedSource({
  message: "fetch failed: getaddrinfo ENOTFOUND aibuji.com",
  failedAt: "2026-07-20T00:00:00.000Z",
  now: deadNow,
}), true);

const disabled = disableDeadSources([
  { id: "dead", name: "死店", adapter: "ldxp", core: true, url: "https://pay.ldxp.cn/shop/dead" },
  { id: "waf", name: "WAF店", adapter: "ldxp", url: "https://pay.ldxp.cn/shop/waf" },
  { id: "ok", name: "好店", adapter: "ldxp", url: "https://pay.ldxp.cn/shop/ok" },
  { id: "already", name: "已关", adapter: "ldxp", enabled: false, url: "https://pay.ldxp.cn/shop/already" },
], {
  lastFailures: {
    dead: { at: "2026-07-01T00:00:00.000Z", message: "店铺不存在" },
    waf: { at: "2026-07-01T00:00:00.000Z", message: "WAF" },
  },
  now: deadNow,
});
assert.equal(disabled.changed, true);
assert.equal(disabled.sources.find((source) => source.id === "dead").enabled, false);
assert.equal(disabled.sources.find((source) => source.id === "dead").disabledReason, "店铺不存在");
assert.equal(disabled.sources.find((source) => source.id === "waf").enabled, undefined);
assert.equal(disabled.sources.find((source) => source.id === "already").enabled, false);

const enabledAfterDisable = disabled.sources.filter((source) => source.enabled !== false);
assert.deepEqual(
  buildLdxpRefreshPlan({
    sources: enabledAfterDisable,
    now: deadNow,
    maxSourcesPerRun: 15,
  }).sources.map((source) => source.id),
  ["waf", "ok"],
);

// Repeated failures preserving firstFailedAt and legacy lastSuccess fallback
assert.equal(shouldDisableFailedSource({
  message: "HTTP 521",
  failedAt: "2026-12-25T04:00:00.000Z",
  firstFailedAt: "2026-12-06T18:31:32.000Z",
  lastSuccessAt: "2026-12-06T17:00:00.000Z",
  now: new Date("2026-12-25T05:00:00.000Z"),
}), true);
assert.equal(shouldDisableFailedSource({
  message: "HTTP 521",
  failedAt: "2026-12-25T04:00:00.000Z",
  lastSuccessAt: "2026-12-06T18:31:32.000Z",
  now: new Date("2026-12-25T05:00:00.000Z"),
}), true);
assert.equal(shouldDisableFailedSource({
  message: "HTTP 521",
  failedAt: "2026-12-25T04:00:00.000Z",
  firstFailedAt: "2026-12-24T00:00:00.000Z",
  lastSuccessAt: "2026-12-23T00:00:00.000Z",
  now: new Date("2026-12-25T05:00:00.000Z"),
}), false);

const legacyDisabled = disableDeadSources([
  { id: "dujiao-spark-zone", name: "Spark-zone", adapter: "dujiao", enabled: true, url: "https://spark-zone.org/" },
  { id: "recent-fail", name: "Recent", adapter: "dujiao", enabled: true, url: "https://recent.example/" },
], {
  lastFailures: {
    "dujiao-spark-zone": { at: "2026-12-25T03:57:54.000Z", message: "HTTP 521" },
    "recent-fail": { at: "2026-12-25T03:57:54.000Z", firstFailedAt: "2026-12-24T00:00:00.000Z", message: "HTTP 521" },
  },
  lastSuccess: {
    "dujiao-spark-zone": "2026-12-06T18:31:32.000Z",
    "recent-fail": "2026-12-23T18:00:00.000Z",
  },
  now: new Date("2026-12-25T05:00:00.000Z"),
});
assert.equal(legacyDisabled.changed, true);
assert.equal(legacyDisabled.sources.find((s) => s.id === "dujiao-spark-zone").enabled, false);
assert.equal(legacyDisabled.sources.find((s) => s.id === "recent-fail").enabled, true);

// Stale item expiration (> 7 days unseen/failing)
assert.deepEqual(
  mergeProductsWithStaleSourceItems({
    previousItems: [
      { id: "dead:1", sourceId: "dead-src", title: "old dead", fetchedAt: "2026-12-10T00:00:00.000Z" },
      { id: "fresh:1", sourceId: "fresh-src", title: "recent skipped", fetchedAt: "2026-12-24T12:00:00.000Z" },
    ],
    currentItems: [],
    failedSourceIds: new Set(["dead-src", "fresh-src"]),
    now: new Date("2026-12-25T05:00:00.000Z"),
    lastSuccess: {
      "dead-src": "2026-12-10T00:00:00.000Z",
      "fresh-src": "2026-12-24T12:00:00.000Z",
    },
  }).map((item) => item.id),
  ["fresh:1"],
);

// Scheduler state hygiene: prune orphans & expired cooldowns
const prunedScheduler = pruneLdxpSchedulerState({
  lastSuccess: { keep: "2026-12-25T00:00:00.000Z", orphan: "2026-10-01T00:00:00.000Z" },
  lastFailures: { keep: { at: "2026-12-25T00:00:00.000Z", message: "HTTP 502" }, orphan: { at: "2026-10-01T00:00:00.000Z", message: "x" } },
  lastDisabledProbes: { orphan: { at: "2026-10-01T00:00:00.000Z", ok: false } },
  cooldowns: {
    "wzyp.cn": { until: "2026-10-09T00:00:00.000Z", reason: "old" },
    "catfk.com": { until: "2026-12-25T10:00:00.000Z", reason: "active" },
  },
  cursorByHost: { "wzyp.cn": 2, "gone.example": 5 },
}, [
  { id: "keep", adapter: "ldxp", url: "https://wzyp.cn/shop/keep" },
  { id: "cat", adapter: "ldxp", url: "https://catfk.com/shop/cat" },
], new Date("2026-12-25T05:00:00.000Z"));
assert.deepEqual(Object.keys(prunedScheduler.lastSuccess), ["keep"]);
assert.deepEqual(Object.keys(prunedScheduler.lastFailures), ["keep"]);
assert.deepEqual(Object.keys(prunedScheduler.lastDisabledProbes), []);
assert.deepEqual(Object.keys(prunedScheduler.cooldowns), ["catfk.com"]);
assert.deepEqual(Object.keys(prunedScheduler.cursorByHost), ["wzyp.cn"]);

// Probe respects fallbackProxy and active ldxp domain cooldowns
{
  let receivedProxy = null;
  const probedInCooldown = [];
  const fakeProxy = { enabled: true, tag: "proxy-instance" };
  await probeAndRecoverDisabledSources([
    { id: "ldxp-cooled", adapter: "ldxp", enabled: false, url: "https://wzyp.cn/shop/cooled" },
    { id: "dujiao-recover", adapter: "dujiao", enabled: false, url: "https://recover.example/" },
  ], {
    schedulerState: {
      cooldowns: {
        "wzyp.cn": { until: "2026-12-25T10:00:00.000Z", reason: "WAF" },
      },
    },
    fallbackProxy: fakeProxy,
    now: new Date("2026-12-25T05:00:00.000Z"),
    probeFn: async (src, opts) => {
      probedInCooldown.push(src.id);
      receivedProxy = opts.fallbackProxy;
      return true;
    },
  });
  assert.deepEqual(probedInCooldown, ["dujiao-recover"]);
  assert.equal(receivedProxy, fakeProxy);
}

// Refresh lockfile acquisition, contention, stale takeover, and release
{
  const lockDir = await mkdtemp(join(tmpdir(), "codex-refresh-lock-"));
  const lockFile = join(lockDir, ".refresh.lock");
  try {
    const lock1 = await acquireRefreshLock(lockFile, { now: new Date("2026-12-25T05:00:00.000Z") });
    await assert.rejects(
      () => acquireRefreshLock(lockFile, { now: new Date("2026-12-25T05:05:00.000Z") }),
      /已有刷新任务正在运行/,
    );
    // Stale > 30 min takeover succeeds
    const lock2 = await acquireRefreshLock(lockFile, { now: new Date("2026-12-25T05:31:00.000Z") });
    // Old owner release must NOT remove lock2!
    await releaseRefreshLock(lock1);
    await assert.rejects(
      () => acquireRefreshLock(lockFile, { now: new Date("2026-12-25T05:32:00.000Z") }),
      /已有刷新任务正在运行/,
    );
    // Dead PID takeover succeeds
    await writeFile(lockFile, JSON.stringify({ pid: 999999, startedAt: "2026-12-25T05:32:00.000Z", token: "dead" }));
    const lock3 = await acquireRefreshLock(lockFile, {
      now: new Date("2026-12-25T05:33:00.000Z"),
      isPidAlive: () => false,
    });
    await releaseRefreshLock(lock3);
    // Lock file cleanly removed after release
    const lock4 = await acquireRefreshLock(lockFile, { now: new Date("2026-12-25T05:34:00.000Z") });
    await releaseRefreshLock(lock4);
  } finally {
    await rm(lockDir, { recursive: true, force: true });
  }
}

assert.deepEqual(
  pruneUnknownSourceFailures(
    { keep: { message: "x" }, gone: { message: "y" } },
    [{ id: "keep" }],
  ),
  { keep: { message: "x" } },
);

// Test probeAndRecoverDisabledSources
const probeNow = new Date("2026-08-31T12:00:00.000Z");
const testSchedulerState = {
  version: 1,
  cursorByHost: {},
  cooldowns: {},
  lastFailures: {
    recovered: { at: "2026-08-10T00:00:00.000Z", message: "HTTP 522" },
    stillDown: { at: "2026-08-10T00:00:00.000Z", message: "HTTP 522" },
  },
  lastSuccess: {
    recovered: "2026-08-01T00:00:00.000Z",
    stillDown: "2026-08-01T00:00:00.000Z",
  },
  lastDisabledProbes: {
    recentProbe: {
      at: "2026-08-31T06:00:00.000Z", // 6 hours ago
      ok: false,
    },
  },
};

const testSources = [
  { id: "active", name: "活跃店铺", enabled: true },
  { id: "recovered", name: "已恢复店铺", enabled: false, disabledAt: "2026-08-20T00:00:00.000Z", disabledReason: "HTTP 522" },
  { id: "stillDown", name: "仍挂掉店铺", enabled: false, disabledAt: "2026-08-20T00:00:00.000Z", disabledReason: "HTTP 522" },
  { id: "recentProbe", name: "刚刚探测过的店铺", enabled: false, disabledAt: "2026-08-20T00:00:00.000Z", disabledReason: "HTTP 522" },
];

const probedIds = [];
const mockProbeFn = async (source) => {
  probedIds.push(source.id);
  if (source.id === "recovered") return true;
  throw new Error("HTTP 522 仍然超时");
};

const probeResult = await probeAndRecoverDisabledSources(testSources, {
  schedulerState: testSchedulerState,
  now: probeNow,
  probeIntervalMs: 24 * 60 * 60 * 1000,
  probeFn: mockProbeFn,
});

assert.equal(probeResult.changed, true);
assert.equal(probeResult.recovered.length, 1);
assert.equal(probeResult.recovered[0].id, "recovered");
assert.equal(probeResult.recovered[0].enabled, true);
assert.equal(probeResult.recovered[0].disabledAt, undefined);
assert.equal(probeResult.recovered[0].disabledReason, undefined);

// recentProbe should have been skipped because it was probed 6 hours ago (< 24 hours)
assert.deepEqual(probedIds, ["recovered", "stillDown"]);

// Source array in result
const recoveredInList = probeResult.sources.find((s) => s.id === "recovered");
assert.equal(recoveredInList.enabled, true);
const stillDownInList = probeResult.sources.find((s) => s.id === "stillDown");
assert.equal(stillDownInList.enabled, false);
const recentInList = probeResult.sources.find((s) => s.id === "recentProbe");
assert.equal(recentInList.enabled, false);

// schedulerState mutations
assert.equal(testSchedulerState.lastFailures.recovered, undefined);
assert.equal(testSchedulerState.lastSuccess.recovered, "2026-08-31T12:00:00.000Z");
assert.deepEqual(testSchedulerState.lastDisabledProbes.recovered, {
  at: "2026-08-31T12:00:00.000Z",
  ok: true,
});
assert.equal(testSchedulerState.lastDisabledProbes.stillDown.ok, false);
assert.match(testSchedulerState.lastDisabledProbes.stillDown.error, /HTTP 522/);
assert.equal(resolveDisabledSourceProbeIntervalMs({ DISABLED_SOURCE_PROBE_HOURS: "12" }), 12 * 3600 * 1000);


const historyProduct = {
  id: "sku-1",
  price: 10,
  stockStatus: "in_stock",
  stockCount: 5,
};
let history = appendHistoryPoints({ version: 1, items: {} }, {
  productIds: ["sku-1"],
  products: [historyProduct],
  now: new Date("2026-08-14T02:00:00.000Z"),
});
assert.equal(history.items["sku-1"].points.length, 1);
history = appendHistoryPoints(history, {
  productIds: ["sku-1"],
  products: [historyProduct],
  now: new Date("2026-08-14T02:30:00.000Z"),
});
assert.equal(history.items["sku-1"].points.length, 1);
history = appendHistoryPoints(history, {
  productIds: ["sku-1"],
  products: [{ ...historyProduct, price: 8 }],
  now: new Date("2026-08-14T02:40:00.000Z"),
});
assert.equal(history.items["sku-1"].points.length, 2);
history = appendHistoryPoints(history, {
  productIds: ["sku-1"],
  products: [{ ...historyProduct, price: 8 }],
  now: new Date("2026-08-14T03:40:00.000Z"),
});
assert.equal(history.items["sku-1"].points.length, 3);
assert.deepEqual(summarizeHistory(history.items["sku-1"].points), {
  count: 3,
  low: 8,
  high: 10,
  last: history.items["sku-1"].points[2],
});

const pruned = pruneHistory({
  version: 1,
  items: {
    "sku-1": {
      points: [
        { t: "2026-07-01T00:00:00.000Z", p: 1, s: "in_stock", c: 1 },
        { t: "2026-08-10T00:00:00.000Z", p: 2, s: "in_stock", c: 1 },
      ],
    },
    "sku-gone": {
      points: [{ t: "2026-08-10T00:00:00.000Z", p: 3, s: "in_stock", c: 1 }],
    },
  },
}, {
  now: new Date("2026-08-14T00:00:00.000Z"),
  keepIds: ["sku-1"],
});
assert.deepEqual(Object.keys(pruned.items), ["sku-1"]);
assert.equal(pruned.items["sku-1"].points.length, 1);
assert.equal(pruned.items["sku-1"].points[0].p, 2);

const historyDir = await mkdtemp(join(tmpdir(), "codex-price-compare-history-"));
try {
  await writeFile(join(historyDir, "2026-08-01T00-00-00-000Z-products.json"), JSON.stringify({
    items: [{ id: "sku-1", price: 9, stockStatus: "in_stock", stockCount: 2 }],
  }));
  await writeFile(join(historyDir, "2026-08-10T00-00-00-000Z-products.json"), JSON.stringify({
    items: [{ id: "sku-1", price: 7, stockStatus: "out_of_stock", stockCount: 0 }],
  }));
  await writeFile(
    join(historyDir, "2026-08-12T00-00-00-000Z-products.json.gz"),
    gzipSync(JSON.stringify({
      items: [{ id: "sku-1", price: 8.5, stockStatus: "in_stock", stockCount: 5 }],
    })),
  );
  const filled = await backfillHistoryFromBackups({
    history: { version: 1, items: {} },
    backupDir: pathToFileURL(`${historyDir}/`),
    productIds: ["sku-1"],
    now: new Date("2026-08-14T00:00:00.000Z"),
  });
  assert.equal(filled.items["sku-1"].points.length, 3);
  assert.equal(filled.items["sku-1"].points[0].p, 9);
  assert.equal(filled.items["sku-1"].points[1].p, 7);
  assert.equal(filled.items["sku-1"].points[1].s, "out_of_stock");
  assert.equal(filled.items["sku-1"].points[2].p, 8.5);
  assert.equal(filled.items["sku-1"].points[2].c, 5);
} finally {
  await rm(historyDir, { recursive: true, force: true });
}

{
  const server = createServer(async (req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(301, { location: "/target" });
      res.end();
      return;
    }
    if (req.url === "/target") {
      let body = "";
      for await (const chunk of req) {
        body += chunk;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ method: req.method, data: JSON.parse(body) }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const result = await requestJson(`http://127.0.0.1:${port}/redirect`, {
      method: "POST",
      body: { token: "redirect-token" },
    });
    assert.deepEqual(result, {
      method: "POST",
      data: { token: "redirect-token" },
    });
  } finally {
    server.close();
  }
}

{
  assert.equal(isDomesticWafHost("wzyp.cn"), true);
  assert.equal(isDomesticWafHost("SUB.WZYP.CN"), true);
  assert.equal(isDomesticWafHost("pay.ldxp.cn"), true);
  assert.equal(isDomesticWafHost("spark-zone.org"), false);
  assert.equal(isDomesticWafHost("catfk.com"), false);
}

{
  const server = createServer((req, res) => {
    res.writeHead(200, {
      "set-cookie": [
        "acw_tc=test_tc_token; path=/; HttpOnly",
        "PHPSESSID=test_session_id; path=/",
      ],
    });
    res.end("<html><body>Shop Page</body></html>");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const session = await prewarmLdxpSession({ url: `http://127.0.0.1:${port}/shop/test` });
    assert.ok(session.cookie.includes("acw_tc=test_tc_token"));
    assert.ok(session.cookie.includes("PHPSESSID=test_session_id"));
  } finally {
    server.close();
  }
}

{
  let fallbackInvoked = false;
  const dummyFallback = {
    enabled: true,
    fetchJson: async () => {
      fallbackInvoked = true;
      return { ok: true };
    },
  };

  // wzyp.cn should bypass fallbackProxy
  await assert.rejects(
    () => requestJson("https://wzyp.cn/non-existent-fail-test", { fallbackProxy: dummyFallback }),
    /HTTP 404|fetch failed|非 JSON/,
  );
  assert.equal(fallbackInvoked, false);
}


{
  const { runHostGroups, resolveRefreshConcurrency } = await import("../src/refresh.mjs");
  assert.equal(resolveRefreshConcurrency({}), 6);
  assert.equal(resolveRefreshConcurrency({ REFRESH_CONCURRENCY: "2" }), 2);
  assert.equal(resolveRefreshConcurrency({ REFRESH_CONCURRENCY: "x" }), 6);

  let active = 0;
  let peak = 0;
  const seen = [];
  await runHostGroups([["a1", "a2"], ["b1"], ["c1"], ["d1"], ["e1"]], async (group) => {
    active += 1;
    peak = Math.max(peak, active);
    for (const id of group) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.push(id);
    }
    active -= 1;
  }, 2);
  assert.equal(peak, 2);
  assert.equal(seen.length, 6);
  assert.ok(seen.indexOf("a1") < seen.indexOf("a2"));
  console.log("host group concurrency tests passed");
}
