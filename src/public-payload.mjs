export const PUBLIC_STATIC_PATHS = new Set([
  "/",
  "/index.html",
  "/app.js",
  "/theme-init.js",
  "/theme.js",
  "/fx.js",
  "/styles.css",
  "/sources.html",
  "/sources.js",
  "/source-sort.js",
  "/assets/logo.svg",
  "/assets/qrcode-generator.js",
  "/recommend.js",
  "/data/products.json",
  "/data/meta.json",
  "/data/sources.json",
  "/1e0d4c727107206d37dc36faa6042ca5.txt",
]);

const PUBLIC_PRODUCT_KEYS = [
  "id",
  "brand",
  "category",
  "subtype",
  "title",
  "price",
  "stockStatus",
  "stockCount",
  "url",
  "sourceId",
  "sourceName",
  "sourceUrl",
];

const PUBLIC_META_KEYS = [
  "generatedAt",
  "itemCount",
  "sourceCount",
];

const ADMIN_PRODUCT_KEYS = [
  "id",
  "brand",
  "category",
  "subtype",
  "title",
  "price",
  "stockStatus",
  "stockCount",
  "url",
  "sourceId",
  "sourceName",
  "sourceUrl",
  "sourceCategory",
  "matchReasons",
  "updatedAt",
  "durationLabel",
  "durationDays",
];

const URL_FIELDS = new Set(["url", "sourceUrl"]);

export function safeHttpUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function isPublicStaticPath(pathname) {
  return PUBLIC_STATIC_PATHS.has(pathname);
}

function pickProductKeys(item, keys) {
  const product = {};
  for (const key of keys) {
    if (item?.[key] === undefined) continue;
    if (URL_FIELDS.has(key)) {
      const sanitized = safeHttpUrl(item[key]);
      if (sanitized !== null) product[key] = sanitized;
      continue;
    }
    product[key] = item[key];
  }
  return product;
}

export function toPublicProductItem(item) {
  return pickProductKeys(item, PUBLIC_PRODUCT_KEYS);
}

export function toPublicProductsDocument(products) {
  const items = Array.isArray(products?.items)
    ? products.items
      .filter((item) => item && item.subtype !== "unknown")
      .map(toPublicProductItem)
    : [];
  return {
    generatedAt: products?.generatedAt || null,
    brands: products?.brands || [],
    categories: products?.categories || [],
    items,
  };
}

export function toPublicMeta(meta) {
  if (!meta || typeof meta !== "object") return {};
  const publicMeta = {};
  for (const key of PUBLIC_META_KEYS) {
    if (meta[key] !== undefined) publicMeta[key] = meta[key];
  }
  return publicMeta;
}

export function toPublicSourcesDocument(sourcesDoc) {
  const rawSources = Array.isArray(sourcesDoc?.sources) ? sourcesDoc.sources : [];
  const sources = [];
  for (const source of rawSources) {
    if (!source || typeof source !== "object" || source.enabled === false) continue;
    const safeUrl = safeHttpUrl(source.url);
    const entry = {};
    if (source.id !== undefined) entry.id = source.id;
    if (source.name !== undefined) entry.name = source.name;
    if (safeUrl !== null) entry.url = safeUrl;
    if (source.adapter !== undefined) entry.adapter = source.adapter;
    sources.push(entry);
  }
  return {
    ...(sourcesDoc?.version !== undefined ? { version: sourcesDoc.version } : {}),
    sources,
  };
}

export function toAdminProductsDocument(products) {
  const items = Array.isArray(products?.items)
    ? products.items
      .filter((item) => item && typeof item === "object")
      .map((item) => pickProductKeys(item, ADMIN_PRODUCT_KEYS))
    : [];
  return {
    generatedAt: products?.generatedAt || null,
    brands: products?.brands || [],
    categories: products?.categories || [],
    items,
  };
}
