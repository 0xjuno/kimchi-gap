// Paper result shared by the alerts (Node) and the web app (browser): a buy of `size` USDC on Solana,
// the tokens sold into the Upbit KRW bids and the KRW spent on USDT at the KRW-USDT asks, after taker
// fees. Returns why there is no number when there is none, so the screen can say it.
import { COSTS } from "./costs.js";
import type { TokenRow } from "./types.js";

export interface Paper { net: number | null; why: string | null }

export function paperResult(t: TokenRow, size: number): Paper {
  const q = t.impact.find((i) => i.size_usd === size);
  if (!q) return { net: null, why: t.flags.includes("stablecoin") ? "stablecoin" : t.flags.includes("thin_liquidity") ? "pool under $100k" : t.flags.includes("mismatch_suspect") ? "mismatch suspect" : "no Jupiter quote at this size" };
  if (t.flags.includes("native_elsewhere")) return { net: null, why: `Coingecko lists the native chain as ${t.native_platform === undefined ? "unknown" : t.native_platform ?? "its own chain"}: Upbit likely credits deposits there, not on Solana` };
  const k = q.korea;
  if (!k) return { net: null, why: t.quotes.some((x) => x.exchange === "upbit") ? "Upbit book not read" : "no Upbit market" };
  if (!k.complete) return { net: null, why: "Upbit book too thin for this size" };
  if (k.gap_s > COSTS.max_gap_s) return { net: null, why: `quote and book ${k.gap_s}s apart` };
  return { net: k.net_pct, why: null };
}

/** Reverse paper result at the alert size: USDT into KRW, token bought on Upbit, sold on Solana via Jupiter. */
export function reversePaper(t: TokenRow): Paper {
  const r = t.reverse;
  if (!r) return { net: null, why: t.impact.length ? "no reverse quote" : paperResult(t, 1_000).why };
  if (t.flags.includes("native_elsewhere")) return { net: null, why: `Coingecko lists the native chain as ${t.native_platform ?? "its own chain"}: Upbit likely sends withdrawals there, not to Solana` };
  if (!r.complete) return { net: null, why: r.usdc_out === null ? "no Jupiter sell route" : "Upbit book too thin for this size" };
  if (r.gap_s > COSTS.max_gap_s) return { net: null, why: `book and quote ${r.gap_s}s apart` };
  return { net: r.net_pct, why: null };
}

/** Premium to show and alert on: the same-moment book-mid premium when there is one, else the last-trade premium if the trade is recent. */
export function alertPremium(t: TokenRow, generatedAt: string, maxTickerAgeS = 600): { pct: number; kind: "book" | "last"; note: string } | null {
  if (t.fresh) {
    // A Solana mid inside a wide round trip cannot support a 1% call; such a token raises no premium alert.
    if (t.fresh.roundtrip_spread_pct > COSTS.max_roundtrip_spread_pct || t.fresh.gap_s > COSTS.max_gap_s) return null;
    return { pct: t.fresh.premium_pct, kind: "book", note: "Upbit book mid vs Solana mid from a $1k Jupiter round trip, read seconds apart" };
  }
  const q = t.quotes.find((x) => x.exchange === "upbit");
  const p = t.premiums.find((x) => x.exchange === "upbit" && x.vs === "onchain" && x.basis === "usdt_upbit");
  if (!q || !p || !q.ticker_timestamp) return null;
  const age = (Date.parse(generatedAt) - Date.parse(q.ticker_timestamp)) / 1000;
  if (!(age <= maxTickerAgeS)) return null;
  return { pct: p.pct, kind: "last", note: `Coingecko ticker time ${Math.round(age / 60)} min before the snapshot vs Solana pool price` };
}
