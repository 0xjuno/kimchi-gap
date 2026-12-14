// Sell where? For a balance the user actually holds: what selling it in Korea (Upbit KRW bids, then
// USDT at the KRW-USDT asks) returns against selling it on Solana (a Jupiter quote to USDC), both read
// live and seconds apart. Pure comparison plus the two public reads; nothing is signed or sent.
import { sellIntoBids, buyWithQuote, upbitBooks, type Book } from "./book.js";
import { sellQuote } from "./jupiter.js";
import { COSTS } from "./costs.js";

export interface KoreaSale { usdt: number; sell_avg_krw: number | null; usdt_avg_krw: number | null; complete: boolean; book_as_of: string }
export interface SellWhere {
  amount: number;
  korea: KoreaSale | null;
  solana: { usdc: number; route: string; as_of: string } | null;
  /** Korea over Solana, percent (USDT = USDC at par). Null unless both sides are complete. */
  korea_edge_pct: number | null;
  better: "korea" | "solana" | null;
  read_at: string;
}

/** Korean sale of `amount` tokens from two books, after the taker fee on both trades. */
export function koreaSale(amount: number, tokenBook: Book, usdtBook: Book, feePct = COSTS.cex_taker_pct): KoreaSale {
  const fee = feePct / 100;
  const sell = sellIntoBids(amount, tokenBook.bids);
  const krw = sell.received * (1 - fee);
  const buy = buyWithQuote(krw, usdtBook.asks);
  return { usdt: buy.received * (1 - fee), sell_avg_krw: sell.avg_price, usdt_avg_krw: buy.avg_price, complete: sell.complete && buy.complete, book_as_of: tokenBook.as_of };
}

/** Compare the two sales. */
export function compareSales(amount: number, korea: KoreaSale | null, solana: SellWhere["solana"]): SellWhere {
  const edge = korea && korea.complete && solana && solana.usdc > 0 ? Math.round((korea.usdt / solana.usdc - 1) * 1e4) / 100 : null;
  return { amount, korea, solana, korea_edge_pct: edge, better: edge === null ? null : edge >= 0 ? "korea" : "solana", read_at: new Date().toISOString() };
}

/** Live read: the Upbit books for `market` and KRW-USDT, then a Jupiter sell quote for the same amount. */
export async function sellWhere(market: string, mint: string, decimals: number, amount: number): Promise<SellWhere> {
  let korea: KoreaSale | null = null;
  try {
    const books = await upbitBooks([market, "KRW-USDT"]);
    const tb = books.get(market), ub = books.get("KRW-USDT");
    if (tb && ub) korea = koreaSale(amount, tb, ub);
  } catch { korea = null; }
  let solana: SellWhere["solana"] = null;
  try {
    const q = await sellQuote(mint, decimals, amount);
    if (q) solana = { usdc: q.usdc_out, route: q.route, as_of: q.as_of };
  } catch { solana = null; }
  return compareSales(amount, korea, solana);
}
