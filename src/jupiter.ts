// Size impact from Jupiter quotes: what a buy of $1k, $10k, $50k in USDC actually pays per token on
// Solana right now. Public lite API, no key, about 60 calls per minute. Quotes only, never a swap.

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const QUOTE = "https://lite-api.jup.ag/swap/v1/quote";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface JupiterQuote {
  size_usd: number;
  out_tokens: number;
  effective_price_usd: number;
  /** Jupiter's own price impact estimate, percent. */
  jupiter_price_impact_pct: number | null;
  route: string;
  as_of: string;
}

let last = 0;
async function quoteOnce(outputMint: string, amountUsdc: number, inputMint = USDC_MINT, rawAmount?: bigint): Promise<Record<string, unknown> | null> {
  const amount = rawAmount !== undefined ? rawAmount.toString() : String(Math.round(amountUsdc * 1e6));
  const url = `${QUOTE}?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=50&swapMode=ExactIn`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const wait = 1100 - (Date.now() - last);
    if (wait > 0) await sleep(wait);
    last = Date.now();
    // In a browser a custom header would force a CORS preflight; the plain GET is allowed from any origin.
    const res = await fetch(url, { headers: typeof window === "undefined" ? { Accept: "application/json", "User-Agent": "kimchi-gap/0.1" } : { Accept: "application/json" } });
    if (res.status === 429 || res.status >= 500) { await sleep(res.status === 429 ? 15_000 : 3_000); continue; }
    if (res.status === 400 || res.status === 404) return null; // no route for this size
    if (!res.ok) throw new Error(`jupiter ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }
  return null;
}

/** Quotes for a token at several USDC sizes. decimals is the token's decimals. Missing routes are skipped. */
export async function sizeImpact(mint: string, decimals: number, sizesUsd: number[]): Promise<JupiterQuote[]> {
  if (mint === USDC_MINT) return [];
  const out: JupiterQuote[] = [];
  for (const size of sizesUsd) {
    const q = await quoteOnce(mint, size);
    if (!q) continue;
    const outAmount = Number(q.outAmount);
    if (!(outAmount > 0)) continue;
    const tokens = outAmount / 10 ** decimals;
    const plan = (q.routePlan as { swapInfo?: { label?: string } }[] | undefined) ?? [];
    out.push({
      size_usd: size, out_tokens: tokens, effective_price_usd: size / tokens,
      jupiter_price_impact_pct: q.priceImpactPct !== undefined ? Number(q.priceImpactPct) * 100 : null,
      route: plan.map((p) => p.swapInfo?.label ?? "?").join(" > ") || "direct",
      as_of: new Date().toISOString(),
    });
  }
  return out;
}

export interface JupiterSell { tokens_in: number; usdc_out: number; route: string; as_of: string }

/** Sell quote: `tokens` of the mint for USDC (ExactIn). Null when there is no route. */
export async function sellQuote(mint: string, decimals: number, tokens: number): Promise<JupiterSell | null> {
  if (mint === USDC_MINT || !(tokens > 0)) return null;
  const raw = BigInt(Math.floor(tokens * 10 ** Math.min(decimals, 12))) * 10n ** BigInt(Math.max(decimals - 12, 0));
  const q = await quoteOnce(USDC_MINT, 0, mint, raw);
  if (!q) return null;
  const out = Number(q.outAmount) / 1e6;
  if (!(out > 0)) return null;
  const plan = (q.routePlan as { swapInfo?: { label?: string } }[] | undefined) ?? [];
  return { tokens_in: tokens, usdc_out: out, route: plan.map((p) => p.swapInfo?.label ?? "?").join(" > ") || "direct", as_of: new Date().toISOString() };
}
