import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["api/catalog/live.ts"],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(process.cwd() + '/package.json');" },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { default: handler } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

const request = async (url) => {
  let body;
  const response = {
    statusCode: 200,
    setHeader() {},
    end(chunk) { body = JSON.parse(chunk); },
  };
  await handler({ method: "GET", url }, response);
  return { status: response.statusCode, body };
};

test("exact product lookup returns only the current supplier product", async () => {
  const { status, body } = await request("/api/catalog/live?view=product&code=CPGI29M");
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.item.code, "CPGI29M");
  assert.ok(Number.isFinite(body.item.price));
  assert.equal(Object.hasOwn(body, "items"), false);
});

test("browse lookups do not wait for the live Leader feed", async (t) => {
  delete globalThis.__internextBrowseCatalogCache;
  const originalFeedUrl = process.env.LEADER_DATA_FEED_URL;
  const originalFetch = globalThis.fetch;
  const feedUrl = "https://leader-feed.test/catalogue";
  process.env.LEADER_DATA_FEED_URL = feedUrl;
  let feedCalls = 0;
  t.mock.method(globalThis, "fetch", (url, ...args) => {
    if (url === feedUrl) {
      feedCalls += 1;
      throw new Error("Live supplier feed unavailable.");
    }
    return originalFetch(url, ...args);
  });
  try {
    const { status, body } = await request("/api/catalog/live?view=search&q=CPGI29M&pageSize=3");
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.items[0].code, "CPGI29M");
    assert.equal(feedCalls, 0);
  } finally {
    if (originalFeedUrl === undefined) delete process.env.LEADER_DATA_FEED_URL;
    else process.env.LEADER_DATA_FEED_URL = originalFeedUrl;
  }
});

test("expired 4C products remain discoverable only as non-purchasable quotes", async () => {
  const { status, body } = await request("/api/catalog/live?view=product&code=4C-016.008.0001");
  assert.equal(status, 200);
  assert.equal(body.item.code, "4C-016.008.0001");
  assert.equal(body.item.quoteRequired, true);
  assert.equal(body.item.price, null);
  assert.equal(body.item.resellerPrice, null);
  assert.equal(body.item.stockQuantity, 0);
});

test("stale enrichment collisions cannot restore a 4C price", async () => {
  const { status, body } = await request("/api/catalog/live?view=product&code=4C-IVNC110XC");
  assert.equal(status, 200);
  assert.equal(body.item.code, "4C-IVNC110XC");
  assert.equal(body.item.quoteRequired, true);
  assert.equal(body.item.price, null);
  assert.equal(body.item.resellerPrice, null);
  assert.equal(body.item.stockQuantity, 0);
});

test("missing product lookup returns 404 without a catalogue payload", async () => {
  const { status, body } = await request("/api/catalog/live?view=product&code=DOES-NOT-EXIST");
  assert.equal(status, 404);
  assert.equal(body.item, null);
});

test("search returns a bounded ranked page", async () => {
  const { status, body } = await request("/api/catalog/live?view=search&q=CPGI29M&page=1&pageSize=6");
  assert.equal(status, 200);
  assert.ok(body.count >= 1);
  assert.ok(body.items.length <= 6);
  assert.equal(body.items[0].code, "CPGI29M");
});

test("cart lookup returns only requested verified products", async () => {
  const { status, body } = await request("/api/catalog/live?view=cart&codes=CPGI29M,DOES-NOT-EXIST");
  assert.equal(status, 200);
  assert.equal(body.requestedCount, 2);
  assert.equal(body.count, 1);
  assert.deepEqual(body.items.map((item) => item.code), ["CPGI29M"]);
  assert.equal(Object.hasOwn(body, "pageCount"), false);
});
