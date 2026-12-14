// Solana onchain quotes. With a Coingecko key the /onchain endpoints are used; without one the
// GeckoTerminal public API (same data, same JSON:API shape, 30 calls per minute) stands in so a
// judge can run the snapshot keyless. The source is recorded on every quote.
//
// Reference price: the aggregate token price can follow a pool with a fake reserve (SOL's reported
// top pool by reserve was a MONERO / SOL pool), so each token's pools are listed by 24h volume and
// the first pool paired with USDC, USDT or SOL is chosen; the token's price in that pool is the
// reference, and that pool's reserve is what the thin-liquidity flag looks at.
import type { CoingeckoClient } from "./coingecko.js";
import type { OnchainQuote, TopPool } from "./types.js";

const GT_PUBLIC = "https://api.geckoterminal.com/api/v2";
const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const ANCHORS = new Set([USDC, USDT, WSOL]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface JsonApiPool {
  id: string; type: string;
  attributes: { address: string; name: string; reserve_in_usd?: string; volume_usd?: { h24?: string }; base_token_price_usd?: string | null; quote_token_price_usd?: string | null };
  relationships?: { dex?: { data?: { id: string } }; base_token?: { data?: { id: string } }; quote_token?: { data?: { id: string } } };
}
interface JsonApiToken { id: string; type: string; attributes: { address: string; symbol?: string; decimals?: number | null; price_usd?: string | null; total_reserve_in_usd?: string | null; volume_usd?: { h24?: string | null } }; relationships?: { top_pools?: { data?: { id: string }[] } } }
interface MultiTokenResponse { data?: JsonApiToken[]; included?: JsonApiPool[] }
interface PoolsResponse { data?: JsonApiPool[] }

let gtLast = 0;
async function gtGet<T>(path: string): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    // Public limit is nominally 30 per minute, but 2.6 s between calls still drew 18 rate limits per
    // snapshot (2026-12-12), so keyless pacing is 4 s. With a Coingecko key the onchain endpoints are used instead.
    const wait = 4000 - (Date.now() - gtLast);
    if (wait > 0) await sleep(wait);
    gtLast = Date.now();
    const res = await fetch(GT_PUBLIC + path, { headers: { Accept: "application/json;version=20230302", "User-Agent": "kimchi-gap/0.1" } });
    if (res.status === 429 || res.status >= 500) {
      console.error(`geckoterminal ${res.status} ${path.slice(0, 60)} -> waiting ${res.status === 429 ? 31 : 5}s (attempt ${attempt + 1})`);
      await sleep(res.status === 429 ? 31_000 : 5_000);
      continue;
    }
    if (!res.ok) throw new Error(`geckoterminal ${res.status} ${path}`);
    return (await res.json()) as T;
  }
  throw new Error(`geckoterminal gave up on ${path}`);
}

const num = (v: string | number | null | undefined): number | null => (v === null || v === undefined || v === "" ? null : Number(v));
const mintOf = (id: string | undefined): string => (id ?? "").replace(/^solana_/, "");

/** Pools of one token, highest 24h volume first (as the API sorts them). */
async function fetchPools(cg: CoingeckoClient, mint: string): Promise<JsonApiPool[]> {
  const path = `/networks/solana/tokens/${mint}/pools`;
  const d = cg.hasKey
    ? await cg.get<PoolsResponse>(`/onchain${path}`, { sort: "h24_volume_usd_desc", page: 1 })
    : await gtGet<PoolsResponse>(`${path}?sort=h24_volume_usd_desc&page=1`);
  return d.data ?? [];
}

/** Choose the reference pool and the token's price in it. */
export function choosePool(mint: string, pools: JsonApiPool[]): { pool: TopPool; price: number | null } | null {
  const paired = pools.filter((p) => {
    const b = mintOf(p.relationships?.base_token?.data?.id), q = mintOf(p.relationships?.quote_token?.data?.id);
    const other = b === mint ? q : b;
    return (b === mint || q === mint) && ANCHORS.has(other) && other !== mint;
  });
  const p = paired[0] ?? pools[0];
  if (!p) return null;
  const b = mintOf(p.relationships?.base_token?.data?.id);
  const price = b === mint ? num(p.attributes.base_token_price_usd) : num(p.attributes.quote_token_price_usd);
  return {
    pool: { address: p.attributes.address, name: p.attributes.name, dex: p.relationships?.dex?.data?.id ?? "unknown", reserve_usd: num(p.attributes.reserve_in_usd), volume_24h_usd: num(p.attributes.volume_usd?.h24) },
    price,
  };
}

/** A paired pool whose daily volume is under 1% of its reserve is not a market, it is a number. */
export function suspicious(p: TopPool): boolean {
  const r = p.reserve_usd ?? 0, v = p.volume_24h_usd ?? 0;
  return r > 0 && v < r / 100;
}

/**
 * Quotes for many Solana mints. The multi endpoint (chunks of 30, top pools included, ranked by
 * reserve) covers most tokens; only tokens without a sound paired pool there get the per-token
 * pools call (ranked by volume), which keeps keyless runs inside the public rate limit.
 */
export async function fetchOnchainQuotes(cg: CoingeckoClient, mints: string[]): Promise<Map<string, OnchainQuote>> {
  const out = new Map<string, OnchainQuote>();
  const uniq = [...new Set(mints)];
  const source: OnchainQuote["source"] = cg.hasKey ? "coingecko-onchain" : "geckoterminal-public";
  const tokens = new Map<string, JsonApiToken>();
  const included = new Map<string, JsonApiPool>();
  for (let i = 0; i < uniq.length; i += 30) {
    const chunk = uniq.slice(i, i + 30);
    const d = cg.hasKey
      ? await cg.get<MultiTokenResponse>(`/onchain/networks/solana/tokens/multi/${chunk.join(",")}`, { include: "top_pools" })
      : await gtGet<MultiTokenResponse>(`/networks/solana/tokens/multi/${chunk.join(",")}?include=top_pools`);
    for (const t of d.data ?? []) tokens.set(t.attributes.address, t);
    for (const p of d.included ?? []) if (p.type === "pool") included.set(p.id, p);
  }
  let fallbacks = 0;
  for (const mint of uniq) {
    const t = tokens.get(mint);
    if (!t) continue;
    const a = t.attributes;
    const own = (t.relationships?.top_pools?.data ?? []).map((r) => included.get(r.id)).filter((p): p is JsonApiPool => !!p);
    let chosen = choosePool(mint, own);
    const paired = chosen && (() => { const b = mintOf(own.find((p) => p.attributes.address === chosen!.pool.address)?.relationships?.base_token?.data?.id); const q = mintOf(own.find((p) => p.attributes.address === chosen!.pool.address)?.relationships?.quote_token?.data?.id); return ANCHORS.has(b === mint ? q : b); })();
    if (!chosen || !paired || suspicious(chosen.pool)) {
      fallbacks++;
      try { chosen = choosePool(mint, await fetchPools(cg, mint)) ?? chosen; } catch (e) { console.error(`[onchain] pools failed for ${mint}: ${String(e)}`); }
    }
    const tokenPrice = num(a.price_usd);
    out.set(mint, {
      decimals: a.decimals ?? null,
      price_usd: chosen?.price ?? tokenPrice,
      price_source: chosen?.price ? "pool" : "token",
      total_reserve_usd: num(a.total_reserve_in_usd),
      pool_reserve_usd: chosen?.pool.reserve_usd ?? null,
      volume_24h_usd: num(a.volume_usd?.h24),
      top_pool: chosen?.pool ?? null,
      source, as_of: new Date().toISOString(),
    });
  }
  console.error(`[onchain] per-token pool lookups ${fallbacks} of ${uniq.length}`);
  return out;
}

export interface OhlcvRow { t: number; o: number; h: number; l: number; c: number; v: number }

/** Pool OHLCV. timeframe: day | hour | minute; aggregate e.g. 1, 4, 12 for hour. before is unix seconds. */
export async function fetchPoolOhlcv(cg: CoingeckoClient, pool: string, timeframe: "day" | "hour" | "minute", opts: { aggregate?: number; before?: number; limit?: number; currency?: "usd" | "token"; token?: string } = {}): Promise<OhlcvRow[]> {
  const q = new URLSearchParams();
  if (opts.aggregate) q.set("aggregate", String(opts.aggregate));
  if (opts.before) q.set("before_timestamp", String(opts.before));
  q.set("limit", String(opts.limit ?? 1000));
  q.set("currency", opts.currency ?? "usd");
  // Name the token: without it the API charts the pool's base token, which is wrong for a SOL / XYZ pool.
  if (opts.token) q.set("token", opts.token);
  type R = { data?: { attributes?: { ohlcv_list?: number[][] } } };
  const d = cg.hasKey
    ? await cg.get<R>(`/onchain/networks/solana/pools/${pool}/ohlcv/${timeframe}`, Object.fromEntries(q))
    : await gtGet<R>(`/networks/solana/pools/${pool}/ohlcv/${timeframe}?${q.toString()}`);
  const rows = d.data?.attributes?.ohlcv_list ?? [];
  return rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v })).sort((a, b) => a.t - b.t);
}
