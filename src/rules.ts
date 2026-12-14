// One place for the rules that decide which rows a number may be built from.
import type { TokenRow } from "./types.js";

export const THIN_LIQUIDITY_USD = 100_000;
/** Beyond this on the FX basis a premium is almost always a symbol collision or a dead bridged pool. */
export const MISMATCH_PCT = 30;
/** Beyond this the Solana reference price disagrees with Coingecko's own global price for the coin,
 *  so the reference pool is not a fair price (a pool with a fake reserve, a stale pool, a wrong pair). */
export const PRICE_DISAGREE_PCT = 5;

/** A row whose Solana reference price can carry a premium: priced, a pool of at least $100k,
 *  no symbol collision, and a reference price that agrees with Coingecko's global price. */
export function isReference(t: TokenRow): boolean {
  return !t.flags.includes("no_onchain") && !t.flags.includes("thin_liquidity") && !t.flags.includes("mismatch_suspect") && !t.flags.includes("price_disagrees");
}

/** A reference row that is also not a stablecoin: the set the headline, summary and alerts count. */
export function isLiquid(t: TokenRow): boolean {
  return isReference(t) && !t.flags.includes("stablecoin");
}

/** Onchain reference price against Coingecko's global price, percent; null when either is missing. */
export function referenceVsGlobalPct(onchainUsd: number | null | undefined, globalUsd: number | null | undefined): number | null {
  if (!onchainUsd || !globalUsd) return null;
  return (onchainUsd / globalUsd - 1) * 100;
}
