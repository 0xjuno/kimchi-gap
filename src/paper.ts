// Paper result shared by the alerts (Node) and the web app (browser): a buy of `size` USDC on Solana,
// the tokens sold into the Upbit KRW bids and the KRW spent on USDT at the KRW-USDT asks, after taker
// fees. Returns why there is no number when there is none, so the screen can say it.
import { COSTS } from "./costs.js";
import type { TokenRow } from "./types.js";

export interface Paper { net: number | null; why: string | null }

export function paperResult(t: TokenRow, size: number): Paper {
  const q = t.impact.find((i) => i.size_usd === size);
  if (!q) return { net: null, why: t.flags.includes("stablecoin") ? "stablecoin" : t.flags.includes("thin_liquidity") ? "pool under $100k" : t.flags.includes("mismatch_suspect") ? "mismatch suspect" : "no Jupiter quote at this size" };
  if (t.flags.includes("native_elsewhere")) return { net: null, why: `native to ${t.native_platform === undefined ? "an unknown chain" : t.native_platform ?? "its own chain"}: Upbit likely credits deposits there, not on Solana` };
  const k = q.korea;
  if (!k) return { net: null, why: t.quotes.some((x) => x.exchange === "upbit") ? "Upbit book not read" : "no Upbit market" };
  if (!k.complete) return { net: null, why: "Upbit book too thin for this size" };
  if (k.gap_s > COSTS.max_gap_s) return { net: null, why: `quote and book ${k.gap_s}s apart` };
  return { net: k.net_pct, why: null };
}
