// Minimal Coingecko API client: host and header by key tier, polite rate limiting, 429 retry.
// Keyless use hits the public host with a very low limit, enough for one snapshot while a key is pending.

export type Tier = "keyless" | "demo" | "pro";

export interface CoingeckoClient {
  tier: Tier;
  baseUrl: string;
  hasKey: boolean;
  calls: number;
  get<T = unknown>(path: string, params?: Record<string, string | number | boolean | undefined>): Promise<T>;
}

const HOSTS: Record<Tier, string> = {
  keyless: "https://api.coingecko.com/api/v3",
  demo: "https://api.coingecko.com/api/v3",
  pro: "https://pro-api.coingecko.com/api/v3",
};

// Minimum gap between calls per tier. Public keyless is roughly 5 to 15 per minute and a 429 costs
// a 65 second wait, so keyless pacing is slow on purpose (measured 2026-12-12: 2.6 s still drew 429s).
// Demo is 30 per minute. Analyst (pro host) is 500 per minute.
const MIN_GAP_MS: Record<Tier, number> = { keyless: 6500, demo: 2100, pro: 150 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createCoingecko(env: NodeJS.ProcessEnv = process.env): CoingeckoClient {
  const key = (env.COINGECKO_API_KEY ?? "").trim();
  const tierEnv = (env.COINGECKO_API_TIER ?? "demo").trim().toLowerCase();
  const tier: Tier = !key ? "keyless" : tierEnv === "pro" ? "pro" : "demo";
  const baseUrl = HOSTS[tier];
  const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "kimchi-gap/0.1 (snapshot builder)" };
  if (tier === "demo") headers["x-cg-demo-api-key"] = key;
  if (tier === "pro") headers["x-cg-pro-api-key"] = key;
  let lastCall = 0;
  const client: CoingeckoClient = {
    tier,
    baseUrl,
    hasKey: !!key,
    calls: 0,
    async get<T>(path: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
      const url = new URL(baseUrl + path);
      for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
      for (let attempt = 0; attempt < 6; attempt++) {
        const wait = MIN_GAP_MS[tier] - (Date.now() - lastCall);
        if (wait > 0) await sleep(wait);
        lastCall = Date.now();
        client.calls++;
        const res = await fetch(url, { headers });
        if (res.status === 429 || res.status >= 500) {
          const backoff = res.status === 429 ? (tier === "pro" ? 2_000 : 65_000) : 5_000 * (attempt + 1);
          console.error(`coingecko ${res.status} ${path} -> waiting ${backoff / 1000}s (attempt ${attempt + 1})`);
          await sleep(backoff);
          continue;
        }
        if (!res.ok) throw new Error(`coingecko ${res.status} ${path}: ${(await res.text()).slice(0, 200)}`);
        return (await res.json()) as T;
      }
      throw new Error(`coingecko gave up on ${path}`);
    },
  };
  return client;
}

// Typed helpers for the endpoints the snapshot uses.

export interface CoinListItem { id: string; symbol: string; name: string; platforms?: Record<string, string> }

export async function coinsListWithPlatforms(cg: CoingeckoClient): Promise<CoinListItem[]> {
  return cg.get<CoinListItem[]>("/coins/list", { include_platform: true });
}

export interface RawTicker {
  base: string; target: string; last: number; volume: number;
  converted_last?: { usd?: number; krw?: number }; converted_volume?: { usd?: number };
  trust_score?: string | null; is_anomaly?: boolean; is_stale?: boolean;
  cost_to_move_up_usd?: number | null; cost_to_move_down_usd?: number | null;
  timestamp?: string | null; last_fetch_at?: string | null; trade_url?: string | null; coin_id?: string; target_coin_id?: string;
}

/** All tickers of an exchange whose quote currency is KRW. Pages until a short page. */
export async function exchangeKrwTickers(cg: CoingeckoClient, exchangeId: string): Promise<RawTicker[]> {
  const out: RawTicker[] = [];
  for (let page = 1; page <= 15; page++) {
    const d = await cg.get<{ tickers?: RawTicker[] }>(`/exchanges/${exchangeId}/tickers`, { page, include_exchange_logo: false, depth: true });
    const t = d.tickers ?? [];
    out.push(...t);
    if (t.length < 100) break;
  }
  return out.filter((t) => t.target === "KRW");
}

export async function simplePrice(cg: CoingeckoClient, ids: string[], vs: string[]): Promise<Record<string, Record<string, number>>> {
  const out: Record<string, Record<string, number>> = {};
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const d = await cg.get<Record<string, Record<string, number>>>("/simple/price", {
      ids: chunk.join(","), vs_currencies: vs.join(","), include_last_updated_at: true,
    });
    Object.assign(out, d);
  }
  return out;
}

export interface ExchangeRates { rates: Record<string, { name: string; unit: string; value: number; type: string }> }

/** KRW per USD derived from the BTC-based exchange_rates table. */
export async function fxKrwPerUsd(cg: CoingeckoClient): Promise<{ krwPerUsd: number | null; asOf: string }> {
  const d = await cg.get<ExchangeRates>("/exchange_rates");
  const krw = d.rates?.krw?.value;
  const usd = d.rates?.usd?.value;
  return { krwPerUsd: krw && usd ? krw / usd : null, asOf: new Date().toISOString() };
}
