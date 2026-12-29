import { extractProductSpecHighlights } from "@/lib/productSpecs";
import { applyCatalogContentOverride } from "../../shared/catalog-content-overrides.js";
import { isCatalogProductExcluded } from "../../shared/catalog-product-exclusions.js";

const ACRONYMS = new Set([
  "IP",
  "POE",
  "UPS",
  "VOIP",
  "CCTV",
  "A4",
  "A3",
  "3D",
  "USB",
  "WIFI",
  "WI-FI",
  "NVR",
  "DVR",
  "HD",
  "UHD",
  "LED",
  "LCD",
  "RGB",
  "OEM",
  "RFID",
  "HID",
  "LTE",
  "AI",
  "PTZ",
  "SIP",
  "NAS",
  "SSD",
  "HDD",
  "MFP",
  "NBD",
  "RTX",
  "VR",
]);

const SMALL_WORDS = new Set(["and", "or", "for", "with", "to", "of", "in", "on", "at", "by"]);

type CatalogQualityInput = {
  code?: string;
  manufacturer?: string;
  name?: string;
  description?: string;
  longDescription?: string;
  supplierCode?: string;
  leaderCategory?: string;
  category?: string;
  subcategory?: string;
};

const normalizeWhitespace = (value: string) =>
  String(value || "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const cleanMojibake = (value: string) =>
  String(value || "")
    .replace(/\u00c2\u00ae/g, "")
    .replace(/\u00c2\u2122/g, "")
    .replace(/\u00c2\u00b0/g, " degree")
    .replace(/\u00c2/g, "")
    .replace(/\u00e2\u201e\u00a2/g, "")
    .replace(/\u00e2\u20ac\u00a2/g, " - ")
    .replace(/\u00e2\u20ac\u201c/g, "-")
    .replace(/\u00e2\u20ac\u201d/g, "-")
    .replace(/\u00e2\u20ac\u2122/g, "'")
    .replace(/\u00e2\u20ac\u0153/g, "\"")
    .replace(/\u00e2\u20ac\ufffd/g, "\"")
    .replace(/\u00c3\u2014/g, "x")
    .replace(/\u00ef\u00bc\u0152/g, ",");

const cleanEncodingNoise = (value: string) =>
  normalizeWhitespace(cleanMojibake(value))
    .replace(/[\uFFFD]+/g, "")
    .replace(/\bWiFi\b/gi, "Wi-Fi")
    .replace(/\bWin\s?11\b/gi, "Windows 11")
    .replace(/\bWty\b/gi, "Warranty")
    .replace(/\bNbd\b/gi, "NBD")
    .replace(/\bAdv\s+Det\b/gi, "Advanced Detection")
    .replace(/\b(\d+)\s*Yr\b/gi, "$1 Year")
    .replace(/\b(\d+)\s*Yrs\b/gi, "$1 Years")
    .replace(/\s([,.;:!?])/g, "$1")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim();

const uppercaseRatio = (value: string) => {
  const letters = (value.match(/[A-Za-z]/g) || []).length;
  const upper = (value.match(/[A-Z]/g) || []).length;
  return letters === 0 ? 0 : upper / letters;
};

const formatToken = (token: string, isFirst: boolean) => {
  const clean = token.trim();
  if (!clean) {
    return clean;
  }

  const core = clean.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
  if (!core) {
    return clean;
  }

  const upperCore = core.toUpperCase();
  if (ACRONYMS.has(upperCore)) {
    return clean.replace(core, upperCore === "WIFI" ? "Wi-Fi" : upperCore);
  }

  if (/^[A-Z0-9-]{3,}$/.test(core) || /[A-Z]+\d|\d+[A-Z]+/.test(core)) {
    return clean;
  }

  const lowerCore = core.toLowerCase();
  if (!isFirst && SMALL_WORDS.has(lowerCore)) {
    return clean.replace(core, lowerCore);
  }

  return clean.replace(core, `${lowerCore.charAt(0).toUpperCase()}${lowerCore.slice(1)}`);
};

const polishTitle = (raw: string) => {
  const text = cleanEncodingNoise(raw);
  if (!text) {
    return text;
  }

  if (uppercaseRatio(text) < 0.62) {
    return text;
  }

  return text
    .split(" ")
    .map((token, index) => formatToken(token, index === 0))
    .join(" ");
};

const shouldReplaceLongDescription = (value: string) => {
  const cleaned = cleanEncodingNoise(value);
  if (!cleaned) {
    return true;
  }

  if (/technology product designed for professional and commercial use|It suits teams looking for a practical option|It is easiest to position when/i.test(cleaned)) {
    return true;
  }

  return false;
};

const getProductClassificationText = (product: CatalogQualityInput) =>
  cleanEncodingNoise(
    [
      product.code,
      product.supplierCode,
      product.manufacturer,
      product.name,
      product.description,
      product.leaderCategory,
      product.category,
      product.subcategory,
    ]
      .filter(Boolean)
      .join(" "),
  ).toLowerCase();

const getOfferClassificationText = (product: CatalogQualityInput) =>
  cleanEncodingNoise(
    [
      product.name,
      product.description,
      product.leaderCategory,
      product.category,
      product.subcategory,
    ]
      .filter(Boolean)
      .join(" "),
  ).toLowerCase();

const removeLeadingManufacturer = (text: string, manufacturer?: string) => {
  const brand = cleanEncodingNoise(manufacturer || "").toLowerCase();
  return brand && text.startsWith(`${brand} `) ? text.slice(brand.length).trim() : text;
};

const hasPhysicalProductSignal = (text: string) =>
  /\b(?:adapter|adaptor|access\s*point|battery|bracket|cable|camera|cartridge|case|chair|charger|cord|desktop|display|dock|drum|filament|firewall|handset|hard\s*drive|headset|ink|intercom|keyboard|kit|laptop|lead|monitor|mount|mouse|nas|notebook|nvr|panel|paper|phone|power\s*bank|power\s*supply|printer|printhead|projector|remote|router|scanner|screen|server|speaker|stand|switch|tablet|toner|ups|webcam|workstation)\b/i.test(
    text,
  );

export const isTangibleCatalogProduct = (product: CatalogQualityInput) => {
  const text = getProductClassificationText(product);
  const offerText = getOfferClassificationText(product);
  const debrandedOfferText = removeLeadingManufacturer(offerText, product.manufacturer);
  if (!text) {
    return true;
  }

  const leaderCategory = cleanEncodingNoise(product.leaderCategory || "").toLowerCase();
  if (/^(?:software|services?|subscriptions?|licen[cs]es?|warrant(?:y|ies)|support|maintenance)$/.test(leaderCategory)) {
    return false;
  }

  const leadingIntangiblePattern =
    /^(?:[a-z0-9&.+-]+\s+){0,4}(?:\d+\s*)?(?:additional|extra|extended|post|onsite|on-site|nbd|next\s+business\s+day|warranty|support|care\s*pack|cover\s*plus|coverplus|service\s*pack|phone\s+service|renewal|licen[cs]e|subscription|software|cloud\s+service|managed\s+service|professional\s+service|installation\s+service)\b/i;
  const intangiblePattern =
    /\b(?:microsoft\s*365|office\s*365|defender\s+suite|subscription|renewal|licen[cs]e|digital\s+download|virtual\s+item|software\s+(?:download|licen[cs]e|subscription|upgrade|assurance)|cloud\s+service|saas|care\s*pack|cover\s*plus|coverplus|service\s*pack|support\s*pack|phone\s+service|post\s*warranty|extended\s*warranty|warranty\s+(?:renewal|upgrade|extension|service|pack)|hardware\s+support|onsite\s+support|on-site\s+support|nbd\s+support|next\s+business\s+day\s+support|installation\s+service|professional\s+service|managed\s+service|training\s+(?:service|course|session)|bootcamp|postscript\s+upgrade|pdf\s+upgrade|additional\s+(?:year|years)|total\s+of\s+\d+\s+(?:year|years)|response\s+service|repair\s+service|exchange\s+service|\b(?:\d+\s*)?(?:year|yr|month|mth)\s+(?:phone\s+)?service\b|\b(?:phone\s+)?service\s+(?:agreement|contract|plan|pack|renewal|support)\b)\b/i;

  const startsLikeIntangible =
    leadingIntangiblePattern.test(offerText) || leadingIntangiblePattern.test(debrandedOfferText);

  if (startsLikeIntangible || intangiblePattern.test(offerText)) {
    return false;
  }

  if (
    /\b(?:warranty|service)\b/i.test(offerText) &&
    /\b(?:additional|addl|extra|extended|post|renewal|upgrade|extension|support|onsite|on-site|nbd|response|repair|exchange|care|pack|agreement|contract|plan|total\s+of|swap\s+out|year|years|yr|yrs|mth|month|months)\b/i.test(offerText) &&
    (!hasPhysicalProductSignal(offerText) || startsLikeIntangible)
  ) {
    return false;
  }

  return true;
};

const normalizeManufacturer = (value?: string) => {
  const cleaned = cleanEncodingNoise(value || "");
  if (!cleaned) {
    return "Unbranded";
  }
  return cleaned
    .split(" ")
    .map((part) => (part.toUpperCase() === part && part.length <= 4 ? part : `${part[0].toUpperCase()}${part.slice(1).toLowerCase()}`))
    .join(" ");
};

export const getCatalogSummaryText = <T extends CatalogQualityInput>(product: T) => {
  const description = cleanEncodingNoise(product.description || "");
  const longDescription = cleanEncodingNoise(product.longDescription || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const details = extractProductSpecHighlights({
    code: product.code || "", description, longDescription, supplierCode: product.supplierCode || "",
  }).slice(0, 4);
  if (details.length) return details.join(" • ");
  if (shouldReplaceLongDescription(longDescription) || longDescription === description) return "";
  return longDescription.length <= 135 ? longDescription : longDescription.slice(0, 132).replace(/\s+\S*$/, "") + "...";
};

export const normalizeCatalogProduct = <T extends CatalogQualityInput>(product: T): T => {
  const description = polishTitle(product.description || "");
  const manufacturer = normalizeManufacturer(product.manufacturer);
  const existingLong = cleanEncodingNoise(product.longDescription || "");

  const longDescription = shouldReplaceLongDescription(existingLong)
    ? ""
    : existingLong;

  return applyCatalogContentOverride({
    ...product,
    description,
    manufacturer,
    longDescription,
  });
};

export const normalizeCatalogProducts = <T extends CatalogQualityInput>(products: T[]) => {
  return products
    .filter((product) => !isCatalogProductExcluded(product) && isTangibleCatalogProduct(product))
    .map((product) => normalizeCatalogProduct(product));
};
