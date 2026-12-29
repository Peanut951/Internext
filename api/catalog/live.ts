import { getSessionFromRequest } from "../auth/_shared.js";
import { readEnv, sendJson } from "../checkout/_shared.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { getCache, waitUntil } from "@vercel/functions";
import { isRecent, publishSnapshot, readSnapshot } from "./_purchaseCache.js";
import {
  isCurrentFourCProduct,
  isVisibleCatalogProduct,
} from "../../shared/four-c-catalog-freshness.js";
import { applyCatalogContentOverride } from "../../shared/catalog-content-overrides.js";
import { isTangibleCatalogProduct } from "../../shared/catalog-product-classification.js";
import { dedupeCatalogProductsByIdentity } from "../../shared/catalog-product-identity.js";
import {
  resolvePricedCatalogEquivalent,
  searchCatalogProducts,
} from "../../src/lib/catalogSearch.js";
import {
  applyShippingMeasurementOverride,
  buildShippingMeasurementOverrideMap,
  deleteShippingMeasurementOverride,
  fetchShippingMeasurementOverrides,
  getShippingMeasurementOverride,
  upsertShippingMeasurementOverride,
} from "./_shippingMeasurements.js";
import {
  applyCompetitorPriceAdjustments,
  getCompetitorPricingMode,
} from "./_competitorPricing.js";

export type LiveCatalogItem = {
  pendingSupplierCheck?: boolean;
  code: string;
  supplierCode: string;
  supplierSource?: "alloys" | "leader" | "4cabling";
  catalogAliases?: string[];
  manufacturer: string;
  name: string;
  longDescription?: string;
  price: number | null;
  priceText: string;
  publicPriceFloor?: number;
  publicPriceFixed?: boolean;
  originalPrice?: number | null;
  originalPriceText?: string;
  competitorAdjusted?: boolean;
  competitorPriceObservedAt?: string;
  resellerPrice: number | null;
  resellerPriceText: string;
  rrp: number | null;
  rrpText: string;
  rrpExGst: number | null;
  taxRate: number;
  availabilityText: string;
  etaDate: string;
  etaStatus: string;
  stockQuantity?: number;
  stockByWarehouse: {
    adl: number;
    bne: number;
    mel: number;
    syd: number;
    wa: number;
    internext?: number;
    adminAdjustment?: number;
    adminLocation?: string;
    adminAdjustments?: Record<string, number>;
  };
  stockRecordUpdated: string;
  supplierCatalogUpdatedAt?: string;
  weightKg: number | null;
  heightCm: number | null;
  widthCm: number | null;
  depthCm: number | null;
  gtin: string;
  liveUpdatedAt?: string;
  quoteRequired?: boolean;
};

type LiveCatalogCache = {
  expiresAt: number;
  staleUntil: number;
  updatedAt: string;
  source: "xml" | "csv" | "combined";
  items: LiveCatalogItem[];
};

type LiveCatalogResult = {
  updatedAt: string;
  count: number;
  source: LiveCatalogCache["source"];
  cached: boolean;
  stale?: boolean;
  items: LiveCatalogItem[];
};

type StaticCatalogProduct = {
  code: string;
  supplierCode?: string;
  supplierSource?: "alloys" | "leader" | "4cabling";
  catalogAliases?: string[];
  quoteRequired?: boolean;
  gtin?: string;
  ean?: string;
  upc?: string;
  barcode?: string;
  [key: string]: unknown;
};

type MergedCatalogCache = {
  expiresAt: number;
  staleUntil: number;
  updatedAt: string;
  source: "xml" | "csv" | "combined";
  items: MergedCatalogItem[];
};

type MergedCatalogResult = {
  updatedAt: string;
  count: number;
  source: MergedCatalogCache["source"];
  cached: boolean;
  stale?: boolean;
  items: MergedCatalogItem[];
};

type MergedCatalogLoadOptions = {
  forceRefresh?: boolean;
  refreshStockOverrides?: boolean;
  persistedSnapshot?: boolean;
};

type MergedCatalogItem = StaticCatalogProduct & {
  code: string;
  supplierCode?: string;
  supplierSource?: "alloys" | "leader" | "4cabling";
  supplierCatalogUpdatedAt?: string;
  manufacturer?: string;
  name?: string;
  description?: string;
  longDescription?: string;
  imageUrl?: string;
  imageUrls?: unknown;
  googleImageOverrides?: unknown;
  price: number | null;
  priceText: string;
  publicPriceFloor?: number;
  originalPrice?: number | null;
  originalPriceText?: string;
  competitorAdjusted?: boolean;
  competitorPriceObservedAt?: string;
  resellerPrice: number | null;
  resellerPriceText: string;
  rrp: number | null;
  rrpText: string;
  rrpExGst: number | null;
  taxRate: number;
  availabilityText: string;
  etaDate: string;
  etaStatus: string;
  stockQuantity?: number;
  stockByWarehouse: LiveCatalogItem["stockByWarehouse"];
  stockRecordUpdated: string;
  weightKg: number | null;
  heightCm: number | null;
  widthCm: number | null;
  depthCm: number | null;
  measurementSource?: string;
  measurementSourceReference?: string;
  measurementConfidence?: "verified" | "high" | "medium" | "low";
  measurementUpdatedAt?: string;
  measurementOverride?: boolean;
  gtin: string;
  liveUpdatedAt: string;
  quoteRequired?: boolean;
};

type StockOverride = {
  code: string;
  supplierCode?: string;
  stockQuantity: number;
  stockLocation?: string;
  note?: string;
  updatedAt?: string;
};

type SourcedShippingMeasurement = {
  code: string;
  supplierCode?: string;
  weightKg: number;
  heightCm: number;
  widthCm: number;
  depthCm: number;
  source: string;
  sourceReference?: string;
  confidence?: "verified" | "high" | "medium" | "low";
  updatedAt?: string;
};

type LeaderCatalogProduct = StaticCatalogProduct & {
  manufacturer: string;
  description: string;
  longDescription?: string;
  imageUrl?: string;
  imageUrls?: string[];
  leaderDealerBuyEx?: number | null;
  leaderRrpEx?: number | null;
  leaderRrpInc?: number | null;
  leaderStatus?: string;
  category?: string;
  subcategory?: string;
  stockQuantity?: number;
  stockByWarehouse?: {
    adl: number;
    bne: number;
    mel: number;
    syd: number;
    wa: number;
    internext?: number;
    adminAdjustment?: number;
    adminLocation?: string;
    adminAdjustments?: Record<string, number>;
  };
  etaDate?: string;
  etaStatus?: string;
  weightKg?: number | null;
  heightCm?: number | null;
  widthCm?: number | null;
  depthCm?: number | null;
  gtin?: string;
  ean?: string;
  upc?: string;
  barcode?: string;
};

type FourCCatalogProduct = StaticCatalogProduct & {
  supplierSource: "4cabling";
  manufacturer: string;
  name?: string;
  description: string;
  longDescription?: string;
  price: number;
  priceText: string;
  resellerPrice: number;
  resellerPriceText: string;
  rrp: number | null;
  rrpText: string;
  rrpExGst: number | null;
  taxRate: number;
  availabilityText: string;
  etaDate?: string;
  etaStatus?: string;
  stockQuantity: number;
  stockByWarehouse?: LiveCatalogItem["stockByWarehouse"];
  stockRecordUpdated?: string;
  supplierCatalogUpdatedAt: string;
  weightKg?: number | null;
  heightCm?: number | null;
  widthCm?: number | null;
  depthCm?: number | null;
  gtin?: string;
};

const parseNumber = (value: unknown) => {
  const normalized = String(value ?? "").replace(/[^0-9.-]/g, "").trim();
  if (!normalized || normalized === "-" || normalized === "." || normalized === "-.") {
    return null;
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
};

const parsePositiveNumber = (value: string | undefined) => {
  const parsed = parseNumber(value);
  return parsed !== null && parsed > 0 ? parsed : null;
};

const normalizeGtin = (value: unknown) => {
  const digits = String(value || "").replace(/\D/g, "");
  return /^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(digits) ? digits : "";
};

const cleanText = (value: unknown) =>
  String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const cleanSupplierDescription = (value: unknown) =>
  String(value || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/\u00a0/g, " ")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");

const isDetailedDescription = (value: unknown) => {
  const text = cleanText(value);
  return text.length >= 350 || (text.match(/[.!?]/g) || []).length >= 4;
};

const chooseLongDescription = (preferred: unknown, fallback: unknown) =>
  isDetailedDescription(preferred)
    ? String(preferred).trim()
    : typeof fallback === "string" && fallback.trim()
      ? fallback.trim()
      : typeof preferred === "string"
        ? preferred.trim()
        : undefined;

const normalizeHeaderName = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]/g, "");

const SUPPLIER_DESCRIPTION_FIELDS = [
  "LongDescription",
  "Long Description",
  "FullDescription",
  "Full Description",
  "ProductDescription",
  "Product Description",
  "MarketingDescription",
  "Marketing Description",
  "WebDescription",
  "Web Description",
  "ExtendedDescription",
  "Extended Description",
  "Description",
  "Overview",
  "Features",
];

const getCsvField = (headers: string[], parts: string[], names: string[]) => {
  for (const name of names) {
    const index = headers.indexOf(normalizeHeaderName(name));
    if (index >= 0 && parts[index] !== undefined) {
      return parts[index]?.trim() || "";
    }
  }

  return "";
};

const getProductGtin = (product: {
  gtin?: unknown;
  ean?: unknown;
  upc?: unknown;
  barcode?: unknown;
}) => normalizeGtin(product.gtin) || normalizeGtin(product.ean) || normalizeGtin(product.upc) || normalizeGtin(product.barcode);

const parseCsvRecords = (text: string) => {
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];

    if (char === "\"") {
      if (inQuotes && next === "\"") {
        field += "\"";
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === "," && !inQuotes) {
      record.push(field);
      field = "";
      continue;
    }

    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") {
        index += 1;
      }
      record.push(field);
      if (record.some((value) => value.trim())) {
        records.push(record);
      }
      field = "";
      record = [];
      continue;
    }

    field += char;
  }

  record.push(field);
  if (record.some((value) => value.trim())) {
    records.push(record);
  }

  return records;
};

const extractFirstCsvFromZip = (buffer: Buffer) => {
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 66000); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }

  if (eocdOffset === -1) {
    return null;
  }

  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  let centralOffset = buffer.readUInt32LE(eocdOffset + 16);

  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(centralOffset) !== 0x02014b50) {
      break;
    }

    const method = buffer.readUInt16LE(centralOffset + 10);
    const compressedSize = buffer.readUInt32LE(centralOffset + 20);
    const nameLength = buffer.readUInt16LE(centralOffset + 28);
    const extraLength = buffer.readUInt16LE(centralOffset + 30);
    const commentLength = buffer.readUInt16LE(centralOffset + 32);
    const localOffset = buffer.readUInt32LE(centralOffset + 42);
    const fileName = buffer.toString("utf8", centralOffset + 46, centralOffset + 46 + nameLength);

    if (/\.csv$/i.test(fileName)) {
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = buffer.subarray(dataOffset, dataOffset + compressedSize);
      const output = method === 8 ? inflateRawSync(compressed) : compressed;
      return output.toString("utf8").replace(/^\uFEFF/, "");
    }

    centralOffset += 46 + nameLength + extraLength + commentLength;
  }

  return null;
};

const getCsvValue = (row: Record<string, string>, key: string) => row[normalizeHeaderName(key)] || "";

const parseLeaderQuantity = (value: string | undefined) => {
  const parsed = parseNumber(value);
  return parsed !== null && parsed > 0 ? parsed : 0;
};

const sumWarehouseStock = (stockByWarehouse: {
  adl?: number;
  bne?: number;
  mel?: number;
  syd?: number;
  wa?: number;
  internext?: number;
}) =>
  (stockByWarehouse.adl ?? 0) +
  (stockByWarehouse.bne ?? 0) +
  (stockByWarehouse.mel ?? 0) +
  (stockByWarehouse.syd ?? 0) +
  (stockByWarehouse.wa ?? 0) +
  (stockByWarehouse.internext ?? 0);

const leaderMillimetresToCentimetres = (value: number | null) =>
  value === null ? null : Math.round((value / 10) * 10) / 10;

const getLeaderEtaDate = (row: Record<string, string>) =>
  [getCsvValue(row, "ETAA"), getCsvValue(row, "ETAQ"), getCsvValue(row, "ETAN"), getCsvValue(row, "ETAV"), getCsvValue(row, "ETAW")]
    .map(formatEtaDateDmy)
    .find(Boolean) || "";

const parseLeaderFeedCsv = (csv: string) => {
  const [headers = [], ...records] = parseCsvRecords(csv);
  const normalizedHeaders = headers.map(normalizeHeaderName);

  return records
    .map((record): LeaderCatalogProduct | null => {
      const row = Object.fromEntries(normalizedHeaders.map((header, index) => [header, record[index] || ""]));
      const code = getCsvValue(row, "STOCK CODE").trim();
      const description = cleanText(getCsvValue(row, "SHORT DESCRIPTION"));
      const dealerBuyEx = parsePositiveNumber(getCsvValue(row, "DBP"));
      const rrpEx = parsePositiveNumber(getCsvValue(row, "RRP"));

      if (!code || !description) {
        return null;
      }

      const stockByWarehouse = {
        adl: parseLeaderQuantity(getCsvValue(row, "AA")),
        bne: parseLeaderQuantity(getCsvValue(row, "AQ")),
        syd: parseLeaderQuantity(getCsvValue(row, "AN")),
        mel: parseLeaderQuantity(getCsvValue(row, "AV")),
        wa: parseLeaderQuantity(getCsvValue(row, "AW")),
      };
      const warehouseStockQuantity = sumWarehouseStock(stockByWarehouse);
      const stockQuantity = warehouseStockQuantity || parseLeaderQuantity(getCsvValue(row, "AT"));
      const etaDate = getLeaderEtaDate(row);
      const manufacturerSku = getCsvValue(row, "MANUFACTURER SKU").trim();
      const barcode = normalizeGtin(getCsvValue(row, "BAR CODE"));
      const imageUrl = getCsvValue(row, "IMAGE").trim();
      const longDescription = cleanText(getCsvValue(row, "LONG DESCRIPTION"));
      const category = cleanText(getCsvValue(row, "CATEGORY NAME"));
      const subcategory = cleanText(getCsvValue(row, "SUBCATEGORY NAME"));

      return {
        code,
        supplierCode: manufacturerSku || code,
        manufacturer: cleanText(getCsvValue(row, "MANUFACTURER")) || "Leader",
        description,
        longDescription: [longDescription, category, subcategory].filter(Boolean).join(" "),
        imageUrl,
        imageUrls: imageUrl ? [imageUrl] : [],
        leaderDealerBuyEx: dealerBuyEx,
        leaderRrpEx: rrpEx,
        leaderRrpInc: applyTax(rrpEx, 10),
        leaderStatus: stockQuantity > 0 ? "In Stock" : etaDate ? `ETA ${etaDate}` : LEADER_AVAILABILITY_TEXT,
        category,
        subcategory,
        stockQuantity,
        stockByWarehouse,
        etaDate,
        etaStatus: etaDate || "",
        weightKg: parsePositiveNumber(getCsvValue(row, "WEIGHT")),
        heightCm: leaderMillimetresToCentimetres(parsePositiveNumber(getCsvValue(row, "HEIGHT"))),
        widthCm: leaderMillimetresToCentimetres(parsePositiveNumber(getCsvValue(row, "WIDTH"))),
        depthCm: leaderMillimetresToCentimetres(parsePositiveNumber(getCsvValue(row, "LENGTH"))),
        gtin: barcode,
        barcode,
      };
    })
    .filter((product): product is LeaderCatalogProduct => Boolean(product));
};

const formatAud = (value: number | null) =>
  value === null ? "P.O.A." : value.toLocaleString("en-AU", { style: "currency", currency: "AUD" });

const formatCustomerAud = (value: number | null) =>
  value === null ? "P.O.A." : `${formatAud(value)} Inc GST`;

const formatResellerAud = (value: number | null) =>
  value === null ? "P.O.A." : `${formatAud(value)} Ex GST`;

const applyTax = (value: number | null, taxRate: number) =>
  value === null ? null : Math.round(value * (1 + taxRate / 100) * 100) / 100;

const removeTax = (value: number | null, taxRate: number) =>
  value === null ? null : Math.round((value / (1 + taxRate / 100)) * 100) / 100;

const CUSTOMER_MARGIN_RATE = 0.2;
const CUSTOMER_GST_RATE = 0.1;
const RESELLER_MARGIN_RATE = 0.2;
const MIN_RRP_PRICE_MULTIPLIER = 1.1;
const DEFAULT_SERVER_CATALOG_CACHE_MS = 30 * 60 * 1000;
const DEFAULT_SERVER_CATALOG_STALE_MS = 6 * 60 * 60 * 1000;

const parseCacheMs = (name: string, fallback: number) => {
  const raw = readEnv(name);
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const getServerCatalogCacheMs = () =>
  parseCacheMs("CATALOG_SERVER_CACHE_MS", DEFAULT_SERVER_CATALOG_CACHE_MS);

const getServerCatalogStaleMs = () =>
  parseCacheMs("CATALOG_SERVER_STALE_MS", DEFAULT_SERVER_CATALOG_STALE_MS);

type PublicPriceFloorEntry = {
  alloysSku?: string;
  vendorCode?: string;
  floorIncGst?: number;
};

let publicPriceFloorMapPromise: Promise<Map<string, number>> | null = null;

const loadPublicPriceFloorMap = () => {
  if (!publicPriceFloorMapPromise) {
    publicPriceFloorMapPromise = readFile(
      join(process.cwd(), "public", "data", "catalog-public-price-floors.json"),
      "utf8",
    ).then((raw) => {
      const data = JSON.parse(raw) as { prices?: PublicPriceFloorEntry[] };
      const floorByKey = new Map<string, number>();

      for (const entry of Array.isArray(data.prices) ? data.prices : []) {
        const floor = Number(entry.floorIncGst);
        if (!Number.isFinite(floor) || floor <= 0) continue;

        for (const value of [entry.alloysSku, entry.vendorCode]) {
          const key = String(value || "").trim().toLowerCase();
          if (key) floorByKey.set(key, floor);
        }
      }

      return floorByKey;
    });
  }

  return publicPriceFloorMapPromise;
};

const applyPublicPriceFloor = <T extends {
  code?: string | null;
  supplierCode?: string | null;
  price?: number | null;
  priceText?: string;
  quoteRequired?: boolean;
  publicPriceFloor?: number;
  publicPriceFixed?: boolean;
  rrp?: number | null;
  rrpText?: string;
}>(product: T, floorByKey: Map<string, number>): T => {
  if (product.quoteRequired) {
    return product;
  }

  const floor = [product.code, product.supplierCode]
    .map((value) => floorByKey.get(String(value || "").trim().toLowerCase()))
    .find((value): value is number => typeof value === "number");
  if (floor === undefined) {
    return product;
  }

  const currentRrp = Number(product.rrp);
  const minimumRrp = Math.round(floor * MIN_RRP_PRICE_MULTIPLIER * 100) / 100;
  const rrp = Number.isFinite(currentRrp) && currentRrp >= minimumRrp ? currentRrp : minimumRrp;

  return {
    ...product,
    publicPriceFloor: floor,
    publicPriceFixed: true,
    price: floor,
    priceText: formatCustomerAud(floor),
    rrp,
    rrpText: formatAud(rrp),
  };
};

const applyCustomerPrice = (value: number | null) =>
  value === null
    ? null
    : Math.round(value * (1 + CUSTOMER_MARGIN_RATE) * (1 + CUSTOMER_GST_RATE) * 100) / 100;

const applyResellerPrice = (value: number | null) =>
  value === null ? null : Math.round(value * (1 + RESELLER_MARGIN_RATE) * 100) / 100;

const ensureMinimumRrp = (rrp: number | null, price: number | null) => {
  if (price === null || price <= 0 || !Number.isFinite(price)) {
    return rrp;
  }

  const minimumRrp = Math.round(price * MIN_RRP_PRICE_MULTIPLIER * 100) / 100;
  if (rrp === null || rrp < minimumRrp || !Number.isFinite(rrp)) {
    return minimumRrp;
  }

  return rrp;
};

const metresToCentimetres = (value: number | null) =>
  value === null ? null : Math.round(value * 100 * 10) / 10;

const formatDateDmy = (value: string | undefined) => {
  const trimmed = String(value || "").trim();
  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    const [, year, month, day] = isoMatch;
    return `${day.padStart(2, "0")}/${month.padStart(2, "0")}/${year}`;
  }

  const dmyMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmyMatch) {
    const [, day, month, year] = dmyMatch;
    return `${day.padStart(2, "0")}/${month.padStart(2, "0")}/${year}`;
  }

  return trimmed;
};

const formatEtaDateDmy = (value: string | undefined) => {
  const trimmed = String(value || "").trim();
  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);

  const parts = isoMatch
    ? { year: Number(isoMatch[1]), month: Number(isoMatch[2]), day: Number(isoMatch[3]) }
    : dmyMatch
      ? { year: Number(dmyMatch[3]), month: Number(dmyMatch[2]), day: Number(dmyMatch[1]) }
      : null;

  if (!parts) {
    return trimmed;
  }

  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  if (Number.isNaN(date.getTime())) {
    return formatDateDmy(trimmed);
  }

  date.setUTCDate(date.getUTCDate() + 5);
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const year = date.getUTCFullYear();
  return `${day}/${month}/${year}`;
};

const CONTACT_AVAILABILITY_TEXT = "Contact us for availability information";
const LEADER_AVAILABILITY_TEXT = "Available to order";

const isBackToBackStatus = (value: string | undefined) => /^btb$/i.test(String(value || "").trim());

const normalizeAvailabilityStatus = (value: string | undefined, stockQuantity: number) => {
  const status = String(value || "").trim();

  if (isBackToBackStatus(status)) {
    return CONTACT_AVAILABILITY_TEXT;
  }

  if (!status || /^\d{4}-\d{2}-\d{2}$/.test(status) || /^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(status)) {
    return stockQuantity > 0 ? "In Stock" : "Check availability";
  }

  return status;
};

const normalizeEtaStatus = (value: string | undefined) =>
  isBackToBackStatus(value) ? CONTACT_AVAILABILITY_TEXT : formatEtaDateDmy(value);

const parseLiveCatalog = (csv: string) => {
  const records = parseCsvRecords(csv.replace(/^\uFEFF/, ""));
  const [rawHeaders = [], ...rows] = records;
  const headers = rawHeaders.map(normalizeHeaderName);

  return rows
    .map((parts): LiveCatalogItem | null => {
      const code = parts[0]?.trim();

      if (!code) {
        return null;
      }

      const costExGst = parseNumber(parts[8]);
      const price = applyCustomerPrice(costExGst);
      const resellerPrice = applyResellerPrice(costExGst);
      const rrpExGst = parseNumber(parts[9]);
      const taxRate = parseNumber(parts[11]) ?? 0;
      const rrp = ensureMinimumRrp(applyTax(rrpExGst, taxRate), price);
      const rawStockQuantity = parseNumber(parts[12]) ?? 0;
      const tail = parts.slice(-7);
      const [stockRecordUpdated, etaDate, etaStatus, qtyAdl, qtyBne, qtyMel, qtySyd] = tail;
      const stockByWarehouse = {
        adl: parseNumber(qtyAdl) ?? 0,
        bne: parseNumber(qtyBne) ?? 0,
        mel: parseNumber(qtyMel) ?? 0,
        syd: parseNumber(qtySyd) ?? 0,
        wa:
          parseNumber(
            getCsvField(headers, parts, ["Qty_WA", "Qty_WAUS", "Qty_PER", "Qty_PERTH", "Qty_WesternAustralia"]),
          ) ?? 0,
      };
      const warehouseStockQuantity = sumWarehouseStock(stockByWarehouse);
      const stockQuantity = warehouseStockQuantity || rawStockQuantity;

      return {
        code,
        supplierCode: parts[13]?.trim() || code,
        supplierSource: "alloys",
        manufacturer: parts[3]?.trim() || "",
        name: parts[1]?.trim() || "",
        longDescription: cleanSupplierDescription(getCsvField(headers, parts, SUPPLIER_DESCRIPTION_FIELDS)) || undefined,
        price,
        priceText: formatCustomerAud(price),
        resellerPrice,
        resellerPriceText: formatResellerAud(resellerPrice),
        rrp,
        rrpText: formatAud(rrp),
        rrpExGst: removeTax(rrp, taxRate),
        taxRate,
        availabilityText: normalizeAvailabilityStatus(etaStatus, stockQuantity),
        etaDate: formatEtaDateDmy(etaDate),
        etaStatus: normalizeEtaStatus(etaStatus),
        stockQuantity,
        stockByWarehouse,
        stockRecordUpdated: formatDateDmy(stockRecordUpdated),
        weightKg: parsePositiveNumber(parts[17]),
        heightCm: metresToCentimetres(parsePositiveNumber(parts[18])),
        widthCm: metresToCentimetres(parsePositiveNumber(parts[19])),
        depthCm: metresToCentimetres(parsePositiveNumber(parts[20])),
        gtin: normalizeGtin(
          getCsvField(headers, parts, [
            "GTIN",
            "EAN",
            "EAN13",
            "UPC",
            "Barcode",
            "BarCode",
            "APN",
            "ProductBarcode",
          ]),
        ),
      };
    })
    .filter((item): item is LiveCatalogItem => Boolean(item));
};

const decodeXmlText = (value: string) =>
  value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");

const getXmlTag = (row: string, tag: string) => {
  const match = row.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? decodeXmlText(match[1].trim()) : "";
};

const getFirstXmlTag = (row: string, tags: string[]) => {
  for (const tag of tags) {
    const value = getXmlTag(row, tag);
    if (value.trim()) {
      return value;
    }
  }

  return "";
};

const parseLiveCatalogXml = (xml: string) => {
  const rows = Array.from(xml.matchAll(/<row>([\s\S]*?)<\/row>/gi), (match) => match[1]);

  return rows
    .map((row): LiveCatalogItem | null => {
      const code = getXmlTag(row, "PartNumber");

      if (!code) {
        return null;
      }

      const costExGst = parseNumber(getXmlTag(row, "PriceCostEx"));
      const price = applyCustomerPrice(costExGst);
      const resellerPrice = applyResellerPrice(costExGst);
      const rrpExGst = parseNumber(getXmlTag(row, "PriceRetailEx"));
      const taxRate = parseNumber(getXmlTag(row, "TaxRate")) ?? 0;
      const rrp = ensureMinimumRrp(applyTax(rrpExGst, taxRate), price);
      const rawStockQuantity = parseNumber(getXmlTag(row, "Quantity")) ?? 0;
      const stockByWarehouse = {
        adl: parseNumber(getXmlTag(row, "Qty_ADL")) ?? 0,
        bne: parseNumber(getXmlTag(row, "Qty_BNE")) ?? 0,
        mel: parseNumber(getXmlTag(row, "Qty_MEL")) ?? 0,
        syd: parseNumber(getXmlTag(row, "Qty_SYD")) ?? 0,
        wa:
          parseNumber(getFirstXmlTag(row, ["Qty_WA", "Qty_WAUS", "Qty_PER", "Qty_PERTH", "Qty_WesternAustralia"])) ??
          0,
      };
      const warehouseStockQuantity = sumWarehouseStock(stockByWarehouse);
      const stockQuantity = warehouseStockQuantity || rawStockQuantity;

      return {
        code,
        supplierCode: getXmlTag(row, "SupplierPartNumber") || code,
        supplierSource: "alloys",
        manufacturer: getXmlTag(row, "Manufacturer"),
        name: getXmlTag(row, "Name"),
        longDescription: cleanSupplierDescription(getFirstXmlTag(row, SUPPLIER_DESCRIPTION_FIELDS)) || undefined,
        price,
        priceText: formatCustomerAud(price),
        resellerPrice,
        resellerPriceText: formatResellerAud(resellerPrice),
        rrp,
        rrpText: formatAud(rrp),
        rrpExGst: removeTax(rrp, taxRate),
        taxRate,
        availabilityText: normalizeAvailabilityStatus(getXmlTag(row, "ETAStatus"), stockQuantity),
        etaDate: formatEtaDateDmy(getXmlTag(row, "ETADate")),
        etaStatus: normalizeEtaStatus(getXmlTag(row, "ETAStatus")),
        stockQuantity,
        stockByWarehouse,
        stockRecordUpdated: formatDateDmy(getXmlTag(row, "StockRecordUpdated")),
        weightKg: parsePositiveNumber(getXmlTag(row, "Weight")),
        heightCm: metresToCentimetres(parsePositiveNumber(getXmlTag(row, "Height"))),
        widthCm: metresToCentimetres(parsePositiveNumber(getXmlTag(row, "Width"))),
        depthCm: metresToCentimetres(parsePositiveNumber(getXmlTag(row, "Depth"))),
        gtin:
          normalizeGtin(getXmlTag(row, "GTIN")) ||
          normalizeGtin(getXmlTag(row, "EAN")) ||
          normalizeGtin(getXmlTag(row, "EAN13")) ||
          normalizeGtin(getXmlTag(row, "UPC")) ||
          normalizeGtin(getXmlTag(row, "Barcode")) ||
          normalizeGtin(getXmlTag(row, "BarCode")) ||
          normalizeGtin(getXmlTag(row, "APN")) ||
          normalizeGtin(getXmlTag(row, "ProductBarcode")),
      };
    })
    .filter((item): item is LiveCatalogItem => Boolean(item));
};

const globalCatalogCache = globalThis as typeof globalThis & {
  __internextLiveCatalogCache?: LiveCatalogCache;
  __internextLiveCatalogPromise?: Promise<LiveCatalogResult>;
  __internextMergedCatalogCache?: MergedCatalogCache;
  __internextMergedCatalogPromise?: Promise<MergedCatalogResult>;
  __internextBrowseCatalogCache?: MergedCatalogCache;
  __internextBrowseCatalogPromise?: Promise<MergedCatalogResult>;
  __internextLeaderCatalogProductsCache?: {
    expiresAt: number;
    staleUntil: number;
    products: LeaderCatalogProduct[];
  };
  __internextLeaderCatalogProductsPromise?: Promise<LeaderCatalogProduct[]>;
  __internextFourCCatalogProductsCache?: FourCCatalogProduct[];
  __internextFourCCatalogProductsPromise?: Promise<FourCCatalogProduct[]>;
};

const getProductKeys = (product: Pick<StaticCatalogProduct, "code" | "supplierCode" | "catalogAliases">) =>
  Array.from(new Set(
    [product.code, product.supplierCode, ...(product.catalogAliases || [])]
      .map((value) => value?.trim().toLowerCase())
      .filter((value): value is string => Boolean(value)),
  ));

const getSupplierMeasurementSource = (product: StaticCatalogProduct) => {
  const supplierSource = String(product.supplierSource || "").trim().toLowerCase();
  if (supplierSource === "4cabling") return "4Cabling supplier catalogue";
  if (supplierSource === "leader" || "leaderStatus" in product || "leaderDealerBuyEx" in product) {
    return "Leader supplier feed";
  }
  return "Alloys supplier feed";
};

const hasAnyMeasurements = (product: Pick<LiveCatalogItem, "weightKg" | "heightCm" | "widthCm" | "depthCm">) =>
  [product.weightKg, product.heightCm, product.widthCm, product.depthCm].some(
    (value) => typeof value === "number" && value > 0,
  );

const loadSourcedShippingMeasurements = async (): Promise<SourcedShippingMeasurement[]> => {
  try {
    const measurementPath = join(
      process.cwd(),
      "public",
      "data",
      "catalog-sourced-measurements.json",
    );
    const raw = await readFile(measurementPath, "utf8");
    const parsed = JSON.parse(raw) as { items?: SourcedShippingMeasurement[] };
    return Array.isArray(parsed.items) ? parsed.items : [];
  } catch {
    return [];
  }
};

const buildSourcedShippingMeasurementMap = (measurements: SourcedShippingMeasurement[]) => {
  const map = new Map<string, SourcedShippingMeasurement>();
  for (const measurement of measurements) {
    for (const key of [measurement.code, measurement.supplierCode]) {
      const normalized = key?.trim().toLowerCase();
      if (normalized) map.set(normalized, measurement);
    }
  }
  return map;
};

const applySourcedShippingMeasurement = <T extends MergedCatalogItem>(
  product: T,
  measurementsByKey: Map<string, SourcedShippingMeasurement>,
) => {
  const measurementKeys = product.supplierSource === "4cabling" ? [product.code.trim().toLowerCase()] : getProductKeys(product);
  const measurement = measurementKeys
    .map((key) => measurementsByKey.get(key))
    .find(Boolean);
  if (!measurement) return product;

  const currentValues = [product.weightKg, product.heightCm, product.widthCm, product.depthCm];
  const currentIsComplete = currentValues.every(
    (value) => typeof value === "number" && Number.isFinite(value) && value > 0,
  );
  const sourcedValues = [
    measurement.weightKg,
    measurement.heightCm,
    measurement.widthCm,
    measurement.depthCm,
  ];
  const sourcedIsComplete = sourcedValues.every(
    (value) => typeof value === "number" && Number.isFinite(value) && value > 0,
  );
  const usedSourcedMeasurement = !currentIsComplete && sourcedIsComplete;
  if (!usedSourcedMeasurement) return product;

  return {
    ...product,
    weightKg: measurement.weightKg,
    heightCm: measurement.heightCm,
    widthCm: measurement.widthCm,
    depthCm: measurement.depthCm,
    measurementSource: measurement.source,
    measurementSourceReference: measurement.sourceReference,
    measurementConfidence: measurement.confidence || "verified",
    measurementUpdatedAt: measurement.updatedAt,
    measurementOverride: false,
  };
};

const clearCatalogCaches = () => {
  delete globalCatalogCache.__internextLiveCatalogCache;
  delete globalCatalogCache.__internextLiveCatalogPromise;
  delete globalCatalogCache.__internextMergedCatalogCache;
  delete globalCatalogCache.__internextMergedCatalogPromise;
  delete globalCatalogCache.__internextBrowseCatalogCache;
  delete globalCatalogCache.__internextBrowseCatalogPromise;
};

let leaderPdfExclusionCodes: Set<string> | null = null;

const loadLeaderPdfExclusionCodes = async () => {
  if (leaderPdfExclusionCodes) {
    return leaderPdfExclusionCodes;
  }

  try {
    const exclusionPath = join(process.cwd(), "public", "data", "leader-pdf-exclusions.json");
    const raw = await readFile(exclusionPath, "utf8");
    leaderPdfExclusionCodes = new Set(
      (JSON.parse(raw) as string[]).map((code) => code.trim().toLowerCase()).filter(Boolean),
    );
  } catch {
    leaderPdfExclusionCodes = new Set();
  }

  return leaderPdfExclusionCodes;
};

const isLeaderPdfExcluded = (product: Pick<LeaderCatalogProduct, "code" | "supplierCode">) =>
  getProductKeys(product).some((key) => leaderPdfExclusionCodes?.has(key));

const loadFourCCatalogProducts = async (): Promise<FourCCatalogProduct[]> => {
  if (globalCatalogCache.__internextFourCCatalogProductsCache) {
    return globalCatalogCache.__internextFourCCatalogProductsCache.filter((product) => isCurrentFourCProduct(product));
  }
  if (globalCatalogCache.__internextFourCCatalogProductsPromise) {
    return globalCatalogCache.__internextFourCCatalogProductsPromise;
  }

  const loadPromise = (async () => {
    try {
      const catalogPath = join(process.cwd(), "public", "data", "4c-products.json");
      const raw = await readFile(catalogPath, "utf8");
      const parsed = JSON.parse(raw) as FourCCatalogProduct[];
      const products = (Array.isArray(parsed) ? parsed : []).filter((product) =>
        product?.supplierSource === "4cabling" &&
        isCurrentFourCProduct(product) &&
        Boolean(product.code?.trim()) &&
        Boolean(product.supplierCode?.trim()) &&
        typeof product.price === "number" &&
        product.price > 0 &&
        isTangibleCatalogProduct(product as Record<string, unknown>),
      );
      globalCatalogCache.__internextFourCCatalogProductsCache = products;
      return products;
    } catch {
      return [] as FourCCatalogProduct[];
    }
  })();
  globalCatalogCache.__internextFourCCatalogProductsPromise = loadPromise;

  try {
    return await loadPromise;
  } finally {
    delete globalCatalogCache.__internextFourCCatalogProductsPromise;
  }
};

const requireCurrentQuoteProduct = (product: StaticCatalogProduct): StaticCatalogProduct => ({
  ...product,
  price: null,
  priceText: "Contact for pricing",
  resellerPrice: null,
  resellerPriceText: "Contact for pricing",
  availabilityText: "Contact us for current pricing and availability",
  etaDate: "",
  etaStatus: "",
  stockQuantity: 0,
  stockByWarehouse: {
    adl: 0,
    bne: 0,
    mel: 0,
    syd: 0,
    wa: 0,
  },
  stockRecordUpdated: "",
  quoteRequired: true,
});

const loadSupplierQuoteCatalogProducts = async (): Promise<StaticCatalogProduct[]> => {
  try {
    const quotePath = join(process.cwd(), "public", "data", "supplier-quote-products.json");
    const fourCPath = join(process.cwd(), "public", "data", "4c-products.json");
    const [quoteRaw, fourCRaw] = await Promise.all([
      readFile(quotePath, "utf8"),
      readFile(fourCPath, "utf8"),
    ]);
    const data = JSON.parse(quoteRaw) as { products?: StaticCatalogProduct[] };
    const fourCProducts = JSON.parse(fourCRaw) as StaticCatalogProduct[];
    const approvedQuoteProducts = (Array.isArray(data.products) ? data.products : [])
      .filter((product) =>
        Boolean(product?.code && product?.manufacturer && (product?.description || product?.name)) &&
        isTangibleCatalogProduct(product as Record<string, unknown>),
      );
    const expiredFourCProducts = (Array.isArray(fourCProducts) ? fourCProducts : [])
      .filter((product) =>
        product?.supplierSource === "4cabling" &&
        !isCurrentFourCProduct(product) &&
        isTangibleCatalogProduct(product as Record<string, unknown>),
      );
    const productsByCode = new Map<string, StaticCatalogProduct>();
    for (const product of [...approvedQuoteProducts, ...expiredFourCProducts]) {
      const code = String(product.code || "").trim().toLowerCase();
      if (code && !productsByCode.has(code)) {
        productsByCode.set(code, requireCurrentQuoteProduct(product));
      }
    }
    return Array.from(productsByCode.values());
  } catch {
    return [];
  }
};

const STOCK_OVERRIDES_TABLE = "catalog_stock_overrides";
type StockOverrideLocation = "internext" | "adl" | "bne" | "mel" | "syd" | "wa";
const STOCK_OVERRIDE_LOCATIONS = new Set<StockOverrideLocation>(["internext", "adl", "bne", "mel", "syd", "wa"]);

const normalizeStockOverrideLocation = (value: unknown): StockOverrideLocation => {
  const location = String(value || "").trim().toLowerCase();
  return STOCK_OVERRIDE_LOCATIONS.has(location as StockOverrideLocation) ? location as StockOverrideLocation : "internext";
};

const getSupabaseRestConfig = () => {
  const supabaseUrl = readEnv("SUPABASE_URL") || readEnv("VITE_SUPABASE_URL");
  const serviceRoleKey = readEnv("SUPABASE_SERVICE_ROLE_KEY") || readEnv("SERVICE_ROLE_SECRET_KEY");

  if (!supabaseUrl || !serviceRoleKey) {
    return null;
  }

  return {
    supabaseUrl: supabaseUrl.replace(/\/$/, ""),
    serviceRoleKey,
  };
};

const normalizeOverrideRow = (row: Record<string, unknown>): StockOverride | null => {
  const code = String(row.code || "").trim();
  if (!code) {
    return null;
  }

  const stockQuantity = Math.floor(parseNumber(row.stock_quantity) ?? 0);
  return {
    code,
    supplierCode: String(row.supplier_code || "").trim() || undefined,
    stockQuantity,
    stockLocation: normalizeStockOverrideLocation(row.stock_location),
    note: String(row.note || "").trim() || undefined,
    updatedAt: String(row.updated_at || "").trim() || undefined,
  };
};

const fetchStockOverrides = async (options?: { strict?: boolean }): Promise<StockOverride[]> => {
  const config = getSupabaseRestConfig();
  if (!config) {
    if (options?.strict) {
      throw new Error("Supabase stock override storage is not configured.");
    }
    return [];
  }

  try {
    const response = await fetch(
      `${config.supabaseUrl}/rest/v1/${STOCK_OVERRIDES_TABLE}?select=code,supplier_code,stock_quantity,stock_location,note,updated_at`,
      {
        signal: AbortSignal.timeout(3000),
        headers: {
          apikey: config.serviceRoleKey,
          Authorization: `Bearer ${config.serviceRoleKey}`,
          Accept: "application/json",
        },
      },
    );

    if (!response.ok) {
      if (options?.strict) {
        throw new Error(`Stock override lookup failed with status ${response.status}.`);
      }
      return [];
    }

    const rows = (await response.json()) as Record<string, unknown>[];
    return rows.map(normalizeOverrideRow).filter((row): row is StockOverride => Boolean(row));
  } catch (error) {
    if (options?.strict) {
      throw error;
    }
    return [];
  }
};

const buildStockOverrideMap = (overrides: StockOverride[]) => {
  const overridesByKey = new Map<string, StockOverride[]>();
  for (const override of overrides) {
    for (const key of getProductKeys({ code: override.code, supplierCode: override.supplierCode })) {
      const existing = overridesByKey.get(key) || [];
      existing.push(override);
      overridesByKey.set(key, existing);
    }
  }
  return overridesByKey;
};

const getStockOverrideForProduct = (
  product: Pick<StaticCatalogProduct, "code" | "supplierCode">,
  overridesByKey: Map<string, StockOverride[]>,
) =>
  Array.from(new Set(
    getProductKeys(product).flatMap((key) => overridesByKey.get(key) || []),
  ));

const applyStockOverrideToProduct = <
  T extends {
    stockQuantity?: number;
    stockByWarehouse?: LiveCatalogItem["stockByWarehouse"];
    availabilityText?: string;
    stockRecordUpdated?: string;
  },
>(
  product: T,
  overrides: StockOverride[] = [],
) => {
  const activeOverrides = overrides.filter((override) => override.stockQuantity !== 0);
  if (activeOverrides.length === 0) {
    return product;
  }

  const stockByWarehouse = {
    adl: product.stockByWarehouse?.adl ?? 0,
    bne: product.stockByWarehouse?.bne ?? 0,
    mel: product.stockByWarehouse?.mel ?? 0,
    syd: product.stockByWarehouse?.syd ?? 0,
    wa: product.stockByWarehouse?.wa ?? 0,
    internext: product.stockByWarehouse?.internext ?? 0,
    adminAdjustment: 0,
    adminLocation: normalizeStockOverrideLocation(activeOverrides[activeOverrides.length - 1]?.stockLocation),
    adminAdjustments: {} as Record<string, number>,
  };
  let latestUpdatedAt = product.stockRecordUpdated;

  for (const override of activeOverrides) {
    const stockLocation = normalizeStockOverrideLocation(override.stockLocation);
    const adjustment = override.stockQuantity;
    stockByWarehouse[stockLocation] = Math.max(0, (stockByWarehouse[stockLocation] ?? 0) + adjustment);
    stockByWarehouse.adminAdjustment += adjustment;
    stockByWarehouse.adminAdjustments[stockLocation] =
      (stockByWarehouse.adminAdjustments[stockLocation] ?? 0) + adjustment;
    latestUpdatedAt = override.updatedAt || latestUpdatedAt;
  }

  const totalStock = sumWarehouseStock(stockByWarehouse);

  return {
    ...product,
    availabilityText: totalStock > 0 ? "In Stock" : product.availabilityText,
    stockQuantity: totalStock,
    stockByWarehouse,
    stockRecordUpdated: latestUpdatedAt,
  };
};

const removeAppliedStockOverrides = <T extends MergedCatalogItem>(product: T): T => {
  const currentStock: Partial<LiveCatalogItem["stockByWarehouse"]> = product.stockByWarehouse || {};
  const recordedAdjustments = currentStock.adminAdjustments || {};
  const adjustments: Record<string, number> = Object.keys(recordedAdjustments).length > 0
    ? { ...recordedAdjustments }
    : currentStock.adminLocation && typeof currentStock.adminAdjustment === "number"
      ? { [currentStock.adminLocation]: currentStock.adminAdjustment }
      : {};
  const recordedTotal = Object.values(adjustments).reduce((total, value) => {
    const adjustment = Number(value);
    return Number.isFinite(adjustment) ? total + adjustment : total;
  }, 0);
  const appliedTotal = Number(currentStock.adminAdjustment);
  if (
    currentStock.adminLocation &&
    Number.isFinite(appliedTotal) &&
    appliedTotal !== recordedTotal
  ) {
    const location = normalizeStockOverrideLocation(currentStock.adminLocation);
    adjustments[location] = (Number(adjustments[location]) || 0) + appliedTotal - recordedTotal;
  }
  const supplierStock = {
    adl: currentStock.adl ?? 0,
    bne: currentStock.bne ?? 0,
    mel: currentStock.mel ?? 0,
    syd: currentStock.syd ?? 0,
    wa: currentStock.wa ?? 0,
    internext: currentStock.internext ?? 0,
  };

  for (const [rawLocation, rawAdjustment] of Object.entries(adjustments)) {
    const location = normalizeStockOverrideLocation(rawLocation) as keyof typeof supplierStock;
    const adjustment = Number(rawAdjustment);
    if (!Number.isFinite(adjustment)) continue;
    supplierStock[location] = Math.max(0, (supplierStock[location] ?? 0) - adjustment);
  }

  const totalStock = sumWarehouseStock(supplierStock);
  return {
    ...product,
    availabilityText: normalizeAvailabilityStatus(product.etaStatus, totalStock),
    stockQuantity: totalStock,
    stockByWarehouse: supplierStock,
  };
};

const refreshStockOverridesOnMergedCatalog = async (items: MergedCatalogItem[]) => {
  const overridesByKey = buildStockOverrideMap(await fetchStockOverrides({ strict: true }));
  return items.map((product) => {
    const supplierProduct = removeAppliedStockOverrides(product);
    return applyStockOverrideToProduct(
      supplierProduct,
      getStockOverrideForProduct(supplierProduct, overridesByKey),
    );
  });
};

export const catalogStockOverrideTestUtils = {
  buildStockOverrideMap,
  getStockOverrideForProduct,
  applyStockOverrideToProduct,
  removeAppliedStockOverrides,
};

const upsertStockOverride = async (input: {
  code?: unknown;
  supplierCode?: unknown;
  stockQuantity?: unknown;
  supplierLocationStockQuantity?: unknown;
  stockLocation?: unknown;
  note?: unknown;
  adminEmail?: string;
}) => {
  const config = getSupabaseRestConfig();
  if (!config) {
    return { ok: false, status: 500, message: "Supabase service role is not configured." };
  }

  const code = String(input.code || "").trim();
  if (!code) {
    return { ok: false, status: 400, message: "Product code is required." };
  }

  const desiredLocationStockQuantity = Math.max(0, Math.floor(parseNumber(input.stockQuantity) ?? 0));
  const supplierLocationStockQuantity = Math.max(0, Math.floor(parseNumber(input.supplierLocationStockQuantity) ?? 0));
  const stockQuantity = desiredLocationStockQuantity - supplierLocationStockQuantity;
  const stockLocation = normalizeStockOverrideLocation(input.stockLocation);
  const row = {
    code,
    supplier_code: String(input.supplierCode || "").trim() || null,
    stock_quantity: stockQuantity,
    stock_location: stockLocation,
    note: String(input.note || "").trim() || null,
    updated_by: input.adminEmail || null,
    updated_at: new Date().toISOString(),
  };

  const response = await fetch(
    `${config.supabaseUrl}/rest/v1/${STOCK_OVERRIDES_TABLE}?on_conflict=code,stock_location`,
    {
      method: "POST",
      headers: {
        apikey: config.serviceRoleKey,
        Authorization: `Bearer ${config.serviceRoleKey}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=representation",
      },
      body: JSON.stringify(row),
    },
  );

  if (!response.ok) {
    const message = await response.text().catch(() => "");
    if (/catalog_stock_overrides|schema cache|PGRST205/i.test(message)) {
      return {
        ok: false,
        status: response.status,
        message: "Stock override storage is not installed in Supabase. Run supabase/catalog-stock-overrides.sql in the Supabase SQL editor, then try again.",
      };
    }

    return {
      ok: false,
      status: response.status,
      message: message || `Stock override save failed with status ${response.status}.`,
    };
  }

  clearCatalogCaches();

  const [saved] = (await response.json().catch(() => [])) as Record<string, unknown>[];
  return {
    ok: true,
    status: 200,
    override: normalizeOverrideRow(saved || row),
    desiredLocationStockQuantity,
    supplierLocationStockQuantity,
    stockLocation,
  };
};

const deleteStockOverride = async (input: {
  code?: unknown;
  supplierCode?: unknown;
  stockLocation?: unknown;
}) => {
  const config = getSupabaseRestConfig();
  if (!config) {
    return { ok: false, status: 500, message: "Supabase service role is not configured." };
  }

  const code = String(input.code || "").trim();
  const supplierCode = String(input.supplierCode || "").trim();
  const stockLocation = normalizeStockOverrideLocation(input.stockLocation);
  const keys = Array.from(new Set([code, supplierCode].filter(Boolean)));

  if (keys.length === 0) {
    return { ok: false, status: 400, message: "Product code is required." };
  }

  for (const key of keys) {
    const response = await fetch(
      `${config.supabaseUrl}/rest/v1/${STOCK_OVERRIDES_TABLE}?code=eq.${encodeURIComponent(key)}&stock_location=eq.${encodeURIComponent(stockLocation)}`,
      {
        method: "DELETE",
        headers: {
          apikey: config.serviceRoleKey,
          Authorization: `Bearer ${config.serviceRoleKey}`,
          Prefer: "return=minimal",
        },
      },
    );

    if (!response.ok) {
      const message = await response.text().catch(() => "");
      if (/catalog_stock_overrides|schema cache|PGRST205/i.test(message)) {
        return {
          ok: false,
          status: response.status,
          message: "Stock override storage is not installed in Supabase. Run supabase/catalog-stock-overrides.sql in the Supabase SQL editor, then try again.",
        };
      }

      return {
        ok: false,
        status: response.status,
        message: message || `Stock override reset failed with status ${response.status}.`,
      };
    }
  }

  clearCatalogCaches();

  return {
    ok: true,
    status: 200,
    message: "Stock override reset to supplier feed.",
    stockLocation,
  };
};

const readLeaderFeed = async (feedUrl: string) => {
  const urls = [...new Set([feedUrl, readEnv("LEADER_BACKUP_FEED_URL")].filter(Boolean))];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(urls[attempt] || feedUrl, {
        signal: AbortSignal.timeout(25_000),
        headers: {
          Accept: "application/zip,text/csv,text/plain,*/*",
        },
      });

      if (!response.ok) {
        throw new Error(`Leader feed returned ${response.status}.`);
      }

      const bytes = Buffer.from(await response.arrayBuffer());

      const csv = (bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50)
        ? extractFirstCsvFromZip(bytes)
        : bytes.toString("utf8").replace(/^\uFEFF/, "");

      if (!csv) {
        throw new Error("Leader feed did not contain a CSV file.");
      }

      const feedProducts = parseLeaderFeedCsv(csv).filter((product) => !isLeaderPdfExcluded(product));
      if (feedProducts.length < parseCacheMs("LEADER_MIN_PRODUCTS", 1000)) {
        throw new Error("Leader feed coverage below minimum.");
      }
      return feedProducts;
    } catch (error) {
      const reason = error instanceof Error && error.message.startsWith("Leader feed")
        ? error.message : error instanceof Error ? error.name : "unknown error";
      console.warn("Leader feed attempt", attempt + 1, reason);
    }
  }
  throw new Error("Leader feed unavailable.");
};

const loadLeaderCatalogProducts = async (refresh = false) => {
  const cached = globalCatalogCache.__internextLeaderCatalogProductsCache;
  const now = Date.now();
  if (!refresh && cached && cached.expiresAt > now) {
    return cached.products;
  }

  if (globalCatalogCache.__internextLeaderCatalogProductsPromise) {
    return globalCatalogCache.__internextLeaderCatalogProductsPromise;
  }

  const loadPromise = loadLeaderCatalogProductsUncached(cached, now);
  globalCatalogCache.__internextLeaderCatalogProductsPromise = loadPromise;

  try {
    return await loadPromise;
  } finally {
    if (globalCatalogCache.__internextLeaderCatalogProductsPromise === loadPromise) {
      delete globalCatalogCache.__internextLeaderCatalogProductsPromise;
    }
  }
};

const loadLeaderCatalogProductsUncached = async (
  cached: typeof globalCatalogCache.__internextLeaderCatalogProductsCache,
  now: number,
) => {
  const cacheMs = getServerCatalogCacheMs();
  const staleMs = getServerCatalogStaleMs();
  const feedUrl = readEnv("LEADER_DATA_FEED_URL");
  let feedProducts: LeaderCatalogProduct[] = [];

  try {
    await loadLeaderPdfExclusionCodes();

    if (feedUrl) {
      feedProducts = await readLeaderFeed(feedUrl);
    }

    const leaderPath = join(process.cwd(), "public", "data", "leader-products.json");
    const localStockPath = join(process.cwd(), "public", "data", "local-stock-products.json");
    const [raw, localStockRaw] = await Promise.all([
      feedProducts.length ? Promise.resolve("[]") : readFile(leaderPath, "utf8"),
      readFile(localStockPath, "utf8"),
    ]);
    const staticProducts = (JSON.parse(raw) as LeaderCatalogProduct[]).filter(
      (product) => !isLeaderPdfExcluded(product),
    );
    const localStockProducts = (JSON.parse(localStockRaw) as LeaderCatalogProduct[]).filter(
      (product) => !isLeaderPdfExcluded(product),
    );
    const productsByKey = new Map<string, LeaderCatalogProduct>();
    const localStockKeys = new Set(localStockProducts.flatMap(getProductKeys));
    const supplierProducts = feedUrl && feedProducts.length > 0 ? feedProducts : staticProducts;
    const sourceProducts = [
      ...supplierProducts.filter((product) =>
        getProductKeys(product).every((key) => !localStockKeys.has(key))),
      ...localStockProducts,
    ];

    for (const product of sourceProducts) {
      const keys = getProductKeys(product);
      const key = keys[0] || product.code;
      const existing = productsByKey.get(key);
      const existingPrice = existing?.leaderDealerBuyEx ?? existing?.leaderRrpEx ?? existing?.leaderRrpInc ?? 0;
      const nextPrice = product.leaderDealerBuyEx ?? product.leaderRrpEx ?? product.leaderRrpInc ?? 0;

      if (!existing || nextPrice >= existingPrice) {
        productsByKey.set(key, product);
      }
    }

    const products = Array.from(productsByKey.values()).filter((product) =>
      isTangibleCatalogProduct(product as Record<string, unknown>),
    );
    globalCatalogCache.__internextLeaderCatalogProductsCache = {
      expiresAt: Date.now() + cacheMs,
      staleUntil: Date.now() + cacheMs + staleMs,
      products,
    };

    return products;
  } catch (error) {
    if (feedUrl) {
      // A failed supplier download is not a removal of all Leader products.
      const [snapshot, local] = await Promise.all([
        readFile(join(process.cwd(), "public", "data", "catalog-live-overrides.json"), "utf8"),
        readFile(join(process.cwd(), "public", "data", "local-stock-products.json"), "utf8"),
      ]);
      const localProducts = JSON.parse(local) as LeaderCatalogProduct[];
      const localKeys = new Set(localProducts.flatMap(getProductKeys));
      const previous = (JSON.parse(snapshot).items as (LiveCatalogItem & { description?: string })[])
        .filter(item => item.supplierSource === "leader" && !isLeaderPdfExcluded(item) &&
          !getProductKeys(item).some(key => localKeys.has(key)))
        .map(item => ({
          ...item, description: item.name || item.description, pendingSupplierCheck: true, stockQuantity: 0,
          stockByWarehouse: { mel: 0, syd: 0, bne: 0, adl: 0, wa: 0 },
        }));
      if (!previous.length) throw new Error("No verified Leader catalogue available.");
      return [...localProducts, ...previous] as LeaderCatalogProduct[];
    }
    if (cached && cached.staleUntil > now) {
      return cached.products;
    }

    try {
      await loadLeaderPdfExclusionCodes();
      const leaderPath = join(process.cwd(), "public", "data", "leader-products.json");
      const localStockPath = join(process.cwd(), "public", "data", "local-stock-products.json");
      const [raw, localStockRaw] = await Promise.all([
        readFile(leaderPath, "utf8"),
        readFile(localStockPath, "utf8"),
      ]);
      const staticProducts = JSON.parse(raw) as LeaderCatalogProduct[];
      const localStockProducts = JSON.parse(localStockRaw) as LeaderCatalogProduct[];
      const localStockKeys = new Set(localStockProducts.flatMap(getProductKeys));
      return [
        ...staticProducts.filter((product) =>
          getProductKeys(product).every((key) => !localStockKeys.has(key))),
        ...localStockProducts,
      ].filter(
        (product) => !isLeaderPdfExcluded(product) && isTangibleCatalogProduct(product as Record<string, unknown>),
      );
    } catch {
      return [] as LeaderCatalogProduct[];
    }
  }
};

const createLeaderLiveCatalogItem = (product: LeaderCatalogProduct): LiveCatalogItem => {
  if (product.pendingSupplierCheck) {
    return { ...product, availabilityText: "Checking supplier stock" } as unknown as LiveCatalogItem;
  }
  const costExGst = typeof product.leaderDealerBuyEx === "number" ? product.leaderDealerBuyEx : null;
  const price = applyCustomerPrice(costExGst);
  const resellerPrice = applyResellerPrice(costExGst);
  const rawRrp = typeof product.leaderRrpInc === "number" ? product.leaderRrpInc : null;
  const rrp = ensureMinimumRrp(rawRrp, price);
  const taxRate = 10;

  return {
    code: product.code,
    supplierCode: product.supplierCode || product.code,
    supplierSource: "leader",
    manufacturer: product.manufacturer || "Leader",
    name: product.description || product.code,
    longDescription: product.longDescription,
    price,
    priceText: formatCustomerAud(price),
    resellerPrice,
    resellerPriceText: formatResellerAud(resellerPrice),
    rrp,
    rrpText: formatAud(rrp),
    rrpExGst: removeTax(rrp, taxRate),
    taxRate,
    availabilityText: product.leaderStatus || LEADER_AVAILABILITY_TEXT,
    stockQuantity: product.stockQuantity,
    stockByWarehouse: {
      adl: product.stockByWarehouse?.adl ?? 0,
      bne: product.stockByWarehouse?.bne ?? 0,
      mel: product.stockByWarehouse?.mel ?? 0,
      syd: product.stockByWarehouse?.syd ?? 0,
      wa: product.stockByWarehouse?.wa ?? 0,
      internext: product.stockByWarehouse?.internext ?? 0,
    },
    stockRecordUpdated: "",
    etaDate: product.etaDate || "",
    etaStatus: product.etaStatus || "",
    weightKg: product.weightKg ?? null,
    heightCm: product.heightCm ?? null,
    widthCm: product.widthCm ?? null,
    depthCm: product.depthCm ?? null,
    gtin: getProductGtin(product),
  };
};

const createFourCLiveCatalogItem = (product: FourCCatalogProduct): LiveCatalogItem => ({
  code: product.code,
  supplierCode: product.supplierCode || product.code,
  supplierSource: "4cabling",
  manufacturer: product.manufacturer || "4Cabling",
  name: product.description || product.name || product.code,
  longDescription: product.longDescription,
  price: product.price,
  priceText: product.priceText || formatCustomerAud(product.price),
  resellerPrice: product.resellerPrice,
  resellerPriceText: product.resellerPriceText || formatResellerAud(product.resellerPrice),
  rrp: product.rrp,
  rrpText: product.rrp === null ? "" : product.rrpText || formatAud(product.rrp),
  rrpExGst: product.rrpExGst,
  taxRate: product.taxRate || 10,
  availabilityText: product.availabilityText || (product.stockQuantity > 0 ? "In Stock" : "Check availability"),
  etaDate: product.etaDate || "",
  etaStatus: product.etaStatus || "",
  stockQuantity: Math.max(0, Math.floor(product.stockQuantity || 0)),
  stockByWarehouse: {
    adl: product.stockByWarehouse?.adl ?? 0,
    bne: product.stockByWarehouse?.bne ?? 0,
    mel: product.stockByWarehouse?.mel ?? 0,
    syd: product.stockByWarehouse?.syd ?? 0,
    wa: product.stockByWarehouse?.wa ?? 0,
  },
  stockRecordUpdated: product.stockRecordUpdated || "",
  supplierCatalogUpdatedAt: product.supplierCatalogUpdatedAt,
  weightKg: product.weightKg ?? null,
  heightCm: product.heightCm ?? null,
  widthCm: product.widthCm ?? null,
  depthCm: product.depthCm ?? null,
  gtin: getProductGtin(product),
});

const getComparablePrice = (item: LiveCatalogItem | MergedCatalogItem) =>
  item.resellerPrice ?? item.price ?? 0;

const chooseHigherPricedCatalogItem = <T extends LiveCatalogItem | MergedCatalogItem>(current: T | undefined, next: T) => {
  if (!current) {
    return next;
  }

  const currentHasPrice = current.quoteRequired !== true && Number(current.price) > 0;
  const nextHasPrice = next.quoteRequired !== true && Number(next.price) > 0;
  if (currentHasPrice !== nextHasPrice) {
    return nextHasPrice ? next : current;
  }

  if (Boolean(current.pendingSupplierCheck) !== Boolean(next.pendingSupplierCheck)) {
    return current.pendingSupplierCheck ? next : current;
  }
  return getComparablePrice(next) > getComparablePrice(current) ? next : current;
};

const mergeLiveCatalogItemsByKeys = (items: LiveCatalogItem[]) => {
  const merged: LiveCatalogItem[] = [];
  const indexByKey = new Map<string, number>();

  for (const item of items) {
    const itemKeys = getProductKeys(item);
    if (itemKeys.length === 0) {
      continue;
    }

    const existingIndex = itemKeys
      .map((key) => indexByKey.get(key))
      .find((index): index is number => typeof index === "number");

    if (typeof existingIndex !== "number") {
      const nextIndex = merged.length;
      merged.push(item);
      for (const key of itemKeys) {
        indexByKey.set(key, nextIndex);
      }
      continue;
    }

    const current = merged[existingIndex];
    const selected = chooseHigherPricedCatalogItem(current, item);
    merged[existingIndex] = selected;

    for (const key of [...getProductKeys(current), ...itemKeys, ...getProductKeys(selected)]) {
      indexByKey.set(key, existingIndex);
    }
  }

  return merged;
};

const mergeLiveCatalogItems = (items: LiveCatalogItem[]) =>
  dedupeCatalogProductsByIdentity(mergeLiveCatalogItemsByKeys(items), {
    selectPreferred: chooseHigherPricedCatalogItem,
  });

const loadPersistedVerifiedCatalog = async (): Promise<LiveCatalogResult> => {
  const snapshotPath = join(process.cwd(), "public", "data", "catalog-live-overrides.json");
  const raw = await readFile(snapshotPath, "utf8");
  const snapshot = JSON.parse(raw) as { updatedAt?: string; items?: LiveCatalogItem[] };
  if (!Array.isArray(snapshot.items) || snapshot.items.length === 0) {
    throw new Error("The persisted supplier catalogue snapshot is unavailable.");
  }

  const [stockOverrides, publicPriceFloors] = await Promise.all([
    fetchStockOverrides(),
    loadPublicPriceFloorMap(),
  ]);
  const overridesByKey = buildStockOverrideMap(stockOverrides);
  const items = mergeLiveCatalogItems(snapshot.items)
    .map((item) => applyStockOverrideToProduct(item, getStockOverrideForProduct(item, overridesByKey)))
    .map((item) => applyPublicPriceFloor(item, publicPriceFloors))
    .filter((item) => isCurrentFourCProduct(item) && isTangibleCatalogProduct(item as unknown as Record<string, unknown>));

  return {
    updatedAt: snapshot.updatedAt || new Date(0).toISOString(),
    count: items.length,
    source: "combined",
    cached: true,
    stale: true,
    items,
  };
};

export const loadLiveCatalogItems = async (options?: { forceRefresh?: boolean }) => {
  const cached = globalCatalogCache.__internextLiveCatalogCache;
  const now = Date.now();
  if (!options?.forceRefresh && cached && cached.expiresAt > Date.now()) {
    const items = cached.items.filter((item) => isCurrentFourCProduct(item));
    return {
      updatedAt: cached.updatedAt,
      count: items.length,
      source: cached.source,
      cached: true,
      items,
    };
  }

  if (!options?.forceRefresh && globalCatalogCache.__internextLiveCatalogPromise) {
    return globalCatalogCache.__internextLiveCatalogPromise;
  }

  const loadPromise = loadLiveCatalogItemsUncached(cached, now, options?.forceRefresh);
  if (!options?.forceRefresh) {
    globalCatalogCache.__internextLiveCatalogPromise = loadPromise;
  }

  try {
    return await loadPromise;
  } finally {
    if (globalCatalogCache.__internextLiveCatalogPromise === loadPromise) {
      delete globalCatalogCache.__internextLiveCatalogPromise;
    }
  }
};

const loadLiveCatalogItemsUncached = async (
  cached: typeof globalCatalogCache.__internextLiveCatalogCache,
  now: number,
  refresh = false,
): Promise<LiveCatalogResult> => {
  const feedUrl = readEnv("ALLOYS_CATALOG_XML_FEED_URL") || readEnv("ALLOYS_CATALOG_FEED_URL");
  // Overlap the two supplier downloads on a cold start.
  const alloys = feedUrl ? fetch(feedUrl, {
    signal: AbortSignal.timeout(45_000),
    headers: { Accept: "application/xml,text/xml,text/csv,text/plain,*/*" },
  }).then(response => response.ok ? response.text() : null).catch(() => null) : null;
  const [leaderProducts, fourCProducts] = await Promise.all([
    loadLeaderCatalogProducts(refresh),
    loadFourCCatalogProducts(),
  ]);
  const leaderItems = leaderProducts.map(createLeaderLiveCatalogItem);
  const fourCItems = fourCProducts.map(createFourCLiveCatalogItem);
  if (!feedUrl) {
    if (cached && cached.staleUntil > now) {
      const items = cached.items.filter((item) => isCurrentFourCProduct(item));
      return {
        updatedAt: cached.updatedAt,
        count: items.length,
        source: cached.source,
        cached: true,
        stale: true,
        items,
      };
    }
    return loadPersistedVerifiedCatalog();
  }

  try {
    const feedText = await alloys;
    if (!feedText) throw new Error("Alloys feed unavailable.");
    const alloysItems = feedText.trim().startsWith("<")
      ? parseLiveCatalogXml(feedText)
      : parseLiveCatalog(feedText);
    if (alloysItems.length === 0) {
      throw new Error("Alloys feed returned no products.");
    }
    const [stockOverrides, publicPriceFloors] = await Promise.all([
      fetchStockOverrides(),
      loadPublicPriceFloorMap(),
    ]);
    const overridesByKey = buildStockOverrideMap(stockOverrides);
    const items = mergeLiveCatalogItems([...alloysItems, ...leaderItems, ...fourCItems])
      .map((item) => applyStockOverrideToProduct(item, getStockOverrideForProduct(item, overridesByKey)))
      .map((item) => applyPublicPriceFloor(item, publicPriceFloors))
      .filter((item) =>
        isTangibleCatalogProduct(item as unknown as Record<string, unknown>),
      );
    const updatedAt = new Date(now).toISOString();
    const source = leaderItems.length > 0 || fourCItems.length > 0
      ? "combined"
      : feedText.trim().startsWith("<") ? "xml" : "csv";
    const cacheMs = getServerCatalogCacheMs();
    const staleMs = getServerCatalogStaleMs();

    const degraded = leaderItems.some(item => item.pendingSupplierCheck);
    if (!degraded) globalCatalogCache.__internextLiveCatalogCache = {
      expiresAt: Date.now() + cacheMs,
      staleUntil: Date.now() + cacheMs + staleMs,
      updatedAt,
      source,
      items,
    };

    return {
      updatedAt,
      count: items.length,
      source,
      cached: false,
      items,
    };
  } catch (error) {
    if (cached && cached.staleUntil > now) {
      const items = cached.items.filter((item) => isCurrentFourCProduct(item));
      return {
        updatedAt: cached.updatedAt,
        count: items.length,
        source: cached.source,
        cached: true,
        stale: true,
        items,
      };
    }

    return loadPersistedVerifiedCatalog();
  }
};

const loadStaticCatalogProducts = async (snapshotItems?: LiveCatalogItem[]) => {
  const catalogPath = join(process.cwd(), "public", "data", "catalog-products.json");
  const raw = await readFile(catalogPath, "utf8");
  const staticProducts = JSON.parse(raw) as StaticCatalogProduct[];
  const [leaderProducts, fourCProducts, quoteProducts] = await Promise.all([
    snapshotItems
      ? snapshotItems.filter((item) => item.supplierSource === "leader")
      : loadLeaderCatalogProducts(),
    snapshotItems
      ? snapshotItems.filter((item) => item.supplierSource === "4cabling")
      : loadFourCCatalogProducts(),
    loadSupplierQuoteCatalogProducts(),
  ]);
  const existingKeys = new Set(staticProducts.flatMap(getProductKeys));
  const leaderOnlyProducts = leaderProducts.filter((product) =>
    getProductKeys(product).every((key) => !existingKeys.has(key)),
  );
  const currentKeys = new Set([...staticProducts, ...leaderOnlyProducts].flatMap(getProductKeys));
  const fourCOnlyProducts = fourCProducts.filter((product) =>
    getProductKeys(product).every((key) => !currentKeys.has(key)),
  );
  const currentProducts: StaticCatalogProduct[] = [
    ...staticProducts,
    ...leaderOnlyProducts,
    ...fourCOnlyProducts,
  ];
  const quoteProductKeys = new Set(quoteProducts.flatMap(getProductKeys));
  const productsWithoutQuoteCollisions = currentProducts.filter((product) =>
    getProductKeys(product).every((key) => !quoteProductKeys.has(key)),
  );
  return [...quoteProducts, ...productsWithoutQuoteCollisions].filter((product) =>
    isTangibleCatalogProduct(product as Record<string, unknown>),
  ) as StaticCatalogProduct[];
};

const loadSupplierMergedCatalogProducts = async (options?: {
  forceRefresh?: boolean;
  refreshStockOverrides?: boolean;
}) => {
  const cached = globalCatalogCache.__internextMergedCatalogCache;
  const now = Date.now();
  if (!options?.forceRefresh && cached && cached.expiresAt > Date.now()) {
    const items = (options?.refreshStockOverrides
      ? await refreshStockOverridesOnMergedCatalog(cached.items)
      : cached.items).filter((item) => isVisibleCatalogProduct(item));
    if (options?.refreshStockOverrides) {
      cached.items = items;
    }
    return {
      updatedAt: cached.updatedAt,
      count: items.length,
      source: cached.source,
      cached: true,
      items,
    };
  }

  if (!options?.forceRefresh && globalCatalogCache.__internextMergedCatalogPromise) {
    const catalog = await globalCatalogCache.__internextMergedCatalogPromise;
    if (!options?.refreshStockOverrides) {
      const items = catalog.items.filter((item) => isVisibleCatalogProduct(item));
      return { ...catalog, count: items.length, items };
    }

    const items = (await refreshStockOverridesOnMergedCatalog(catalog.items)).filter((item) => isVisibleCatalogProduct(item));
    if (globalCatalogCache.__internextMergedCatalogCache) {
      globalCatalogCache.__internextMergedCatalogCache.items = items;
    }
    return { ...catalog, count: items.length, items };
  }

  const loadPromise = loadMergedCatalogProductsUncached(cached, now, options);
  if (!options?.forceRefresh) {
    globalCatalogCache.__internextMergedCatalogPromise = loadPromise;
  }

  try {
    return await loadPromise;
  } finally {
    if (globalCatalogCache.__internextMergedCatalogPromise === loadPromise) {
      delete globalCatalogCache.__internextMergedCatalogPromise;
    }
  }
};

const loadMergedCatalogProductsUncached = async (
  cached: typeof globalCatalogCache.__internextMergedCatalogCache,
  now: number,
  options?: MergedCatalogLoadOptions,
): Promise<MergedCatalogResult> => {
  let staticProducts: StaticCatalogProduct[];
  let liveCatalog: Awaited<ReturnType<typeof loadLiveCatalogItems>>;
  let stockOverrides: StockOverride[];
  let shippingMeasurementOverrides: Awaited<ReturnType<typeof fetchShippingMeasurementOverrides>>;
  let sourcedShippingMeasurements: SourcedShippingMeasurement[];
  let publicPriceFloors: Map<string, number>;

  try {
    // Browse against one verified snapshot; don't wait for a supplier feed just
    // to find descriptions which will be joined back to the same snapshot.
    const liveCatalogPromise = options?.persistedSnapshot
      ? loadPersistedVerifiedCatalog()
      : loadLiveCatalogItems(options);
    [staticProducts, liveCatalog, stockOverrides, shippingMeasurementOverrides, sourcedShippingMeasurements, publicPriceFloors] = await Promise.all([
      options?.persistedSnapshot
        ? liveCatalogPromise.then(({ items }) => loadStaticCatalogProducts(items))
        : loadStaticCatalogProducts(),
      liveCatalogPromise,
      fetchStockOverrides({ strict: options?.refreshStockOverrides }),
      fetchShippingMeasurementOverrides(),
      loadSourcedShippingMeasurements(),
      loadPublicPriceFloorMap(),
    ]);
  } catch (error) {
    if (!options?.refreshStockOverrides && cached && cached.staleUntil > now) {
      const items = cached.items.filter((item) => isVisibleCatalogProduct(item));
      return {
        updatedAt: cached.updatedAt,
        count: items.length,
        source: cached.source,
        cached: true,
        stale: true,
        items,
      };
    }

    throw error;
  }
  const liveByKey = new Map<string, LiveCatalogItem>();
  const liveByCode = new Map<string, LiveCatalogItem>();
  const overridesByKey = buildStockOverrideMap(stockOverrides);
  const shippingMeasurementsByKey = buildShippingMeasurementOverrideMap(shippingMeasurementOverrides);
  const sourcedShippingMeasurementsByKey = buildSourcedShippingMeasurementMap(
    sourcedShippingMeasurements,
  );

  for (const item of liveCatalog.items) {
    const normalizedCode = item.code?.trim().toLowerCase();
    if (normalizedCode) {
      liveByCode.set(normalizedCode, item);
    }
    for (const key of [item.code, item.supplierCode]) {
      const normalizedKey = key?.trim().toLowerCase();
      if (normalizedKey) {
        liveByKey.set(normalizedKey, item);
      }
    }
  }

  const mergedItems = staticProducts
    .map((product) => {
      const live = liveByCode.get(product.code.trim().toLowerCase()) || getProductKeys(product)
        .map((key) => liveByKey.get(key))
        .find(Boolean);

      const stockOverride = getStockOverrideForProduct(product, overridesByKey);
      const shippingMeasurementOverride = getShippingMeasurementOverride(product, shippingMeasurementsByKey);

      if (!live && !product.quoteRequired) {
        return null;
      }

      const staticPrice = parseNumber(product.price);
      const staticResellerPrice = parseNumber(product.resellerPrice) ?? staticPrice;
      const staticRrp = parseNumber(product.rrp);
      const staticWeightKg = parseNumber(product.weightKg);
      const staticHeightCm = parseNumber(product.heightCm);
      const staticWidthCm = parseNumber(product.widthCm);
      const staticDepthCm = parseNumber(product.depthCm);

      const mergedProduct: MergedCatalogItem = live
        ? {
            ...product,
            code: live.code,
            description: String(product.description || live.name),
            price: live.price,
            priceText: live.priceText,
            resellerPrice: live.resellerPrice,
            resellerPriceText: live.resellerPriceText,
            rrp: live.rrp,
            rrpText: live.rrpText,
            rrpExGst: live.rrpExGst,
            taxRate: live.taxRate,
            supplierSource: live.supplierSource || product.supplierSource,
            pendingSupplierCheck: live.pendingSupplierCheck,
            supplierCode: live.supplierCode || live.code,
            catalogAliases: Array.from(new Set([
              ...(product.catalogAliases || []),
              ...(live.catalogAliases || []),
            ])),
            longDescription: chooseLongDescription(live.longDescription, product.longDescription),
            availabilityText: live.availabilityText,
            etaDate: live.etaDate,
            etaStatus: live.etaStatus,
            stockQuantity: live.stockQuantity,
            stockByWarehouse: live.stockByWarehouse,
            stockRecordUpdated: live.stockRecordUpdated,
            supplierCatalogUpdatedAt: live.supplierCatalogUpdatedAt,
            weightKg: live.weightKg ?? staticWeightKg,
            heightCm: live.heightCm ?? staticHeightCm,
            widthCm: live.widthCm ?? staticWidthCm,
            depthCm: live.depthCm ?? staticDepthCm,
            measurementSource: hasAnyMeasurements(live)
              ? getSupplierMeasurementSource(product)
              : undefined,
            measurementConfidence: hasAnyMeasurements(live) ? "high" : undefined,
            measurementUpdatedAt: hasAnyMeasurements(live) ? liveCatalog.updatedAt : undefined,
            measurementOverride: false,
            gtin: getProductGtin(product) || live.gtin,
            liveUpdatedAt: liveCatalog.updatedAt,
            quoteRequired: false,
          }
        : {
            ...product,
            code: product.code,
            price: staticPrice,
            priceText: String(product.priceText || formatCustomerAud(staticPrice)),
            resellerPrice: staticResellerPrice,
            resellerPriceText:
              String(product.resellerPriceText || formatResellerAud(staticResellerPrice)),
            rrp: staticRrp,
            rrpText: String(product.rrpText || formatAud(staticRrp)),
            rrpExGst: null,
            taxRate: 10,
            availabilityText: "Check availability",
            etaDate: "",
            etaStatus: "",
            stockQuantity: 0,
            stockByWarehouse: {
              adl: 0,
              bne: 0,
              mel: 0,
              syd: 0,
              wa: 0,
            },
            stockRecordUpdated: "",
            weightKg: staticWeightKg,
            heightCm: staticHeightCm,
            widthCm: staticWidthCm,
            depthCm: staticDepthCm,
            gtin: getProductGtin(product),
            liveUpdatedAt: liveCatalog.updatedAt,
          };

      const sourcedProduct = applySourcedShippingMeasurement(
        mergedProduct,
        sourcedShippingMeasurementsByKey,
      );
      const contentProduct = applyCatalogContentOverride(sourcedProduct);
      if (mergedProduct.quoteRequired) {
        return contentProduct;
      }
      const supplierContentProduct = removeAppliedStockOverrides(contentProduct);
      return applyShippingMeasurementOverride(
        applyStockOverrideToProduct(supplierContentProduct, stockOverride),
        shippingMeasurementOverride,
      );
    })
    .filter((item): item is MergedCatalogItem =>
      Boolean(item) && isTangibleCatalogProduct(item as Record<string, unknown>),
    );
  const itemsByCode = new Map<string, MergedCatalogItem>();
  for (const item of mergedItems) {
    const code = item.code.trim().toLowerCase();
    if (!itemsByCode.has(code)) {
      itemsByCode.set(code, applyPublicPriceFloor(item, publicPriceFloors));
    }
  }
  const items = dedupeCatalogProductsByIdentity(Array.from(itemsByCode.values()), {
    selectPreferred: chooseHigherPricedCatalogItem,
  }).filter((item) => isVisibleCatalogProduct(item));

  const cacheEntry: MergedCatalogCache = {
    expiresAt: Date.now() + getServerCatalogCacheMs(),
    staleUntil: Date.now() + getServerCatalogCacheMs() + getServerCatalogStaleMs(),
    updatedAt: liveCatalog.updatedAt,
    source: liveCatalog.source,
    items,
  };
  if (options?.persistedSnapshot) {
    globalCatalogCache.__internextBrowseCatalogCache = cacheEntry;
  } else if (!liveCatalog.stale && !items.some(item => item.pendingSupplierCheck)) {
    globalCatalogCache.__internextMergedCatalogCache = cacheEntry;
  }

  return {
    updatedAt: liveCatalog.updatedAt,
    count: items.length,
    source: liveCatalog.source,
    cached: false,
    stale: liveCatalog.stale,
    items,
  };
};

export const loadMergedCatalogProducts = async (options?: {
  forceRefresh?: boolean;
  refreshStockOverrides?: boolean;
}) => {
  const catalog = await loadSupplierMergedCatalogProducts(options);
  const items = await applyCompetitorPriceAdjustments(catalog.items);
  return {
    ...catalog,
    count: items.length,
    items,
  };
};

const purchaseCache = getCache({ namespace: "internext-purchase-" + (process.env.VERCEL_DEPLOYMENT_ID || "local") });
let purchaseRefresh: Promise<MergedCatalogResult> | undefined;

export const refreshPurchaseCatalog = () => {
  if (!purchaseRefresh) {
    purchaseRefresh = loadSupplierMergedCatalogProducts({ forceRefresh: true, refreshStockOverrides: true })
      .then(async catalog => {
        if (catalog.stale || !isRecent(catalog.updatedAt)) {
          throw new Error("Live stock could not be confirmed.");
        }
        // Keep the pending flag in the cache so other suppliers can still be bought.
        await publishSnapshot(purchaseCache, catalog);
        return catalog;
      })
      .finally(() => { purchaseRefresh = undefined; });
  }
  return purchaseRefresh;
};

// Refresh during browsing, before the five-minute purchase window expires.
const warmPurchaseCatalog = async () => {
  const current = await readSnapshot(purchaseCache, []);
  if (!current) await refreshPurchaseCatalog();
};

export const loadPurchaseProducts = async (codes: string[], { background = false } = {}) => {
  const current = await readSnapshot<MergedCatalogItem>(purchaseCache, codes).catch(() => null);
  let catalog = current;
  if (!catalog) {
    const refresh = refreshPurchaseCatalog();
    waitUntil(refresh.catch(() => console.warn("Stock refresh failed.")));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      catalog = await Promise.race([refresh, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Stock refresh is running. Please retry shortly.")), background ? 90000 : 4500);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }
  if (current && !process.env.VERCEL && !isRecent(current.updatedAt, Date.now(), 150_000)) {
    waitUntil(refreshPurchaseCatalog().catch(() => console.warn("Stock prefetch failed.")));
  }
  const keys = new Set(codes.map(code => code.trim().toLowerCase()));
  const selected = catalog.items.filter(item =>
    getProductKeys(item).some(key => keys.has(key)) && isVisibleCatalogProduct(item),
  );
  // Never reuse a previous customer's price adjustment or a cached admin adjustment.
  if (selected.some(item => item.pendingSupplierCheck)) throw new Error("Supplier confirmation pending. Please retry shortly.");
  const items = await applyCompetitorPriceAdjustments(await refreshStockOverridesOnMergedCatalog(selected));
  if (!isRecent(catalog.updatedAt)) throw new Error("Stock check expired. Please retry.");
  return { updatedAt: catalog.updatedAt, count: items.length, items };
};

const loadBrowseCatalogProducts = async () => {
  const cached = globalCatalogCache.__internextBrowseCatalogCache;
  if (cached && cached.expiresAt > Date.now()) {
    const items = await applyCompetitorPriceAdjustments(cached.items.filter((item) => isVisibleCatalogProduct(item)));
    return {
      updatedAt: cached.updatedAt,
      count: items.length,
      source: cached.source,
      cached: true,
      items,
    } satisfies MergedCatalogResult;
  }

  if (!globalCatalogCache.__internextBrowseCatalogPromise) {
    const now = Date.now();
    globalCatalogCache.__internextBrowseCatalogPromise = loadMergedCatalogProductsUncached(
      cached,
      now,
      { persistedSnapshot: true },
    ).finally(() => {
      delete globalCatalogCache.__internextBrowseCatalogPromise;
    });
  }

  const catalog = await globalCatalogCache.__internextBrowseCatalogPromise;
  const items = await applyCompetitorPriceAdjustments(catalog.items);
  return { ...catalog, count: items.length, items };
};

export default async function handler(
  req: {
    method?: string;
    url?: string;
    body?: string | Record<string, unknown>;
    headers?: { cookie?: string };
  },
  res: {
    statusCode?: number;
    setHeader: (name: string, value: string) => void;
    end: (chunk?: string) => void;
  },
) {
  if (req.method === "POST") {
    const session = getSessionFromRequest(req);
    if (session?.role !== "admin") {
      return sendJson(res, 403, { message: "Admin access is required to update catalogue data." });
    }

    let body: Record<string, unknown>;
    try {
      body =
        typeof req.body === "string"
          ? JSON.parse(req.body || "{}") as Record<string, unknown>
          : req.body || {};
    } catch {
      return sendJson(res, 400, { message: "Invalid JSON body." });
    }

    const action = String(body.action || "").trim().toLowerCase();
    const result = action === "reset-stock-override"
      ? await deleteStockOverride({
          code: body.code,
          supplierCode: body.supplierCode,
          stockLocation: body.stockLocation,
        })
      : action === "save-shipping-measurements"
        ? await upsertShippingMeasurementOverride({
            ...body,
            adminEmail: session.email,
          })
        : action === "reset-shipping-measurements"
          ? await deleteShippingMeasurementOverride(body)
          : await upsertStockOverride({
              code: body.code,
              supplierCode: body.supplierCode,
              stockQuantity: body.stockQuantity,
              supplierLocationStockQuantity: body.supplierLocationStockQuantity,
              stockLocation: body.stockLocation,
              note: body.note,
              adminEmail: session.email,
            });

    if (result.ok && (action === "save-shipping-measurements" || action === "reset-shipping-measurements")) {
      clearCatalogCaches();
    }

    return sendJson(res, result.status, result);
  }

  if (req.method !== "GET") {
    return sendJson(res, 405, { message: "Method not allowed." });
  }

  try {
    const requestUrl = new URL(req.url || "/api/catalog/live", "https://internext.local");
    const view = requestUrl.searchParams.get("view");
    const page = Number(requestUrl.searchParams.get("page") || "1");
    const pageSize = Number(requestUrl.searchParams.get("pageSize") || (view === "search" ? "16" : "500"));
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) {
      return sendJson(res, 400, { message: "A valid page and pageSize (1-500) are required." });
    }
    const query = String(requestUrl.searchParams.get("q") || "").trim();
    const code = String(requestUrl.searchParams.get("code") || "").trim();
    const requestedCodes = String(requestUrl.searchParams.get("codes") || "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean);
    if (view === "search" && (query.length < 2 || query.length > 160 || pageSize > 50)) {
      return sendJson(res, 400, { message: "Search requires 2-160 characters and a pageSize of 1-50." });
    }
    if (view === "product" && (!code || code.length > 200)) {
      return sendJson(res, 400, { message: "A valid product code is required." });
    }
    if (view === "cart" && (requestedCodes.length < 1 || requestedCodes.length > 100)) {
      return sendJson(res, 400, { message: "Cart lookup requires between 1 and 100 product codes." });
    }
    const forceRefresh = requestUrl.searchParams.has("refresh");
    const refreshStockOverrides = requestUrl.searchParams.has("stockRefresh");
    const wantsMergedProducts = view === "products" || view === "product" || view === "search" || view === "cart";
    const usesBrowseSnapshot =
      view === "product" ||
      view === "search" ||
      (view === "products" && !forceRefresh && !refreshStockOverrides);
    if (usesBrowseSnapshot && page === 1 && (readEnv("ALLOYS_CATALOG_XML_FEED_URL") || readEnv("ALLOYS_CATALOG_FEED_URL"))) {
      waitUntil(warmPurchaseCatalog().catch(() => console.warn("Stock prefetch failed.")));
    }
    const catalog = view === "cart" && refreshStockOverrides && !forceRefresh
      ? await loadPurchaseProducts(requestedCodes)
      : wantsMergedProducts
      ? usesBrowseSnapshot
        ? await loadBrowseCatalogProducts()
        : await loadMergedCatalogProducts({ forceRefresh, refreshStockOverrides })
      : await loadLiveCatalogItems({ forceRefresh }).then(async (supplierCatalog) => ({
          ...supplierCatalog,
          items: await applyCompetitorPriceAdjustments(supplierCatalog.items),
        }));
    const competitorPricingActive = getCompetitorPricingMode() === "active";
    res.setHeader(
      "Cache-Control",
      forceRefresh || refreshStockOverrides || view === "cart"
        ? "no-store, no-cache, must-revalidate"
        : view === "search" || view === "product"
          ? "s-maxage=120, stale-while-revalidate=60"
        : competitorPricingActive
          ? "s-maxage=60, stale-while-revalidate=60"
          : "s-maxage=1800, stale-while-revalidate=21600",
    );
    if (view === "product") {
      const lookup = code.toLowerCase();
      const exact = catalog.items.find((item) =>
        getProductKeys(item).some((key) => key === lookup),
      );
      const aliases = exact ? [] : catalog.items.filter((item) => item.supplierCode?.trim().toLowerCase() === lookup);
      const requestedItem = exact || (aliases.length === 1 ? aliases[0] : null);
      const item = requestedItem
        ? resolvePricedCatalogEquivalent(requestedItem, catalog.items) || requestedItem
        : null;
      return sendJson(res, item ? 200 : 404, { item, updatedAt: catalog.updatedAt });
    }
    if (view === "cart") {
      const productsByKey = new Map<string, MergedCatalogItem>();
      for (const item of catalog.items as MergedCatalogItem[]) {
        for (const key of getProductKeys(item)) {
          const normalized = String(key || "").trim().toLowerCase();
          if (normalized) productsByKey.set(normalized, item);
        }
      }
      const seen = new Set<string>();
      const items = requestedCodes
        .map((requestedCode) => productsByKey.get(requestedCode))
        .filter((item): item is MergedCatalogItem => Boolean(item))
        .filter((item) => {
          const key = item.code.trim().toLowerCase();
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      return sendJson(res, 200, {
        updatedAt: catalog.updatedAt,
        count: items.length,
        requestedCount: requestedCodes.length,
        items,
      });
    }
    if (view === "search") {
      const matches = searchCatalogProducts(catalog.items as MergedCatalogItem[], query);
      const start = (page - 1) * pageSize;
      return sendJson(res, 200, {
        updatedAt: catalog.updatedAt,
        count: matches.length,
        page,
        pageSize,
        pageCount: Math.ceil(matches.length / pageSize),
        items: matches.slice(start, start + pageSize).map(({ product }) => product),
      });
    }
    const start = (page - 1) * pageSize;
    return sendJson(res, 200, {
      ...catalog,
      page,
      pageSize,
      pageCount: Math.ceil(catalog.items.length / pageSize),
      items: wantsMergedProducts
        ? catalog.items.slice(start, start + pageSize)
        : catalog.items.slice(start, start + pageSize).map(applyCatalogContentOverride),
    });
  } catch (error) {
    if (error instanceof Error && /Stock refresh is running|Supplier confirmation pending/.test(error.message)) {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Retry-After", "5");
      return sendJson(res, 503, { message: error.message });
    }
    const message = error instanceof Error ? error.message : "Unable to load Alloys catalog feed.";
    return sendJson(res, message.includes("not configured") ? 500 : 502, {
      message:
        error instanceof Error
          ? `Unable to load Alloys catalog feed: ${error.message}`
          : "Unable to load Alloys catalog feed.",
    });
  }
}
