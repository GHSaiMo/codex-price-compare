const sourceList = document.querySelector("#sourceList");
const adminSummary = document.querySelector("#adminSummary");
const refreshForm = document.querySelector("#refreshForm");
const refreshIntervalMinutes = document.querySelector("#refreshIntervalMinutes");
const refreshNow = document.querySelector("#refreshNow");
const refreshStatus = document.querySelector("#refreshStatus");
const stockWatchForm = document.querySelector("#stockWatchForm");
const stockWatchUrl = document.querySelector("#stockWatchUrl");
const stockWatchTarget = document.querySelector("#stockWatchTarget");
const stockWatchDigest = document.querySelector("#stockWatchDigest");
const stockWatchStatus = document.querySelector("#stockWatchStatus");
const stockWatchList = document.querySelector("#stockWatchList");
const sourceBackLink = document.querySelector(".source-back-link");

const productsUrl = document.body.dataset.productsUrl || "data/products.json";
const sourcesUrl = document.body.dataset.sourcesUrl || "data/sources.json";
const metaUrl = document.body.dataset.metaUrl || "data/meta.json";
const refreshStatusUrl = "/api/refresh";
const refreshSettingsUrl = "/api/refresh-settings";
const refreshNowUrl = "/api/refresh";
const stockWatchUrlApi = "/api/stock-watch";
const coreSourceUrl = (sourceId) => `/api/sources/${encodeURIComponent(sourceId)}`;
const DATA_RELOAD_INTERVAL_MS = 60 * 1000;
const MAX_VISIBLE_PRICE = 2000;
const ADMIN_TOKEN_STORAGE_KEY = "codex_admin_token";

const REC_STATUS_LABELS = {
  pending: "待审核",
  accepted: "已通过",
  ignored: "已忽略",
};

let products = [];
let sources = [];
let meta = {};
let stockWatchItems = [];
let unknownProductsBySource = new Map();
let sourceHealthById = new Map();
let totalUnknownCount = 0;
let authPaused = false;
let authPromptInFlight = false;

if (
  sourceBackLink &&
  window.location?.port === "49174" &&
  window.location?.hostname &&
  window.location.hostname !== "127.0.0.1" &&
  window.location.hostname !== "localhost"
) {
  const rawHost = window.location.hostname;
  const host = rawHost.includes(":") && !rawHost.startsWith("[") ? `[${rawHost}]` : rawHost;
  const backHref = safeHttpUrl(`${window.location.protocol}//${host}:49173/`);
  if (backHref) sourceBackLink.href = backHref;
}

function clearElement(element) {
  while (element.firstChild) {
    element.removeChild(element.firstChild);
  }
}

function safeHttpUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function isValidPrice(price) {
  return typeof price === "number" && Number.isFinite(price) && price > 0;
}

function readAdminToken() {
  try {
    return sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY) || "";
  } catch {
    return "";
  }
}

function saveAdminToken(token) {
  try {
    if (token) sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, token);
    else sessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
  } catch {}
}

async function apiFetch(url, options = {}) {
  const { _retriedAuth = false, headers: rawHeaders, ...restOptions } = options;
  const headers = {
    "X-Requested-With": "fetch",
    ...(rawHeaders || {}),
  };

  if (restOptions.body !== undefined) {
    const hasContentType = Object.keys(headers).some((k) => k.toLowerCase() === "content-type");
    if (!hasContentType) {
      headers["Content-Type"] = "application/json";
    }
  }

  const sentToken = readAdminToken();
  if (sentToken) {
    headers["X-Admin-Token"] = sentToken;
  }

  const response = await fetch(url, {
    cache: "no-store",
    ...restOptions,
    headers,
  });

  if (response.status === 401) {
    const latestToken = readAdminToken();
    if (!_retriedAuth && latestToken && latestToken !== sentToken) {
      return apiFetch(url, { ...options, _retriedAuth: true });
    }
    if (!_retriedAuth && !authPromptInFlight && !authPaused && typeof window.prompt === "function") {
      authPromptInFlight = true;
      let entered = "";
      try {
        entered = String(window.prompt("后台接口需要认证令牌 (ADMIN_TOKEN)，请输入：") || "").trim();
      } finally {
        authPromptInFlight = false;
      }
      if (entered) {
        saveAdminToken(entered);
        authPaused = false;
        return apiFetch(url, { ...options, _retriedAuth: true });
      }
      saveAdminToken("");
      authPaused = true;
    }
    throw new Error("认证失败 (HTTP 401)");
  }

  if (response.status === 403) {
    throw new Error("无权访问 (HTTP 403)");
  }

  const contentType = String(response.headers?.get?.("content-type") || "").toLowerCase();
  let data = null;
  if (contentType.includes("application/json")) {
    try {
      data = await response.json();
    } catch {
      data = null;
    }
  } else {
    const text = await response.text().catch(() => "");
    if (!response.ok) {
      const snippet = text.trim().replace(/\s+/g, " ").slice(0, 120);
      throw new Error(snippet || `HTTP ${response.status}`);
    }
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`返回非 JSON 响应 (HTTP ${response.status})`);
    }
  }

  if (!response.ok) {
    throw new Error(data?.message || `HTTP ${response.status}`);
  }
  return data;
}

function rebuildAdminIndexes() {
  unknownProductsBySource = new Map();
  totalUnknownCount = 0;
  for (const item of products) {
    if (item.subtype !== "unknown") continue;
    totalUnknownCount += 1;
    const sourceId = item.sourceId;
    if (!sourceId) continue;
    let list = unknownProductsBySource.get(sourceId);
    if (!list) {
      list = [];
      unknownProductsBySource.set(sourceId, list);
    }
    list.push(item);
  }

  sourceHealthById = new Map();
  if (Array.isArray(meta.sources)) {
    for (const entry of meta.sources) {
      if (entry?.sourceId) sourceHealthById.set(entry.sourceId, entry);
    }
  } else {
    for (const entry of meta.ldxp?.skipped || []) {
      if (entry?.sourceId) {
        sourceHealthById.set(entry.sourceId, {
          status: String(entry.reason || "").includes("冷却") ? "cooldown" : "skipped",
          reason: entry.reason || null,
          ageHours: null,
        });
      }
    }
    for (const entry of meta.errors || []) {
      if (entry?.sourceId && !sourceHealthById.has(entry.sourceId)) {
        sourceHealthById.set(entry.sourceId, {
          status: "failed",
          reason: entry.message,
          ageHours: null,
        });
      }
    }
  }
}

function sourceHealth(sourceId) {
  return sourceHealthById.get(sourceId) || null;
}

function healthStatusLabel(status) {
  return {
    ok: "已刷新",
    skipped: "本轮跳过",
    cooldown: "冷却中",
    failed: "失败",
  }[status] || status || "未知";
}

function formatAgeHours(hours) {
  if (hours == null || !Number.isFinite(hours)) return "年龄未知";
  if (hours < 1) return "刚刚刷新";
  if (hours < 48) return `${Math.round(hours)} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

function createHistorySparkline(history) {
  const points = Array.isArray(history?.points)
    ? history.points.filter((point) => isValidPrice(point?.p))
    : [];
  const hasLowHigh = isValidPrice(history?.low) && isValidPrice(history?.high);
  if (points.length < 2 && !hasLowHigh) return null;

  const wrap = document.createElement("div");
  wrap.className = "watch-history";

  const label = document.createElement("span");
  if (hasLowHigh) {
    label.textContent = `14日 ¥${history.low}–¥${history.high}`;
  } else {
    label.textContent = "暂无价格走势";
  }
  wrap.append(label);

  if (points.length >= 2) {
    const prices = points.map((point) => point.p);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    const width = 120;
    const height = 28;
    const pad = 2;
    const coords = prices.map((price, index) => {
      const x = pad + (index / (prices.length - 1)) * (width - pad * 2);
      const y = max === min
        ? height / 2
        : pad + (1 - (price - min) / (max - min)) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "watch-sparkline");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.setAttribute("aria-hidden", "true");
    const polyline = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    polyline.setAttribute("fill", "none");
    polyline.setAttribute("stroke", "currentColor");
    polyline.setAttribute("stroke-width", "1.5");
    polyline.setAttribute("points", coords);
    svg.append(polyline);
    wrap.append(svg);
  }
  return wrap;
}

function unknownProductsForSource(sourceId) {
  return unknownProductsBySource.get(sourceId) || [];
}

function visibleProducts(items) {
  return items.filter((item) => !(typeof item.price === "number" && Number.isFinite(item.price) && item.price >= MAX_VISIBLE_PRICE));
}

function displayMatchReasons(item) {
  return Array.isArray(item.matchReasons) && item.matchReasons.length > 0
    ? item.matchReasons.join("；")
    : "无命中关键词";
}

function stockLabel(item) {
  const status = item?.stockStatus || "unknown";
  if (status === "out_of_stock") return "缺货";
  if (status === "low_stock") return item.stockCount == null ? "低库存" : `低库存 ${item.stockCount}`;
  if (status === "in_stock") return item.stockCount == null ? "有货" : `库存 ${item.stockCount}`;
  return "库存未知";
}

function formatPrice(price) {
  return isValidPrice(price) ? `¥${price}` : "价格未知";
}

function createProductRow(item) {
  const row = document.createElement("a");
  row.className = "admin-product-row is-unknown";
  const safeHref = safeHttpUrl(item?.url);
  if (safeHref) {
    row.href = safeHref;
    row.target = "_blank";
    row.rel = "noopener noreferrer";
  }

  const title = document.createElement("span");
  title.className = "admin-product-title";
  title.textContent = item.title || "";

  const category = document.createElement("span");
  category.className = "count-pill";
  category.textContent = item.sourceCategory || "未分类";

  const price = document.createElement("span");
  price.className = "admin-product-price";
  price.textContent = formatPrice(item.price);

  const reasons = document.createElement("span");
  reasons.className = "match-reasons";
  reasons.textContent = displayMatchReasons(item);

  row.append(title, category, price, reasons);
  return row;
}

function createCoreSourceToggle(source) {
  const label = document.createElement("label");
  label.className = "core-source-toggle";

  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = source.core === true;
  input.addEventListener("change", () => updateCoreSource(source.id, input.checked, input));

  const text = document.createElement("span");
  text.textContent = "核心";

  label.append(input, text);
  return label;
}

function renderSources() {
  clearElement(sourceList);
  const lastRefresh = meta.generatedAt ? new Date(meta.generatedAt).toLocaleString("zh-CN") : "尚未刷新";
  const nextRefreshAt = meta.nextRefreshAt ? new Date(meta.nextRefreshAt).toLocaleString("zh-CN") : "等待服务端调度";
  const attempted = meta.attemptedCount ?? meta.successCount ?? sources.length;
  const skipped = meta.skippedCount ?? meta.ldxp?.staleSourceCount ?? 0;
  const failed = meta.failureCount ?? 0;
  adminSummary.textContent = `共 ${sources.length} 个店铺，本轮抓取 ${attempted}、跳过 ${skipped}、失败 ${failed}；${totalUnknownCount} 条 unknown。最近刷新：${lastRefresh}；下次刷新：${nextRefreshAt}`;

  const fragment = document.createDocumentFragment();
  for (const source of sources) {
    const unknownProducts = unknownProductsForSource(source.id);
    const card = document.createElement("article");
    card.className = "source-card";

    const header = document.createElement("div");
    header.className = "source-card-header";

    const name = document.createElement("strong");
    name.textContent = source.name || "";

    const adapter = document.createElement("span");
    adapter.className = "adapter-pill";
    adapter.textContent = source.adapter || "";

    const count = document.createElement("span");
    count.className = "count-pill";
    count.textContent = `unknown: ${unknownProducts.length}`;

    const health = sourceHealth(source.id);
    const hasRecentFailure = Boolean(
      health?.lastError
      && (!health.lastSuccessAt || (health.lastFailureAt && new Date(health.lastFailureAt).getTime() >= new Date(health.lastSuccessAt).getTime()))
    );
    if (source.enabled === false) {
      const status = document.createElement("span");
      status.className = "status-pill status-failed";
      status.textContent = "已停用";
      header.append(name, adapter, count, status);
    } else if (health) {
      const status = document.createElement("span");
      const statusClass = hasRecentFailure && health.status === "skipped" ? "status-failed" : `status-${health.status || "skipped"}`;
      status.className = `status-pill ${statusClass}`;
      const statusPrefix = hasRecentFailure && health.status === "skipped"
        ? `${healthStatusLabel(health.status)}（上次失败）`
        : healthStatusLabel(health.status);
      status.textContent = `${statusPrefix} · ${formatAgeHours(health.ageHours)}`;
      header.append(name, adapter, count, status);
    } else {
      header.append(name, adapter, count);
    }
    if (source.adapter === "ldxp") {
      header.appendChild(createCoreSourceToggle(source));
    }

    card.appendChild(header);

    if (health?.reason || source.disabledReason || (hasRecentFailure && health?.lastError)) {
      const reason = document.createElement("p");
      reason.className = "source-health";
      let text = source.disabledReason || health?.reason || "";
      if (hasRecentFailure && health?.lastError && !text.includes(health.lastError)) {
        text = text ? `${text}（上次失败：${health.lastError}）` : `上次失败：${health.lastError}`;
      }
      reason.textContent = text;
      card.appendChild(reason);
    }

    if (unknownProducts.length > 0) {
      const productRows = document.createElement("div");
      productRows.className = "source-products";
      const rowsFrag = document.createDocumentFragment();
      for (const item of unknownProducts) {
        rowsFrag.appendChild(createProductRow(item));
      }
      productRows.appendChild(rowsFrag);
      card.appendChild(productRows);
    }

    fragment.appendChild(card);
  }
  sourceList.appendChild(fragment);
}

function renderStockWatch() {
  clearElement(stockWatchList);
  if (stockWatchItems.length === 0) {
    const empty = document.createElement("p");
    empty.className = "source-card-empty";
    empty.textContent = "暂无关注商品。";
    stockWatchList.appendChild(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const entry of stockWatchItems) {
    const current = entry.current || {};
    const row = document.createElement("article");
    row.className = "stock-watch-row";

    const main = document.createElement("div");
    main.className = "stock-watch-main";

    const title = document.createElement("a");
    title.className = "admin-product-title";
    const safeHref = safeHttpUrl(current.url) || safeHttpUrl(entry.url);
    if (safeHref) {
      title.href = safeHref;
      title.target = "_blank";
      title.rel = "noopener noreferrer";
    }
    title.textContent = current.title || entry.title || "";

    const metaLine = document.createElement("span");
    metaLine.className = "match-reasons";
    const missingLabel = !entry.current && entry.missingSince
      ? ` · 已消失 ${formatTime(entry.missingSince)}`
      : "";
    const targetLabel = isValidPrice(entry.targetPrice) ? ` · 到价 ¥${entry.targetPrice}` : "";
    metaLine.textContent = `${current.sourceName || entry.sourceName || "未知来源"} · ${entry.productId}${targetLabel}${missingLabel}`;

    main.append(title, metaLine);
    const history = createHistorySparkline(entry.history);
    if (history) main.append(history);

    const price = document.createElement("span");
    price.className = "admin-product-price stock-watch-price";
    price.textContent = formatPrice(isValidPrice(current.price) ? current.price : entry.lastPrice);

    const stock = document.createElement("span");
    const stockItem = current.stockStatus ? current : {
      stockStatus: entry.missingSince ? "missing" : entry.lastStockStatus,
      stockCount: entry.lastStockCount,
    };
    stock.className = `stock-pill stock-${stockItem.stockStatus || "unknown"}`;
    stock.textContent = entry.missingSince && !current.stockStatus ? "已消失" : stockLabel(stockItem);

    const notify = document.createElement("span");
    notify.className = "count-pill";
    notify.textContent = entry.lastNotifyStatus === "sent"
      ? `已通知 ${formatTime(entry.lastNotifiedAt)}`
      : entry.lastNotifyStatus === "failed"
        ? "通知失败"
        : "未通知";

    const actions = document.createElement("div");
    actions.className = "stock-watch-actions";

    const test = document.createElement("button");
    test.className = "toolbar-link";
    test.type = "button";
    test.textContent = "测试通知";
    test.addEventListener("click", () => testStockWatch(entry.productId, test));

    const remove = document.createElement("button");
    remove.className = "toolbar-link";
    remove.type = "button";
    remove.textContent = "移出观察区";
    remove.addEventListener("click", () => removeStockWatch(entry.productId, remove));

    actions.append(test, remove);
    row.append(main, price, stock, notify, actions);
    fragment.appendChild(row);
  }
  stockWatchList.appendChild(fragment);
}

function formatTime(value) {
  return value ? new Date(value).toLocaleString("zh-CN") : "等待服务端调度";
}

function renderRefreshStatus(status) {
  if (!status || typeof status !== "object") return;
  if (document.activeElement !== refreshIntervalMinutes) {
    refreshIntervalMinutes.value = status.intervalMinutes || "";
  }
  refreshStatus.textContent = `刷新间隔：${status.intervalMinutes || "未知"} 分钟；下次刷新：${formatTime(status.nextRefreshAt)}${status.refreshInProgress ? "；正在刷新" : ""}。`;
}

async function loadAdminData() {
  const [productsRes, sourcesRes, metaRes, refreshRes, stockWatchRes] = await Promise.allSettled([
    apiFetch(productsUrl),
    apiFetch(sourcesUrl),
    apiFetch(metaUrl),
    apiFetch(refreshStatusUrl),
    apiFetch(stockWatchUrlApi),
  ]);

  const errors = [];
  let shouldRenderSources = false;

  if (productsRes.status === "fulfilled") {
    const productsData = productsRes.value;
    products = Array.isArray(productsData?.items) ? visibleProducts(productsData.items) : [];
    shouldRenderSources = true;
  } else {
    errors.push(`商品: ${productsRes.reason?.message || "读取失败"}`);
  }

  if (sourcesRes.status === "fulfilled") {
    const sourcesData = sourcesRes.value;
    sources = sortSources(Array.isArray(sourcesData.sources) ? sourcesData.sources : []);
    shouldRenderSources = true;
  } else {
    errors.push(`店铺: ${sourcesRes.reason?.message || "读取失败"}`);
  }

  if (metaRes.status === "fulfilled") {
    const metaData = metaRes.value;
    meta = metaData && typeof metaData === "object" ? metaData : {};
    shouldRenderSources = true;
  } else {
    errors.push(`元数据: ${metaRes.reason?.message || "读取失败"}`);
  }

  if (refreshRes.status === "fulfilled") {
    renderRefreshStatus(refreshRes.value);
  } else {
    refreshStatus.textContent = `读取刷新状态失败：${refreshRes.reason?.message || "未知错误"}`;
  }

  if (stockWatchRes.status === "fulfilled") {
    const stockWatchData = stockWatchRes.value;
    stockWatchItems = Array.isArray(stockWatchData?.items) ? stockWatchData.items : [];
    if (stockWatchDigest) stockWatchDigest.checked = stockWatchData?.digestEnabled === true;
    if (stockWatchStatus && stockWatchStatus.textContent === "正在读取观察列表...") {
      stockWatchStatus.textContent = "";
    }
    renderStockWatch();
  } else if (stockWatchStatus) {
    stockWatchStatus.textContent = `读取观察列表失败：${stockWatchRes.reason?.message || "未知错误"}`;
  }

  if (shouldRenderSources) {
    rebuildAdminIndexes();
    renderSources();
  }

  if (errors.length > 0) {
    const notice = `部分数据读取失败（${errors.join("；")}）`;
    adminSummary.textContent = shouldRenderSources ? `${adminSummary.textContent} · ${notice}` : notice;
  }
}

async function addStockWatch(url, targetPrice) {
  const payload = { url };
  if (targetPrice) payload.targetPrice = targetPrice;
  return apiFetch(stockWatchUrlApi, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

async function updateCoreSource(sourceId, core, input) {
  input.disabled = true;
  try {
    const result = await apiFetch(coreSourceUrl(sourceId), {
      method: "PATCH",
      body: JSON.stringify({ core }),
    });
    const source = sources.find((entry) => entry.id === sourceId);
    if (source) source.core = result.source.core === true;
  } catch (error) {
    input.checked = !core;
    adminSummary.textContent = `核心店铺保存失败：${error.message}`;
  } finally {
    input.disabled = false;
  }
}

async function removeStockWatch(productId, button) {
  button.disabled = true;
  stockWatchStatus.textContent = "正在移出观察区...";
  try {
    await apiFetch(`${stockWatchUrlApi}/${encodeURIComponent(productId)}`, { method: "DELETE" });
    stockWatchStatus.textContent = "已移出观察区。";
    await loadAdminData();
  } catch (error) {
    stockWatchStatus.textContent = `移出失败：${error.message}`;
  } finally {
    button.disabled = false;
  }
}

async function testStockWatch(productId, button) {
  button.disabled = true;
  stockWatchStatus.textContent = "正在发送测试通知...";
  try {
    await apiFetch(`${stockWatchUrlApi}/${encodeURIComponent(productId)}/test`, { method: "POST" });
    stockWatchStatus.textContent = "测试通知已发送。";
  } catch (error) {
    stockWatchStatus.textContent = `测试通知失败：${error.message}`;
  } finally {
    button.disabled = false;
  }
}

refreshForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitBtn = refreshForm.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;
  refreshStatus.textContent = "正在保存刷新间隔...";
  try {
    const result = await apiFetch(refreshSettingsUrl, {
      method: "POST",
      body: JSON.stringify({ intervalMinutes: Number(refreshIntervalMinutes.value) }),
    });
    renderRefreshStatus(result);
  } catch (error) {
    refreshStatus.textContent = `保存失败：${error.message}`;
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

refreshNow.addEventListener("click", async () => {
  refreshNow.disabled = true;
  refreshStatus.textContent = "正在手动刷新...";
  try {
    const result = await apiFetch(refreshNowUrl, { method: "POST" });
    renderRefreshStatus(result);
    await loadAdminData();
  } catch (error) {
    refreshStatus.textContent = `手动刷新失败：${error.message}`;
  } finally {
    refreshNow.disabled = false;
  }
});

stockWatchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const submitBtn = stockWatchForm.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;
  stockWatchStatus.textContent = "正在查找商品...";
  try {
    await addStockWatch(stockWatchUrl.value, stockWatchTarget?.value);
    stockWatchUrl.value = "";
    if (stockWatchTarget) stockWatchTarget.value = "";
    stockWatchStatus.textContent = "已匹配商品 ID 并加入观察区。";
    await loadAdminData();
  } catch (error) {
    stockWatchStatus.textContent = `关注失败：${error.message}`;
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

stockWatchDigest?.addEventListener("change", async () => {
  stockWatchDigest.disabled = true;
  stockWatchStatus.textContent = "正在保存摘要设置...";
  try {
    const result = await apiFetch(stockWatchUrlApi, {
      method: "POST",
      body: JSON.stringify({ digestEnabled: stockWatchDigest.checked }),
    });
    stockWatchStatus.textContent = result.digestEnabled ? "已开启每日摘要。" : "已关闭每日摘要。";
  } catch (error) {
    stockWatchDigest.checked = !stockWatchDigest.checked;
    stockWatchStatus.textContent = `摘要设置失败：${error.message}`;
  } finally {
    stockWatchDigest.disabled = false;
  }
});

const recSummary = document.querySelector("#recSummary");
const recFilterGroup = document.querySelector("#recFilterGroup");
const recList = document.querySelector("#recList");
const recommendationsApiUrl = "/api/recommendations";

let recommendations = [];
let activeRecFilter = "all";

async function loadRecommendations() {
  if (!recList) return;
  try {
    const data = await apiFetch(recommendationsApiUrl);
    recommendations = Array.isArray(data?.items) ? data.items : [];
    renderRecommendations();
  } catch (err) {
    if (recSummary) recSummary.textContent = `读取推荐失败: ${err.message}`;
  }
}

function formatRecTime(isoString) {
  if (!isoString) return "";
  try {
    const d = new Date(isoString);
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(d);
  } catch {
    return isoString;
  }
}

function renderRecommendations() {
  if (!recList) return;
  clearElement(recList);

  const pendingCount = recommendations.filter((r) => r.status === "pending").length;
  if (recSummary) {
    recSummary.textContent = `共 ${recommendations.length} 条推荐（${pendingCount} 条待处理）`;
  }

  const filtered = recommendations.filter((r) => {
    if (activeRecFilter === "all") return true;
    return r.status === activeRecFilter;
  });

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "rec-empty";
    empty.textContent =
      activeRecFilter === "all"
        ? "暂无用户推荐记录"
        : `暂无【${REC_STATUS_LABELS[activeRecFilter] || activeRecFilter}】状态的推荐`;
    recList.appendChild(empty);
    return;
  }

  const fragment = document.createDocumentFragment();
  filtered.forEach((rec) => {
    const card = document.createElement("article");
    card.className = "rec-item";
    card.dataset.id = rec.id;

    const top = document.createElement("div");
    top.className = "rec-item-top";

    const metaDiv = document.createElement("div");
    metaDiv.className = "rec-item-meta";

    const timeSpan = document.createElement("span");
    timeSpan.textContent = formatRecTime(rec.createdAt);
    metaDiv.appendChild(timeSpan);

    const statusPill = document.createElement("span");
    statusPill.className = `rec-status-pill rec-status-${rec.status}`;
    statusPill.textContent =
      rec.status === "pending" ? "待处理" : rec.status === "accepted" ? "已采纳" : "已忽略";
    metaDiv.appendChild(statusPill);

    if (rec.clientIp) {
      const ipSpan = document.createElement("span");
      ipSpan.textContent = `IP: ${rec.clientIp}`;
      metaDiv.appendChild(ipSpan);
    }

    const actions = document.createElement("div");
    actions.className = "rec-item-actions";

    if (rec.status !== "accepted") {
      const acceptBtn = document.createElement("button");
      acceptBtn.className = "rec-btn-action";
      acceptBtn.type = "button";
      acceptBtn.textContent = "采纳";
      acceptBtn.addEventListener("click", () => updateRecStatus(rec.id, "accepted", card));
      actions.appendChild(acceptBtn);
    }

    if (rec.status !== "ignored") {
      const ignoreBtn = document.createElement("button");
      ignoreBtn.className = "rec-btn-action";
      ignoreBtn.type = "button";
      ignoreBtn.textContent = "忽略";
      ignoreBtn.addEventListener("click", () => updateRecStatus(rec.id, "ignored", card));
      actions.appendChild(ignoreBtn);
    }

    if (rec.status !== "pending") {
      const resetBtn = document.createElement("button");
      resetBtn.className = "rec-btn-action";
      resetBtn.type = "button";
      resetBtn.textContent = "设为待处理";
      resetBtn.addEventListener("click", () => updateRecStatus(rec.id, "pending", card));
      actions.appendChild(resetBtn);
    }

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "rec-btn-action rec-btn-delete";
    deleteBtn.type = "button";
    deleteBtn.textContent = "删除";
    deleteBtn.addEventListener("click", () => deleteRec(rec.id, card));
    actions.appendChild(deleteBtn);

    top.appendChild(metaDiv);
    top.appendChild(actions);
    card.appendChild(top);

    const bodyDiv = document.createElement("div");
    bodyDiv.className = "rec-item-body";

    if (rec.title) {
      const titleEl = document.createElement("h4");
      titleEl.className = "rec-item-title";
      titleEl.textContent = rec.title;
      bodyDiv.appendChild(titleEl);
    }

    const linkEl = document.createElement("a");
    linkEl.className = "rec-item-url";
    const safeHref = safeHttpUrl(rec?.url);
    if (safeHref) {
      linkEl.href = safeHref;
      linkEl.target = "_blank";
      linkEl.rel = "noopener noreferrer";
    }
    linkEl.textContent = `🔗 ${rec.url || ""}`;
    bodyDiv.appendChild(linkEl);

    if (rec.description) {
      const descEl = document.createElement("p");
      descEl.className = "rec-item-desc";
      descEl.textContent = rec.description;
      bodyDiv.appendChild(descEl);
    }

    card.appendChild(bodyDiv);
    fragment.appendChild(card);
  });
  recList.appendChild(fragment);
}

function setCardButtonsDisabled(card, disabled) {
  if (!card) return;
  card.querySelectorAll("button").forEach((btn) => {
    btn.disabled = disabled;
  });
}

async function updateRecStatus(id, newStatus, card) {
  setCardButtonsDisabled(card, true);
  try {
    const result = await apiFetch(`${recommendationsApiUrl}/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ status: newStatus }),
    });
    const idx = recommendations.findIndex((r) => r.id === id);
    if (idx !== -1) {
      recommendations[idx] = result.item;
      renderRecommendations();
    }
  } catch (err) {
    setCardButtonsDisabled(card, false);
    alert(`更新状态失败: ${err.message}`);
  }
}

async function deleteRec(id, card) {
  if (!confirm("确定删除这条推荐记录吗？")) return;
  setCardButtonsDisabled(card, true);
  try {
    await apiFetch(`${recommendationsApiUrl}/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    recommendations = recommendations.filter((r) => r.id !== id);
    renderRecommendations();
  } catch (err) {
    setCardButtonsDisabled(card, false);
    alert(`删除失败: ${err.message}`);
  }
}

if (recFilterGroup) {
  recFilterGroup.addEventListener("click", (e) => {
    const btn = e.target.closest(".rec-filter-btn");
    if (!btn) return;
    recFilterGroup.querySelectorAll(".rec-filter-btn").forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    activeRecFilter = btn.dataset.status || "all";
    renderRecommendations();
  });
}

loadAdminData();
loadRecommendations();
let lastAdminLoadAt = Date.now();
function loadAdminDataIfVisible() {
  if (document.hidden || authPaused) return;
  lastAdminLoadAt = Date.now();
  loadAdminData();
  loadRecommendations();
}
setInterval(loadAdminDataIfVisible, DATA_RELOAD_INTERVAL_MS);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !authPaused && Date.now() - lastAdminLoadAt >= DATA_RELOAD_INTERVAL_MS) {
    loadAdminDataIfVisible();
  }
});
