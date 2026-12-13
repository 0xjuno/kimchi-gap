// Native chain of a coin, from Coingecko /coins/{id} (asset_platform_id). A coin whose native chain is
// not Solana usually has its Upbit deposits credited on that chain, so a Solana-side buy may not be
// deliverable. The native chain almost never changes, so answers are cached in cache/native_platforms.json
// (committed) and only coins missing from the cache are fetched.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { CoingeckoClient } from "./coingecko.js";

export const NATIVE_CACHE = "cache/native_platforms.json";
type Cache = Record<string, string | null>;

export async function nativePlatforms(cg: CoingeckoClient, ids: string[], path = NATIVE_CACHE, log: (s: string) => void = () => {}): Promise<Map<string, string | null>> {
  const cache: Cache = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  let fetched = 0;
  for (const id of ids) {
    if (id in cache) continue;
    try {
      const d = await cg.get<{ asset_platform_id?: string | null }>(`/coins/${id}`, { localization: false, tickers: false, market_data: false, community_data: false, developer_data: false, sparkline: false });
      // null means the coin is its own chain's native asset (e.g. SOL itself).
      cache[id] = d.asset_platform_id ?? null;
      fetched++;
    } catch (e) { log(`native platform for ${id} failed: ${String(e)}`); }
  }
  if (fetched) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(Object.fromEntries(Object.entries(cache).sort()), null, 1) + "\n");
  }
  log(`native platforms: ${ids.length} coins, fetched ${fetched}, cached ${ids.length - fetched}`);
  return new Map(ids.filter((id) => id in cache).map((id) => [id, cache[id]]));
}
