import assert from "node:assert/strict";
import test from "node:test";
import { buildCatalogPreview, serializeProductPreview } from "../scripts/lib/catalog-preview.mjs";

test("catalogue preview excludes stock, costs and bulky detail", () => {
  const description = "a".repeat(800);
  const product = {
    code: "ABC",
    longDescription: description,
    imageUrls: ["/main.png", "/extra.png"],
    price: 120,
    resellerPrice: 110,
    stockQuantity: 8,
    stockByWarehouse: { mel: 8 },
    leaderDealerBuyEx: 80,
  };
  const preview = buildCatalogPreview(product);
  assert.equal(preview.longDescription, description.slice(0, 320));
  assert.equal(preview.price, 120);
  assert.equal(preview.imageUrl, "/main.png");
  assert.equal(preview.imageUrls, undefined);
  for (const field of ["stockQuantity", "stockByWarehouse", "leaderDealerBuyEx"]) {
    assert.equal(Object.hasOwn(preview, field), false);
  }
});

test("product previews preserve quote-only pricing and escape embedded HTML", () => {
  const longDescription = "</script><script>maliciousExample()</script>";
  const embedded = serializeProductPreview({
    code: "QUOTE",
    longDescription,
    quoteRequired: true,
    price: 120,
    resellerPrice: 110,
  });
  assert.doesNotMatch(embedded, /</);
  const decoded = JSON.parse(embedded);
  assert.equal(decoded.longDescription, longDescription);
  assert.equal(decoded.price, null);
  assert.equal(decoded.resellerPrice, null);
});
