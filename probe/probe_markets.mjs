// Probe (12-11): which Solana tokens have KRW markets on Upbit and Bithumb, and
// how many of them have an onchain pool visible to the Coingecko onchain data (GeckoTerminal public API as
// the keyless stand-in while the Analyst key is pending). Read-only, no keys.
// Usage: node probe_markets.mjs [--out <dir>]
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const CG = "https://api.coingecko.com/api/v3";
const GT = "https://api.geckoterminal.com/api/v2";
const UA = { "User-Agent": "kimchi-gap-probe/0.1 (+hackathon dev)", Accept: "application/json" };
const outDir = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : join(process.cwd(), "out");
mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let cgCalls = 0, gtCalls = 0;

async function getJson(url, { minGapMs = 2600, tries = 6, who = "cg" } = {}) {
  for (let i = 0; i < tries; i++) {
    const t0 = Date.now();
    const res = await fetch(url, { headers: UA });
    if (who === "cg") cgCalls++; else gtCalls++;
    if (res.status === 429 || res.status >= 500) {
      const wait = res.status === 429 ? 65_000 : 5_000 * (i + 1);
      console.error(`${who} ${res.status} on ${url.slice(0, 90)} -> wait ${wait / 1000}s`);
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`${who} ${res.status} ${url}`);
    const data = await res.json();
    const spent = Date.now() - t0;
    if (spent < minGapMs) await sleep(minGapMs - spent);
    return data;
  }
  throw new Error(`gave up ${url}`);
}

const nowIso = () => new Date().toISOString();
const started = nowIso();

// 1) coin list with platforms -> coin_id -> solana mint
console.error("1) coins/list include_platform");
const coins = await getJson(`${CG}/coins/list?include_platform=true`);
const solMint = new Map();
for (const c of coins) {
  const m = c.platforms && c.platforms.solana;
  if (m && typeof m === "string" && m.length > 20) solMint.set(c.id, m);
}
solMint.set("solana", "So11111111111111111111111111111111111111112"); // native SOL as wrapped SOL
console.error(`coins ${coins.length}, with solana platform ${solMint.size}`);

// 2) exchange tickers (KRW only)
async function exchangeKrwTickers(exId) {
  const all = [];
  for (let page = 1; page <= 12; page++) {
    const d = await getJson(`${CG}/exchanges/${exId}/tickers?page=${page}&include_exchange_logo=false&depth=false`);
    const t = d.tickers || [];
    all.push(...t);
    console.error(`${exId} page ${page}: ${t.length}`);
    if (t.length < 100) break;
  }
  return all.filter((t) => t.target === "KRW");
}
console.error("2) upbit tickers");
const upbit = await exchangeKrwTickers("upbit");
console.error("2) bithumb tickers");
const bithumb = await exchangeKrwTickers("bithumb");

function pick(t, ex) {
  return {
    ex, coin_id: t.coin_id, base: t.base, target: t.target, last_krw: t.last,
    converted_usd: t.converted_last && t.converted_last.usd, volume_krw: t.volume,
    converted_volume_usd: t.converted_volume && t.converted_volume.usd,
    is_anomaly: t.is_anomaly, is_stale: t.is_stale, trust_score: t.trust_score,
    timestamp: t.timestamp, last_fetch_at: t.last_fetch_at, trade_url: t.trade_url,
  };
}
const upbitSol = upbit.filter((t) => solMint.has(t.coin_id)).map((t) => ({ ...pick(t, "upbit"), mint: solMint.get(t.coin_id) }));
const bithumbSol = bithumb.filter((t) => solMint.has(t.coin_id)).map((t) => ({ ...pick(t, "bithumb"), mint: solMint.get(t.coin_id) }));
const unionIds = new Set([...upbitSol, ...bithumbSol].map((t) => t.coin_id));
console.error(`upbit KRW ${upbit.length}, solana ${upbitSol.length}; bithumb KRW ${bithumb.length}, solana ${bithumbSol.length}; union ${unionIds.size}`);

// 3) onchain lookup (GeckoTerminal public, 30/min) in chunks of 30
const mints = [...unionIds].map((id) => solMint.get(id));
const onchain = {};
for (let i = 0; i < mints.length; i += 30) {
  const chunk = mints.slice(i, i + 30);
  const d = await getJson(`${GT}/networks/solana/tokens/multi/${chunk.join(",")}?include=top_pools`, { minGapMs: 2100, who: "gt" });
  const pools = new Map((d.included || []).filter((x) => x.type === "pool").map((p) => [p.id, p]));
  for (const tok of d.data || []) {
    const a = tok.attributes || {};
    const rel = (tok.relationships && tok.relationships.top_pools && tok.relationships.top_pools.data) || [];
    const top = rel.map((r) => pools.get(r.id)).filter(Boolean).map((p) => ({
      address: p.attributes.address, name: p.attributes.name, dex: p.relationships && p.relationships.dex && p.relationships.dex.data && p.relationships.dex.data.id,
      reserve_usd: Number(p.attributes.reserve_in_usd), vol24_usd: Number(p.attributes.volume_usd && p.attributes.volume_usd.h24),
    }));
    onchain[a.address] = {
      symbol: a.symbol, price_usd: a.price_usd && Number(a.price_usd), total_reserve_usd: a.total_reserve_in_usd && Number(a.total_reserve_in_usd),
      vol24_usd: a.volume_usd && Number(a.volume_usd.h24), fdv_usd: a.fdv_usd && Number(a.fdv_usd), top_pools: top,
    };
  }
  console.error(`gt chunk ${i / 30 + 1}: ${(d.data || []).length}/${chunk.length} tokens found`);
}

// 4) summarize
const rows = [];
for (const id of unionIds) {
  const mint = solMint.get(id);
  const u = upbitSol.find((t) => t.coin_id === id);
  const b = bithumbSol.find((t) => t.coin_id === id);
  const oc = onchain[mint];
  const bestPool = oc && oc.top_pools && oc.top_pools[0];
  rows.push({
    coin_id: id, symbol: (u || b).base, mint,
    upbit_krw: u ? u.last_krw : null, upbit_usd: u ? u.converted_usd : null, upbit_anomaly: u ? u.is_anomaly : null, upbit_stale: u ? u.is_stale : null, upbit_vol_usd: u ? u.converted_volume_usd : null,
    bithumb_krw: b ? b.last_krw : null, bithumb_usd: b ? b.converted_usd : null, bithumb_anomaly: b ? b.is_anomaly : null, bithumb_stale: b ? b.is_stale : null, bithumb_vol_usd: b ? b.converted_volume_usd : null,
    onchain_found: !!oc, onchain_price_usd: oc ? oc.price_usd : null, onchain_reserve_usd: oc ? oc.total_reserve_usd : null, onchain_vol24_usd: oc ? oc.vol24_usd : null,
    top_pool: bestPool ? `${bestPool.dex} ${bestPool.name} reserve ${Math.round(bestPool.reserve_usd)}` : null,
    premium_pct_vs_onchain_upbit: u && oc && oc.price_usd ? +((u.converted_usd / oc.price_usd - 1) * 100).toFixed(2) : null,
  });
}
rows.sort((a, b) => (b.onchain_reserve_usd || 0) - (a.onchain_reserve_usd || 0));
const found = rows.filter((r) => r.onchain_found);
const liq = (th) => found.filter((r) => (r.onchain_reserve_usd || 0) >= th).length;
const summary = {
  started, finished: nowIso(), cg_calls: cgCalls, gt_calls: gtCalls,
  coins_total: coins.length, coins_with_solana_platform: solMint.size,
  upbit_krw_markets: upbit.length, upbit_krw_solana: upbitSol.length,
  bithumb_krw_markets: bithumb.length, bithumb_krw_solana: bithumbSol.length,
  union_solana_tokens: unionIds.size, onchain_found: found.length,
  onchain_reserve_ge_100k: liq(100_000), onchain_reserve_ge_1m: liq(1_000_000), onchain_reserve_ge_10m: liq(10_000_000),
  upbit_anomaly_count: upbitSol.filter((t) => t.is_anomaly).length, bithumb_anomaly_count: bithumbSol.filter((t) => t.is_anomaly).length,
  upbit_stale_count: upbitSol.filter((t) => t.is_stale).length, bithumb_stale_count: bithumbSol.filter((t) => t.is_stale).length,
};
const stamp = started.replace(/[:.]/g, "-");
writeFileSync(join(outDir, `probe_${stamp}.json`), JSON.stringify({ summary, rows, upbitSol, bithumbSol }, null, 2));
const md = [
  `# probe ${started}`, "",
  ...Object.entries(summary).map(([k, v]) => `- ${k}: ${v}`), "",
  "| symbol | coin_id | upbit KRW | upbit USD | anomaly | bithumb KRW | onchain USD | premium % (upbit vs onchain) | reserve USD | top pool |",
  "|---|---|---|---|---|---|---|---|---|---|",
  ...rows.map((r) => `| ${r.symbol} | ${r.coin_id} | ${r.upbit_krw ?? ""} | ${r.upbit_usd ?? ""} | ${r.upbit_anomaly ?? ""} | ${r.bithumb_krw ?? ""} | ${r.onchain_price_usd ?? ""} | ${r.premium_pct_vs_onchain_upbit ?? ""} | ${r.onchain_reserve_usd ? Math.round(r.onchain_reserve_usd) : ""} | ${r.top_pool ?? ""} |`),
];
writeFileSync(join(outDir, `probe_${stamp}.md`), md.join("\n"));
console.log(JSON.stringify(summary, null, 2));
console.log(`files: ${join(outDir, `probe_${stamp}.md`)}`);
