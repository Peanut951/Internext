import { randomUUID } from "node:crypto";
import { getSessionFromRequest } from "./auth/_shared.js";
import { parseJsonBody, readEnv, sendJson } from "./checkout/_shared.js";
import { eq, isUuid, storeRequest } from "./_storefront.js";

type ReminderInput = { consent?: boolean; cart?: Array<{code: string; qty: number}> };
export const remindersEnabled = () => readEnv("CART_REMINDERS_ENABLED") === "true" &&
  readEnv("POWER_AUTOMATE_CART_REMINDER_WEBHOOK_URL").startsWith("https://");

export async function updateReminderPayment(email: string, sessionId?: string) {
  if (!email || !remindersEnabled()) return;
  const filter = "cart_reminders?state=eq.pending&email=" + eq(email.toLowerCase().trim());
  await storeRequest(filter, "PATCH", {
    updated_at: new Date().toISOString(),
    ...(sessionId ? { stripe_session: sessionId } : { state: "cancelled", cart: [], stripe_session: null }),
  });
}

export default async function handler(
  req: { method?: string; url?: string; headers?: { cookie?: string; "content-type"?: string }; body?: string | ReminderInput },
  res: Parameters<typeof sendJson>[0],
) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  const url = new URL(req.url || "/", "https://www.internext.com.au");
  const token = url.searchParams.get("unsubscribe") || "";
  try {
    if (token && isUuid(token)) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      if (req.method === "GET") {
        res.end('<title>Internext</title><h1>Internext cart reminders</h1><form method="post"><button>Unsubscribe from cart reminders</button></form>');
        return;
      }
      if (req.method === "POST") {
        await storeRequest("cart_reminders?token=" + eq(token), "PATCH", {
          state: "unsubscribed", cart: [], stripe_session: null, updated_at: new Date().toISOString(),
        });
        res.end("<title>Internext</title><p>Cart reminders have been turned off.</p>");
        return;
      }
    }
    const email = getSessionFromRequest(req)?.email?.trim().toLowerCase();
    if (!email || !remindersEnabled()) return sendJson(res, 200, { enabled: false });
    const filter = "cart_reminders?email=" + eq(email);
    const [existing] = await storeRequest(filter + "&select=id,state,cart,updated_at");
    if (req.method === "GET") {
      const active = existing?.state === "pending";
      const resume = url.searchParams.has("resume") && existing?.state === "sent";
      return sendJson(res, 200, { enabled: true, active, cart: resume ? existing.cart : undefined });
    }
    if (req.method !== "POST" || !req.headers?.["content-type"]?.startsWith("application/json")) {
      return sendJson(res, 405, { enabled: false });
    }
    const input = parseJsonBody<ReminderInput>(req.body);
    if (input?.consent === false) {
      await updateReminderPayment(email);
      return sendJson(res, 200, { enabled: true, active: false });
    }
    const cart = input?.cart;
    if (input?.consent !== true || !Array.isArray(cart) || !cart.length || cart.length > 100 ||
      !cart.every(p => typeof p?.code === "string" && p.code.length && p.code.length <= 150 &&
        Number.isInteger(p.qty) && p.qty > 0 && p.qty <= 9999)) {
      return sendJson(res, 400, { enabled: false });
    }
    if (existing && (existing.state === "sending" || (existing.state === "sent" &&
      Date.now() - Date.parse(existing.updated_at) < 86400000))) return sendJson(res, 429, { enabled: false });
    const now = new Date().toISOString();
    const row = {
      email, cart: cart.map(({code, qty}) => ({ code, qty })), state: "pending",
      stripe_session: null, token: randomUUID(), consent_at: now, updated_at: now,
      due_at: new Date(Date.now() + 4 * 3600000).toISOString(),
    };
    if (existing) await storeRequest(filter + "&state=" + eq(existing.state), "PATCH", row);
    else await storeRequest("cart_reminders", "POST", row);
    return sendJson(res, 200, { enabled: true, active: true });
  } catch {
    return sendJson(res, 503, { enabled: false, message: "Cart reminders are unavailable." });
  }
}
