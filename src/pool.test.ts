import { test } from "node:test";
import assert from "node:assert/strict";
import { choosePool, suspicious, type JsonApiPool } from "./onchain.js";

const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const TOKEN = "TokenMint1111111111111111111111111111111111";
const XMR = "FakeMonero11111111111111111111111111111111111";

const pool = (addr: string, base: string, quote: string, basePx: string, quotePx: string, reserve: string, vol: string): JsonApiPool => ({
  id: `solana_${addr}`, type: "pool",
  attributes: { address: addr, name: `${base.slice(0, 4)} / ${quote.slice(0, 4)}`, reserve_in_usd: reserve, volume_usd: { h24: vol }, base_token_price_usd: basePx, quote_token_price_usd: quotePx },
  relationships: { dex: { data: { id: "orca" } }, base_token: { data: { id: `solana_${base}` } }, quote_token: { data: { id: `solana_${quote}` } } },
});

test("choosePool skips a pool paired with a non-anchor token even when listed first", () => {
  // Listed first (e.g. by reserve): TOKEN / fake MONERO with a huge reported reserve and a wrong price.
  const pools = [pool("A", TOKEN, XMR, "9.99", "1", "1600000000", "10"), pool("B", TOKEN, USDC, "1.02", "1", "500000", "200000")];
  const c = choosePool(TOKEN, pools)!;
  assert.equal(c.pool.address, "B");
  assert.equal(c.price, 1.02);
});

test("choosePool reads the token's own side when it is the quote token", () => {
  const c = choosePool(TOKEN, [pool("C", SOL, TOKEN, "57.8", "0.5", "300000", "90000")])!;
  assert.equal(c.price, 0.5);
  assert.equal(c.pool.reserve_usd, 300000);
});

test("choosePool falls back to the first pool when nothing is paired with USDC, USDT or SOL", () => {
  const c = choosePool(TOKEN, [pool("D", TOKEN, XMR, "2", "1", "1000", "10")])!;
  assert.equal(c.pool.address, "D");
  assert.equal(choosePool(TOKEN, []), null);
});

test("suspicious: daily volume under 1% of reserve", () => {
  assert.equal(suspicious({ address: "x", name: "x", dex: "x", reserve_usd: 1_000_000, volume_24h_usd: 9_000 }), true);
  assert.equal(suspicious({ address: "x", name: "x", dex: "x", reserve_usd: 1_000_000, volume_24h_usd: 20_000 }), false);
  assert.equal(suspicious({ address: "x", name: "x", dex: "x", reserve_usd: null, volume_24h_usd: 0 }), false);
});
