import { test } from "node:test";
import assert from "node:assert/strict";
import { sellIntoBids, buyWithQuote, koreaLeg, type Book } from "./book.js";
import { paperResult, reversePaper, alertPremium } from "./paper.js";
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

test("alerts: same-moment premium first, last trade only when recent, net only when the paper result counts", () => {
  const fresh = { upbit_bid_krw: 1, upbit_ask_krw: 1, upbit_mid_krw: 1, usdt_mid_krw: 1, jupiter_1k_buy_usd: 1, jupiter_1k_sell_usd: 1, solana_mid_usd: 1, premium_pct: 1.5, roundtrip_spread_pct: 0.5, gap_s: 1, book_read_at: "", quote_as_of: "" };
  const at = (iso: string) => ({ ...row().quotes[0], ticker_timestamp: iso });
  const s = { generated_at: "2026-12-13T03:00:00Z", basis: {}, tokens: [
    row({ fresh }),
    row({ coin_id: "y", symbol: "Y", flags: ["native_elsewhere"], other_chains: ["base"], native_platform: "base", quotes: [at("2026-12-13T02:58:00Z")] }),
    row({ coin_id: "z", symbol: "Z", quotes: [at("2026-12-13T02:30:00Z")] }),
  ] } as unknown as Snapshot;
  const a = buildAlerts(s);
  assert.deepEqual(a.map((x) => `${x.kind}:${x.symbol}`).sort(), ["net:X", "net:Z", "premium:X", "premium:Y"]);
  assert.match(a.find((x) => x.kind === "premium" && x.symbol === "X")!.text, /book mid/);
  assert.match(a.find((x) => x.symbol === "Y")!.text, /native chain as base/);
});

test("reversePaper: counts only complete, deliverable, close in time", () => {
  const rev = { size_usdt: 10_000, krw_after_fee: 1, tokens_bought: 1, token_avg_krw: 1, usdc_out: 10_050, route: "r", complete: true, net_pct: 0.5, gap_s: 3, as_of: "" };
  assert.equal(reversePaper(row({ reverse: rev })).net, 0.5);
  assert.equal(reversePaper(row({ reverse: { ...rev, gap_s: 500 } })).net, null);
  assert.equal(reversePaper(row({ reverse: { ...rev, complete: false, net_pct: null } })).why, "Upbit book too thin for this size");
  assert.equal(reversePaper(row({ reverse: rev, flags: ["native_elsewhere"], native_platform: "ethereum" })).net, null);
});

test("alertPremium: a wide Solana round trip raises no premium alert", () => {
  const f = { upbit_bid_krw: 1, upbit_ask_krw: 1, upbit_mid_krw: 1, usdt_mid_krw: 1, jupiter_1k_buy_usd: 1, jupiter_1k_sell_usd: 1, solana_mid_usd: 1, premium_pct: -1.2, roundtrip_spread_pct: 0.4, gap_s: 1, book_read_at: "", quote_as_of: "" };
  assert.equal(alertPremium(row({ fresh: f }), "2026-12-13T03:00:00Z")?.pct, -1.2);
  assert.equal(alertPremium(row({ fresh: { ...f, roundtrip_spread_pct: 13.5 } }), "2026-12-13T03:00:00Z"), null);
  assert.equal(alertPremium(row({ fresh: { ...f, gap_s: 300 } }), "2026-12-13T03:00:00Z"), null);
});

import { koreaSale, compareSales } from "./sellwhere.js";
test("sell where: Korea walks the bids then buys USDT at the asks, after fees, and compares with the Solana quote", () => {
  const tb = { market: "KRW-X", as_of: "2026-12-14T00:00:00Z", bids: [{ price: 1400, size: 5 }, { price: 1390, size: 10 }], asks: [] };
  const ub = { market: "KRW-USDT", as_of: "2026-12-14T00:00:00Z", bids: [], asks: [{ price: 1400, size: 100 }] };
  const k = koreaSale(10, tb, ub, 0.05);
  // 5 x 1400 + 5 x 1390 = 13,950 KRW, less 0.05%; at 1,400 KRW per USDT, less 0.05%
  const expect = (13950 * 0.9995) / 1400 * 0.9995;
  assert.ok(Math.abs(k.usdt - expect) < 1e-9);
  assert.equal(k.complete, true);
  const c = compareSales(10, k, { usdc: 10, route: "r", as_of: "t" });
  assert.equal(c.better, expect >= 10 ? "korea" : "solana");
  assert.equal(compareSales(100, koreaSale(100, tb, ub, 0.05), { usdc: 99, route: "r", as_of: "t" }).korea_edge_pct, null); // book too thin
});
