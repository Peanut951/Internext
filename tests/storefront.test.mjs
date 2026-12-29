import assert from "node:assert/strict";
import { test } from "node:test";
import { deliveryWindow } from "../shared/delivery-window.js";
import { compatibleProducts } from "../scripts/lib/compatible-products.mjs";
import { buildOptimizedProductTitle } from "../shared/product-title-policy.js";
import { isEligibleAustralianRetailerDomain, normalizeDataForSeoProductInfo } from "../shared/competitor-provider-normalization.js";

test("delivery periods start after the next Sydney working day and skip weekends", () => {
  // Thursday UTC is already Friday in Sydney.
  const dates = deliveryWindow(new Date("2026-07-02T15:30:00Z"));
  assert.deepEqual(dates, { dispatch: "6 July", metro: "7 July to 9 July", regional: "8 July to 13 July" });
  assert.equal(deliveryWindow(new Date("2026-12-31T03:00:00Z")).dispatch, "4 Jan");
});

test("only unambiguous, explicitly compatible accessories are linked", () => {
  const base = { manufacturer: "Example", description: "IP phone", code: "TEL-541" };
  const extra = { manufacturer: "Example", description: "Stand for TEL-541", code: "STAND-X" };
  const products = [base, extra, { ...extra, code: "X", manufacturer: "Other" },
    { ...extra, code: "Y", description: "Stand not for TEL-541" },
    { ...extra, code: "Z", description: "Stand for TEL-541A" }];
  assert.deepEqual(compatibleProducts(products), { "TEL-541": ["STAND-X"] });
  assert.deepEqual(compatibleProducts([...products, { ...base, code: "TEL541" }]), {});
});

test("unrelated descriptions do not classify a KVM as a printer", () => {
  const title = buildOptimizedProductTitle({ manufacturer: "Simplecom", code: "HXSI-KM590",
    supplierCode: "KM590", description: "2-Port USB-C Dual 4K HDMI KVM Switch", longDescription: "Share a printer on the network" });
  assert.doesNotMatch(title, /Printer|Network Switch/i);
  assert.match(title, /KM590/);
});

test("unpriced freight is not free and marketplaces are not eligible", () => {
  const shipping = shipping_price => normalizeDataForSeoProductInfo({
    product_id: "123", sellers: [{ seller_url: "https://www.mwave.com.au/product", base_price: 200, shipping_price }],
  }, { code: "MOCK" }).listings[0].shippingVerified;
  assert.equal(shipping("contact seller"), false);
  assert.equal(shipping("from $5"), false);
  assert.equal(shipping(0), true);
  assert.equal(shipping("$11.99"), true);
  for (const site of ["marketplace.jbhifi.com.au","ebay.com.au","www.amazon.com.au","kogan.com.au"]) {
    assert.equal(isEligibleAustralianRetailerDomain(site), false);
  }
});
