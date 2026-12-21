import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { default as checkout } from "./api/checkout/create-session.ts";
      export { supplementalFeed } from "./api/google/products.xml.ts";
      export { publishSnapshot, readSnapshot, isRecent } from "./api/catalog/_purchaseCache.ts";
      export { getCache } from "@vercel/functions";
    `,
  },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(process.cwd() + '/package.json');" },
  bundle: true, platform: "node", format: "esm", write: false,
});
const { checkout, supplementalFeed, publishSnapshot, readSnapshot, isRecent, getCache } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));

const item = {
  code: "MOCK-1", supplierCode: "SUP-1", catalogAliases: ["OTHER-1"], price: 132, resellerPrice: 110,
  priceText: "$132.00 Inc GST", stockByWarehouse: { mel: 2 }, stockQuantity: 2,
  manufacturer: "Test", description: "Test switch", qty: 1,
};

test("snapshots expire, cannot mix batches and don't publish stale fallback data", async () => {
  const cache = new Map();
  const updatedAt = new Date().toISOString();
  assert.equal(isRecent(updatedAt, Date.parse(updatedAt) + 300000), false);
  assert.equal(isRecent(updatedAt, Date.parse(updatedAt) - 1), false);
  await publishSnapshot(cache, { items: [item], updatedAt, stale: true });
  assert.equal(cache.size, 0);
  const first = Array.from({ length: 400 }, (_, i) => ({ code: "A-" + i }));
  await publishSnapshot(cache, { items: [...first, item], updatedAt });
  const result = await readSnapshot(cache, ["other-1", "SUP-1", "unknown"]);
  assert.deepEqual(result.items, [item]);
  cache.delete(cache.get("current").version + ":1");
  await assert.rejects(readSnapshot(cache, ["A-1", "MOCK-1"]), /Incomplete/);
});

test("supplemental feed publishes public prices only and never advertises unconfirmed stock", () => {
  const feed = supplementalFeed(["MOCK-1", "EMPTY", "QUOTE", "GONE"], [
    item, { ...item, code: "EMPTY", availabilityText: "In stock", stockQuantity: 0 },
    { ...item, code: "QUOTE", quoteRequired: true },
  ]);
  assert.equal(feed, "id\tprice\tavailability\nMOCK-1\t132.00 AUD\tin_stock\nEMPTY\t132.00 AUD\tout_of_stock\nQUOTE\t\tout_of_stock\nGONE\t\tout_of_stock\n");
});

test("checkout rechecks cached stock, admin changes and price before sending anything to Stripe", async t => {
  process.env.SUPABASE_URL = "https://db.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fake";
  process.env.STRIPE_SECRET_KEY = "sk_test_local";
  process.env.COMPETITOR_PRICING_MODE = "disabled";
  const cache = getCache({ namespace: "internext-purchase-" + (process.env.VERCEL_DEPLOYMENT_ID || "local") });
  await publishSnapshot(cache, { items: [item], updatedAt: new Date().toISOString() });
  let payments = 0;
  let adjustment = 0;
  let offline = false;
  t.mock.method(globalThis, "fetch", async url => {
    if (String(url).startsWith("https://db.invalid/rest/v1/catalog_stock_overrides")) {
      if (offline) return new Response("", { status: 503 });
      return Response.json([{ code: item.code, stock_quantity: adjustment, stock_location: "mel" }]);
    }
    if (String(url) === "https://api.stripe.com/v1/checkout/sessions") {
      payments++;
      return Response.json({ id: "cs_test_local", url: "https://checkout.stripe.com/test" });
    }
    throw new Error("Unexpected request");
  });
  async function submit(overrides = {}) {
    const body = {
      origin: "https://www.internext.com.au", orderNumber: "TEST-1",
      customer: { firstName: "Test", lastName: "User", email: "buyer@example.com", country: "Australia", postcode: "2000" },
      items: [{ ...item, ...overrides }],
    };
    const res = { setHeader() {}, end(chunk) { this.result = JSON.parse(chunk); } };
    await checkout({ method: "POST", body }, res);
    return res;
  }
  assert.equal((await submit({ price: 110 })).statusCode, 409);
  assert.equal((await submit({ qty: 3 })).statusCode, 409);
  adjustment = -2;
  assert.equal((await submit()).statusCode, 409);
  offline = true;
  assert.equal((await submit()).statusCode, 503);
  assert.equal(payments, 0);
  offline = false;
  adjustment = 0;
  const valid = await submit();
  assert.equal(valid.statusCode, 200, JSON.stringify(valid.result));
  assert.equal(payments, 1);
});
