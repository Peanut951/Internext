import { readReviewReceipt } from "./_reviewReceipt.js";
import { createHmac } from "node:crypto";
import { getSessionFromRequest } from "./auth/_shared.js";
import { getStripeSecretKey, parseJsonBody, readEnv, sendJson } from "./checkout/_shared.js";
import { eq, isUuid, storeRequest } from "./_storefront.js";

type ReviewInput = { code?: string; body?: string; rating?: number; receipt?: string; id?: string; status?: string };

async function verifiedBuyer(sessionId: string, code: string) {
  const key = getStripeSecretKey();
  if (!key || !/^cs_(live|test)_[A-Za-z0-9_]{10,180}$/.test(sessionId)) return null;
  const base = "https://api.stripe.com/v1/checkout/sessions/" + sessionId;
  const get = async (suffix: string) => {
    const res = await fetch(base + suffix, { headers: { Authorization: "Bearer " + key }, signal: AbortSignal.timeout(6000) });
    return res.ok ? res.json() : null;
  };
  const payment = await get("");
  const email = payment?.customer_details?.email?.trim().toLowerCase();
  if (!email || payment.payment_status !== "paid" || payment.status !== "complete" ||
      (!payment.livemode && readEnv("VERCEL_ENV") === "production")) return null;
  const lines = await get("/line_items?limit=100&expand[]=data.price.product");
  const found = lines?.data?.some((line: { price?: { product?: { metadata?: { code?: string } } } }) =>
    line.price?.product?.metadata?.code === code);
  if (!found) return null;
  return createHmac("sha256", readEnv("AUTH_SESSION_SECRET") || key).update(email).digest("hex");
}

export default async function handler(
  req: { method?: string; url?: string; headers?: { cookie?: string; "content-type"?: string }; body?: string | ReviewInput },
  res: Parameters<typeof sendJson>[0],
) {
  res.setHeader("Cache-Control", "private, no-store");
  const reply = (status: number, message: string) => sendJson(res, status, { message });
  const admin = getSessionFromRequest(req)?.role === "admin";
  try {
    const input = parseJsonBody<ReviewInput>(req.body) || {};
    const code = String(req.method === "GET" ? new URL(req.url || "/", "https://www.internext.com.au").searchParams.get("code") || "" : input.code || "").trim();
    if (!code || code.length > 150 || /[\r\n]/.test(code)) return reply(400, "Invalid product.");
    const filter = "product_reviews?product_code=" + eq(code);
    if (req.method === "GET") {
      const reviews = await storeRequest(filter + (admin ? "&status=neq.hidden" : "&status=eq.published") +
        "&select=id,rating,body,created_at,status&order=created_at.desc&limit=100");
      return sendJson(res, 200, { reviews, admin });
    }
    if (!req.headers?.["content-type"]?.startsWith("application/json")) return reply(415, "JSON required.");
    if (req.method === "PATCH") {
      if (!admin) return reply(403, "Admin required.");
      if (!isUuid(input.id || "") || !["published", "hidden"].includes(input.status || "")) return reply(400, "Invalid decision.");
      await storeRequest(filter + "&id=" + eq(input.id!), "PATCH", { status: input.status });
      return reply(200, "Review updated.");
    }
    if (req.method !== "POST") return reply(405, "Method not allowed.");
    const body = String(input.body || "").trim();
    if (!Number.isInteger(input.rating) || input.rating! < 1 || input.rating! > 5 || body.length < 10 || body.length > 1500) {
      return reply(400, "Select a rating and enter 10 to 1500 characters.");
    }
    const buyer = await verifiedBuyer(readReviewReceipt(String(input.receipt || "")), code);
    if (!buyer) return reply(403, "We could not verify this purchase on this device.");
    await storeRequest("product_reviews", "POST", { product_code: code, body, rating: input.rating, buyer_key: buyer });
    return reply(201, "Thank you. Your review is awaiting moderation.");
  } catch (error) {
    if (error instanceof Error && error.message === "Store request failed: 409") return reply(409, "You have already reviewed this product.");
    return reply(503, "Reviews are temporarily unavailable.");
  }
}
