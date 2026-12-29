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
      export { default as reviews } from "./api/reviews.ts";
      export { default as reminders } from "./api/cron/cart-reminders.ts";
      export { issueReviewReceipt } from "./api/_reviewReceipt.ts";
      export { applyCompetitorPriceAdjustments } from "./api/catalog/_competitorPricing.ts";
      export { getCache } from "@vercel/functions";
    `,
  },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(process.cwd() + '/package.json');" },
  bundle: true, platform: "node", format: "esm", write: false,
});
const { reviews, issueReviewReceipt, reminders, applyCompetitorPriceAdjustments, checkout, supplementalFeed, publishSnapshot, readSnapshot, isRecent, getCache } =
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
  async function submit(overrides = {}, extra = []) {
    const body = {
      origin: "https://www.internext.com.au", orderNumber: "TEST-1",
      customer: { firstName: "Test", lastName: "User", email: "buyer@example.com", country: "Australia", postcode: "2000" },
      items: [{ ...item, ...overrides }, ...extra],
    };
    const res = { setHeader() {}, end(chunk) { this.result = JSON.parse(chunk); } };
    await checkout({ method: "POST", body }, res);
    return res;
  }
  assert.equal((await submit({ price: 110 })).statusCode, 409);
  assert.equal((await submit({ qty: 3 })).statusCode, 409);
  assert.equal((await submit({ qty: 2 }, [item])).statusCode, 409);
  await publishSnapshot(cache, { items: [{ ...item, pendingSupplierCheck: true }], updatedAt: new Date().toISOString() });
  assert.equal((await submit()).statusCode, 503);
  await publishSnapshot(cache, { items: [item], updatedAt: new Date().toISOString() });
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

async function call(fn, req) {
  const res = { setHeader() {}, end(chunk) { this.result = JSON.parse(chunk); } };
  await fn(req, res);
  return res;
}

test("reviews require a paid receipt with matching product and only admins moderate", async t => {
  process.env.SUPABASE_URL = "https://db.invalid";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fake";
  process.env.STRIPE_SECRET_KEY = "sk_test_local";
  const session = "cs_test_local123456789";
  const receipt = issueReviewReceipt(session);
  assert.ok(receipt && !receipt.includes(session));
  let paid = false;
  const rows = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith(session)) return Response.json({
      status: "complete", payment_status: paid ? "paid" : "unpaid", livemode: true,
      customer_details: { email: "buyer@example.com" },
    });
    if (url.includes("/line_items?")) return Response.json({ data: [{ price: { product: { metadata: { code: "TEST-A" } } } }] });
    assert.equal(url, "https://db.invalid/rest/v1/product_reviews");
    rows.push(JSON.parse(options.body));
    return Response.json([]);
  });
  const submit = (code, method = "POST", token = receipt) => call(reviews, {
    method, headers: { "content-type": "application/json" }, body: { code, receipt: token, rating: 4, body: "Test feedback" },
  });
  assert.equal((await submit("TEST-A")).statusCode, 403);
  paid = true;
  assert.equal((await submit("TEST-A", "PATCH")).statusCode, 403);
  assert.equal((await submit("TEST-B")).statusCode, 403);
  assert.equal((await submit("TEST-A", "POST", receipt.slice(5))).statusCode, 403);
  assert.equal((await submit("TEST-A")).statusCode, 201);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, undefined);
  assert.ok(!JSON.stringify(rows).includes("buyer@example.com"));
});

test("cart reminder job skips paid orders and active payments and sends only once", async t => {
  Object.assign(process.env, {
    CRON_SECRET: "test", CART_REMINDERS_ENABLED: "true", SUPABASE_URL: "https://db.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "fake", POWER_AUTOMATE_CART_REMINDER_WEBHOOK_URL: "https://mail.invalid/hook",
  });
  const sent = [];
  const claimed = new Set();
  const due = ["paid","ordered","open","expired"].map(id => ({
    id, email: id + "@example.com", consent_at: new Date().toISOString(), token: id, stripe_session: id,
  }));
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const u = new URL(url);
    if (u.hostname === "mail.invalid") {
      sent.push(JSON.parse(opts.body));
      return new Response();
    }
    if (u.hostname === "api.stripe.com") {
      const id = u.pathname.split("/").pop();
      return Response.json({ status: id === "paid" ? "complete" : id, payment_status: id === "paid" ? "paid" : "unpaid" });
    }
    if (u.pathname.endsWith("/orders")) return Response.json(url.includes("ordered") ? [{ id: "x" }] : []);
    if (opts.method === "GET") return Response.json(due);
    const id = u.searchParams.get("id");
    if (claimed.has(id)) return Response.json([]);
    claimed.add(id);
    return Response.json([{}]);
  });
  assert.equal((await call(reminders, { method: "GET" })).statusCode, 401);
  const req = { method: "GET", headers: { authorization: "Bearer test" } };
  await Promise.all([call(reminders, req), call(reminders, req)]);
  assert.deepEqual(sent.map(m => m.to), ["expired@example.com"]);
  assert.match(sent[0].html, /unsubscribe=/);
});

test("public adjustments require an exact SKU, current 5% recommendation and profit floor", async t => {
  Object.assign(process.env, { COMPETITOR_PRICING_MODE: "active", SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "fake" });
  const adjustment = {
    product_code: item.code, supplier_code: item.supplierCode, standard_price_inc_gst: 132,
    minimum_allowed_price_inc_gst: 105, competitor_price_inc_gst: 120, recommended_price_inc_gst: 114,
    undercut_amount_inc_gst: 6, observed_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60000).toISOString(),
  };
  t.mock.method(globalThis, "fetch", async () => Response.json([adjustment]));
  const results = await applyCompetitorPriceAdjustments([
    item, { ...item, code: "OTHER" }, { ...item, manufacturer: "Grandstream" }, { ...item, publicPriceFixed: true },
    { ...item, resellerPrice: 124 }, { ...item, publicPriceFloor: 120 },
  ]);
  assert.deepEqual(results.map(p => p.price), [114,132,132,132,132,132]);
  assert.equal(results[0].resellerPrice, item.resellerPrice);
  adjustment.undercut_amount_inc_gst = 1;
  adjustment.recommended_price_inc_gst = 119;
  assert.equal((await applyCompetitorPriceAdjustments([item]))[0].price, 132);
});
