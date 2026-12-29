import { refreshPurchaseCatalog } from "../catalog/live.js";
import { readEnv, sendJson } from "../checkout/_shared.js";

export const config = { maxDuration: 120 };

export default async function handler(
  req: { method?: string; headers?: { authorization?: string } },
  res: Parameters<typeof sendJson>[0],
) {
  res.setHeader("Cache-Control", "no-store");
  const secret = readEnv("CRON_SECRET");
  if (req.method !== "GET" || !secret || req.headers?.authorization !== "Bearer " + secret) {
    return sendJson(res, 401, { message: "Unauthorized." });
  }
  try {
    const { updatedAt, items } = await refreshPurchaseCatalog();
    const pending = items.filter(item => item.pendingSupplierCheck).length;
    const counts = { updatedAt, products: items.length, pending };
    if (pending) console.warn("Supplier confirmation pending", counts);
    return sendJson(res, pending ? 503 : 200, counts);
  } catch {
    return sendJson(res, 503, { message: "Stock refresh failed. Check supplier and cache logs." });
  }
}
