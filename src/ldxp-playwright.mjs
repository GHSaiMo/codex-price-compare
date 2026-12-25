import { execFile } from "node:child_process";

const DEFAULT_LOCAL_PROFILE = ".playwright-ldxp-profile";
const DEFAULT_REMOTE_PROFILE = "/tmp/codex-price-compare-ldxp-profile";
const DEFAULT_REMOTE_CWD = "/root/codex-price-compare";
const DEFAULT_WORKER_TIMEOUT_MS = 120_000;
const MAX_BATCH_WORKER_TIMEOUT_MS = 600_000;

const activeChildren = new Set();
let playwrightMutexChain = Promise.resolve();

function withPlaywrightMutex(task) {
  const run = playwrightMutexChain.then(task, task);
  playwrightMutexChain = run.then(() => {}, () => {});
  return run;
}

function execTrackedFile(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(command, args, options, (error, stdout, stderr) => {
      activeChildren.delete(child);
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout, stderr });
    });
    activeChildren.add(child);
  });
}

export function killActivePlaywrightWorkers() {
  let killed = 0;
  for (const child of activeChildren) {
    try {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        killed += 1;
      }
    } catch {
      // ignore already-exited child
    }
  }
  activeChildren.clear();
  return killed;
}

export const workerSource = String.raw`
(async () => {
  const { chromium } = await import("playwright");

  const payload = JSON.parse(Buffer.from(process.argv[1], "base64").toString("utf8"));
  const isBatch = Array.isArray(payload.sources);
  const sources = isBatch ? payload.sources : [payload.source];
  const delayMinMs = Math.max(0, Number(payload.delayMinMs || 0));
  const delayMaxMs = Math.max(delayMinMs, Number(payload.delayMaxMs || delayMinMs));
  const domainSkipPatterns = [
    /HTTP 403\b/,
    /WAF/i,
    /blocked/i,
    /http_bot/i,
    /http_custom/i,
    /非 JSON/,
  ];

  async function postJsonOnce(page, base, path, body) {
    const target = new URL(path, base).href;
    const result = await page.evaluate(async ({ target, body }) => {
      const response = await fetch(target, {
        method: "POST",
        headers: {
          "accept": "application/json, text/plain, */*",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        credentials: "include",
        signal: AbortSignal.timeout(15000),
      });
      return {
        status: response.status,
        contentType: response.headers.get("content-type") || "",
        text: await response.text(),
      };
    }, { target, body });

    if (result.status < 200 || result.status >= 300) {
      throw new Error("HTTP " + result.status + " " + target);
    }
    try {
      return JSON.parse(result.text);
    } catch {
      throw new Error("Playwright 返回非 JSON: " + target + " " + result.text.replace(/\s+/g, " ").slice(0, 120));
    }
  }

  async function postJson(page, base, path, body) {
    const attempts = Math.max(1, Number(payload.requestRetryAttempts || 1));
    const delayMs = Math.max(0, Number(payload.requestRetryDelayMs || 0));
    let lastError;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        return await postJsonOnce(page, base, path, body);
      } catch (error) {
        lastError = error;
        if (attempt >= attempts) break;
        await page.waitForTimeout(delayMs);
      }
    }

    throw lastError;
  }

  async function fetchOneSource(page, source) {
    const base = new URL(source.url);
    await page.goto(source.url, { waitUntil: "domcontentloaded", timeout: payload.timeoutMs });
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
    if (payload.manualWaitMs > 0) {
      await page.waitForTimeout(payload.manualWaitMs);
    }

    const info = await postJson(page, base, "/shopApi/Shop/info", { token: source.token });
    if (info.code !== 1) throw new Error(info.msg || "店铺信息读取失败");

    const shop = info.data;
    const goodsTypes = Array.isArray(shop.goods_type_sort) ? shop.goods_type_sort : ["card"];
    const goodsLists = [];

    for (const goodsType of goodsTypes) {
      let current = 1;
      while (current <= 20) {
        const data = await postJson(page, base, "/shopApi/Shop/goodsList", {
          token: source.token,
          keywords: "",
          category_id: 0,
          goods_type: goodsType,
          current,
          pageSize: 50,
        });
        if (data.code !== 1) throw new Error(data.msg || "商品列表读取失败");
        const list = data.data?.list || [];
        goodsLists.push(...list);
        if (list.length < 50) break;
        current += 1;
      }
    }

    return { shop, goods: goodsLists };
  }

  const context = await chromium.launchPersistentContext(payload.userDataDir, {
    channel: payload.channel,
    headless: payload.headless,
    viewport: { width: 1280, height: 900 },
    locale: "zh-CN",
    args: [
      "--disable-blink-features=AutomationControlled",
    ],
    ignoreDefaultArgs: ["--enable-automation"],
  });

  await context.addInitScript(() => {
    try {
      delete Object.getPrototypeOf(navigator).webdriver;
      Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    } catch {}
  });

  try {
    const page = context.pages()[0] || await context.newPage();
    if (!isBatch) {
      const output = await fetchOneSource(page, sources[0]);
      console.log(JSON.stringify(output));
      return;
    }

    const results = [];
    const blockedHosts = new Set();
    const lastHostRequestAt = new Map();

    for (const source of sources) {
      const host = new URL(source.url).host;
      if (blockedHosts.has(host)) {
        results.push({
          sourceId: source.id,
          ok: false,
          error: "同域名 " + host + " 已触发 WAF/采集失败，本轮跳过",
        });
        continue;
      }

      const lastAt = lastHostRequestAt.get(host);
      if (lastAt && delayMaxMs > 0) {
        const targetDelay = Math.round(delayMinMs + Math.random() * (delayMaxMs - delayMinMs));
        const waitMs = targetDelay - (Date.now() - lastAt);
        if (waitMs > 0) {
          await page.waitForTimeout(waitMs);
        }
      }

      try {
        const data = await fetchOneSource(page, source);
        lastHostRequestAt.set(host, Date.now());
        results.push({
          sourceId: source.id,
          ok: true,
          shop: data.shop,
          goods: data.goods,
        });
      } catch (error) {
        lastHostRequestAt.set(host, Date.now());
        const message = error instanceof Error ? error.message : String(error);
        if (domainSkipPatterns.some((pattern) => pattern.test(message))) {
          blockedHosts.add(host);
        }
        results.push({
          sourceId: source.id,
          ok: false,
          error: message,
        });
      }
    }

    console.log(JSON.stringify({ results }));
  } finally {
    await context.close();
  }
})().catch((error) => {
  console.error(error?.stack || String(error));
  process.exit(1);
});
`;

function boolFromEnv(value, defaultValue) {
  if (value === undefined) return defaultValue;
  return !["0", "false", "no", "off"].includes(String(value).trim().toLowerCase());
}

function summarizeWorkerError(error) {
  const text = `${error?.stderr || ""}\n${error?.message || error}`;
  const usefulLine = text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => (
      /^Error: /.test(line)
      || /^browserType\./.test(line)
      || /^Timeout/.test(line)
      || /^Windows /.test(line)
      || /^SyntaxError:/.test(line)
    ));
  return (usefulLine || text.split("\n").find(Boolean) || "未知错误")
    .replace(/^Error:\s*/, "")
    .slice(0, 240);
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function resolveWorkerTimeoutMs(payload, env = process.env) {
  const configured = Number(env.LDXP_PLAYWRIGHT_WORKER_TIMEOUT_MS);
  if (Number.isFinite(configured) && configured >= 1000) {
    return Math.round(configured);
  }
  const count = Array.isArray(payload.sources) ? Math.max(1, payload.sources.length) : 1;
  if (count <= 1) return DEFAULT_WORKER_TIMEOUT_MS;
  return Math.min(MAX_BATCH_WORKER_TIMEOUT_MS, Math.max(DEFAULT_WORKER_TIMEOUT_MS, count * 45_000));
}

export function buildLdxpPlaywrightRunners(env = process.env) {
  const runners = [{ id: "local", kind: "local" }];
  const sshHost = String(env.LDXP_PLAYWRIGHT_VPS_HOST || env.FALLBACK_SSH_HOST || "").trim();
  if (sshHost) runners.push({ id: "vps", kind: "ssh", host: sshHost });

  const windowsHost = String(env.LDXP_WINDOWS_TAILSCALE_IP || "").trim();
  if (windowsHost) {
    runners.push({ id: "windows", kind: "windows-tailscale", host: windowsHost });
  }
  return runners;
}

export function buildLdxpPlaywrightPayload(source, runner, env = process.env) {
  return {
    source,
    channel: String(env.LDXP_PLAYWRIGHT_CHANNEL || "chrome"),
    headless: boolFromEnv(env.LDXP_PLAYWRIGHT_HEADLESS, true),
    manualWaitMs: Number(env.LDXP_PLAYWRIGHT_MANUAL_WAIT_MS || 0),
    requestRetryAttempts: Number(env.LDXP_PLAYWRIGHT_REQUEST_RETRY_ATTEMPTS || 4),
    requestRetryDelayMs: Number(env.LDXP_PLAYWRIGHT_REQUEST_RETRY_DELAY_MS || 3000),
    timeoutMs: Number(env.LDXP_PLAYWRIGHT_TIMEOUT_MS || 60000),
    remoteCwd: String(env.LDXP_PLAYWRIGHT_REMOTE_CWD || DEFAULT_REMOTE_CWD),
    userDataDir: runner.kind === "ssh"
      ? String(env.LDXP_PLAYWRIGHT_REMOTE_PROFILE || DEFAULT_REMOTE_PROFILE)
      : String(env.LDXP_PLAYWRIGHT_PROFILE || DEFAULT_LOCAL_PROFILE),
  };
}

export function buildLocalWorkerArgs(payload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64");
  return ["--input-type=module", "-e", workerSource, encoded];
}

export function buildSshWorkerCommand(payload) {
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64");
  const encodedSource = Buffer.from(workerSource).toString("base64");
  const remoteCwd = payload.remoteCwd || DEFAULT_REMOTE_CWD;
  const evalCode = `eval(Buffer.from(${JSON.stringify(encodedSource)}, "base64").toString("utf8"))`;
  return `cd ${shellQuote(remoteCwd)} && ${[
    "node",
    "--input-type=module",
    "-e",
    evalCode,
    encodedPayload,
  ].map(shellQuote).join(" ")}`;
}

async function runLocalWorker(payload, { env = process.env, execFn = execTrackedFile } = {}) {
  const args = buildLocalWorkerArgs(payload);
  const { stdout } = await execFn(process.execPath, args, {
    maxBuffer: 50 * 1024 * 1024,
    timeout: resolveWorkerTimeoutMs(payload, env),
    killSignal: "SIGKILL",
  });
  return JSON.parse(stdout);
}

async function runSshWorker(runner, payload, { env = process.env, execFn = execTrackedFile } = {}) {
  const command = buildSshWorkerCommand(payload);
  const { stdout } = await execFn("ssh", [runner.host, command], {
    maxBuffer: 50 * 1024 * 1024,
    timeout: resolveWorkerTimeoutMs(payload, env),
    killSignal: "SIGKILL",
  });
  return JSON.parse(stdout);
}

async function runWindowsProbe(runner, { execFn = execTrackedFile } = {}) {
  await execFn("ping", ["-c", "1", "-W", "2", runner.host], {
    maxBuffer: 1024 * 1024,
    timeout: 5000,
    killSignal: "SIGKILL",
  });
  throw new Error(`Windows ${runner.host} 可达，但未配置可远程执行 Playwright 的通道`);
}

async function runWithRunners(buildPayloadForRunner, env = process.env, deps = {}) {
  const errors = [];
  for (const runner of buildLdxpPlaywrightRunners(env)) {
    try {
      const payload = buildPayloadForRunner(runner);
      if (runner.kind === "local") return await runLocalWorker(payload, { env, execFn: deps.execFn });
      if (runner.kind === "ssh") return await runSshWorker(runner, payload, { env, execFn: deps.execFn });
      if (runner.kind === "windows-tailscale") return await runWindowsProbe(runner, { execFn: deps.execFn });
    } catch (error) {
      errors.push(`${runner.id}: ${summarizeWorkerError(error)}`);
    }
  }
  throw new Error(`Playwright ldxp 采集失败：${errors.join(" | ")}`);
}

export async function fetchLdxpViaPlaywright(source, env = process.env, deps = {}) {
  return withPlaywrightMutex(() => runWithRunners(
    (runner) => buildLdxpPlaywrightPayload(source, runner, env),
    env,
    deps,
  ));
}

export async function fetchLdxpBatchViaPlaywright(sources, {
  env = process.env,
  delayMinMs = 0,
  delayMaxMs = 0,
  execFn,
} = {}) {
  if (!Array.isArray(sources) || sources.length === 0) {
    return { results: [] };
  }
  return withPlaywrightMutex(() => runWithRunners(
    (runner) => {
      const basePayload = buildLdxpPlaywrightPayload(sources[0], runner, env);
      return {
        ...basePayload,
        sources,
        delayMinMs,
        delayMaxMs,
      };
    },
    env,
    { execFn },
  ));
}
