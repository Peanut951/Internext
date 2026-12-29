import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { getStripeSecretKey, readEnv } from "./checkout/_shared.js";

// Keep payment session IDs out of persistent review links and browser storage.
function key() {
  const secret = readEnv("AUTH_SESSION_SECRET") || getStripeSecretKey();
  if (!secret) throw new Error("Review receipts unavailable");
  return createHash("sha256").update("internext-review:v1:" + secret).digest();
}

export function issueReviewReceipt(session: string) {
  try {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key(), iv);
    const data = cipher.update(JSON.stringify({ session, expires: Date.now() + 90 * 86400000 }));
    return Buffer.concat([iv, data, cipher.final(), cipher.getAuthTag()]).toString("base64url");
  } catch {
    // Optional reviews must never prevent order confirmation.
    return undefined;
  }
}

export function readReviewReceipt(token: string) {
  if (!token || token.length > 512) return "";
  try {
    const data = Buffer.from(token, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key(), data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(-16));
    const result = JSON.parse(Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString());
    return result.expires > Date.now() && typeof result.session === "string" ? result.session : "";
  } catch { return ""; }
}
