// Headline numbers of a snapshot, so every number quoted in the README can be re-derived from the
// committed data: npm run summary [path/to/latest.json]
import { readFileSync } from "node:fs";
import { paperResult, reversePaper, alertPremium } from "./paper.js";
import { ALERT } from "./costs.js";
import type { Snapshot, TokenRow } from "./types.js";

const path = process.argv[2] ?? "web/public/data/latest.json";
const s = JSON.parse(readFileSync(path, "utf8")) as Snapshot;
const median = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); const m = a.length >> 1; return a.length ? (a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) : null; };
const prem = (t: TokenRow, basis: "fx" | "usdt_upbit") => t.premiums.find((p) => p.exchange === "upbit" && p.vs === "onchain" && p.basis === basis)?.pct ?? null;
const r2 = (x: number | null) => (x === null ? "n/a" : (Math.round(x * 100) / 100).toFixed(2));

const upbitRows = s.tokens.filter((t) => !t.flags.includes("stablecoin") && prem(t, "fx") !== null && prem(t, "usdt_upbit") !== null);
const pooled = upbitRows.filter((t) => !t.flags.includes("thin_liquidity") && !t.flags.includes("no_onchain") && !t.flags.includes("mismatch_suspect"));
const kr = s.tokens.flatMap((t) => t.quotes);
const paper = pooled.map((t) => paperResult(t, ALERT.size_usd));

console.log(`snapshot ${s.generated_at} (${new Date(Date.parse(s.generated_at) + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " ")} KST)`);
console.log(`dollar basis A (FX) ${s.basis.fx_krw_per_usd?.toFixed(2)} KRW/USD, basis B (Upbit USDT) ${s.basis.usdt_krw_upbit} KRW, dollar premium ${r2(s.basis.usdt_premium_pct_upbit)}%`);
console.log(`Solana tokens with a KRW market ${s.tokens.length}; KRW tickers ${kr.length}, of which Coingecko is_anomaly ${kr.filter((q) => q.is_anomaly).length}`);
console.log(`median Upbit premium vs Solana onchain, ${upbitRows.length} non-stablecoin tokens: FX basis ${r2(median(upbitRows.map((t) => prem(t, "fx")!)))}%, USDT basis ${r2(median(upbitRows.map((t) => prem(t, "usdt_upbit")!)))}%`);
console.log(`  of which ${pooled.length} with a chosen pool >= $100k and no mismatch: FX basis ${r2(median(pooled.map((t) => prem(t, "fx")!)))}%, USDT basis ${r2(median(pooled.map((t) => prem(t, "usdt_upbit")!)))}%`);
console.log(`paper result at $${ALERT.size_usd.toLocaleString()} (Upbit books, after fees) among those ${pooled.length}: counted ${paper.filter((p) => p.net !== null).length}, positive ${paper.filter((p) => (p.net ?? -1) >= 0).length}, median ${r2(median(paper.filter((p) => p.net !== null).map((p) => p.net!)))}%`);
const why = new Map<string, number>();
for (const p of paper) if (p.net === null) { const k = (p.why ?? "n/a").split(":")[0]; why.set(k, (why.get(k) ?? 0) + 1); }
console.log(`  not counted: ${[...why].map(([k, v]) => `${k} ${v}`).join(", ") || "none"}`);
const fresh = pooled.filter((t) => t.fresh).map((t) => t.fresh!.premium_pct);
const usable = pooled.map((t) => alertPremium(t, s.generated_at)).filter((p) => p && p.kind === "book").map((p) => p!.pct);
console.log(`same-moment premium (Upbit book mid vs Solana mid from a $1k Jupiter round trip) for ${fresh.length} of the ${pooled.length}: median ${r2(median(fresh))}%, beyond ±1% ${usable.filter((x) => Math.abs(x) >= 1).length} (round trip within 2%: ${usable.length})`);
const rev = pooled.map((t) => reversePaper(t));
console.log(`reverse paper result at $${ALERT.size_usd.toLocaleString()} (USDT to KRW, token at Upbit asks, Jupiter sell): counted ${rev.filter((p) => p.net !== null).length}, positive ${rev.filter((p) => (p.net ?? -1) >= 0).length}, median ${r2(median(rev.filter((p) => p.net !== null).map((p) => p.net!)))}%`);
