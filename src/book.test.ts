import { test } from "node:test";
import assert from "node:assert/strict";
import { sellIntoBids, buyWithQuote, koreaLeg, type Book } from "./book.js";
import { paperResult } from "./paper.js";
import { buildAlerts } from "./alerts.js";
import type { Snapshot, TokenRow } from "./types.js";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test("sellIntoBids walks levels best first and reports a partial fill", () => {
  const bids = [{ price: 100, size: 2 }, { price: 99, size: 3 }];
  const w = sellIntoBids(4, bids);
  close(w.received, 2 * 100 + 2 * 99);
  close(w.avg_price!, 398 / 4);
  assert.equal(w.complete, true);
  const thin = sellIntoBids(10, bids);
  assert.equal(thin.complete, false);
  close(thin.used, 5);
});

test("buyWithQuote spends quote at asks best first", () => {
  const asks = [{ price: 1350, size: 10 }, { price: 1351, size: 100 }];
  const w = buyWithQuote(13_500 + 1351 * 5, asks);
  close(w.received, 15);
  assert.equal(w.complete, true);
  assert.equal(buyWithQuote(1e9, asks).complete, false);
});

const book = (market: string, bids: [number, number][], asks: [number, number][], at = "2026-12-13T03:00:10Z"): Book =>
  ({ market, as_of: at, bids: bids.map(([price, size]) => ({ price, size })), asks: asks.map(([price, size]) => ({ price, size })) });

test("koreaLeg: tokens to KRW at bids, KRW to USDT at asks, fees on both trades", () => {
  // 1,000 USDC bought 100 tokens; bids 13,600 KRW deep enough; USDT ask 1,350.
  const k = koreaLeg(1000, 100, book("KRW-X", [[13_600, 1000]], [[13_700, 1000]]), book("KRW-USDT", [[1349, 1e6]], [[1350, 1e6]]), 0.05, "2026-12-13T03:00:00Z");
  const krw = 100 * 13_600 * (1 - 0.0005);
  const usdt = (krw / 1350) * (1 - 0.0005);
  close(k.usdt_received, usdt, 1e-6);
  assert.equal(k.net_pct, Math.round((usdt / 1000 - 1) * 1e4) / 100);
  assert.equal(k.gap_s, 10);
  assert.equal(k.complete, true);
  const thin = koreaLeg(1000, 100, book("KRW-X", [[13_600, 10]], []), book("KRW-USDT", [], [[1350, 1e6]]), 0.05, "2026-12-13T03:00:00Z");
  assert.equal(thin.complete, false);
  assert.equal(thin.net_pct, null);
});

function row(over: Partial<TokenRow> = {}, net = 0.4, gap = 5, complete = true): TokenRow {
  return {
    coin_id: "x", symbol: "X", name: "X", mint: "M",
    quotes: [{ exchange: "upbit", base: "X", pair: "X/KRW", last_krw: 1, converted_usd_cg: null, volume_24h_base: null, volume_24h_krw: null, volume_24h_usd_cg: null, depth_down_2pct_usd: null, depth_up_2pct_usd: null, is_anomaly: true, is_stale: false, trust_score: null, ticker_timestamp: null, last_fetch_at: null, trade_url: null }],
    global_usd: null, global_krw: null,
    onchain: { decimals: 6, price_usd: 1, price_source: "pool", total_reserve_usd: 1e6, pool_reserve_usd: 1e6, volume_24h_usd: 1e6, top_pool: null, source: "geckoterminal-public", as_of: "" },
    premiums: [{ exchange: "upbit", vs: "onchain", basis: "usdt_upbit", pct: 1.5 }],
    impact: [{ size_usd: 10_000, out_tokens: 1, effective_price_usd: 1, vs_onchain_pct: 0, jupiter_price_impact_pct: 0, route: "r", as_of: "",
      korea: { book_as_of: "", gap_s: gap, sell_avg_krw: 1, krw_received: 1, usdt_avg_krw: 1, usdt_received: 1, complete, net_pct: complete ? net : null } }],
    flags: [], other_chains: [], ...over,
  };
}

test("paperResult gates: other chains, thin book, stale pairing", () => {
  assert.equal(paperResult(row(), 10_000).net, 0.4);
  assert.equal(paperResult(row({ flags: ["native_elsewhere"], other_chains: ["ethereum"], native_platform: "ethereum" }), 10_000).net, null);
  assert.match(paperResult(row({ flags: ["native_elsewhere"], other_chains: ["ethereum"], native_platform: "ethereum" }), 10_000).why!, /ethereum/);
  assert.equal(paperResult(row({}, 0.4, 5, false), 10_000).why, "Upbit book too thin for this size");
  assert.equal(paperResult(row({}, 0.4, 600), 10_000).net, null);
  assert.equal(paperResult(row(), 1_000).net, null);
});

test("alerts: premium alert for a liquid token, net alert only when the paper result counts", () => {
  const s = { generated_at: "2026-12-13T03:00:00Z", basis: {}, tokens: [row(), row({ coin_id: "y", symbol: "Y", flags: ["native_elsewhere"], other_chains: ["base"], native_platform: "base" })] } as unknown as Snapshot;
  const a = buildAlerts(s);
  assert.deepEqual(a.map((x) => `${x.kind}:${x.symbol}`).sort(), ["net:X", "premium:X", "premium:Y"]);
  assert.match(a.find((x) => x.symbol === "Y")!.text, /native to base/);
});
