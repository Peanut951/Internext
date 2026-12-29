import { getStripeSecretKey, readEnv, sendJson } from "../checkout/_shared.js";
import { remindersEnabled } from "../cart-reminders.js";
import { eq, storeRequest } from "../_storefront.js";

type Reminder = { id: string; email: string; consent_at: string; token: string; stripe_session: string | null };

async function processReminder(row: Reminder) {
  const filter = "cart_reminders?id=" + eq(row.id) + "&token=" + eq(row.token);
  const orders = await storeRequest("orders?select=id&customer_email=" + eq(row.email) +
    "&created_at=gte." + encodeURIComponent(row.consent_at) + "&limit=1");
  let cancelled = orders.length > 0;
  if (row.stripe_session && !cancelled) {
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions/" + encodeURIComponent(row.stripe_session), {
      headers: { Authorization: "Bearer " + getStripeSecretKey() }, signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return "deferred";
    const status = await r.json();
    if (status.status === "open") return "deferred";
    cancelled = status.status !== "expired" || status.payment_status !== "unpaid";
  }
  // Atomic claim prevents simultaneous cron invocations from sending twice.
  const claimed = await storeRequest(filter + "&state=eq.pending&stripe_session=" +
    (row.stripe_session ? eq(row.stripe_session) : "is.null"), "PATCH", {
      state: cancelled ? "cancelled" : "sending", updated_at: new Date().toISOString(),
    });
  if (!claimed.length || cancelled) return "skipped";
  const cart = "https://www.internext.com.au/cart?resume=1";
  const unsubscribe = "https://www.internext.com.au/api/cart-reminders?unsubscribe=" + row.token;
  const text = "You asked Internext to remind you about your saved cart. Sign in to review current prices and availability.";
  const contact = "Internext Technology Distribution | orders@internext.com.au | 1300 876 398";
  let sent = false;
  try {
    const result = await fetch(readEnv("POWER_AUTOMATE_CART_REMINDER_WEBHOOK_URL"), {
      method: "POST", signal: AbortSignal.timeout(8000), headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "customer_cart_reminder", submittedAt: new Date().toISOString(), source: "internext-cart",
        to: row.email, subject: "Your saved Internext cart", unsubscribe,
        text: [text, cart, contact, "Unsubscribe: " + unsubscribe].join("\n"),
        html: '<p>' + text + '</p><p><a href="' + cart + '">Review my cart</a></p><p>' + contact +
          '</p><p><a href="' + unsubscribe + '">Unsubscribe from cart reminders</a></p>',
      }),
    });
    sent = result.ok;
  } finally {
    await storeRequest(filter + "&state=eq.sending", "PATCH", {
      state: sent ? "sent" : "failed", stripe_session: null, updated_at: new Date().toISOString(),
    });
  }
  return sent ? "sent" : "failed";
}

export default async function handler(
  req: { method?: string; headers?: { authorization?: string } },
  res: Parameters<typeof sendJson>[0],
) {
  const secret = readEnv("CRON_SECRET");
  if (!secret || req.method !== "GET" || req.headers?.authorization !== "Bearer " + secret) {
    return sendJson(res, 401, { message: "Unauthorized." });
  }
  if (!remindersEnabled()) return sendJson(res, 200, { enabled: false });
  const since = (hours: number) => encodeURIComponent(new Date(Date.now() - hours * 3600000).toISOString());
  try {
    await storeRequest("cart_reminders?state=neq.unsubscribed&updated_at=lt." + since(24 * 30), "DELETE", undefined, "return=minimal");
    const due: Reminder[] = await storeRequest("cart_reminders?state=eq.pending&due_at=lte." + since(0) +
      "&consent_at=gte." + since(48) + "&order=due_at.asc&limit=10");
    const outcomes = await Promise.all(due.map(row => processReminder(row).catch(() => "failed")));
    return sendJson(res, outcomes.includes("failed") ? 502 : 200, { outcomes });
  } catch {
    return sendJson(res, 503, { message: "Reminder storage unavailable." });
  }
}
