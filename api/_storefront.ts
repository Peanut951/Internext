import { readEnv } from "./checkout/_shared.js";

export async function storeRequest(path: string, method = "GET", body?: unknown, prefer = "return=representation") {
  const key = readEnv("SUPABASE_SERVICE_ROLE_KEY") || readEnv("SERVICE_ROLE_SECRET_KEY");
  const url = readEnv("SUPABASE_URL") || readEnv("VITE_SUPABASE_URL");
  if (!key || !url) throw new Error("Storage unavailable");
  const response = await fetch(url.replace(/\/$/, "") + "/rest/v1/" + path, {
    method, signal: AbortSignal.timeout(5000),
    headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", Prefer: prefer },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error("Store request failed: " + response.status);
  return response.status === 204 ? [] : response.json();
}

export const eq = (value: string) => "eq." + encodeURIComponent(value);
export const isUuid = (id: string) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id);
