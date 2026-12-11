// Build one snapshot: every Solana token with a KRW market on Upbit or Bithumb, its KRW price,
// the global Coingecko price, the Solana onchain price, two dollar bases, premiums and risk flags.
// Output: <SNAPSHOT_DIR>/latest.json plus a dated copy under history/.
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createCoingecko, coinsListWithPlatforms, exchangeKrwTickers, simplePrice, fxKrwPerUsd, type RawTicker } from "./coingecko.js";
import { fetchOnchainQuotes } from "./onchain.js";
import { fetchUpbitMarketEvents, fetchBithumbAssetStatus } from "./exchanges.js";
import { sizeImpact } from "./jupiter.js";
import { appendHistory } from "./history.js";
import type { DollarBasis, ExchangeId, ExchangeQuote, Flag, Premium, SizeImpact, Snapshot, SourceNote, TokenRow } from "./types.js";

const IMPACT_SIZES_USD = [1_000, 10_000, 50_000];

// .env loader without a dependency. Values already in the environment win.
function loadDotenv(path = ".env") {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const WSOL = "So11111111111111111111111111111111111111112";
const STABLE_IDS = new Set(["tether", "usd-coin", "usd1-wlfi", "paypal-usd", "global-dollar", "ethena-usde", "usds", "euro-coin", "first-digital-usd", "dai", "usdd", "frax"]);
const THIN_LIQUIDITY_USD = 100_000;
const MISMATCH_PCT = 30;

import { pct, round } from "./premium.js";

function toQuote(t: RawTicker, exchange: ExchangeId): ExchangeQuote {
  return {
    exchange, base: t.base, pair: `${t.base}/${t.target}`, last_krw: t.last,
    converted_usd_cg: t.converted_last?.usd ?? null, volume_24h_krw: t.volume ?? null, volume_24h_usd_cg: t.converted_volume?.usd ?? null,
    is_anomaly: !!t.is_anomaly, is_stale: !!t.is_stale, trust_score: t.trust_score ?? null,
    ticker_timestamp: t.timestamp ?? null, last_fetch_at: t.last_fetch_at ?? null, trade_url: t.trade_url ?? null,
  };
}

async function main() {
  loadDotenv();
  const cg = createCoingecko();
  const outDir = process.env.SNAPSHOT_DIR ?? "web/public/data";
  const sources: SourceNote[] = [];
  const log = (s: string) => console.error(`[snapshot] ${s}`);
  log(`coingecko tier ${cg.tier} (${cg.baseUrl})`);

  // 1) coin list with platforms -> Solana mints
  const coins = await coinsListWithPlatforms(cg);
  sources.push({ name: "Coingecko coins/list (platforms)", url: `${cg.baseUrl}/coins/list?include_platform=true`, as_of: new Date().toISOString(), ok: true });
  const byId = new Map(coins.map((c) => [c.id, c]));
  const mintOf = new Map<string, string>();
  for (const c of coins) {
    const m = c.platforms?.solana;
    if (m && m.length > 20) mintOf.set(c.id, m);
  }
  mintOf.set("solana", WSOL);
  log(`coins ${coins.length}, with a Solana address ${mintOf.size}`);

  // 2) KRW tickers on both exchanges
  const upbit = await exchangeKrwTickers(cg, "upbit");
  sources.push({ name: "Coingecko exchanges/upbit/tickers", url: `${cg.baseUrl}/exchanges/upbit/tickers`, as_of: new Date().toISOString(), ok: true });
  const bithumb = await exchangeKrwTickers(cg, "bithumb");
  sources.push({ name: "Coingecko exchanges/bithumb/tickers", url: `${cg.baseUrl}/exchanges/bithumb/tickers`, as_of: new Date().toISOString(), ok: true });
  log(`KRW markets upbit ${upbit.length}, bithumb ${bithumb.length}`);

  // 3) dollar bases
  const fx = await fxKrwPerUsd(cg);
  sources.push({ name: "Coingecko exchange_rates (KRW per USD = krw/usd)", url: `${cg.baseUrl}/exchange_rates`, as_of: fx.asOf, ok: fx.krwPerUsd !== null });
  const usdtUpbit = upbit.find((t) => t.coin_id === "tether")?.last ?? null;
  const usdtBithumb = bithumb.find((t) => t.coin_id === "tether")?.last ?? null;
  const basis: DollarBasis = {
    fx_krw_per_usd: fx.krwPerUsd, usdt_krw_upbit: usdtUpbit, usdt_krw_bithumb: usdtBithumb,
    usdt_premium_pct_upbit: fx.krwPerUsd && usdtUpbit ? round(pct(usdtUpbit, fx.krwPerUsd)) : null,
    fx_source: "coingecko exchange_rates", fx_as_of: fx.asOf,
  };
  log(`basis fx ${basis.fx_krw_per_usd?.toFixed(2)} KRW/USD, upbit USDT ${usdtUpbit} KRW, dollar premium ${basis.usdt_premium_pct_upbit}%`);

  // 4) token universe = Solana-platform coins quoted in KRW on either exchange
  const quotes = new Map<string, ExchangeQuote[]>();
  for (const t of upbit) if (t.coin_id && mintOf.has(t.coin_id)) quotes.set(t.coin_id, [...(quotes.get(t.coin_id) ?? []), toQuote(t, "upbit")]);
  for (const t of bithumb) if (t.coin_id && mintOf.has(t.coin_id)) quotes.set(t.coin_id, [...(quotes.get(t.coin_id) ?? []), toQuote(t, "bithumb")]);
  const ids = [...quotes.keys()];
  log(`Solana tokens with a KRW market: ${ids.length}`);

  // 5) global price, onchain price, exchange risk signals
  const global = await simplePrice(cg, ids, ["usd", "krw"]);
  sources.push({ name: "Coingecko simple/price (usd, krw)", url: `${cg.baseUrl}/simple/price`, as_of: new Date().toISOString(), ok: true });
  const onchain = await fetchOnchainQuotes(cg, ids.map((id) => mintOf.get(id)!));
  const ocSource = [...onchain.values()][0]?.source ?? (cg.hasKey ? "coingecko-onchain" : "geckoterminal-public");
  sources.push({
    name: ocSource === "coingecko-onchain" ? "Coingecko onchain tokens/multi (Solana)" : "GeckoTerminal public tokens/multi (Solana), keyless stand-in for Coingecko onchain",
    url: ocSource === "coingecko-onchain" ? `${cg.baseUrl}/onchain/networks/solana/tokens/multi/{addresses}` : "https://api.geckoterminal.com/api/v2/networks/solana/tokens/multi/{addresses}",
    as_of: new Date().toISOString(), ok: onchain.size > 0,
  });
  const upEv = await fetchUpbitMarketEvents();
  sources.push({ name: "Upbit market/all (market_event)", url: upEv.url, as_of: upEv.asOf, ok: upEv.ok, note: upEv.note });
  const btStat = await fetchBithumbAssetStatus();
  sources.push({ name: "Bithumb assetsstatus (deposit, withdrawal)", url: btStat.url, as_of: btStat.asOf, ok: btStat.ok, note: btStat.note });

  // 6) rows
  const tokens: TokenRow[] = [];
  for (const id of ids) {
    const c = byId.get(id);
    const mint = mintOf.get(id)!;
    const qs = quotes.get(id)!;
    const g = global[id];
    const oc = onchain.get(mint) ?? null;
    const premiums: Premium[] = [];
    const flags = new Set<Flag>();
    for (const q of qs) {
      if (q.is_anomaly) flags.add("cg_anomaly");
      if (q.is_stale) flags.add("cg_stale");
      const usdFx = basis.fx_krw_per_usd ? q.last_krw / basis.fx_krw_per_usd : null;
      const usdUsdt = basis.usdt_krw_upbit ? q.last_krw / basis.usdt_krw_upbit : null;
      if (oc?.price_usd) {
        if (usdFx) premiums.push({ exchange: q.exchange, vs: "onchain", basis: "fx", pct: round(pct(usdFx, oc.price_usd)) });
        if (usdUsdt) premiums.push({ exchange: q.exchange, vs: "onchain", basis: "usdt_upbit", pct: round(pct(usdUsdt, oc.price_usd)) });
      }
      if (g?.usd) {
        if (usdFx) premiums.push({ exchange: q.exchange, vs: "global", basis: "fx", pct: round(pct(usdFx, g.usd)) });
        if (usdUsdt) premiums.push({ exchange: q.exchange, vs: "global", basis: "usdt_upbit", pct: round(pct(usdUsdt, g.usd)) });
      }
      if (q.exchange === "upbit") {
        const ev = upEv.map.get(`KRW-${q.base}`);
        if (ev?.warning) flags.add("upbit_warning");
        if (ev && ev.caution.length) flags.add("upbit_caution");
      }
      if (q.exchange === "bithumb") {
        const st = btStat.map.get(q.base.toUpperCase());
        if (st && !st.deposit) flags.add("bithumb_deposit_off");
        if (st && !st.withdrawal) flags.add("bithumb_withdraw_off");
      }
    }
    if (!oc || oc.price_usd === null) flags.add("no_onchain");
    else if ((oc.total_reserve_usd ?? 0) < THIN_LIQUIDITY_USD) flags.add("thin_liquidity");
    if (premiums.some((p) => p.vs === "onchain" && p.basis === "fx" && Math.abs(p.pct) > MISMATCH_PCT)) flags.add("mismatch_suspect");
    if (STABLE_IDS.has(id) || (g?.usd && Math.abs(g.usd - 1) < 0.03 && /usd|eur|dai/i.test(c?.symbol ?? ""))) flags.add("stablecoin");
    // Size impact only where it means something: priced, not thin, decimals known, not a stablecoin.
    let impact: SizeImpact[] = [];
    if (oc?.price_usd && oc.decimals !== null && !flags.has("thin_liquidity") && !flags.has("mismatch_suspect") && !flags.has("stablecoin")) {
      try {
        const qs2 = await sizeImpact(mint, oc.decimals, IMPACT_SIZES_USD);
        impact = qs2.map((q) => ({ ...q, vs_onchain_pct: round(pct(q.effective_price_usd, oc.price_usd!)) }));
      } catch (e) { log(`jupiter failed for ${id}: ${String(e)}`); }
    }
    tokens.push({
      coin_id: id, symbol: (c?.symbol ?? qs[0].base).toUpperCase(), name: c?.name ?? qs[0].base, mint,
      quotes: qs, global_usd: g?.usd ?? null, global_krw: g?.krw ?? null, onchain: oc, premiums, impact, flags: [...flags],
    });
  }
  sources.push({ name: "Jupiter lite quote API (buy quotes at $1k, $10k, $50k USDC; quotes only)", url: "https://lite-api.jup.ag/swap/v1/quote", as_of: new Date().toISOString(), ok: tokens.some((t) => t.impact.length > 0) });
  tokens.sort((a, b) => (b.onchain?.total_reserve_usd ?? 0) - (a.onchain?.total_reserve_usd ?? 0));

  const snap: Snapshot = {
    version: 1, generated_at: new Date().toISOString(), basis, tokens,
    counts: {
      upbit_krw_markets: upbit.length, bithumb_krw_markets: bithumb.length, solana_tokens: tokens.length,
      with_onchain: tokens.filter((t) => !t.flags.includes("no_onchain")).length,
      cg_anomaly: tokens.filter((t) => t.flags.includes("cg_anomaly")).length,
    },
    sources,
    attribution: { text: "Data by Coingecko API", url: "https://www.coingecko.com/en/api" },
  };

  mkdirSync(join(outDir, "history"), { recursive: true });
  writeFileSync(join(outDir, "latest.json"), JSON.stringify(snap, null, 1));
  writeFileSync(join(outDir, "history", `${snap.generated_at.replace(/[:.]/g, "-")}.json`), JSON.stringify(snap));
  const hist = await appendHistory(outDir, snap, { url: process.env.HISTORY_URL || undefined });
  log(`wrote ${join(outDir, "latest.json")} tokens ${tokens.length}, coingecko calls ${cg.calls}, history points ${hist.points.length}`);
  console.log(JSON.stringify({ generated_at: snap.generated_at, basis, counts: snap.counts, sources: sources.map((s) => `${s.ok ? "ok" : "FAIL"} ${s.name}`) }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
