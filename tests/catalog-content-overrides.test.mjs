import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyCatalogContentOverride } from "../shared/catalog-content-overrides.js";

test("does not alter unrelated catalogue products", () => {
  const product = { code: "OTHER-1", longDescription: "Existing description." };
  assert.equal(applyCatalogContentOverride(product), product);
});

test("both supplier codes for IVK-55B use the documented camera rating, not an all-weather promise", () => {
  for (const code of ["IVK-55B", "4C-IVK-55B", " ivk-55b "]) {
    const product = applyCatalogContentOverride({
      code,
      price: 100,
      stockQuantity: 3,
      longDescription: "The cameras are completely weatherproof and capture every face.",
    });

    assert.match(product.longDescription, /NC340ADXB camera housings are rated IP67/);
    assert.match(product.longDescription, /installation instructions/);
    assert.doesNotMatch(product.longDescription, /weatherproof|every face/i);
    assert.equal(product.price, 100);
    assert.equal(product.stockQuantity, 3);
    assert.equal(applyCatalogContentOverride(product), product);
  }
});

test("qualifies absolute claims in names and descriptions without deleting the IP rating", () => {
  const product = applyCatalogContentOverride({
    code: "CAM-1",
    name: "IP67 Weatherproof Camera",
    description: "The enclosure is 100% waterproof and dustproof.",
    longDescription: "The housing guarantees reliable operation. The lock eliminates all risk of tampering. A 100% secure setup.",
  });

  assert.equal(product.name, "IP67 Weather-resistant Camera");
  assert.equal(product.description, "The enclosure is water-resistant and dust-resistant.");
  assert.equal(product.longDescription, "The housing helps support reliable operation. The lock reduces the risk of tampering. A security-focused setup.");
  assert.equal(applyCatalogContentOverride(product), product);
});

test("preserves measured specifications, warranty terms, and supplier limitations", () => {
  const product = {
    code: "AP-1",
    description: "IP67; 100% copper; up to 2.5 Gbps. Five-year limited warranty. Actual coverage is not guaranteed. We cannot guarantee that coverage will extend outdoors.",
  };
  assert.equal(applyCatalogContentOverride(product), product);
});

test("supplier catalogue copy is stable when normalized again", () => {
  const url = new URL("../public/data/4c-products.json", import.meta.url);
  const products = JSON.parse(readFileSync(url, "utf8"));
  for (const product of products) {
    const normalized = applyCatalogContentOverride(product);
    assert.equal(applyCatalogContentOverride(normalized), normalized, product.code);
    for (const field of ["name", "description", "longDescription"]) {
      assert.doesNotMatch(normalized[field] || "", /\b(?:weather|water|dust)[ -]?proof(?:ing)?\b/i, product.code);
    }
  }
});
