// Shared types between the snapshot builder (Node) and the web app (browser).

export type ExchangeId = "upbit" | "bithumb";

export interface DollarBasis {
  /** KRW per USD derived from Coingecko /exchange_rates (btc->krw / btc->usd). */
  fx_krw_per_usd: number | null;
  /** KRW per USDT on Upbit KRW-USDT (from Coingecko exchange tickers). */
  usdt_krw_upbit: number | null;
  /** KRW per USDT on Bithumb KRW-USDT (from Coingecko exchange tickers). */
  usdt_krw_bithumb: number | null;
  /** Upbit USDT premium over FX, percent. This is the "dollar premium" every KRW market carries. */
  usdt_premium_pct_upbit: number | null;
  fx_source: string;
  fx_as_of: string;
}

export interface ExchangeQuote {
  exchange: ExchangeId;
  base: string;
  pair: string;
  last_krw: number;
  /** Coingecko's own USD conversion of the KRW price (their FX). */
  converted_usd_cg: number | null;
  volume_24h_krw: number | null;
  volume_24h_usd_cg: number | null;
  is_anomaly: boolean;
  is_stale: boolean;
  trust_score: string | null;
  /** Trade timestamp reported by Coingecko for the ticker. */
  ticker_timestamp: string | null;
  last_fetch_at: string | null;
  trade_url: string | null;
}

export interface TopPool {
  address: string;
  name: string;
  dex: string;
  reserve_usd: number | null;
  volume_24h_usd: number | null;
}

export interface SizeImpact {
  size_usd: number;
  out_tokens: number;
  effective_price_usd: number;
  /** Effective buy price over the onchain reference price, percent. */
  vs_onchain_pct: number | null;
  jupiter_price_impact_pct: number | null;
  route: string;
  as_of: string;
}

export interface OnchainQuote {
  decimals: number | null;
  price_usd: number | null;
  total_reserve_usd: number | null;
  volume_24h_usd: number | null;
  top_pool: TopPool | null;
  source: "coingecko-onchain" | "geckoterminal-public";
  as_of: string;
}

export interface Premium {
  exchange: ExchangeId;
  /** What the KRW price is compared with. */
  vs: "onchain" | "global";
  /** Which dollar the KRW price was converted with. */
  basis: "fx" | "usdt_upbit";
  pct: number;
}

export type Flag =
  | "cg_anomaly"
  | "cg_stale"
  | "thin_liquidity"
  | "no_onchain"
  | "mismatch_suspect"
  | "upbit_warning"
  | "upbit_caution"
  | "bithumb_deposit_off"
  | "bithumb_withdraw_off"
  | "stablecoin";

export interface TokenRow {
  coin_id: string;
  symbol: string;
  name: string;
  mint: string;
  quotes: ExchangeQuote[];
  /** Coingecko global aggregate price (simple/price). */
  global_usd: number | null;
  global_krw: number | null;
  onchain: OnchainQuote | null;
  premiums: Premium[];
  /** Jupiter buy quotes at fixed USDC sizes; empty when the token is thin or unrouted. */
  impact: SizeImpact[];
  flags: Flag[];
}

export interface SourceNote {
  name: string;
  url: string;
  as_of: string;
  ok: boolean;
  note?: string;
}

export interface HistoryPoint {
  t: string;
  fx: number | null;
  usdt: number | null;
  dollar_premium_pct: number | null;
  /** coin_id -> Upbit vs Solana onchain premium on the USDT basis, percent. */
  premium: Record<string, number | null>;
}

export interface History {
  version: 1;
  max_points: number;
  points: HistoryPoint[];
}

export interface Snapshot {
  version: 1;
  generated_at: string;
  basis: DollarBasis;
  tokens: TokenRow[];
  counts: {
    upbit_krw_markets: number;
    bithumb_krw_markets: number;
    solana_tokens: number;
    with_onchain: number;
    cg_anomaly: number;
  };
  sources: SourceNote[];
  attribution: { text: string; url: string };
}
