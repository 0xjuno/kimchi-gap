// Cost assumptions for the paper result, shared by the snapshot (alerts) and the web app (detail
// panel and table column). They are assumptions, shown as such on screen with their sources.
export const COSTS = {
  /** Exchange taker fee per trade, percent. */
  cex_taker_pct: 0.05,
  /** Two trades in Korea: token to KRW, then KRW to USDT to compare on the USDT basis. */
  cex_trades: 2,
  cex_fee_source: { text: "Upbit fee guide (KRW market 0.05% per trade)", url: "https://upbit.com/service_center/guide" },
  /** Crossing the Upbit KRW-USDT book once, percent. Our assumption, not a measurement. */
  krw_usdt_spread_pct: 0.1,
  spread_note: "our assumption for crossing the Upbit KRW-USDT book once; measure the live spread before relying on it",
  quote_source: { text: "Jupiter quote API (ExactIn, 50 bps slippage setting)", url: "https://dev.jup.ag/docs/swap-api/get-quote" },
  transfer_note: "The Korean sell price is the last trade, not the bid. Solana transfer fee is negligible; exchange withdrawal fees, transfer time and price moves during transfer are not modeled. Korean exchanges apply travel-rule checks to deposits from external wallets, which can delay or refuse a transfer.",
  get total_pct(): number { return this.cex_taker_pct * this.cex_trades + this.krw_usdt_spread_pct; },
};

/** Alert thresholds. */
export const ALERT = {
  /** Absolute premium on the USDT basis, Upbit vs Solana onchain, percent. */
  premium_abs_pct: 1.0,
  /** Buy size in USDC used for the paper-result alert. */
  size_usd: 10_000,
};
