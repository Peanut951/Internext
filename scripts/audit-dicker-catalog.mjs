import fs from "node:fs/promises";
import path from "node:path";
import { parseCsvRecords } from "./lib/csv-records.mjs";

const site = "https://www.internext.com.au";
const pageSize = 500;
const [feedFile, outputDir = "reports"] = process.argv.slice(2);
if (!feedFile) throw new Error("Usage: node scripts/audit-dicker-catalog.mjs <feed.csv> [output directory]");

const readPage = async (page) => {
  const url = `${site}/api/catalog/live?view=products&page=${page}&pageSize=${pageSize}`;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(25_000) });
      if (!response.ok) throw new Error(`Catalogue page ${page} returned ${response.status}.`);
      const data = await response.json();
      if (data.page !== page || !Array.isArray(data.items)) throw new Error(`Invalid catalogue page ${page}.`);
      return data;
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
};

const getProductionCatalogue = async () => {
  const first = await readPage(1);
  if (!Number.isInteger(first.count) || first.count < 1 ||
      first.pageCount !== Math.ceil(first.count / pageSize)) {
    throw new Error("The production catalogue returned an invalid count.");
  }
  const pages = [first.items];
  for (let page = 2; page <= first.pageCount; page += 3) {
    const results = await Promise.all(
      Array.from({ length: Math.min(3, first.pageCount - page + 1) }, (_, i) => readPage(page + i)),
    );
    for (const result of results) {
      if (result.count !== first.count || result.updatedAt !== first.updatedAt ||
          result.pageCount !== first.pageCount) {
        throw new Error("The production catalogue changed during pagination. Run the audit again.");
      }
      pages.push(result.items);
    }
    console.log(`Read catalogue pages ${pages.length}/${first.pageCount}`);
  }
  const items = pages.flat();
  if (items.length !== first.count ||
      new Set(items.map((item) => item.code?.trim().toLowerCase()).filter(Boolean)).size !== first.count) {
    throw new Error("The production catalogue scan returned missing or duplicate codes.");
  }
  return { items, updatedAt: first.updatedAt };
};

const exact = (value) => String(value ?? "").trim().toUpperCase();
const compact = (value) => exact(value).replace(/[^A-Z0-9]/g, "");
const brandAliases = new Map([
  ["APCBYSCHNEIDERELECTRIC", "APC"],
  ["DELLTECHNOLOGIES", "DELL"],
  ["HEWLETTPACKARDENTERPRISE", "HPE"],
  ["HPINC", "HP"],
  ["STARTECHCOM", "STARTECH"],
  ["TRENDMICR", "TRENDMICRO"],
]);
const brandKey = (value) => brandAliases.get(compact(value)) ?? compact(value);
const genericBrands = new Set(["", "4CABLING", "ALLOYS", "LEADER", "UNBRANDED"]);
const positivePrice = (value) => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
const stockCount = (value) => /^\d+$/.test(String(value ?? "").trim()) &&
  Number.isSafeInteger(Number(value)) && Number(value) < 999_999_999
  ? Number(value)
  : null;

const csvCell = (value) => {
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  const text = String(value ?? "");
  const safeText = /^[\s]*[=+\-@]|^[\t\r\n]/.test(text) ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
};
const csvLine = (values) => values.map(csvCell).join(",");
const tally = (totals, key) => { totals[key] = (totals[key] || 0) + 1; };
const collect = (index, key, value) => {
  const values = index.get(key) || [];
  values.push(value);
  index.set(key, values);
};

const [header, ...rows] = parseCsvRecords((await fs.readFile(feedFile, "utf8")).replace(/^\uFEFF/, ""));
const required = [
  "StockCode", "Vendor", "VendorStockCode", "StockDescription", "PrimaryCategory",
  "SecondaryCategory", "TertiaryCategory", "RRPEx", "DealerEx", "StockAvailable", "ETA", "Status", "Type",
];
if (!header || required.some((field) => !header.includes(field)) ||
    rows.length === 0 || rows.some((row) => row.length !== header.length)) {
  throw new Error("The Dicker CSV header or row shape is invalid.");
}
const feed = rows.map((row) => Object.fromEntries(header.map((field, i) => [field, row[i].trim()])));
const { items, updatedAt } = await getProductionCatalogue();

const byExactMpn = new Map();
const byCompactMpn = new Map();
const duplicateFeedKeys = new Map();
for (const row of feed) {
  if (row.Vendor && row.VendorStockCode) {
    const key = `${brandKey(row.Vendor)}|${exact(row.VendorStockCode)}`;
    duplicateFeedKeys.set(key, (duplicateFeedKeys.get(key) || 0) + 1);
  }
}

const websiteSources = {};
for (const item of items) {
  tally(websiteSources, item.supplierSource || "unspecified");
  const mpn = exact(item.supplierCode);
  if (mpn) collect(byExactMpn, mpn, item);
  const model = compact(mpn);
  if (model.length >= 5) collect(byCompactMpn, model, item);
}

const summary = {
  checkedAt: new Date().toISOString(),
  feedRows: feed.length,
  distinctStockCodes: new Set(feed.map((row) => row.StockCode).filter(Boolean)).size,
  vendors: new Set(feed.map((row) => row.Vendor).filter(Boolean)).size,
  websiteListings: items.length,
  websiteSnapshotUpdatedAt: updatedAt,
  websiteSources,
  feedTypes: {}, feedStatuses: {}, feedStock: {}, matchResults: {},
  duplicateBrandMpnRows: 0, missingIdentityRows: 0,
  missingOrNonPositiveDealerCost: 0, missingOrNonPositiveRrp: 0,
  shortlistWithNoExactOrCloseMpn: 0,
  exactRowsStockCompared: 0, exactRowsWithDifferentSupplierStock: 0,
  exactRowsDickerInStockWebsiteZero: 0,
  exactRowsWithPublicPriceBelowDickerCostBeforeOtherCosts: 0,
};
const exactSiteCodes = new Set();
const examples = [];
const report = [csvLine([
  "Dicker SKU", "Brand", "Manufacturer part number", "Dicker description", "Dicker category",
  "Dicker subcategory", "Dicker tertiary category", "Dicker type", "Dicker status",
  "Dicker stock classification", "Dicker stock (known only)", "Dicker ETA",
  "Dealer cost supplied", "RRP supplied", "Audit result", "Candidate for new listing review",
  "Duplicate Dicker brand and MPN", "Internext candidate SKUs", "Internext verified SKU",
  "Internext supplier", "Internext stock snapshot", "Internext stock record date",
  "Internext public price inc GST", "Public price below Dicker cost ex GST",
  "Internext image available", "Internext shipping dimensions populated",
])];

for (const row of feed) {
  tally(summary.feedTypes, row.Type || "blank");
  tally(summary.feedStatuses, row.Status || "blank");
  const dickerStock = stockCount(row.StockAvailable);
  const stock = row.StockAvailable === "999999999" ? "placeholder_999999999"
    : dickerStock === null ? "invalid_or_missing" : dickerStock === 0 ? "zero" : "positive";
  tally(summary.feedStock, stock);
  const costEx = positivePrice(row.DealerEx);
  const rrpEx = positivePrice(row.RRPEx);
  if (costEx === null) summary.missingOrNonPositiveDealerCost += 1;
  if (rrpEx === null) summary.missingOrNonPositiveRrp += 1;

  const mpn = exact(row.VendorStockCode);
  const brand = brandKey(row.Vendor);
  const duplicate = (duplicateFeedKeys.get(`${brand}|${mpn}`) || 0) > 1;
  const sameMpn = byExactMpn.get(mpn) || [];
  const exactMatches = sameMpn.filter((item) =>
    !genericBrands.has(brand) && brandKey(item.manufacturer) === brand);
  const close = byCompactMpn.get(compact(mpn)) || [];
  const possibilities = exactMatches.length ? exactMatches : sameMpn.length ? sameMpn : close;
  const outcome = !brand || !mpn ? "missing_dicker_identity"
    : exactMatches.length === 1 ? "exact_brand_and_mpn"
    : exactMatches.length > 1 ? "multiple_exact_listings_review"
    : sameMpn.length ? "mpn_only_brand_review"
    : close.length ? "mpn_format_review"
    : "no_mpn_match_found";
  tally(summary.matchResults, outcome);
  if (duplicate) summary.duplicateBrandMpnRows += 1;
  if (outcome === "missing_dicker_identity") summary.missingIdentityRows += 1;
  const item = outcome === "exact_brand_and_mpn" ? exactMatches[0] : null;
  const websiteStock = item ? stockCount(item.stockQuantity) : null;
  const websitePrice = item?.quoteRequired ? null : positivePrice(item?.price);
  const taxRate = Number(item?.taxRate ?? 10);
  const comparablePrice = websitePrice !== null && costEx !== null &&
    Number.isFinite(taxRate) && taxRate >= 0;
  const priceBelowCost = comparablePrice ? websitePrice < Math.round(costEx * (1 + taxRate / 100) * 100) / 100
    : null;
  if (item) {
    exactSiteCodes.add(item.code);
    if (websiteStock !== null && dickerStock !== null && !item.quoteRequired) {
      summary.exactRowsStockCompared += 1;
      if (websiteStock !== dickerStock) summary.exactRowsWithDifferentSupplierStock += 1;
      if (websiteStock === 0 && dickerStock > 0) {
        summary.exactRowsDickerInStockWebsiteZero += 1;
        if (examples.length < 5) examples.push({ brand: row.Vendor, mpn, websiteCode: item.code });
      }
    }
    if (priceBelowCost) summary.exactRowsWithPublicPriceBelowDickerCostBeforeOtherCosts += 1;
  }
  const shortlist = outcome === "no_mpn_match_found" && !duplicate && row.Status === "A" &&
    row.Type === "StockedItem" && dickerStock > 0 && costEx !== null &&
    !/software|licen[cs]e|subscription|training|service|warranty/i.test(
      [row.PrimaryCategory, row.SecondaryCategory, row.TertiaryCategory].join(" "),
    );
  if (shortlist) summary.shortlistWithNoExactOrCloseMpn += 1;
  report.push(csvLine([
    row.StockCode, row.Vendor, row.VendorStockCode, row.StockDescription, row.PrimaryCategory,
    row.SecondaryCategory, row.TertiaryCategory, row.Type, row.Status, stock, dickerStock, row.ETA,
    costEx !== null, rrpEx !== null, outcome, shortlist, duplicate,
    possibilities.map((candidate) => candidate.code).join(" | "), item?.code, item?.supplierSource,
    websiteStock, item?.stockRecordUpdated, websitePrice, priceBelowCost,
    item ? Boolean(item.imageUrl || item.imageUrls?.length) : null,
    item ? [item.weightKg, item.heightCm, item.widthCm, item.depthCm].every((value) => positivePrice(value) !== null) : null,
  ]));
}
summary.distinctWebsiteListingsExactMatched = exactSiteCodes.size;
summary.dickerInStockExamples = examples;

await fs.mkdir(outputDir, { recursive: true });
await fs.writeFile(path.join(outputDir, "dicker-catalog-audit.csv"), `\uFEFF${report.join("\r\n")}\r\n`);
await fs.writeFile(path.join(outputDir, "dicker-catalog-audit.json"), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
