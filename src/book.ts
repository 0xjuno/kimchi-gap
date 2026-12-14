// Korean side of the paper result, priced from the live Upbit order books instead of the last trade:
// sell the exact token amount a Jupiter quote returns into the KRW bids, then buy USDT with the KRW
// at the KRW-USDT asks. Pure walking functions (covered by unit tests) plus a small public-API client.

export interface Level { price: number; size: number }
export interface Book { market: string; bids: Level[]; asks: Level[]; /** Upbit's book timestamp: the last change, which can be minutes old on a quiet market. */ as_of: string; /** When this snapshot read the book. */ fetched_at?: string }

export interface Walk {
  /** Quote currency received (sell) or base received (buy). */
  received: number;
  /** Base filled (sell) or quote spent (buy). */
  used: number;
  /** Average price over the filled part. */
  avg_price: number | null;
  /** False when the visible book ran out before the full amount was filled. */
  complete: boolean;
}

/** Sell `qty` of the base into bids (best first). Returns quote received. */
export function sellIntoBids(qty: number, bids: Level[]): Walk {
  let left = qty;
  let received = 0;
  for (const l of bids) {
    if (left <= 0) break;
    const take = Math.min(left, l.size);
    received += take * l.price;
    left -= take;
  }
  const used = qty - Math.max(left, 0);
  return { received, used, avg_price: used > 0 ? received / used : null, complete: left <= 1e-12 * Math.max(qty, 1) };
}

/** Spend `quote` buying the base at asks (best first). Returns base received. */
export function buyWithQuote(quote: number, asks: Level[]): Walk {
  let left = quote;
  let received = 0;
  for (const l of asks) {
    if (left <= 0) break;
    const cost = Math.min(left, l.size * l.price);
    received += cost / l.price;
    left -= cost;
  }
  const used = quote - Math.max(left, 0);
  return { received, used, avg_price: received > 0 ? used / received : null, complete: left <= 1e-9 * Math.max(quote, 1) };
}

export interface KoreaLeg {
  /** Upbit's timestamp of the book (its last change). */
  book_as_of: string;
  /** Seconds between the Jupiter quote and the moment the book was read. */
  gap_s: number;
  sell_avg_krw: number | null;
  krw_received: number;
  usdt_avg_krw: number | null;
  usdt_received: number;
  /** Both books deep enough for the full amount. */
  complete: boolean;
  /** USDT back over USDC in, after taker fees on both Korean trades, percent. Null when incomplete. */
  net_pct: number | null;
  /** The book levels this leg walked (kept at the alert size so the checker can walk them again). */
  levels?: { token_bids: Level[]; usdt_asks: Level[] };
}

/** Korean leg for a buy of `sizeUsd` USDC that returned `tokens` on Solana. feePct is per trade. */
export function koreaLeg(sizeUsd: number, tokens: number, tokenBook: Book, usdtBook: Book, feePct: number, quoteAsOf: string): KoreaLeg {
  const fee = feePct / 100;
  const sell = sellIntoBids(tokens, tokenBook.bids);
  const krw = sell.received * (1 - fee);
  const buy = buyWithQuote(krw, usdtBook.asks);
  const usdt = buy.received * (1 - fee);
  const complete = sell.complete && buy.complete;
  return {
    book_as_of: tokenBook.as_of,
    gap_s: Math.round(Math.abs(Date.parse(tokenBook.fetched_at ?? tokenBook.as_of) - Date.parse(quoteAsOf)) / 1000),
    sell_avg_krw: sell.avg_price, krw_received: krw, usdt_avg_krw: buy.avg_price, usdt_received: usdt,
    complete, net_pct: complete ? Math.round((usdt / sizeUsd - 1) * 1e4) / 100 : null,
  };
}

/** Korean half of the reverse trade: sell `sizeUsdt` USDT into the KRW-USDT bids, buy the token at its asks, after fees. */
export function koreaBuyLeg(sizeUsdt: number, tokenBook: Book, usdtBook: Book, feePct: number): { krw: number; tokens: number; token_avg_krw: number | null; complete: boolean } {
  const fee = feePct / 100;
  const sell = sellIntoBids(sizeUsdt, usdtBook.bids);
  const krw = sell.received * (1 - fee);
  const buy = buyWithQuote(krw, tokenBook.asks);
  return { krw, tokens: buy.received * (1 - fee), token_avg_krw: buy.avg_price, complete: sell.complete && buy.complete };
}

/** Top of book: best bid, best ask and their midpoint. */
export function topOfBook(b: Book): { bid: number | null; ask: number | null; mid: number | null } {
  const bid = b.bids[0]?.price ?? null, ask = b.asks[0]?.price ?? null;
  return { bid, ask, mid: bid !== null && ask !== null ? (bid + ask) / 2 : null };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let last = 0;

/** Upbit public order books (30 levels), no key. https://api.upbit.com/v1/orderbook */
export async function upbitBooks(markets: string[]): Promise<Map<string, Book>> {
  const out = new Map<string, Book>();
  const url = `https://api.upbit.com/v1/orderbook?markets=${markets.join(",")}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const wait = 150 - (Date.now() - last);
    if (wait > 0) await sleep(wait);
    last = Date.now();
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (res.status === 429) { await sleep(1000); continue; }
    if (!res.ok) throw new Error(`upbit orderbook ${res.status}`);
    const d = (await res.json()) as { market: string; timestamp: number; orderbook_units: { ask_price: number; bid_price: number; ask_size: number; bid_size: number }[] }[];
    for (const b of d) {
      out.set(b.market, {
        market: b.market, as_of: new Date(b.timestamp).toISOString(), fetched_at: new Date().toISOString(),
        bids: b.orderbook_units.map((u) => ({ price: u.bid_price, size: u.bid_size })),
        asks: b.orderbook_units.map((u) => ({ price: u.ask_price, size: u.ask_size })),
      });
    }
    return out;
  }
  throw new Error("upbit orderbook 429");
}
