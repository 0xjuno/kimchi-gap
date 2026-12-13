// Alerts: which liquid tokens show a gap worth a look right now. Two kinds: the premium on the USDT
// basis (Upbit vs Solana onchain) beyond a threshold either way, and a positive paper result for a
// $10k buy on Solana sold in Korea after the stated cost assumptions. Written as alerts.json and an
// RSS feed (alerts.xml) next to latest.json so anyone can subscribe without running anything.
// Usage as a CLI: tsx src/alerts.ts [path/to/latest.json]  (rebuilds alerts from an existing snapshot)
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ALERT, COSTS } from "./costs.js";
import { paperResult, reversePaper, alertPremium } from "./paper.js";
import type { Alert, Snapshot, TokenRow } from "./types.js";

const isLiquid = (t: TokenRow) => !t.flags.includes("thin_liquidity") && !t.flags.includes("no_onchain") && !t.flags.includes("mismatch_suspect") && !t.flags.includes("stablecoin");

/** Paper result for the alert size; null when there is no deliverable, fresh, fully filled number (see paper.ts). */
export function paperNetPct(_s: Snapshot, t: TokenRow, size = ALERT.size_usd): number | null {
  return paperResult(t, size).net;
}

export function buildAlerts(s: Snapshot): Alert[] {
  const out: Alert[] = [];
  for (const t of s.tokens) {
    if (!isLiquid(t)) continue;
    const native = t.flags.includes("native_elsewhere") ? `; Coingecko lists the native chain as ${t.native_platform ?? "another chain"}, check Upbit's network` : "";
    const p = alertPremium(t, s.generated_at);
    if (p && Math.abs(p.pct) >= ALERT.premium_abs_pct) {
      out.push({ kind: "premium", coin_id: t.coin_id, symbol: t.symbol, exchange: "upbit", value_pct: p.pct, as_of: s.generated_at,
        text: `${t.symbol} trades ${p.pct >= 0 ? "above" : "below"} its Solana price on Upbit by ${Math.abs(p.pct).toFixed(2)}% (${p.note}; pool reserve $${Math.round(t.onchain?.pool_reserve_usd ?? 0).toLocaleString()}${native})`, flags: t.flags });
    }
    const net = paperNetPct(s, t);
    if (net !== null && net >= 0) {
      out.push({ kind: "net", coin_id: t.coin_id, symbol: t.symbol, exchange: "upbit", value_pct: net, as_of: s.generated_at,
        text: `${t.symbol}: a $${ALERT.size_usd.toLocaleString()} buy on Solana, sold into the Upbit bids and swapped to USDT at the asks, shows +${net.toFixed(2)}% on paper after ${COSTS.total_pct.toFixed(2)}% taker fees`, flags: t.flags });
    }
    const rev = reversePaper(t).net;
    if (rev !== null && rev >= 0) {
      out.push({ kind: "net", coin_id: t.coin_id, symbol: t.symbol, exchange: "upbit", value_pct: rev, as_of: s.generated_at,
        text: `${t.symbol}: $${ALERT.size_usd.toLocaleString()} USDT sold for KRW on Upbit, the token bought at the asks and sold on Solana via Jupiter, shows +${rev.toFixed(2)}% on paper after ${COSTS.total_pct.toFixed(2)}% taker fees`, flags: t.flags });
    }
  }
  out.sort((a, b) => Math.abs(b.value_pct) - Math.abs(a.value_pct));
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function alertsRss(alerts: Alert[], siteUrl: string, generatedAt: string): string {
  const items = alerts.map((a) => `    <item>
      <title>${esc(`${a.kind === "premium" ? "Premium" : "Paper result"} ${a.symbol} ${a.value_pct >= 0 ? "+" : ""}${a.value_pct.toFixed(2)}%`)}</title>
      <link>${esc(`${siteUrl}?token=${a.coin_id}`)}</link>
      <guid isPermaLink="false">${esc(`${a.kind}-${a.coin_id}-${a.as_of}`)}</guid>
      <pubDate>${new Date(a.as_of).toUTCString()}</pubDate>
      <description>${esc(`${a.text}. Flags: ${a.flags.join(", ") || "none"}. Paper numbers under stated assumptions, not advice. Powered by Coingecko API.`)}</description>
    </item>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Kimchi Gap alerts</title>
    <link>${esc(siteUrl)}</link>
    <description>Korean premium of Solana tokens on the USDT basis beyond ${ALERT.premium_abs_pct}%, and positive paper results at $${ALERT.size_usd.toLocaleString()} with the Korean side walked through the live Upbit order books. Powered by Coingecko API.</description>
    <lastBuildDate>${new Date(generatedAt).toUTCString()}</lastBuildDate>
${items}
  </channel>
</rss>
`;
}

export function writeAlerts(outDir: string, s: Snapshot, siteUrl: string): Alert[] {
  const alerts = buildAlerts(s);
  writeFileSync(join(outDir, "alerts.json"), JSON.stringify({ version: 1, generated_at: s.generated_at, thresholds: { premium_abs_pct: ALERT.premium_abs_pct, size_usd: ALERT.size_usd, costs_pct: COSTS.total_pct }, alerts }, null, 1));
  writeFileSync(join(outDir, "alerts.xml"), alertsRss(alerts, siteUrl, s.generated_at));
  return alerts;
}

// CLI: rebuild alerts from an existing snapshot file.
if (process.argv[1] && /alerts\.(ts|js)$/.test(process.argv[1])) {
  const path = process.argv[2] ?? "web/public/data/latest.json";
  const s = JSON.parse(readFileSync(path, "utf8")) as Snapshot;
  const alerts = writeAlerts(dirname(path), s, process.env.SITE_URL ?? "https://0xjuno.github.io/kimchi-gap/");
  console.log(`${alerts.length} alerts from ${path}`);
  for (const a of alerts) console.log(`  ${a.kind} ${a.symbol} ${a.value_pct >= 0 ? "+" : ""}${a.value_pct}%`);
}
