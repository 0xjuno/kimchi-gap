// Sanity checks on a snapshot: recompute every premium from the raw fields and compare, check the
// basis is present, flags are consistent, timestamps parse. "The numbers must be right" is the
// judging lens for the Trading track; this is the script that proves it for any snapshot file.
// Usage: tsx src/check-snapshot.ts [path/to/latest.json]
import { readFileSync } from "node:fs";
import type { Snapshot } from "./types.js";
import { COSTS, ALERT } from "./costs.js";
import { koreaLeg } from "./book.js";
import { PRICE_DISAGREE_PCT, referenceVsGlobalPct } from "./rules.js";

const path = process.argv[2] ?? "web/public/data/latest.json";
const s = JSON.parse(readFileSync(path, "utf8")) as Snapshot;
const problems: string[] = [];
const pct = (a: number, b: number) => (a / b - 1) * 100;

if (s.version !== 1) problems.push(`version ${s.version}`);
if (isNaN(new Date(s.generated_at).getTime())) problems.push("generated_at unparsable");
if (!s.basis.fx_krw_per_usd || s.basis.fx_krw_per_usd < 800 || s.basis.fx_krw_per_usd > 2500) problems.push(`fx basis out of range: ${s.basis.fx_krw_per_usd}`);
if (!s.basis.usdt_krw_upbit || s.basis.usdt_krw_upbit < 800 || s.basis.usdt_krw_upbit > 2500) problems.push(`usdt basis out of range: ${s.basis.usdt_krw_upbit}`);
if (s.basis.fx_krw_per_usd && s.basis.usdt_krw_upbit) {
  const dp = pct(s.basis.usdt_krw_upbit, s.basis.fx_krw_per_usd);
  if (Math.abs(dp - (s.basis.usdt_premium_pct_upbit ?? NaN)) > 0.011) problems.push(`dollar premium mismatch ${dp} vs ${s.basis.usdt_premium_pct_upbit}`);
}

let recomputed = 0;
let koreaChecked = 0;
let walked = 0;
for (const t of s.tokens) {
  if (!t.mint || t.mint.length < 32) problems.push(`${t.symbol}: bad mint ${t.mint}`);
  if (!t.quotes.length) problems.push(`${t.symbol}: no quotes`);
  for (const q of t.quotes) {
    if (!(q.last_krw > 0)) problems.push(`${t.symbol}/${q.exchange}: last_krw ${q.last_krw}`);
    if (q.ticker_timestamp && isNaN(new Date(q.ticker_timestamp).getTime())) problems.push(`${t.symbol}/${q.exchange}: bad ticker_timestamp`);
  }
  for (const p of t.premiums) {
    const q = t.quotes.find((x) => x.exchange === p.exchange);
    if (!q) { problems.push(`${t.symbol}: premium for ${p.exchange} without a quote`); continue; }
    const div = p.basis === "fx" ? s.basis.fx_krw_per_usd : s.basis.usdt_krw_upbit;
    const cmp = p.vs === "onchain" ? t.onchain?.price_usd : t.global_usd;
    if (!div || !cmp) { problems.push(`${t.symbol}: premium ${p.basis}/${p.vs} without inputs`); continue; }
    const expect = pct(q.last_krw / div, cmp);
    if (Math.abs(expect - p.pct) > 0.011) problems.push(`${t.symbol}/${p.exchange} ${p.basis}/${p.vs}: stored ${p.pct} recomputed ${expect.toFixed(3)}`);
    recomputed++;
  }
  const hasOnchainPrice = !!t.onchain?.price_usd;
  if (!hasOnchainPrice && !t.flags.includes("no_onchain")) problems.push(`${t.symbol}: no onchain price but no no_onchain flag`);
  if (hasOnchainPrice && t.flags.includes("no_onchain")) problems.push(`${t.symbol}: has onchain price but flagged no_onchain`);
  if (hasOnchainPrice && (t.onchain!.pool_reserve_usd ?? 0) < 100_000 && !t.flags.includes("thin_liquidity")) problems.push(`${t.symbol}: chosen pool reserve ${t.onchain!.pool_reserve_usd} but no thin_liquidity flag`);
  if (hasOnchainPrice && (t.onchain!.pool_reserve_usd ?? 0) >= 100_000 && t.flags.includes("thin_liquidity")) problems.push(`${t.symbol}: chosen pool reserve ${t.onchain!.pool_reserve_usd} but flagged thin_liquidity`);
  for (const q of t.quotes) {
    if (q.volume_24h_base !== null && q.volume_24h_krw !== null && Math.abs(q.volume_24h_base * q.last_krw - q.volume_24h_krw) > 1e-6 * Math.max(1, q.volume_24h_krw)) problems.push(`${t.symbol}/${q.exchange}: volume_24h_krw is not base × last`);
  }
  const big = t.premiums.some((p) => p.vs === "onchain" && p.basis === "fx" && Math.abs(p.pct) > 30);
  if (big !== t.flags.includes("mismatch_suspect")) problems.push(`${t.symbol}: mismatch flag inconsistent`);
  const vg = referenceVsGlobalPct(t.onchain?.price_usd, t.global_usd);
  if ((vg !== null && Math.abs(vg) > PRICE_DISAGREE_PCT && !big) !== t.flags.includes("price_disagrees")) problems.push(`${t.symbol}: price_disagrees flag inconsistent (reference vs global ${vg?.toFixed(2)}%)`);
  if (t.quotes.some((q) => q.is_anomaly) !== t.flags.includes("cg_anomaly")) problems.push(`${t.symbol}: cg_anomaly flag inconsistent`);
  if (((t.other_chains?.length ?? 0) > 0 && t.native_platform !== "solana") !== t.flags.includes("native_elsewhere")) problems.push(`${t.symbol}: native_elsewhere flag inconsistent with other_chains and native_platform`);
  for (const i of t.impact) {
    const k = i.korea;
    if (!k) continue;
    // The Korean leg: net is USDT back over USDC in, and exists only when both books filled the size.
    if (k.complete !== (k.net_pct !== null)) problems.push(`${t.symbol} $${i.size_usd}: net_pct present ${k.net_pct !== null} but complete ${k.complete}`);
    if (k.net_pct !== null && Math.abs((k.usdt_received / i.size_usd - 1) * 100 - k.net_pct) > 0.011) problems.push(`${t.symbol} $${i.size_usd}: net_pct ${k.net_pct} is not usdt_received over size`);
    if (k.sell_avg_krw && k.complete && Math.abs(k.krw_received / (1 - COSTS.cex_taker_pct / 100) - i.out_tokens * k.sell_avg_krw) > 1e-6 * k.krw_received) problems.push(`${t.symbol} $${i.size_usd}: KRW received is not tokens × average bid less the fee`);
    if (i.size_usd === ALERT.size_usd && k.complete && !k.levels) problems.push(`${t.symbol} $${i.size_usd}: counted leg without stored book levels, cannot be walked again`);
    if (k.levels) {
      // Walk the stored levels again: the published result must follow from the books it quotes.
      const again = koreaLeg(i.size_usd, i.out_tokens, { market: "", as_of: k.book_as_of, bids: k.levels.token_bids, asks: [] }, { market: "KRW-USDT", as_of: k.book_as_of, bids: [], asks: k.levels.usdt_asks }, COSTS.cex_taker_pct, i.as_of);
      if (again.complete !== k.complete || Math.abs(again.usdt_received - k.usdt_received) > 1e-6 * Math.max(1, k.usdt_received)) problems.push(`${t.symbol} $${i.size_usd}: walking the stored book levels gives ${again.usdt_received.toFixed(4)} USDT, stored ${k.usdt_received.toFixed(4)}`);
      walked++;
    }
    koreaChecked++;
  }
  const f = t.fresh;
  if (f) {
    const expect = pct(f.upbit_mid_krw / f.usdt_mid_krw, f.solana_mid_usd);
    if (Math.abs(pct(f.jupiter_1k_buy_usd, f.jupiter_1k_sell_usd) - f.roundtrip_spread_pct) > 0.011) problems.push(`${t.symbol}: round-trip spread ${f.roundtrip_spread_pct} is not buy over sell`);
    if (Math.abs((f.jupiter_1k_buy_usd + f.jupiter_1k_sell_usd) / 2 - f.solana_mid_usd) > 1e-9 * f.solana_mid_usd) problems.push(`${t.symbol}: Solana mid is not the average of the Jupiter buy and sell prices`);
    if (Math.abs(expect - f.premium_pct) > 0.011) problems.push(`${t.symbol}: fresh premium ${f.premium_pct} recomputed ${expect.toFixed(3)}`);
    if (Math.abs((f.upbit_bid_krw + f.upbit_ask_krw) / 2 - f.upbit_mid_krw) > 1e-9 * f.upbit_mid_krw) problems.push(`${t.symbol}: fresh mid is not (bid + ask) / 2`);
    koreaChecked++;
  }
  const r = t.reverse;
  if (r) {
    if (r.complete !== (r.net_pct !== null)) problems.push(`${t.symbol}: reverse net present ${r.net_pct !== null} but complete ${r.complete}`);
    if (r.net_pct !== null && r.usdc_out !== null && Math.abs(pct(r.usdc_out, r.size_usdt) - r.net_pct) > 0.011) problems.push(`${t.symbol}: reverse net ${r.net_pct} is not USDC out over USDT in`);
    koreaChecked++;
  }
}
const counts = { tokens: s.tokens.length, with_onchain: s.tokens.filter((t) => !t.flags.includes("no_onchain")).length, cg_anomaly: s.tokens.filter((t) => t.flags.includes("cg_anomaly")).length };
if (counts.tokens !== s.counts.solana_tokens || counts.with_onchain !== s.counts.with_onchain || counts.cg_anomaly !== s.counts.cg_anomaly) problems.push(`counts mismatch ${JSON.stringify(counts)} vs ${JSON.stringify(s.counts)}`);
for (const src of s.sources) if (!src.ok) console.error(`note: source not ok: ${src.name} ${src.note ?? ""}`);

console.log(`${path}: tokens ${s.tokens.length}, premiums recomputed ${recomputed}, Korean legs checked ${koreaChecked}, book walks repeated ${walked}, problems ${problems.length}`);
for (const p of problems) console.log(`  - ${p}`);
process.exit(problems.length ? 1 : 0);
