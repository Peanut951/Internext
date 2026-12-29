import fs from "node:fs";
import path from "node:path";
import { inflateRawSync } from "node:zlib";

const loadLeaderPdfExclusions = () => {
  try {
    const exclusionPath = path.resolve("public", "data", "leader-pdf-exclusions.json");
    return new Set(
      JSON.parse(fs.readFileSync(exclusionPath, "utf8"))
        .map((code) => String(code).trim().toLowerCase())
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
};

const leaderPdfExclusions = loadLeaderPdfExclusions();

const isLeaderPdfExcluded = (product) =>
  leaderPdfExclusions.has(String(product.code || "").trim().toLowerCase()) ||
  leaderPdfExclusions.has(String(product.supplierCode || "").trim().toLowerCase());

const normalizeHeaderName = (value) => String(value || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");

const parseNumber = (value) => {
  const cleaned = String(value ?? "").replace(/[^0-9.-]/g, "");
  if (!cleaned) return null;
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
};

const parsePositiveNumber = (value) => {
  const parsed = parseNumber(value);
  return parsed !== null && parsed > 0 ? parsed : null;
};

const normalizeGtin = (value) => {
  const digits = String(value || "").replace(/\D/g, "");
  return /^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(digits) ? digits : "";
};

const cleanText = (value) =>
  String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const parseCsvRecords = (text) => {
  const records = [];
  let field = "";
  let record = [];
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
      if (char === "\r" && next === "\n") index += 1;
      record.push(field);
      if (record.some((value) => value.trim())) records.push(record);
      field = "";
      record = [];
      continue;
    }

    field += char;
  }

  record.push(field);
  if (record.some((value) => value.trim())) records.push(record);

  return records;
};

const extractFirstCsvFromZip = (buffer) => {
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 66000); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }

  if (eocdOffset === -1) return null;

  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  let centralOffset = buffer.readUInt32LE(eocdOffset + 16);

  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(centralOffset) !== 0x02014b50) break;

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

const getCsvValue = (row, key) => row[normalizeHeaderName(key)] || "";

const parseQuantity = (value) => {
  const parsed = parseNumber(value);
  return parsed !== null && parsed > 0 ? parsed : 0;
};

const millimetresToCentimetres = (value) => (value === null ? null : Math.round((value / 10) * 10) / 10);

const applyMarkup = (value, percent) => (value === null ? null : Math.round(value * (1 + percent / 100) * 100) / 100);

const applyTax = (value, percent) => (value === null ? null : Math.round(value * (1 + percent / 100) * 100) / 100);

const CUSTOMER_MARGIN_PERCENT = 20;
const CUSTOMER_GST_PERCENT = 10;
const RESELLER_MARGIN_PERCENT = 20;

const formatAud = (value) =>
  value === null
    ? "P.O.A."
    : value.toLocaleString("en-AU", { style: "currency", currency: "AUD" });

const formatCustomerAud = (value) =>
  value === null ? "P.O.A." : `${formatAud(value)} Inc GST`;

const formatResellerAud = (value) =>
  value === null ? "P.O.A." : `${formatAud(value)} Ex GST`;

export const applyLeaderPricing = (product) => {
  const costExGst = parsePositiveNumber(product?.leaderDealerBuyEx);
  const resellerPrice = applyMarkup(costExGst, RESELLER_MARGIN_PERCENT);
  const price = applyTax(
    applyMarkup(costExGst, CUSTOMER_MARGIN_PERCENT),
    CUSTOMER_GST_PERCENT,
  );

  return {
    ...product,
    price,
    priceText: formatCustomerAud(price),
    resellerPrice,
    resellerPriceText: formatResellerAud(resellerPrice),
  };
};

export const parseLeaderFeedCsv = (csv) => {
  const [headers = [], ...records] = parseCsvRecords(csv);
  const normalizedHeaders = headers.map(normalizeHeaderName);

  return records
    .map((record) => {
      const row = Object.fromEntries(normalizedHeaders.map((header, index) => [header, record[index] || ""]));
      const code = getCsvValue(row, "STOCK CODE").trim();
      const description = cleanText(getCsvValue(row, "SHORT DESCRIPTION"));
      const dealerBuyEx = parsePositiveNumber(getCsvValue(row, "DBP"));

      if (!code || !description) return null;

      const stockByWarehouse = {
        adl: parseQuantity(getCsvValue(row, "AA")),
        bne: parseQuantity(getCsvValue(row, "AQ")),
        syd: parseQuantity(getCsvValue(row, "AN")),
        mel: parseQuantity(getCsvValue(row, "AV")),
        wa: parseQuantity(getCsvValue(row, "AW")),
      };
      const warehouseStockQuantity =
        stockByWarehouse.adl +
        stockByWarehouse.bne +
        stockByWarehouse.syd +
        stockByWarehouse.mel +
        stockByWarehouse.wa;
      const stockQuantity = warehouseStockQuantity || parseQuantity(getCsvValue(row, "AT"));
      const imageUrl = getCsvValue(row, "IMAGE").trim();
      const barcode = normalizeGtin(getCsvValue(row, "BAR CODE"));
      const category = cleanText(getCsvValue(row, "CATEGORY NAME"));
      const subcategory = cleanText(getCsvValue(row, "SUBCATEGORY NAME"));
      const longDescription = cleanText(getCsvValue(row, "LONG DESCRIPTION"));
      return applyLeaderPricing({
        code,
        supplierCode: getCsvValue(row, "MANUFACTURER SKU").trim() || code,
        manufacturer: cleanText(getCsvValue(row, "MANUFACTURER")) || "Leader",
        description,
        longDescription: [longDescription, category, subcategory].filter(Boolean).join(" "),
        imageUrl,
        imageUrls: imageUrl ? [imageUrl] : [],
        leaderDealerBuyEx: dealerBuyEx,
        stockQuantity,
        stockByWarehouse,
        category,
        subcategory,
        weightKg: parsePositiveNumber(getCsvValue(row, "WEIGHT")),
        heightCm: millimetresToCentimetres(parsePositiveNumber(getCsvValue(row, "HEIGHT"))),
        widthCm: millimetresToCentimetres(parsePositiveNumber(getCsvValue(row, "WIDTH"))),
        depthCm: millimetresToCentimetres(parsePositiveNumber(getCsvValue(row, "LENGTH"))),
        gtin: barcode,
        barcode,
      });
    })
    .filter(Boolean);
};

export const loadLeaderFeedProducts = async (feedUrl = process.env.LEADER_DATA_FEED_URL) => {
  if (!feedUrl) return [];

  const timeout = Number(process.env.LEADER_DATA_FEED_TIMEOUT_MS || 30000);
  const response = await fetch(feedUrl, {
    headers: { Accept: "application/zip,text/csv,text/plain,*/*" },
    signal: AbortSignal.timeout(Number.isSafeInteger(timeout) && timeout > 0 ? timeout : 30000),
  });
  if (!response.ok) throw new Error(`Leader feed returned ${response.status}.`);

  const bytes = Buffer.from(await response.arrayBuffer());
  const csv = bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50
    ? extractFirstCsvFromZip(bytes)
    : bytes.toString("utf8").replace(/^\uFEFF/, "");
  if (!csv) throw new Error("Leader feed did not contain a CSV file.");
  return parseLeaderFeedCsv(csv).filter(product => !isLeaderPdfExcluded(product));
};

const hasCoverage = (products, minimum) =>
  new Set(products.filter(p => p.price > 0 && p.resellerPrice > 0 && p.description?.trim())
    .map(p => p.code?.trim().toLowerCase()).filter(Boolean)).size >= minimum;

const recoverSnapshot = (snapshot, minimum) => {
  // Older builds recorded the source but no supplier-specific verification date.
  const verifiedAt = snapshot?.suppliers?.leader === "live"
    ? snapshot.updatedAt
    : snapshot?.suppliers?.leader === "last_verified" ? snapshot.leaderVerifiedAt : null;
  const age = Date.now() - Date.parse(verifiedAt);
  if (!Number.isFinite(age) || age < 0 || age > 14 * 86400000 || !Array.isArray(snapshot.items)) return null;
  const products = snapshot.items
    .filter(p => p?.supplierSource === "leader" && !isLeaderPdfExcluded(p))
    .map(p => ({
      ...p, pendingSupplierCheck: true, stockQuantity: 0,
      stockByWarehouse: { adl: 0, bne: 0, syd: 0, mel: 0, wa: 0 },
      availabilityText: "Checking supplier stock", etaDate: "", etaStatus: "", stockRecordUpdated: "",
    }));
  return hasCoverage(products, minimum) ? { products, verifiedAt, live: false } : null;
};

export async function loadLeaderBuildCatalog(previous, minimum) {
  const primary = process.env.LEADER_DATA_FEED_URL?.trim();
  if (!primary) return null;
  const backup = process.env.LEADER_BACKUP_FEED_URL?.trim();
  for (const url of [primary, backup || primary]) {
    try {
      const products = await loadLeaderFeedProducts(url);
      if (hasCoverage(products, minimum)) {
        return { products, verifiedAt: new Date().toISOString(), live: true };
      }
      console.warn(`Leader returned insufficient coverage (${products.length} rows).`);
    } catch (error) {
      // Feed URLs can include credentials. Never print request errors verbatim.
      console.warn(/^Leader feed returned \d{3}\.$/.test(error.message) ? error.message : "Leader download or parsing failed.");
    }
  }

  let recovered = recoverSnapshot(previous, minimum);
  if (!recovered) {
    try {
      const response = await fetch("https://www.internext.com.au/data/catalog-live-overrides.json", {
        redirect: "error", signal: AbortSignal.timeout(30000), cache: "no-store",
      });
      if (response.ok) recovered = recoverSnapshot(await response.json(), minimum);
    } catch {
      console.warn("Previous Internext production snapshot unavailable.");
    }
  }
  if (!recovered) {
    throw new Error(`Leader unavailable: no verified snapshot within 14 days with at least ${minimum} priced products. Deployment stopped.`);
  }
  console.warn(`Leader unavailable. Retaining ${recovered.products.length} listings from ${recovered.verifiedAt} without supplier stock.`);
  return recovered;
}
