// Live cross-check: compare the KRW prices in the snapshot (from Coingecko exchange tickers) with
// Upbit's own public ticker right now, and the dollar basis with Upbit KRW-USDT. Prices move between
// the two reads, so this reports deviations rather than failing on them; it fails only when a
// deviation is beyond TOLERANCE_PCT, which would mean the join to the wrong market, not a move.
// Usage: tsx src/crosscheck.ts [path/to/latest.json] [--n 12]
import { readFileSync } from "node:fs";
import type { Snapshot } from "./types.js";
import { pct, round } from "./premium.js";

const TOLERANCE_PCT = 5;
const args = process.argv.slice(2);
const nIdx = args.indexOf("--n");
const path = args.find((a, i) => !a.startsWith("--") && i !== nIdx + 1) ?? "web/public/data/latest.json";
const n = nIdx >= 0 ? Number(args[nIdx + 1]) || 12 : 12;
const s = JSON.parse(readFileSync(path, "utf8")) as Snapshot;

const rows = s.tokens.filter((t) => t.quotes.some((q) => q.exchange === "upbit")).slice(0, n);
const markets = ["KRW-USDT", ...rows.map((t) => `KRW-${t.quotes.find((q) => q.exchange === "upbit")!.base}`)];
const res = await fetch(`https://api.upbit.com/v1/ticker?markets=${markets.join(",")}`, { headers: { Accept: "application/json" } });
if (!res.ok) { console.error(`upbit ticker ${res.status}`); process.exitCode = 2; throw new Error(`upbit ticker ${res.status}`); }
type T = { market: string; trade_price: number; trade_timestamp: number };
const live = new Map((await res.json() as T[]).map((t) => [t.market, t]));
const now = new Date().toISOString();

let worst = 0;
const out: string[] = [];
const usdt = live.get("KRW-USDT");
if (usdt && s.basis.usdt_krw_upbit) {
  const d = round(pct(s.basis.usdt_krw_upbit, usdt.trade_price));
  worst = Math.max(worst, Math.abs(d));
  out.push(`KRW-USDT basis: snapshot ${s.basis.usdt_krw_upbit} vs Upbit now ${usdt.trade_price} (${d >= 0 ? "+" : ""}${d}%)`);
}
for (const t of rows) {
  const q = t.quotes.find((x) => x.exchange === "upbit")!;
  const l = live.get(`KRW-${q.base}`);
  if (!l) { out.push(`${t.symbol}: KRW-${q.base} not in Upbit ticker response`); worst = Math.max(worst, 100); continue; }
  const d = round(pct(q.last_krw, l.trade_price));
  worst = Math.max(worst, Math.abs(d));
  out.push(`${t.symbol}: snapshot ${q.last_krw} KRW (ticker ${q.ticker_timestamp ?? "n/a"}) vs Upbit now ${l.trade_price} KRW (${new Date(l.trade_timestamp).toISOString()}) ${d >= 0 ? "+" : ""}${d}%`);
}
console.log(`crosscheck at ${now}, snapshot ${s.generated_at}, ${rows.length} Upbit markets + KRW-USDT`);
for (const line of out) console.log(`  ${line}`);
console.log(`worst deviation ${worst}% (tolerance ${TOLERANCE_PCT}%): ${worst <= TOLERANCE_PCT ? "ok" : "FAIL"}`);
// exitCode instead of process.exit: exiting while fetch handles close trips a libuv assertion on Windows Node 24.
process.exitCode = worst <= TOLERANCE_PCT ? 0 : 1;
