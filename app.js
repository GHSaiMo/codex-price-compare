const productList = document.querySelector("#productList");
const summary = document.querySelector("#summary");
const stats = document.querySelector("#stats");
const fxFlip = (el, text) => (window.FX ? window.FX.flip(el, text) : void (el.textContent = text));
const emptyState = document.querySelector("#emptyState");
const sortButton = document.querySelector("#sortButton");
const includeOutOfStock = document.querySelector("#includeOutOfStock");
const searchInput = document.querySelector("#searchInput");
const shopFilter = document.querySelector("#shopFilter");
const searchRow = document.querySelector(".toolbar-row-search");
const backToTop = document.querySelector("#backToTop");
const shareButton = document.querySelector("#shareButton");
const shareOverlay = document.querySelector("#shareOverlay");
const shareImage = document.querySelector("#shareImage");
const shareToast = document.querySelector("#shareToast");
const geminiTipWidget = document.querySelector("#geminiTipWidget");
const geminiTipTrigger = document.querySelector("#geminiTipTrigger");
const geminiTipCard = document.querySelector("#geminiTipCard");
const geminiTipClose = document.querySelector("#geminiTipClose");
const subtypeGroup = document.querySelector("#subtypeGroup");
const modeButtons = [...document.querySelectorAll("[data-mode]")];
const pageTitle = document.querySelector("#pageTitle");
const brandEyebrow = document.querySelector("#brandEyebrow");
const documentTitle = document.querySelector("#documentTitle") || document.querySelector("title");

const productsUrl = document.body.dataset.productsUrl || "data/products.json";
const metaUrl = document.body.dataset.metaUrl || "data/meta.json";
const DATA_RELOAD_INTERVAL_MS = 3 * 60 * 1000;
const MAX_VISIBLE_PRICE = 2000;
const INITIAL_RENDER_CHUNK = 60;
const NEXT_RENDER_CHUNK = 80;
const SHARE_VISIBLE_ITEMS = 5;
const SHARE_IMAGE_WIDTH = 390;
const SHARE_IMAGE_MAX_HEIGHT = 844;
const SHARE_ROW_X = 28;
const SHARE_ROW_WIDTH = 334;
const SHARE_ROW_HEIGHT = 68;
const SHARE_ROW_GAP = 10;
const SHARE_CARDS_TOP = 160;
const SHARE_MORE_ROW_HEIGHT = 48;
const SHARE_MORE_ROW_GAP = 22;
const SHARE_QR_SIZE = 160;
const SHARE_QR_INSET = 12;
const SHARE_TIP_GAP = 28;
const SHARE_BOTTOM_PAD = 36;
const defaultSort = "price-asc";
const zhCollator = typeof Intl !== "undefined" && Intl.Collator
  ? new Intl.Collator("zh-CN")
  : { compare: (a, b) => String(a).localeCompare(String(b), "zh-CN") };
let lastRefreshLabel = "尚未刷新";
const modeConfigs = {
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
const subtypeValuesFromUrl = new Map([
  ["free", "free"],
  ["plus", "plus"],
  ["premium", "premium"],
  ["4x", "premium"],
  ["super", "super"],
  ["15x", "super"],
  ["ultra", "ultra"],
  ["heavy", "ultra"],
  ["50x", "ultra"],
  ["go", "free"],
  ["trial", "plus"],
  ["plus_trial", "plus"],
  ["ready", "plus"],
  ["plus_ready", "plus"],
  ["topup", "plus"],
  ["plus_topup", "plus"],
  ["pro", "pro_5x"],
  ["5x", "pro_5x"],
  ["pro_5x", "pro_5x"],
  ["20x", "pro_20x"],
  ["pro_20x", "pro_20x"],
  ["sms", "codex_sms"],
  ["codex_sms", "codex_sms"],
  ["m1", "m1"],
  ["m2", "m1"],
  ["1m", "m1"],
  ["2m", "m1"],
  ["1-2m", "m1"],
  ["m3", "m3"],
  ["3m", "m3"],
  ["3m+", "m3"],
  ["m6", "m6"],
  ["6m", "m6"],
  ["6m+", "m6"],
  ["half-year", "m6"],
  ["m12", "m12"],
  ["12m", "m12"],
  ["m18", "m24"],
  ["18m", "m24"],
  ["18", "m24"],
  ["1.5y", "m24"],
  ["m24", "m24"],
  ["24m", "m24"],
  ["24", "m24"],
  ["2y", "m24"],
  ["y2", "m24"],
  ["gmail", "gmail"],
  ["family", "family"],
  ["pinche", "family"],
  ["拼车", "family"],
  ["ultra_5x", "ultra_5x"],
  ["ultra-5x", "ultra_5x"],
  ["ultra5x", "ultra_5x"],
  ["ultra_20x", "ultra_20x"],
  ["ultra-20x", "ultra_20x"],
  ["ultra20x", "ultra_20x"],
]);
const subtypeToUrlValue = new Map([
  ["codex_sms", "sms"],
  ["m1", "m1"],
  ["m3", "m3"],
  ["m6", "m6"],
  ["m12", "m12"],
  ["pro_5x", "5x"],
  ["pro_20x", "20x"],
  ["m18", "m24"],
  ["m24", "m24"],
  ["gmail", "gmail"],
  ["pro", "pro"],
  ["family", "family"],
  ["ultra_5x", "5x"],
  ["ultra_20x", "20x"],
  ["plus", "plus"],
  ["premium", "premium"],
  ["super", "super"],
  ["ultra", "ultra"],
]);
const urlStateKeys = {
  mode: "mode",
  subtype: "type",
  stock: "stock",
  sort: "sort",
  query: "q",
  shop: "shop",
};

let allProducts = [];
let currentSort = defaultSort;
let currentMode = "gemini";
let currentSubtype = modeConfigs.gemini.defaultSubtype;
let currentQuery = "";
let currentShopId = "";
let autoEnabledOutOfStock = false;
let shareToastFrame = 0;
let shareToastTimer = 0;
let shareCloseTimer = 0;
let activeShareBlobUrl = null;
let renderToken = 0;
let renderChunkFrame = 0;
let hasRenderedProducts = false;
let lastProductsSignature = "";
const expandedGroupKeys = new Set();
let groupByKey = new Map();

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

function formatPrice(price) {
  if (!isValidPrice(price)) return "价格未知";
  return `¥${price.toFixed(price % 1 === 0 ? 0 : 2)}`;
}

function displayProductTitle(title) {
  return String(title || "")
    .replace(/^[\[【]\s*请看店铺公告\s*[\]】]\s*/u, "")
    .trim();
}

function stockLabel(item) {
  if (item.stockStatus === "out_of_stock") return "缺货";
  if (item.stockStatus === "low_stock") return item.stockCount == null ? "低库存" : `低库存 ${item.stockCount}`;
  if (item.stockStatus === "in_stock") return item.stockCount == null ? "有货" : `库存 ${item.stockCount}`;
  return "库存未知";
}

function productBrand(item) {
  if (!item) return null;
  if (item.brand === "gemini" || item.category === "gemini") return "gemini";
  if (item.brand === "grok" || item.category === "grok") return "grok";
  if (item.brand === "codex" || item.category === "codex" || item.category === "sms") return "codex";
  return null;
}

function currentModeConfig() {
  return modeConfigs[currentMode] || modeConfigs.gemini;
}

function currentSubtypeValues() {
  return currentModeConfig().subtypes.map((item) => item.id);
}

function currentSubtypeLabel() {
  return currentModeConfig().subtypes.find((item) => item.id === currentSubtype)?.label || currentSubtype;
}

function sortProducts(items) {
  return [...items].sort(compareGroupItems);
}

function searchTokens(query = currentQuery) {
  return String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesSearch(item, query = currentQuery, precomputedTokens = null) {
  const tokens = precomputedTokens || searchTokens(query);
  if (tokens.length === 0) return true;
  const haystack = `${displayProductTitle(item.title)} ${item.sourceName || ""}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function canonicalSubtype(item) {
  if (item?.subtype === "go") return "free";
  if (item?.brand === "gemini" || item?.category === "gemini") {
    if (["m1", "m3", "m6", "m12", "m18", "m24"].includes(item?.subtype)) return "pro";
  }
  if (item?.brand === "grok" || item?.category === "grok") {
    if (["m1", "m3", "m12"].includes(item?.subtype)) return "plus";
  }
  return item?.subtype;
}

function matchesCurrentSelection(
  item,
  { includeOutOfStock: allowOutOfStock = true, subtypeValues = null, tokens = null } = {},
) {
  const resolvedSubtypes = subtypeValues || currentSubtypeValues();
  const itemSubtype = canonicalSubtype(item);
  if (productBrand(item) !== currentMode) return false;
  if (!resolvedSubtypes.includes(itemSubtype)) return false;
  if (itemSubtype !== currentSubtype) return false;
  if (typeof item.price === "number" && Number.isFinite(item.price) && item.price >= MAX_VISIBLE_PRICE) return false;
  if (!allowOutOfStock && item.stockStatus === "out_of_stock") return false;
  if (currentShopId && item.sourceId !== currentShopId) return false;
  if (!matchesSearch(item, currentQuery, tokens)) return false;
  return true;
}

function filterProducts(options = {}) {
  const allowOutOfStock = options.includeOutOfStock ?? includeOutOfStock.checked;
  const subtypeValues = currentSubtypeValues();
  const tokens = searchTokens();
  return allProducts.filter((item) =>
    matchesCurrentSelection(item, { includeOutOfStock: allowOutOfStock, subtypeValues, tokens }),
  );
}

// 单次遍历完成筛选与“当前标签全缺货时自动展开缺货”判定。
function collectVisibleItems() {
  const subtypeValues = currentSubtypeValues();
  const tokens = searchTokens();
  const allMatching = [];
  const inStockMatching = [];

  for (const item of allProducts) {
    if (!matchesCurrentSelection(item, { includeOutOfStock: true, subtypeValues, tokens })) {
      continue;
    }
    allMatching.push(item);
    if (item.stockStatus !== "out_of_stock") {
      inStockMatching.push(item);
    }
  }

  if (includeOutOfStock.checked) {
    return { items: allMatching, inStockCount: inStockMatching.length, autoToggled: false };
  }

  if (inStockMatching.length === 0 && allMatching.length > 0) {
    includeOutOfStock.checked = true;
    autoEnabledOutOfStock = true;
    return { items: allMatching, inStockCount: 0, autoToggled: true };
  }

  return { items: inStockMatching, inStockCount: inStockMatching.length, autoToggled: false };
}

function resetAutoOutOfStock() {
  if (autoEnabledOutOfStock) {
    includeOutOfStock.checked = false;
    autoEnabledOutOfStock = false;
  }
}

function ensureSubtypeForMode() {
  const values = currentSubtypeValues();
  if (!values.includes(currentSubtype)) {
    currentSubtype = currentModeConfig().defaultSubtype;
  }
}

function renderSubtypeButtons() {
  clearElement(subtypeGroup);
  for (const subtype of currentModeConfig().subtypes) {
    const button = document.createElement("button");
    button.className = "subtype-button";
    button.type = "button";
    button.dataset.subtype = subtype.id;
    button.textContent = subtype.label;
    button.addEventListener("click", () => {
      if (currentSubtype === subtype.id) return;
      currentSubtype = subtype.id;
      resetAutoOutOfStock();
      syncSubtypeButtons();
      writeStateToUrl({ push: true });
      render({ animate: true });
    });
    subtypeGroup.appendChild(button);
  }
  syncSubtypeButtons();
}

function syncModeButtons() {
  for (const button of modeButtons) {
    const isActive = button.dataset.mode === currentMode;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-pressed", String(isActive));
  }
}

function syncSubtypeButtons() {
  const subtypeButtons = [...subtypeGroup.querySelectorAll("[data-subtype]")];
  for (const button of subtypeButtons) {
    const isActive = button.dataset.subtype === currentSubtype;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-pressed", String(isActive));
  }
}

function syncSearchRowVisibility() {
  if (!searchRow) return;
  if (currentQuery || currentShopId) {
    searchRow.hidden = false;
  }
}

function setGeminiTipOpen(open) {
  if (!geminiTipTrigger || !geminiTipCard) return;
  geminiTipTrigger.setAttribute("aria-expanded", String(open));
  geminiTipCard.hidden = !open;
  geminiTipWidget?.classList?.toggle("is-open", open);
}

function toggleGeminiTip() {
  const isOpen = geminiTipTrigger?.getAttribute?.("aria-expanded") === "true";
  setGeminiTipOpen(!isOpen);
}

function syncModeChrome() {
  const config = currentModeConfig();
  if (pageTitle) fxFlip(pageTitle, config.title);
  if (brandEyebrow) fxFlip(brandEyebrow, config.label);
  if (documentTitle) documentTitle.textContent = config.title;
  document.body.dataset.mode = currentMode;
  if (currentMode !== "gemini") {
    setGeminiTipOpen(false);
  }
}

function syncSortButton() {
  const isDesc = currentSort === "price-desc";
  sortButton.classList.toggle("is-desc", isDesc);
  sortButton.setAttribute("aria-label", isDesc ? "价格降序" : "价格升序");
  sortButton.title = isDesc ? "价格降序" : "价格升序";
}

function isSummaryOverflowing() {
  if (!summary) return false;
  const style = getComputedStyle(summary);
  const lineHeight = Number.parseFloat(style.lineHeight);
  const fontSize = Number.parseFloat(style.fontSize);
  const oneLine = Number.isFinite(lineHeight) ? lineHeight : fontSize * 1.6;
  return summary.scrollHeight > oneLine + 1 || summary.scrollWidth > summary.clientWidth + 1;
}

function updateSummary(time) {
  if (typeof time === "string") lastRefreshLabel = time;
  if (!summary) return;

  const modeCount = allProducts.filter((item) => productBrand(item) === currentMode).length;
  const full = `共 ${allProducts.length} 条商品，当前 ${currentModeConfig().label} ${modeCount} 条。最近刷新：${lastRefreshLabel}`;
  const compact = `共 ${allProducts.length} 条商品。最近刷新：${lastRefreshLabel}`;

  summary.textContent = full;
  if (isSummaryOverflowing()) summary.textContent = compact;
}

function shopsForCurrentMode() {
  const shops = new Map();
  for (const item of allProducts) {
    if (productBrand(item) !== currentMode || !item.sourceId) continue;
    if (!shops.has(item.sourceId)) shops.set(item.sourceId, item.sourceName || item.sourceId);
  }
  return [...shops.entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => zhCollator.compare(a.name, b.name));
}

function syncShopFilter() {
  if (!shopFilter) return;
  const shops = shopsForCurrentMode();
  const previous = currentShopId;
  clearElement(shopFilter);
  const fragment = document.createDocumentFragment();
  const allOption = document.createElement("option");
  allOption.value = "";
  allOption.textContent = "全部店铺";
  fragment.appendChild(allOption);
  for (const shop of shops) {
    const option = document.createElement("option");
    option.value = shop.id;
    option.textContent = shop.name;
    fragment.appendChild(option);
  }
  shopFilter.appendChild(fragment);
  if (previous && shops.some((shop) => shop.id === previous)) {
    currentShopId = previous;
    shopFilter.value = previous;
  } else {
    currentShopId = "";
    shopFilter.value = "";
  }
}

function compareGroupItems(a, b) {
  const stockRank = { in_stock: 0, low_stock: 0, unknown: 1, out_of_stock: 2 };
  const price = (item) => {
    if (isValidPrice(item?.price)) return item.price;
    return currentSort === "price-desc" ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  };
  const pa = price(a);
  const pb = price(b);
  if (pa !== pb) {
    return currentSort === "price-desc" ? pb - pa : pa - pb;
  }
  const rankDiff = (stockRank[a?.stockStatus] ?? 1) - (stockRank[b?.stockStatus] ?? 1);
  if (rankDiff !== 0) return rankDiff;
  const sourceDiff = zhCollator.compare(
    String(a?.sourceId || a?.sourceName || ""),
    String(b?.sourceId || b?.sourceName || ""),
  );
  if (sourceDiff !== 0) return sourceDiff;
  return String(a?.url || "").localeCompare(String(b?.url || ""));
}

function normalizeGroupKey(title) {
  const normTitle = displayProductTitle(title)
    .replace(/[【\[]/g, "[")
    .replace(/[】\]]/g, "]")
    .replace(/[（(]/g, "(")
    .replace(/[）)]/g, ")")
    .replace(/\s+/g, " ")
    .trim();
  return normTitle;
}

function groupProducts(items) {
  const groups = [];
  const map = new Map();
  let emptyIndex = 0;

  for (const item of items) {
    const normKey = normalizeGroupKey(item?.title);
    const key = normKey || `__empty_${emptyIndex++}_${item?.id || item?.sourceId || ""}`;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        primary: item,
        items: [],
      };
      map.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }

  for (const group of groups) {
    if (group.items.length > 1) {
      group.items.sort(compareGroupItems);
    }
    group.primary = group.items[0];
  }

  groups.sort((a, b) => compareGroupItems(a.primary, b.primary));

  return groups;
}

function resolveProductUrl(item) {
  const url = safeHttpUrl(item?.url);
  const sourceUrl = safeHttpUrl(item?.sourceUrl);
  if (url && /^https?:\/\/[^\/]+\/?$/i.test(url) && sourceUrl) {
    return sourceUrl;
  }
  return url || sourceUrl || null;
}

function createProductCard(item, { isChild = false } = {}) {
  const card = document.createElement("article");
  card.className = `product-card ${item.stockStatus === "out_of_stock" ? "is-out" : ""}${isChild ? " product-card-child" : ""}`;

  const title = document.createElement("h2");

  const price = document.createElement("strong");
  price.className = "price";
  price.textContent = formatPrice(item.price);

  const sourceName = item.sourceName || "";
  const source = document.createElement("span");
  source.className = "source-pill";
  source.textContent = sourceName;
  source.title = sourceName;

  const stock = document.createElement("span");
  stock.className = `stock-pill stock-${item.stockStatus || "unknown"}`;
  stock.textContent = stockLabel(item);

  const link = document.createElement("a");
  const safeHref = resolveProductUrl(item);
  if (safeHref) {
    link.href = safeHref;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  link.textContent = displayProductTitle(item.title);

  title.append(link);
  card.append(title, source, stock, price);
  return card;
}

function groupToggleAriaLabel(isMultiShop, count, expanded) {
  if (isMultiShop) {
    return expanded ? "收起其他商家" : `展开全部 ${count} 家商家`;
  }
  return expanded ? "收起其他规格" : `展开全部 ${count} 条规格`;
}

function groupToggleTitleTip(isMultiShop, count, expanded) {
  if (isMultiShop) {
    return expanded ? "点击收起商家" : `点击展开查看 ${count} 家商家`;
  }
  return expanded ? "点击收起规格" : `点击展开查看 ${count} 条规格`;
}

function populateGroupChildren(childrenContainer, group) {
  if (!childrenContainer || childrenContainer.dataset.rendered === "true" || !group) return;
  const fragment = document.createDocumentFragment();
  for (let i = 1; i < group.items.length; i++) {
    fragment.appendChild(createProductCard(group.items[i], { isChild: true }));
  }
  childrenContainer.appendChild(fragment);
  childrenContainer.dataset.rendered = "true";
}

function createGroupedProductElement(group) {
  if (group.items.length === 1) {
    return createProductCard(group.items[0]);
  }

  const groupContainer = document.createElement("div");
  groupContainer.className = "product-group";
  groupContainer.dataset.groupKey = group.key;

  const isExpanded = expandedGroupKeys.has(group.key);
  if (isExpanded) {
    groupContainer.classList.add("is-expanded");
  }

  const primaryItem = group.primary;
  const primaryCard = document.createElement("article");
  primaryCard.className = `product-card product-card-parent is-expandable ${primaryItem.stockStatus === "out_of_stock" ? "is-out" : ""}`;

  const title = document.createElement("h2");
  const link = document.createElement("a");
  const safeHref = resolveProductUrl(primaryItem);
  if (safeHref) {
    link.href = safeHref;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
  }
  link.textContent = displayProductTitle(primaryItem.title);
  title.append(link);

  const price = document.createElement("strong");
  price.className = "price";
  price.textContent = formatPrice(primaryItem.price);

  const uniqueShops = new Set(group.items.map((i) => i.sourceId || i.sourceName).filter(Boolean));
  const isMultiShop = uniqueShops.size > 1;
  const count = isMultiShop ? uniqueShops.size : group.items.length;
  const countLabel = isMultiShop ? `共${uniqueShops.size}家` : `共${group.items.length}条`;

  const sourceButton = document.createElement("button");
  sourceButton.type = "button";
  sourceButton.className = `source-pill source-pill-toggle ${isExpanded ? "is-expanded" : ""}`;
  sourceButton.dataset.multiShop = String(isMultiShop);
  sourceButton.dataset.count = String(count);
  sourceButton.setAttribute("aria-expanded", String(isExpanded));
  sourceButton.setAttribute("aria-label", groupToggleAriaLabel(isMultiShop, count, isExpanded));
  sourceButton.title = groupToggleTitleTip(isMultiShop, count, isExpanded);

  const primarySourceName = primaryItem.sourceName || "";
  const sourceNameSpan = document.createElement("span");
  sourceNameSpan.className = "source-name";
  sourceNameSpan.textContent = primarySourceName;
  sourceNameSpan.title = primarySourceName;

  const countBadge = document.createElement("span");
  countBadge.className = "source-badge";
  countBadge.textContent = countLabel;

  const arrowSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  arrowSvg.setAttribute("class", "source-arrow");
  arrowSvg.setAttribute("viewBox", "0 0 20 20");
  arrowSvg.setAttribute("fill", "currentColor");
  arrowSvg.setAttribute("aria-hidden", "true");
  const arrowPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  arrowPath.setAttribute("d", "M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z");
  arrowSvg.appendChild(arrowPath);

  sourceButton.append(sourceNameSpan, countBadge, arrowSvg);

  const stock = document.createElement("span");
  stock.className = `stock-pill stock-${primaryItem.stockStatus || "unknown"}`;
  stock.textContent = stockLabel(primaryItem);

  primaryCard.append(title, sourceButton, stock, price);

  const childrenContainer = document.createElement("div");
  childrenContainer.className = "product-group-children";
  childrenContainer.hidden = !isExpanded;
  childrenContainer.dataset.rendered = "false";

  if (isExpanded) {
    populateGroupChildren(childrenContainer, group);
  }

  groupContainer.append(primaryCard, childrenContainer);
  return groupContainer;
}

productList.addEventListener("click", (event) => {
  const sourceButton = event.target?.closest?.(".source-pill-toggle");
  if (!sourceButton) return;
  event.stopPropagation();

  const groupContainer = sourceButton.closest(".product-group");
  const groupKey = groupContainer?.dataset?.groupKey;
  if (!groupKey) return;

  const childrenContainer = groupContainer.querySelector(".product-group-children");
  if (!childrenContainer) return;

  const isMultiShop = sourceButton.dataset.multiShop === "true";
  const count = Number(sourceButton.dataset.count || 0);
  const currentlyExpanded = expandedGroupKeys.has(groupKey);

  if (currentlyExpanded) {
    expandedGroupKeys.delete(groupKey);
    groupContainer.classList.remove("is-expanded");
    sourceButton.classList.remove("is-expanded");
    sourceButton.setAttribute("aria-expanded", "false");
    sourceButton.setAttribute("aria-label", groupToggleAriaLabel(isMultiShop, count, false));
    sourceButton.title = groupToggleTitleTip(isMultiShop, count, false);
    childrenContainer.hidden = true;
  } else {
    populateGroupChildren(childrenContainer, groupByKey.get(groupKey));
    expandedGroupKeys.add(groupKey);
    groupContainer.classList.add("is-expanded");
    sourceButton.classList.add("is-expanded");
    sourceButton.setAttribute("aria-expanded", "true");
    sourceButton.setAttribute("aria-label", groupToggleAriaLabel(isMultiShop, count, true));
    sourceButton.title = groupToggleTitleTip(isMultiShop, count, true);
    childrenContainer.hidden = false;
  }
});

function triggerFilterAnimation() {
  productList.classList.remove("is-filtering");
  requestAnimationFrame(() => {
    productList.classList.add("is-filtering");
  });
}

function resolveSharedBaseDomain(hostname = window.location?.hostname) {
  const host = String(hostname || "").trim().toLowerCase();
  const match = host.match(/^(?:gemini|codex|grok|index)\.(.+)$/);
  return match ? match[1] : null;
}

function resolveModeFromHost(hostname = window.location?.hostname) {
  const host = String(hostname || "").trim().toLowerCase();
  const isIndexDomain = /(?:^|\.)index(?:\.|$)/.test(host);
  const isCodexDomain = /(?:^|\.)codex(?:\.|$)/.test(host);
  const isGrokDomain = /(?:^|\.)grok(?:\.|$)/.test(host);
  const isGeminiDomain = /(?:^|\.)gemini(?:\.|$)/.test(host);
  if (isCodexDomain) return "codex";
  if (isGrokDomain) return "grok";
  if (isGeminiDomain || isIndexDomain) return "gemini";
  return "gemini";
}

function modeUrlOrigin(mode) {
  const baseDomain = resolveSharedBaseDomain();
  if (!baseDomain || !modeConfigs[mode]) return null;
  const protocol = window.location?.protocol === "http:" ? "http:" : "https:";
  const port = window.location?.port ? `:${window.location.port}` : "";
  return `${protocol}//${mode}.${baseDomain}${port}`;
}

function readStateFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const mode = String(params.get(urlStateKeys.mode) || "").trim().toLowerCase();
  const rawSubtypeParam = String(params.get(urlStateKeys.subtype) || "").trim().toLowerCase();
  let subtype = subtypeValuesFromUrl.get(rawSubtypeParam);
  const stock = params.get(urlStateKeys.stock);
  const sort = params.get(urlStateKeys.sort);
  const query = params.get(urlStateKeys.query);
  const shop = params.get(urlStateKeys.shop);

  const sharedBaseDomain = resolveSharedBaseDomain();
  const hostMode = resolveModeFromHost();
  const previousMode = currentMode;

  if (mode === "gemini" || mode === "codex" || mode === "grok") {
    currentMode = mode;
  } else {
    currentMode = hostMode;
  }

  if (currentMode === "gemini") {
    if (rawSubtypeParam === "pro" || ["m1", "m3", "m6", "m12", "m24"].includes(subtype)) {
      subtype = "pro";
    } else if (rawSubtypeParam === "5x" || subtype === "pro_5x" || subtype === "ultra_5x") {
      subtype = "ultra_5x";
    } else if (rawSubtypeParam === "20x" || subtype === "pro_20x" || subtype === "ultra_20x") {
      subtype = "ultra_20x";
    } else if (subtype === "family") {
      subtype = "family";
    }
  } else if (currentMode === "grok") {
    if (["m1", "m3", "m12"].includes(subtype)) {
      subtype = "plus";
    } else if (rawSubtypeParam === "4x") {
      subtype = "premium";
    } else if (rawSubtypeParam === "15x") {
      subtype = "super";
    } else if (rawSubtypeParam === "50x" || rawSubtypeParam === "heavy") {
      subtype = "ultra";
    }
  }

  if (subtype && currentSubtypeValues().includes(subtype)) {
    currentSubtype = subtype;
  } else {
    currentSubtype = currentModeConfig().defaultSubtype;
  }
  autoEnabledOutOfStock = false;
  if (stock === "all") {
    includeOutOfStock.checked = true;
  } else {
    includeOutOfStock.checked = false;
  }
  if (sort === "desc") {
    currentSort = "price-desc";
  } else if (sort === "asc") {
    currentSort = "price-asc";
  } else {
    currentSort = defaultSort;
  }
  if (query) {
    currentQuery = query;
    if (searchInput) searchInput.value = query;
  } else {
    currentQuery = "";
    if (searchInput) searchInput.value = "";
  }
  currentShopId = shop || "";

  // 子域名模式下若访问了带 ?mode= 的旧链接（如走缓存未经过服务端 302），客户端兜底静默跳转到对应子域。
  if (sharedBaseDomain && params.has(urlStateKeys.mode)) {
    const targetUrl = createShareUrl(currentMode);
    if (targetUrl.origin !== window.location.origin && typeof window.location?.replace === "function") {
      window.location.replace(targetUrl.toString());
      return true;
    }
  }
  return false;
}

function writeStateToUrl({ push = false } = {}) {
  const url = createShareUrl();
  const nextHref = `${url.pathname}${url.search}${url.hash}`;
  if (push && typeof window.history?.pushState === "function") {
    const currentHref = `${window.location?.pathname || "/"}${window.location?.search || ""}${window.location?.hash || ""}`;
    if (nextHref !== currentHref) {
      window.history.pushState(null, "", nextHref);
    }
    return;
  }
  if (!window.history?.replaceState) return;
  window.history.replaceState(null, "", nextHref);
}

function subtypeForUrl(subtype) {
  return subtypeToUrlValue.get(subtype) || subtype;
}

function createShareUrl(targetMode = currentMode) {
  const baseHref = window.location?.href || "http://localhost/";
  const url = new URL(baseHref);
  const targetOrigin = modeUrlOrigin(targetMode);
  if (targetOrigin) {
    const target = new URL(targetOrigin);
    url.protocol = target.protocol;
    url.hostname = target.hostname;
    url.port = target.port;
    url.searchParams.delete(urlStateKeys.mode);
  } else if (targetMode && targetMode !== "gemini") {
    url.searchParams.set(urlStateKeys.mode, targetMode);
  } else {
    url.searchParams.delete(urlStateKeys.mode);
  }
  if (url.pathname === "/index.html") {
    url.pathname = "/";
  }

  const config = modeConfigs[targetMode] || currentModeConfig();

  if (currentSubtype && currentSubtype !== config.defaultSubtype) {
    url.searchParams.set(urlStateKeys.subtype, subtypeForUrl(currentSubtype));
  } else {
    url.searchParams.delete(urlStateKeys.subtype);
  }

  if (includeOutOfStock.checked && !autoEnabledOutOfStock) {
    url.searchParams.set(urlStateKeys.stock, "all");
  } else {
    url.searchParams.delete(urlStateKeys.stock);
  }

  if (currentSort === "price-desc") {
    url.searchParams.set(urlStateKeys.sort, "desc");
  } else {
    url.searchParams.delete(urlStateKeys.sort);
  }

  if (currentQuery) url.searchParams.set(urlStateKeys.query, currentQuery);
  else url.searchParams.delete(urlStateKeys.query);
  if (currentShopId) url.searchParams.set(urlStateKeys.shop, currentShopId);
  else url.searchParams.delete(urlStateKeys.shop);
  return url;
}

function createQrImage(url) {
  if (typeof qrcode !== "function") {
    throw new Error("二维码生成器未加载");
  }
  const qr = qrcode(0, "M");
  qr.addData(url.toString());
  qr.make();
  return qr;
}

function drawQrOnCanvas(ctx, qr, x, y, size) {
  const count = qr.getModuleCount();
  if (!count) return;
  const quiet = 1;
  const totalModules = count + quiet * 2;
  const cellSize = size / totalModules;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(x, y, size, size);

  ctx.fillStyle = "#000000";
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) {
        const left = x + Math.floor((c + quiet) * cellSize * 2) / 2;
        const top = y + Math.floor((r + quiet) * cellSize * 2) / 2;
        const right = x + Math.ceil((c + quiet + 1) * cellSize * 2) / 2;
        const bottom = y + Math.ceil((r + quiet + 1) * cellSize * 2) / 2;
        ctx.fillRect(left, top, right - left, bottom - top);
      }
    }
  }
}

const SHARE_PALETTE_VARS = [
  "--bg",
  "--panel",
  "--panel-muted",
  "--out-panel",
  "--text",
  "--muted",
  "--line",
  "--accent",
  "--warn",
];
let cachedCanvasPaletteKey = "";
let cachedCanvasPalette = null;

function resolveCanvasPalette() {
  const themeKey = `${document.documentElement?.dataset?.theme || ""}|${document.body?.dataset?.theme || ""}|${window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ? "dark" : "light"}`;
  if (cachedCanvasPalette && cachedCanvasPaletteKey === themeKey) {
    return cachedCanvasPalette;
  }

  const bodyStyle = getComputedStyle(document.body);
  const palette = {};
  const probes = [];
  const container = document.createElement("div");
  container.style.display = "none";

  for (const name of SHARE_PALETTE_VARS) {
    const raw = bodyStyle.getPropertyValue(name).trim();
    if (raw && !raw.includes("light-dark(")) {
      palette[name] = raw;
    } else {
      const probe = document.createElement("span");
      probe.style.color = `var(${name})`;
      container.appendChild(probe);
      probes.push({ name, probe, raw });
    }
  }

  if (probes.length > 0) {
    document.body.appendChild(container);
    for (const entry of probes) {
      const resolved = getComputedStyle(entry.probe).color;
      palette[entry.name] = resolved || entry.raw;
    }
    container.remove();
  }

  cachedCanvasPaletteKey = themeKey;
  cachedCanvasPalette = palette;
  return palette;
}

window.addEventListener("themechange", () => {
  cachedCanvasPaletteKey = "";
  cachedCanvasPalette = null;
});

function roundRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + width, y, x + width, y + height, radius);
  ctx.arcTo(x + width, y + height, x, y + height, radius);
  ctx.arcTo(x, y + height, x, y, radius);
  ctx.arcTo(x, y, x + width, y, radius);
  ctx.closePath();
}

function fillRoundRect(ctx, x, y, width, height, radius, fillStyle, strokeStyle) {
  roundRect(ctx, x, y, width, height, radius);
  ctx.fillStyle = fillStyle;
  ctx.fill();
  if (strokeStyle) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

function truncateCanvasText(ctx, text, maxWidth) {
  const value = String(text || "");
  if (ctx.measureText(value).width <= maxWidth) return value;
  let low = 1;
  let high = value.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (ctx.measureText(`${value.slice(0, mid)}...`).width <= maxWidth) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return `${value.slice(0, low)}...`;
}

function getShareImageHeight(itemCount) {
  const visibleCount = Math.min(Math.max(itemCount, 0), SHARE_VISIBLE_ITEMS);
  const moreRowY = SHARE_CARDS_TOP + visibleCount * (SHARE_ROW_HEIGHT + SHARE_ROW_GAP);
  const qrY = moreRowY + SHARE_MORE_ROW_HEIGHT + SHARE_MORE_ROW_GAP;
  const tipY = qrY + SHARE_QR_SIZE + SHARE_TIP_GAP;
  return tipY + SHARE_BOTTOM_PAD;
}

function lockShareImageSize(imageHeight = SHARE_IMAGE_MAX_HEIGHT) {
  const maxWidth = Math.max(220, window.innerWidth - 72);
  const maxHeight = Math.max(420, window.innerHeight - 96);
  const width = Math.floor(
    Math.min(SHARE_IMAGE_WIDTH, maxWidth, (maxHeight * SHARE_IMAGE_WIDTH) / imageHeight),
  );
  const height = Math.floor((width * imageHeight) / SHARE_IMAGE_WIDTH);
  shareImage.style.width = `${width}px`;
  shareImage.style.height = `${height}px`;
}

function showShareToast(message = "正在生成分享图片") {
  cancelAnimationFrame(shareToastFrame);
  clearTimeout(shareToastTimer);
  shareToast.textContent = message;
  shareToast.hidden = false;
  shareToastFrame = requestAnimationFrame(() => {
    shareToastFrame = 0;
    shareToast.classList.add("is-visible");
  });
}

function hideShareToast() {
  cancelAnimationFrame(shareToastFrame);
  shareToastFrame = 0;
  clearTimeout(shareToastTimer);
  shareToast.classList.remove("is-visible");
  shareToastTimer = setTimeout(() => {
    shareToastTimer = 0;
    if (!shareToast.classList.contains("is-visible")) {
      shareToast.hidden = true;
    }
  }, 160);
}

function revokeShareBlobUrl() {
  if (activeShareBlobUrl) {
    URL.revokeObjectURL(activeShareBlobUrl);
    activeShareBlobUrl = null;
  }
}

function canvasToBlobUrl(canvas) {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== "function") {
      reject(new Error("当前浏览器不支持生成分享图片"));
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("生成分享图片失败"));
        return;
      }
      resolve(URL.createObjectURL(blob));
    }, "image/png");
  });
}

async function createShareSnapshotImage(prepared = null) {
  const items = prepared ? prepared.items : filterProducts();
  const groups = prepared ? prepared.groups : groupProducts(items);
  const visibleGroups = groups.slice(0, SHARE_VISIBLE_ITEMS);
  const imageHeight = getShareImageHeight(visibleGroups.length);
  const modeConfig = currentModeConfig();
  const subtypeText = currentSubtypeLabel();
  const qr = createQrImage(createShareUrl());
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = SHARE_IMAGE_WIDTH * scale;
  canvas.height = imageHeight * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);

  const palette = resolveCanvasPalette();
  const bg = palette["--bg"];
  const panel = palette["--panel"];
  const panelMuted = palette["--panel-muted"];
  const outPanel = palette["--out-panel"];
  const text = palette["--text"];
  const muted = palette["--muted"];
  const line = palette["--line"];
  const accent = palette["--accent"];
  const warn = palette["--warn"];

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, SHARE_IMAGE_WIDTH, imageHeight);

  ctx.textAlign = "center";
  ctx.font = "800 12px Inter, system-ui, sans-serif";
  ctx.fillStyle = accent;
  ctx.fillText(modeConfig.label.toUpperCase(), SHARE_IMAGE_WIDTH / 2, 50);

  ctx.textAlign = "center";
  ctx.fillStyle = text;
  ctx.font = "800 42px Inter, system-ui, sans-serif";
  ctx.fillText(modeConfig.title, SHARE_IMAGE_WIDTH / 2, 94);

  ctx.fillStyle = muted;
  ctx.font = "15px Inter, system-ui, sans-serif";
  ctx.fillText(`${subtypeText} · ${currentSort === "price-desc" ? "价格降序" : "价格升序"}`, SHARE_IMAGE_WIDTH / 2, 124);

  ctx.textAlign = "left";
  let y = SHARE_CARDS_TOP;
  for (const group of visibleGroups) {
    const item = group.primary;
    fillRoundRect(
      ctx,
      SHARE_ROW_X,
      y,
      SHARE_ROW_WIDTH,
      SHARE_ROW_HEIGHT,
      8,
      item.stockStatus === "out_of_stock" ? outPanel : panel,
      line,
    );

    ctx.fillStyle = text;
    ctx.font = "700 15px Inter, system-ui, sans-serif";
    ctx.fillText(truncateCanvasText(ctx, displayProductTitle(item.title), 220), SHARE_ROW_X + 16, y + 27);

    const uniqueShops = new Set(group.items.map((i) => i.sourceId || i.sourceName).filter(Boolean));
    const isMultiShop = uniqueShops.size > 1;
    const countLabel = group.items.length > 1
      ? (isMultiShop ? `共${uniqueShops.size}家` : `共${group.items.length}条`)
      : "";
    const subParts = [item.sourceName || "", countLabel, stockLabel(item)].filter(Boolean);
    const subText = subParts.join(" · ");

    ctx.fillStyle = muted;
    ctx.font = "13px Inter, system-ui, sans-serif";
    ctx.fillText(
      truncateCanvasText(ctx, subText, 220),
      SHARE_ROW_X + 16,
      y + 50,
    );

    ctx.textAlign = "right";
    ctx.fillStyle = item.stockStatus === "out_of_stock" ? warn : accent;
    ctx.font = "800 18px Inter, system-ui, sans-serif";
    ctx.fillText(formatPrice(item.price), SHARE_ROW_X + SHARE_ROW_WIDTH - 16, y + 42);
    ctx.textAlign = "left";

    y += SHARE_ROW_HEIGHT + SHARE_ROW_GAP;
  }

  const moreRowY = y;
  const moreTextY = moreRowY + 30;
  const qrY = moreRowY + SHARE_MORE_ROW_HEIGHT + SHARE_MORE_ROW_GAP;
  const qrX = Math.round((SHARE_IMAGE_WIDTH - SHARE_QR_SIZE) / 2);
  const tipY = qrY + SHARE_QR_SIZE + SHARE_TIP_GAP;

  ctx.textAlign = "center";
  fillRoundRect(ctx, SHARE_ROW_X, moreRowY, SHARE_ROW_WIDTH, SHARE_MORE_ROW_HEIGHT, 8, panel, line);
  ctx.fillStyle = text;
  ctx.font = "700 15px Inter, system-ui, sans-serif";
  if (groups.length > SHARE_VISIBLE_ITEMS) {
    const remaining = groups.length - SHARE_VISIBLE_ITEMS;
    const unit = groups.length < items.length ? "款" : "条";
    ctx.fillText(`另有 ${remaining} ${unit}商品可以查看`, SHARE_IMAGE_WIDTH / 2, moreTextY);
  } else if (groups.length === 0) {
    ctx.fillText("没有匹配的商品", SHARE_IMAGE_WIDTH / 2, moreTextY);
  } else {
    ctx.fillText("已显示全部匹配商品", SHARE_IMAGE_WIDTH / 2, moreTextY);
  }

  fillRoundRect(ctx, qrX, qrY, SHARE_QR_SIZE, SHARE_QR_SIZE, 10, "#ffffff", line);
  drawQrOnCanvas(
    ctx,
    qr,
    qrX + SHARE_QR_INSET,
    qrY + SHARE_QR_INSET,
    SHARE_QR_SIZE - SHARE_QR_INSET * 2,
  );

  ctx.fillStyle = muted;
  ctx.font = "14px Inter, system-ui, sans-serif";
  ctx.fillText("长按图片扫码或者分享", SHARE_IMAGE_WIDTH / 2, tipY);

  ctx.fillStyle = panelMuted;
  ctx.fillRect(0, imageHeight - 1, SHARE_IMAGE_WIDTH, 1);
  const blobUrl = await canvasToBlobUrl(canvas);
  return { blobUrl, height: imageHeight };
}

async function openShareOverlay() {
  clearTimeout(shareCloseTimer);
  shareCloseTimer = 0;

  const image = shareImage.querySelector("img");
  shareButton.disabled = true;
  shareButton.setAttribute("aria-busy", "true");
  image.removeAttribute("src");
  revokeShareBlobUrl();

  const items = filterProducts();
  const groups = groupProducts(items);
  const previewItemCount = Math.min(groups.length, SHARE_VISIBLE_ITEMS);
  lockShareImageSize(getShareImageHeight(previewItemCount));
  showShareToast("正在生成分享图片");

  try {
    const snapshot = await createShareSnapshotImage({ items, groups });
    revokeShareBlobUrl();
    activeShareBlobUrl = snapshot.blobUrl;
    lockShareImageSize(snapshot.height);
    image.src = snapshot.blobUrl;
    image.alt = `${currentModeConfig().title}分享截图`;
    hideShareToast();
    shareOverlay.hidden = false;
    requestAnimationFrame(() => {
      document.body.classList.add("is-share-open");
      shareOverlay.classList.add("is-visible");
    });
  } catch (error) {
    console.error(error);
    showShareToast(`生成分享图片失败：${error?.message || "请稍后重试"}`);
    shareToastTimer = setTimeout(() => {
      shareToastTimer = 0;
      hideShareToast();
    }, 2400);
  } finally {
    shareButton.disabled = false;
    shareButton.removeAttribute("aria-busy");
  }
}

function closeShareOverlay() {
  clearTimeout(shareCloseTimer);
  shareOverlay.classList.remove("is-visible");
  document.body.classList.remove("is-share-open");
  shareCloseTimer = setTimeout(() => {
    shareCloseTimer = 0;
    if (!shareOverlay.classList.contains("is-visible")) {
      shareOverlay.hidden = true;
      shareImage.querySelector("img").removeAttribute("src");
      revokeShareBlobUrl();
    }
  }, 180);
}

function render({ animate = false } = {}) {
  const token = ++renderToken;
  if (renderChunkFrame) {
    cancelAnimationFrame(renderChunkFrame);
    renderChunkFrame = 0;
  }

  const { items, inStockCount } = collectVisibleItems();
  clearElement(productList);
  emptyState.hidden = items.length > 0;
  hasRenderedProducts = true;

  const inStock = inStockCount;
  const outOfStock = items.length - inStock;
  const groups = groupProducts(items);
  groupByKey = new Map();
  for (const group of groups) {
    groupByKey.set(group.key, group);
  }

  if (groups.length < items.length) {
    stats.textContent = `显示 ${groups.length} 款（共 ${items.length} 条）· 有货 ${inStock} · 缺货 ${outOfStock}`;
  } else {
    stats.textContent = `显示 ${items.length} 条 · 有货 ${inStock} · 缺货 ${outOfStock}`;
  }

  const firstEnd = Math.min(groups.length, INITIAL_RENDER_CHUNK);
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < firstEnd; i++) {
    fragment.appendChild(createGroupedProductElement(groups[i]));
  }
  productList.appendChild(fragment);

  if (groups.length > firstEnd) {
    let offset = firstEnd;
    const appendChunk = () => {
      renderChunkFrame = 0;
      if (token !== renderToken) return;
      const end = Math.min(offset + NEXT_RENDER_CHUNK, groups.length);
      const chunkFragment = document.createDocumentFragment();
      for (let i = offset; i < end; i++) {
        chunkFragment.appendChild(createGroupedProductElement(groups[i]));
      }
      productList.appendChild(chunkFragment);
      offset = end;
      if (offset < groups.length) {
        renderChunkFrame = requestAnimationFrame(appendChunk);
      }
    };
    renderChunkFrame = requestAnimationFrame(appendChunk);
  }

  if (animate) triggerFilterAnimation();
}

const PRODUCTS_CACHE_KEY = "codex_price_products_cache_v2";
const META_CACHE_KEY = "codex_price_meta_cache";

function computeProductsSignature(items, generatedAt = "") {
  if (!Array.isArray(items)) return `0|${generatedAt || ""}`;
  let hash = 2166136261;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const p = isValidPrice(item?.price) ? Math.round(item.price * 100) : -1;
    const s = item?.stockStatus ? item.stockStatus.charCodeAt(0) : 0;
    const t = item?.title ? item.title.length : 0;
    const u = item?.url ? item.url.length : 0;
    const sub = item?.subtype ? item.subtype.charCodeAt(0) : 0;
    const src = item?.sourceName ? item.sourceName.length : 0;
    hash = Math.imul(hash ^ p ^ (s << 8) ^ (t << 16) ^ (u << 24) ^ (sub << 4) ^ src, 16777619) >>> 0;
  }
  return `${generatedAt || ""}|${items.length}|${hash}`;
}

function restoreLocalCache() {
  try {
    const cachedProductsRaw = localStorage.getItem(PRODUCTS_CACHE_KEY);
    const cachedMetaRaw = localStorage.getItem(META_CACHE_KEY);
    let cachedGeneratedAt = "";

    if (cachedProductsRaw) {
      const parsed = JSON.parse(cachedProductsRaw);
      if (Array.isArray(parsed?.items) && parsed.items.length > 0) {
        allProducts = parsed.items;
        if (parsed.etag) productsEtag = parsed.etag;
        if (parsed.generatedAt) cachedGeneratedAt = parsed.generatedAt;
      }
    }
    if (cachedMetaRaw) {
      const parsed = JSON.parse(cachedMetaRaw);
      if (parsed?.etag) metaEtag = parsed.etag;
      if (parsed?.time) lastRefreshLabel = parsed.time;
    }

    if (allProducts.length > 0) {
      lastProductsSignature = computeProductsSignature(allProducts, cachedGeneratedAt);
      syncShopFilter();
      updateSummary(lastRefreshLabel);
      render();
    }
  } catch {
    // Ignore storage parse failure
  }
}

function saveLocalProductsCache(items, etag, generatedAt = "") {
  // 序列化数百 KB 数据会阻塞主线程，推迟到空闲时再写。
  const write = () => {
    try {
      localStorage.setItem(PRODUCTS_CACHE_KEY, JSON.stringify({ items, etag, generatedAt }));
    } catch {
      // Ignore storage quota error
    }
  };
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(write, { timeout: 5000 });
  } else {
    setTimeout(write, 0);
  }
}

function saveLocalMetaCache(meta, etag, time) {
  try {
    localStorage.setItem(META_CACHE_KEY, JSON.stringify({ meta, etag, time }));
  } catch {
    // Ignore storage quota error
  }
}

let productsEtag = null;
let metaEtag = null;

async function loadData() {
  try {
    const productsHeaders = {};
    const metaHeaders = {};
    if (productsEtag) productsHeaders["If-None-Match"] = productsEtag;
    if (metaEtag) metaHeaders["If-None-Match"] = metaEtag;

    const [productsResponse, metaResponse] = await Promise.all([
      fetch(productsUrl, { headers: productsHeaders }),
      fetch(metaUrl, { headers: metaHeaders }).catch(() => null),
    ]);

    if (productsResponse.status === 304 && metaResponse && metaResponse.status === 304) {
      return;
    }

    let productsChanged = false;
    let productsGeneratedAt = "";
    if (productsResponse.status === 200) {
      const newProductsEtag = productsResponse.headers.get("etag");
      if (newProductsEtag) productsEtag = newProductsEtag;
      const products = await productsResponse.json();
      const nextItems = Array.isArray(products.items) ? products.items : [];
      productsGeneratedAt = products.generatedAt || "";
      const nextSignature = computeProductsSignature(nextItems, productsGeneratedAt);
      if (nextSignature !== lastProductsSignature || !hasRenderedProducts) {
        allProducts = nextItems;
        lastProductsSignature = nextSignature;
        productsChanged = true;
      } else {
        allProducts = nextItems;
      }
      saveLocalProductsCache(nextItems, productsEtag, productsGeneratedAt);
    } else if (productsResponse.status !== 304) {
      throw new Error(`products HTTP ${productsResponse.status}`);
    }

    let time = null;
    if (metaResponse && metaResponse.status === 200) {
      const newMetaEtag = metaResponse.headers.get("etag");
      if (newMetaEtag) metaEtag = newMetaEtag;
      const meta = await metaResponse.json().catch(() => ({}));
      const effectiveTs = meta?.generatedAt || productsGeneratedAt || null;
      time = effectiveTs ? new Date(effectiveTs).toLocaleString("zh-CN") : "尚未刷新";
      lastRefreshLabel = time;
      saveLocalMetaCache(meta, metaEtag, time);
    } else if (productsGeneratedAt) {
      time = new Date(productsGeneratedAt).toLocaleString("zh-CN");
      lastRefreshLabel = time;
    }

    if (productsChanged || !hasRenderedProducts) {
      syncShopFilter();
      if (time) updateSummary(time);
      else updateSummary();
      render();
    } else if (time) {
      updateSummary(time);
    }
  } catch (error) {
    if (allProducts.length === 0) {
      summary.textContent = `读取数据失败：${error.message}`;
      clearElement(productList);
      emptyState.hidden = true;
    }
    console.error(error);
  }
}

function setMode(mode, { animate = true } = {}) {
  if (!modeConfigs[mode] || mode === currentMode) return;
  const targetOrigin = modeUrlOrigin(mode);
  if (targetOrigin && window.location?.origin && targetOrigin !== window.location.origin) {
    if (typeof window.location.assign === "function") {
      window.location.assign(`${targetOrigin}/`);
    } else {
      window.location.href = `${targetOrigin}/`;
    }
    return;
  }
  currentMode = mode;
  // 切换品牌时回到该模式默认标签，例如 Grok 默认 Plus。
  currentSubtype = currentModeConfig().defaultSubtype;
  resetAutoOutOfStock();
  syncModeButtons();
  syncModeChrome();
  renderSubtypeButtons();
  syncShopFilter();
  writeStateToUrl({ push: true });
  // 已有商品数据时直接重绘；同时刷新摘要中的模式计数。
  if (allProducts.length > 0) {
    updateSummary();
  }
  render({ animate });
}

for (const button of modeButtons) {
  button.addEventListener("click", () => {
    setMode(button.dataset.mode);
  });
}

sortButton.addEventListener("click", () => {
  currentSort = currentSort === "price-asc" ? "price-desc" : "price-asc";
  syncSortButton();
  writeStateToUrl();
  render({ animate: true });
});

includeOutOfStock.addEventListener("change", () => {
  autoEnabledOutOfStock = false;
  writeStateToUrl();
  render({ animate: true });
});

let searchDebounceTimer = null;
searchInput?.addEventListener("input", () => {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    currentQuery = searchInput.value.trim();
    writeStateToUrl();
    render({ animate: true });
  }, 150);
});

shopFilter?.addEventListener("change", () => {
  currentShopId = shopFilter.value;
  writeStateToUrl();
  render({ animate: true });
});

window.addEventListener("popstate", () => {
  if (readStateFromUrl()) return;
  syncModeButtons();
  syncModeChrome();
  renderSubtypeButtons();
  syncShopFilter();
  syncSortButton();
  syncSearchRowVisibility();
  if (allProducts.length > 0) {
    updateSummary();
  }
  render({ animate: false });
});

function syncBackToTop() {
  backToTop.classList.toggle("is-visible", window.scrollY > 360);
}

backToTop.addEventListener("click", () => {
  window.scrollTo({ top: 0, behavior: "smooth" });
});

shareButton.addEventListener("click", openShareOverlay);

shareOverlay.addEventListener("click", (event) => {
  if (event.target === shareOverlay) closeShareOverlay();
});

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (shareOverlay.classList.contains("is-visible")) closeShareOverlay();
    if (geminiTipTrigger?.getAttribute?.("aria-expanded") === "true") setGeminiTipOpen(false);
  }
});

geminiTipTrigger?.addEventListener("click", (event) => {
  event?.stopPropagation?.();
  toggleGeminiTip();
});

geminiTipClose?.addEventListener("click", (event) => {
  event?.stopPropagation?.();
  setGeminiTipOpen(false);
});

window.addEventListener("click", (event) => {
  if (
    geminiTipWidget &&
    !geminiTipWidget.contains?.(event.target) &&
    geminiTipTrigger?.getAttribute?.("aria-expanded") === "true"
  ) {
    setGeminiTipOpen(false);
  }
});

window.addEventListener("scroll", syncBackToTop, { passive: true });

let resizeSummaryFrame = 0;
window.addEventListener(
  "resize",
  () => {
    if (allProducts.length === 0 || resizeSummaryFrame) return;
    resizeSummaryFrame = requestAnimationFrame(() => {
      resizeSummaryFrame = 0;
      if (allProducts.length > 0) updateSummary();
    });
  },
  { passive: true },
);

const isRedirecting = readStateFromUrl();
if (!isRedirecting) {
  syncModeButtons();
  syncModeChrome();
  renderSubtypeButtons();
  syncSortButton();
  syncBackToTop();
  syncSearchRowVisibility();
  writeStateToUrl();
  restoreLocalCache();
  loadData();
  let lastLoadAt = Date.now();
  const loadDataIfVisible = () => {
    if (document.hidden) return;
    lastLoadAt = Date.now();
    loadData();
  };
  setInterval(loadDataIfVisible, DATA_RELOAD_INTERVAL_MS);
  // 标签页隐藏时不轮询；回到前台且数据已过期时立即补一次。
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - lastLoadAt >= DATA_RELOAD_INTERVAL_MS) loadDataIfVisible();
  });
}
