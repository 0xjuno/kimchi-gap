// Shared types between the snapshot builder (Node) and the web app (browser).
import type { KoreaLeg } from "./book.js";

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
  /** 24h volume in units of the base coin, as Coingecko reports it. */
  volume_24h_base: number | null;
  /** 24h volume in KRW: base volume times last KRW price (our product, not a Coingecko field). */
  volume_24h_krw: number | null;
  /** Coingecko's converted 24h volume in USD. */
  volume_24h_usd_cg: number | null;
  /** Coingecko ticker depth: USD it takes to move the price 2% down (bids) and up (asks). */
  depth_down_2pct_usd: number | null;
  depth_up_2pct_usd: number | null;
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
  /** Selling these tokens into the Upbit KRW bids and buying USDT at the KRW-USDT asks, after taker fees. */
  korea?: KoreaLeg | null;
}

export interface OnchainQuote {
  decimals: number | null;
  /** Reference onchain price: the token's price in the chosen pool (price_source "pool"), else the aggregate token price. */
  price_usd: number | null;
  price_source: "pool" | "token";
  /** Sum of reserves across pools as reported; can be inflated by pools with fake reserves. Display only. */
  total_reserve_usd: number | null;
  /** Reserve of the chosen pool. This is what the thin-liquidity flag uses. */
  pool_reserve_usd: number | null;
  volume_24h_usd: number | null;
  /** Chosen pool: highest 24h volume among pools paired with USDC, USDT or SOL. */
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
  | "price_disagrees"
  | "upbit_warning"
  | "upbit_caution"
  | "bithumb_deposit_off"
  | "bithumb_withdraw_off"
  | "upbit_status_unknown"
  | "bithumb_status_unknown"
  | "stablecoin"
  | "native_elsewhere";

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
  /** Other chains Coingecko lists a contract for (coins/list platforms). */
  other_chains: string[];
  /**
   * Same-moment premium: Upbit order-book mid (token and KRW-USDT) against the Solana mid of a $1k
   * Jupiter round trip, read seconds apart. The ticker premiums above carry Coingecko's ticker time,
   * often several minutes old.
   */
  fresh?: FreshPremium | null;
  /** Reverse paper trade at $10k: USDT sold for KRW, token bought at the Upbit asks, sold on Solana via Jupiter for USDC. */
  reverse?: ReverseLeg | null;
  /** Native chain per Coingecko /coins/{id} asset_platform_id (null: the coin is a chain's own asset); undefined when not looked up. */
  native_platform?: string | null;
}

export interface SourceNote {
  name: string;
  url: string;
  as_of: string;
  ok: boolean;
  note?: string;
}

export interface Alert {
  kind: "premium" | "net";
  coin_id: string;
  symbol: string;
  exchange: ExchangeId;
  value_pct: number;
  as_of: string;
  text: string;
  flags: Flag[];
}

export interface HistoryPoint {
  t: string;
  fx: number | null;
  usdt: number | null;
  dollar_premium_pct: number | null;
  /** coin_id -> Upbit vs Solana onchain premium on the USDT basis, percent. */
  premium: Record<string, number | null>;
  /** The alerts this snapshot raised (same rules as alerts.json), so the board can show past hits. */
  alerts?: { kind: "premium" | "net"; symbol: string; value_pct: number }[];
}

export interface History {
  version: 1;
  max_points: number;
  points: HistoryPoint[];
  /** Operational notes, e.g. when the live history could not be fetched and the series continued from a local file. */
  notes?: string[];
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

export interface FreshPremium {
  upbit_bid_krw: number;
  upbit_ask_krw: number;
  upbit_mid_krw: number;
  usdt_mid_krw: number;
  jupiter_1k_buy_usd: number;
  /** Price per token when selling the same tokens back to USDC on Jupiter. */
  jupiter_1k_sell_usd: number;
  /** Solana mid: average of the Jupiter $1k buy and sell prices. */
  solana_mid_usd: number;
  /** (Upbit mid / USDT mid) over the Solana mid, percent. */
  premium_pct: number;
  /** Jupiter $1k buy price over the sell-back price, percent: the Solana round-trip spread. */
  roundtrip_spread_pct: number;
  /** Seconds between the Upbit book read and the Jupiter sell-back quote. */
  gap_s: number;
  book_read_at: string;
  quote_as_of: string;
}

export interface ReverseLeg {
  size_usdt: number;
  krw_after_fee: number;
  tokens_bought: number;
  token_avg_krw: number | null;
  usdc_out: number | null;
  route: string | null;
  /** Both Upbit books covered the size and Jupiter returned a route. */
  complete: boolean;
  /** USDC out over USDT in, percent. Null when incomplete. */
  net_pct: number | null;
  /** Seconds between the Upbit book read and the Jupiter sell quote. */
  gap_s: number;
  as_of: string;
}
