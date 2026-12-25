/**
 * Codex Price Compare - Core TypeScript Type Definitions
 */

export type BrandType = "gemini" | "codex" | "grok" | "unknown";

export type CategoryType = "gemini" | "codex" | "sms" | "grok" | "other";

export type StockStatusType = "in_stock" | "low_stock" | "out_of_stock" | "unknown";

export interface ClassificationResult {
  brand?: BrandType;
  category: CategoryType | string;
  subtype: string;
  confidence: number;
  tags: string[];
  matchReasons: string[];
  durationDays?: number | null;
  durationLabel?: string | null;
  bypassPriceFloor?: boolean;
}

export interface RawProduct {
  id?: string | number;
  name?: string;
  title?: string;
  price?: number | string;
  price_amount?: number | string;
  selling_price?: number | string;
  goods_price?: number | string;
  in_stock?: boolean | number;
  stock?: number | string;
  stockCount?: number;
  stock_count?: number;
  stock_num?: number;
  card_count?: number;
  url?: string;
  [key: string]: unknown;
}

export interface ProductItem {
  id: string;
  brand: BrandType;
  category: CategoryType | string;
  subtype: string;
  confidence: number;
  tags: string[];
  matchReasons: string[];
  durationDays?: number | null;
  durationLabel?: string | null;
  title: string;
  price: number | null;
  currency?: string;
  stockStatus: StockStatusType;
  stockCount: number | null;
  url?: string;
  sourceId: string | null;
  sourceName: string;
  sourceUrl?: string;
  sourceAdapter?: SourceAdapter;
  sourceCategory?: string;
  descriptionText?: string;
  updatedAt?: string;
  raw?: Record<string, unknown>;
}

export interface PublicProductItem {
  id: string;
  brand?: BrandType;
  category?: CategoryType | string;
  subtype?: string;
  title: string;
  price?: number | null;
  stockStatus?: StockStatusType;
  stockCount?: number | null;
  url?: string;
  sourceId?: string | null;
  sourceName?: string;
  sourceUrl?: string;
}

export interface AdminProductItem extends PublicProductItem {
  sourceCategory?: string;
  matchReasons?: string[];
  updatedAt?: string;
  durationLabel?: string | null;
  durationDays?: number | null;
}

export interface BrandSubtypeDescriptor {
  id: string;
  label: string;
}

export interface BrandDescriptor {
  id: BrandType | string;
  name: string;
  subtypes: BrandSubtypeDescriptor[];
}

export interface CategoryDescriptor {
  id: CategoryType | string;
  name: string;
  subtypes: string[];
}

export interface PublicProductsDocument {
  generatedAt: string | null;
  brands: BrandDescriptor[];
  categories: CategoryDescriptor[];
  items: PublicProductItem[];
}

export interface AdminProductsDocument {
  generatedAt: string | null;
  brands: BrandDescriptor[];
  categories: CategoryDescriptor[];
  items: AdminProductItem[];
}

export interface PublicMeta {
  generatedAt?: string | null;
  itemCount?: number;
  sourceCount?: number;
}

export type SourceAdapter = "ldxp" | "acg" | "dujiao" | "16688";

export interface SourceConfig {
  id: string;
  name: string;
  adapter: SourceAdapter;
  enabled: boolean;
  url: string;
  token?: string;
  apiBase?: string;
  core?: boolean;
  disabledReason?: string;
  lastDisabledAt?: string;
}

export interface SourcesDocument {
  version?: number;
  sources: SourceConfig[];
}

export interface PublicSourceItem {
  id?: string;
  name?: string;
  url?: string;
  adapter?: SourceAdapter;
}

export interface PublicSourcesDocument {
  version?: number;
  sources: PublicSourceItem[];
}

export interface SourceHealth {
  sourceId: string;
  sourceName: string;
  adapter: SourceAdapter;
  core: boolean;
  status: "ok" | "failed" | "skipped" | "cooldown" | "disabled";
  reason?: string | null;
  lastSuccessAt?: string | null;
  lastFailureAt?: string | null;
  lastError?: string | null;
  itemCount: number;
  ageHours?: number | null;
}

export interface RefreshErrorEntry {
  sourceId: string;
  sourceName: string;
  adapter?: SourceAdapter;
  message: string;
}

export interface RefreshMeta {
  generatedAt: string;
  nextRefreshAt?: string | null;
  sourceCount: number;
  attemptedCount: number;
  successCount: number;
  failureCount: number;
  skippedCount: number;
  itemCount: number;
  errors: RefreshErrorEntry[];
  sources: SourceHealth[];
  ldxp?: {
    fetchMode: string;
    maxSourcesPerRun: number;
    scheduledSourceCount: number;
    staleSourceCount: number;
    cooldownHours: number;
    delayRangeMs: [number, number];
    skipped: Array<{ sourceId: string; sourceName: string; reason: string }>;
  };
  protected?: boolean;
  protectionReason?: string;
  protectedItemCount?: number;
  rejectedItemCount?: number;
  cooldown?: { until: string; reason: string };
  backup?: Record<string, string>;
  stockWatch?: { enabled: boolean; notificationCount?: number; error?: string };
  priceHistory?: { trackedCount?: number; pointCount?: number; error?: string };
}

export interface ManualOverrideObject {
  title?: string;
  url?: string;
  id?: string;
  reason?: string;
  brand?: BrandType;
  tags?: string[];
  confidence?: number;
  durationDays?: number | null;
  durationLabel?: string | null;
  bypassPriceFloor?: boolean;
}

export type ManualOverrideRule = string | ManualOverrideObject;

export interface ClassificationRules {
  version?: number;
  categories?: string[];
  manualOverrides?: Record<string, Record<string, ManualOverrideRule[]>>;
  anchorTerms?: string[];
  grokAnchorTerms?: string[];
  geminiAnchorTerms?: string[];
  titleExclusionTerms?: string[];
  [key: string]: unknown;
}

export interface StockWatchEntry {
  productId: string;
  url: string;
  title: string;
  sourceName: string;
  enabled: boolean;
  targetPrice: number | null;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
  missingSince: string | null;
  lastPrice: number | null;
  lastStockStatus: StockStatusType;
  lastStockCount: number | null;
  lastNotifiedAt: string | null;
  lastNotifyStatus: "sent" | "failed" | null;
  lastNotifyError: string | null;
  lastNotifiedPrice: number | null;
  lastNotifiedStockStatus: StockStatusType | "missing" | null;
  lastNotifiedStockCount: number | null;
  lastNotifyChangeKey: string | null;
}

export interface StockWatchDocument {
  version: number;
  digestEnabled: boolean;
  lastDigestAt: string | null;
  items: StockWatchEntry[];
}

export interface PriceHistoryPoint {
  t: string; // ISO-8601 timestamp
  p: number | null; // price
  s: StockStatusType;
  c: number | null; // stock count
}

export interface PriceHistoryDocument {
  version: number;
  items: Record<string, { points: PriceHistoryPoint[] }>;
}

export type RecommendationStatus = "pending" | "accepted" | "ignored";

export interface RecommendationEntry {
  id: string;
  url: string;
  domain: string;
  title: string;
  description: string;
  clientIp: string;
  userAgent: string;
  status: RecommendationStatus;
  createdAt: string;
  updatedAt: string;
}

export interface RecommendationsDocument {
  version: number;
  items: RecommendationEntry[];
}

export interface ValidatedPublicUrl {
  valid: true;
  url: URL;
  href: string;
  protocol: string;
  hostname: string;
  ip: string;
  family: 4 | 6;
}
