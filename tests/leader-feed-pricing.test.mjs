import assert from "node:assert/strict";
import test from "node:test";

import { dedupeVerifiedProducts } from "../scripts/lib/verified-product-identity.mjs";
import { loadLeaderBuildCatalog, parseLeaderFeedCsv } from "../scripts/lib/leader-feed.mjs";

test("Leader products use the same 20 percent customer and reseller margins", () => {
  const csv = [
    "STOCK CODE,SHORT DESCRIPTION,DBP,MANUFACTURER SKU,MANUFACTURER,AA,AQ,AN,AV,AW,AT,IMAGE",
    "HXSI-KM590,Simplecom KM590,79,KM590,Simplecom,1,2,3,4,5,31,https://example.com/km590.jpg",
  ].join("\n");

  const [product] = parseLeaderFeedCsv(csv);

  assert.equal(product.price, 104.28);
  assert.equal(product.priceText, "$104.28 Inc GST");
  assert.equal(product.resellerPrice, 94.8);
  assert.equal(product.resellerPriceText, "$94.80 Ex GST");
  assert.equal(product.stockQuantity, 15);
});

const mockFeed = (t, respond) => {
  const original = process.env;
  process.env = { ...original, LEADER_DATA_FEED_URL: "https://primary.invalid", LEADER_BACKUP_FEED_URL: "https://backup.invalid" };
  t.after(() => { process.env = original; });
  t.mock.method(globalThis, "fetch", respond);
};

test("Leader build tries the backup after a 500 before falling back to a snapshot", async t => {
  const urls = [];
  mockFeed(t, async url => {
    urls.push(url);
    return urls.length === 1 ? new Response(null, { status: 500 }) :
      new Response("STOCK CODE,SHORT DESCRIPTION,DBP,AT\nPHONE-1,IP phone,100,5", {
        headers: { "Content-Type": "application/zip" },
      });
  });
  const result = await loadLeaderBuildCatalog({}, 1);
  assert.deepEqual(urls, ["https://primary.invalid", "https://backup.invalid"]);
  assert.equal(result.live, true);
  assert.equal(result.products[0].stockQuantity, 5);
});

test("recovered listings cannot advertise stale stock or displace verified inventory", async t => {
  const item = { code: "PHONE-1", description: "IP phone", supplierSource: "leader",
    price: 132, resellerPrice: 120, stockQuantity: 5, stockByWarehouse: { syd: 5 } };
  const updatedAt = new Date(Date.now() - 86400000).toISOString();
  const snapshot = { updatedAt, suppliers: { leader: "live" }, items: [item, { ...item, supplierSource: "alloys" }] };
  mockFeed(t, async url => url.startsWith("https://www.internext.com.au/") ?
    Response.json(snapshot) : new Response(null, { status: 500 }));
  const result = await loadLeaderBuildCatalog({}, 1);
  assert.equal(result.live, false);
  assert.equal(result.verifiedAt, updatedAt);
  assert.equal(result.products.length, 1);
  const [product] = result.products;
  assert.equal(product.pendingSupplierCheck, true);
  assert.equal(product.stockQuantity, 0);
  assert.equal(product.stockByWarehouse.syd, 0);
  const quote = { ...item, supplierSource: "4cabling", quoteRequired: true, price: null, resellerPrice: null };
  assert.equal(dedupeVerifiedProducts([product, quote])[0].supplierSource, "leader");
  const current = { ...item, supplierSource: "alloys", resellerPrice: 105 };
  for (const pair of [[product, current], [current, product]]) {
    assert.equal(dedupeVerifiedProducts(pair)[0].supplierSource, "alloys");
  }
});

test("an expired, undated or undersized snapshot still stops the deployment", async t => {
  const item = { code: "X", supplierSource: "leader", price: 132, resellerPrice: 120, description: "Test" };
  const snapshot = { updatedAt: new Date().toISOString(), suppliers: { leader: "last_verified" }, items: [item, item] };
  mockFeed(t, async () => new Response(null, { status: 500 }));
  await assert.rejects(loadLeaderBuildCatalog(snapshot, 1), /Deployment stopped/);
  snapshot.leaderVerifiedAt = new Date(Date.now() - 15 * 86400000).toISOString();
  await assert.rejects(loadLeaderBuildCatalog(snapshot, 1), /Deployment stopped/);
  snapshot.leaderVerifiedAt = snapshot.updatedAt;
  await assert.rejects(loadLeaderBuildCatalog(snapshot, 2), /Deployment stopped/);
});
