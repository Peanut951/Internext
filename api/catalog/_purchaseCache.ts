import { gzipSync, gunzipSync } from "node:zlib";
import type { RuntimeCache } from "@vercel/functions";

type Cache = Pick<RuntimeCache, "get" | "set">;
type Product = { code: string; supplierCode?: string; catalogAliases?: string[] };
type Snapshot<T> = { updatedAt: string; items: T[]; stale?: boolean };
const ttl = 300;
const pack = (value: unknown) => gzipSync(JSON.stringify(value), { level: 1 }).toString("base64");
const unpack = (value: unknown) => {
  if (typeof value !== "string") throw new Error("Incomplete stock snapshot");
  return JSON.parse(gunzipSync(Buffer.from(value, "base64")).toString());
};

export const isRecent = (updatedAt: string, now = Date.now(), maxAge = ttl * 1000) => {
  const age = now - Date.parse(updatedAt);
  return age >= 0 && age < maxAge;
};

// Publish the index last. Readers never mix batches from different supplier runs.
export async function publishSnapshot<T extends Product>(cache: Cache, snapshot: Snapshot<T>) {
  const { updatedAt, items } = snapshot;
  if (snapshot.stale || !items.length || !isRecent(updatedAt)) return;
  const index = new Map<string, number>();
  const version = crypto.randomUUID();
  const parts: string[] = [];
  for (let i = 0; i < items.length; i += 400) {
    const batch = items.slice(i, i + 400);
    const part = parts.length;
    for (const item of batch) {
      for (const code of [item.code, item.supplierCode, ...(item.catalogAliases ?? [])]) {
        if (code?.trim()) index.set(code.trim().toLowerCase(), part);
      }
    }
    parts.push(pack(batch));
  }
  await Promise.all(parts.map((value, part) => cache.set(version + ":" + part, value, { ttl })));
  await cache.set("current", { updatedAt, version, index: pack([...index]) }, { ttl });
}

export async function readSnapshot<T extends Product>(cache: Cache, codes: string[]) {
  const manifest = await cache.get("current") as { updatedAt: string; version: string; index: string } | null;
  if (!manifest || !isRecent(manifest.updatedAt)) return null;
  if (!codes.length) return { updatedAt: manifest.updatedAt, items: [] as T[] };
  const index = new Map<string, number>(unpack(manifest.index));
  const parts = new Set(codes.map(code => index.get(code.trim().toLowerCase())));
  parts.delete(undefined);
  const batches = await Promise.all([...parts].map(async part =>
    unpack(await cache.get(manifest.version + ":" + part)) as T[],
  ));
  if (!isRecent(manifest.updatedAt)) return null;
  return { updatedAt: manifest.updatedAt, items: batches.flat() };
}
