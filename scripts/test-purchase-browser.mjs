import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "vite";

// Optional integration check: playwright-core with a locally installed browser.
const { chromium } = createRequire(import.meta.url)("playwright-core");
const server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || "msedge" });
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  const product = {
    code: "NHU-USW-ULTRA-60W", supplierCode: "USW-ULTRA-60W", manufacturer: "Ubiquiti",
    description: "Ubiquiti network switch", name: "Ubiquiti network switch",
    price: 132, priceText: "$132.00 Inc GST", stockQuantity: 5, availabilityText: "In Stock",
    stockByWarehouse: { syd: 5 }, imageUrl: "/favicon.ico", quoteRequired: false,
  };
  const extra = { ...product, code: "MOUNT-TEST", supplierCode: "MOUNT-TEST",
    description: "Mount for USW-ULTRA-60W", price: 22, priceText: "$22.00 Inc GST" };
  let orderNumber;
  let paid = true;
  const events = [];
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("recordEvent", (event, params) => events.push({ event, params }));
  await page.addInitScript(() => {
    const layer = window.dataLayer = [];
    layer.push = function (args) {
      if (args[0] === "event") window.recordEvent(args[1], args[2]);
      return Array.prototype.push.call(this, args);
    };
  });
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const json = body => route.fulfill({ json: body });
    switch (url.pathname) {
      case "/data/compatible-products.json":
        return json({ [product.code]: [extra.code] });
      case "/api/reviews":
        return json({ reviews: [{ id: "1", status: "published", rating: 5, body: "Test buyer feedback", created_at: new Date().toISOString() }] });
      case "/api/catalog/live":
        if (url.searchParams.get("codes")?.includes(extra.code)) return json({ items: [product, extra], count: 2 });
        return json({ item: product, items: [product], count: 1 });
      case "/api/checkout/create-session":
        orderNumber = request.postDataJSON().orderNumber;
        return json({ url: origin + "/checkout?checkout=success&session_id=cs_test_local" });
      case "/api/checkout/confirm":
        return json({ orderNumber, paymentStatus: paid ? "paid" : "unpaid", currency: "aud",
          amountTotal: 14850, conversionValue: 20 });
      default:
        if (url.pathname.startsWith("/api/") || request.method() !== "GET") return json({});
        return route.continue();
    }
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + "/products/item/" + product.code);
  await page.getByText(/Estimated arrival if dispatched/).first().waitFor();
  await page.getByText("Test buyer feedback").waitFor();
  const include = page.getByRole("checkbox", { name: /Include .*MOUNT-TEST/i });
  await include.check();
  await page.getByRole("button", { name: /Add bundle.*154\.00/ }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await include.uncheck();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Add to Cart", exact: true }).first().click();
  await page.evaluate(() => localStorage.setItem("internext-checkout-draft", JSON.stringify({
    customer: { firstName: "Test", lastName: "Buyer", company: "Example", phone: "0400000000",
      email: "buyer@example.com", address1: "1 Example St", suburb: "Sydney", state: "NSW",
      postcode: "2000", country: "Australia" },
  })));
  await page.goto(origin + "/cart");
  await page.getByText("Proceed to Checkout", { exact: true }).first().click();
  await page.waitForURL(origin + "/checkout");
  await page.getByText(/Estimated arrival if dispatched/).first().waitFor();
  await page.getByRole("button", { name: "Pay Securely" }).click();
  await page.getByRole("heading", { name: "Order Placed" }).waitFor({ timeout: 6000 }).catch(async error => {
    console.log(page.url(), errors, events.map(e => e.event), (await page.locator("body").innerText()).slice(0, 1200));
    throw error;
  });
  assert.ok(orderNumber);
  await page.goto(origin + "/checkout?checkout=success&session_id=cs_test_local");
  await page.waitForURL(origin + "/checkout");
  paid = false;
  await page.goto(origin + "/checkout?checkout=success&session_id=cs_test_unpaid");
  await page.waitForFunction(() => window.dataLayer.some(args => args[1] === "checkout_error"));
  const purchases = events.filter(e => e.event === "purchase");
  assert.equal(purchases.length, 1);
  assert.equal(purchases[0].params.transaction_id, orderNumber);
  assert.equal(purchases[0].params.currency, "AUD");
  assert.equal(purchases[0].params.value, 148.5);
  assert.equal(purchases[0].params.items[0].item_id, product.code);
  assert.equal(events.find(e => e.event === "conversion_event_purchase")?.params.value, 20);
  assert.ok(!events.some(e => e.event === "PURCHASE"));
  for (const event of ["view_item", "add_to_cart", "begin_checkout", "add_shipping_info", "stripe_redirect", "checkout_error"]) {
    assert.ok(events.some(e => e.event === event), event);
  }
  assert.deepEqual(errors, []);
  console.log("Simulated checkout, repeat visit and unpaid session passed:", purchases[0].params);
} finally {
  await browser?.close();
  await server.close();
}
