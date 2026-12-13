// Cost assumptions for the paper result, shared by the snapshot (alerts) and the web app (detail
// panel and table column). They are assumptions, shown as such on screen with their sources.
export const COSTS = {
  /** Exchange taker fee per trade, percent. */
  cex_taker_pct: 0.05,
  /** Two trades in Korea: token to KRW, then KRW to USDT to compare on the USDT basis. */
  cex_trades: 2,
  cex_fee_source: { text: "Upbit fee guide (KRW market 0.05% per trade)", url: "https://upbit.com/service_center/guide" },
  book_source: { text: "Upbit public order books (30 levels)", url: "https://api.upbit.com/v1/orderbook?markets=KRW-USDT" },
  quote_source: { text: "Jupiter quote API (ExactIn, 50 bps slippage setting)", url: "https://dev.jup.ag/docs/swap-api/get-quote" },
  transfer_note: "The Korean side walks the visible Upbit bids for the token and the KRW-USDT asks, fetched seconds after the Jupiter quote; the book can move before a real transfer lands. Solana transfer fee is negligible; exchange withdrawal fees, transfer time and price moves during transfer are not modeled. Korean exchanges apply travel-rule checks to deposits from external wallets, which can delay or refuse a transfer.",
  /** Fees only: spreads and depth are measured from the order books, not assumed. */
  get total_pct(): number { return this.cex_taker_pct * this.cex_trades; },
  /** Largest gap allowed between the Jupiter quote and the Upbit book for a paper result to count, seconds. */
  max_gap_s: 120,
  /** Largest Solana round-trip spread (Jupiter $1k buy over sell-back) for the same-moment premium to count, percent. */
  max_roundtrip_spread_pct: 2,
};

/** Alert thresholds. */
export const ALERT = {
  /** Absolute premium on the USDT basis, Upbit vs Solana onchain, percent. */
  premium_abs_pct: 1.0,
  /** Buy size in USDC used for the paper-result alert. */
  size_usd: 10_000,
};
