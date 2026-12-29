import { getProductTitleMpn, stripProductTitleHtml } from "../../shared/product-title-policy.js";

const accessory = /\b(toner|cartridge|ink tank|ink|ribbon|drum|mount|bracket|stand|case|handset|headset|replacement battery|power supply|expansion module|paper tray|adapter|adaptor)\b/i;
const modelKey = value => value.toUpperCase().replace(/[.-]/g, "");
const brand = item => (item.manufacturer || "").trim().toLowerCase();
const title = item => stripProductTitleHtml(item.description || item.name);

// An accessory must explicitly name a unique same-brand model, not just its series.
export function compatibleProducts(products) {
  const models = new Map();
  const results = new Map();
  for (const p of products) {
    if (!brand(p) || p.quoteRequired || accessory.test(title(p))) continue;
    const model = modelKey(getProductTitleMpn(p));
    if (!/^(?=.*[A-Z])(?=.*\d)[A-Z0-9]{5,}$/.test(model)) continue;
    const key = brand(p) + ":" + model;
    models.set(key, models.has(key) ? null : p.code);
  }
  for (const p of products) {
    const text = title(p);
    if (p.quoteRequired || !accessory.test(text) || /\b(except|excluding|not|incompatible|excludes)\b/i.test(text)) continue;
    const match = /\b(?:for|compatible with|fits)\s+(.+)$/i.exec(text);
    if (!match) continue;
    for (const token of match[1].match(/[a-z0-9]+(?:[.-][a-z0-9]+)*/gi) || []) {
      const code = models.get(brand(p) + ":" + modelKey(token));
      if (!code || code === p.code) continue;
      if (!results.has(code)) results.set(code, new Set());
      results.get(code).add(p.code);
    }
  }
  return Object.fromEntries([...results].map(([code, choices]) => [code, [...choices].slice(0, 24)]));
}
