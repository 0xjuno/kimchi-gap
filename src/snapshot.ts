// Build one snapshot: every Solana token with a KRW market on Upbit or Bithumb, its KRW price,
// the global Coingecko price, the Solana onchain price, two dollar bases, premiums and risk flags.
// Output: <SNAPSHOT_DIR>/latest.json plus a dated copy under history/.
import { mkdirSync, writeFileSync, existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createCoingecko, coinsListWithPlatforms, exchangeKrwTickers, simplePrice, fxKrwPerUsd, type RawTicker } from "./coingecko.js";
import { fetchOnchainQuotes } from "./onchain.js";
import { fetchUpbitMarketEvents, fetchBithumbAssetStatus } from "./exchanges.js";
import { sizeImpact, sellQuote } from "./jupiter.js";
import { koreaLeg, koreaBuyLeg, topOfBook, upbitBooks } from "./book.js";
import { nativePlatforms, NATIVE_CACHE } from "./platforms.js";
import { ALERT, COSTS } from "./costs.js";
import { appendHistory } from "./history.js";
import { writeAlerts } from "./alerts.js";
import type { FreshPremium, ReverseLeg, DollarBasis, ExchangeId, ExchangeQuote, Flag, Premium, SizeImpact, Snapshot, SourceNote, TokenRow } from "./types.js";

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
import { THIN_LIQUIDITY_USD, MISMATCH_PCT, PRICE_DISAGREE_PCT, referenceVsGlobalPct } from "./rules.js";

import { pct, round, premiumPct } from "./premium.js";

function toQuote(t: RawTicker, exchange: ExchangeId): ExchangeQuote {
  return {
    exchange, base: t.base, pair: `${t.base}/${t.target}`, last_krw: t.last,
    converted_usd_cg: t.converted_last?.usd ?? null,
    volume_24h_base: t.volume ?? null, volume_24h_krw: t.volume !== undefined && t.volume !== null ? t.volume * t.last : null, volume_24h_usd_cg: t.converted_volume?.usd ?? null,
    depth_down_2pct_usd: t.cost_to_move_down_usd ?? null, depth_up_2pct_usd: t.cost_to_move_up_usd ?? null,
    is_anomaly: !!t.is_anomaly, is_stale: !!t.is_stale, trust_score: t.trust_score ?? null,
    ticker_timestamp: t.timestamp ?? null, last_fetch_at: t.last_fetch_at ?? null, trade_url: t.trade_url ?? null,
  };
}

const LOCK_STALE_MS = 40 * 60 * 1000;

/** One snapshot at a time: two keyless runs share the same rate limits and both crawl. */
function acquireLock(): () => void {
  const lock = join(process.cwd(), ".snapshot.lock");
  if (existsSync(lock)) {
    const age = Date.now() - Number(readFileSync(lock, "utf8").split(" ")[1] || 0);
    if (age < LOCK_STALE_MS) throw new Error(`another snapshot is running (lock ${lock}, ${Math.round(age / 1000)}s old); wait for it or delete the lock if it is stale`);
  }
  writeFileSync(lock, `${process.pid} ${Date.now()}`);
  return () => { try { if (existsSync(lock)) unlinkSync(lock); } catch { /* ignore */ } };
}

async function main() {
  loadDotenv();
  const cg = createCoingecko();
  const outDir = process.env.SNAPSHOT_DIR ?? "web/public/data";
  const release = acquireLock();
  process.on("exit", release);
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
  const otherChainsOf = (id: string) => (id === "solana" ? [] : Object.entries(byId.get(id)?.platforms ?? {}).filter(([k, v]) => k && k !== "solana" && v).map(([k]) => k));
  const natives = await nativePlatforms(cg, ids.filter((id) => otherChainsOf(id).length > 0), NATIVE_CACHE, log);
  sources.push({ name: "Coingecko coins/{id} asset_platform_id (native chain, cached in cache/native_platforms.json)", url: `${cg.baseUrl}/coins/{id}`, as_of: new Date().toISOString(), ok: true });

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
      // Same pure function the unit tests cover: KRW price on a dollar basis over a comparison price.
      for (const [basisName, divisor] of [["fx", basis.fx_krw_per_usd], ["usdt_upbit", basis.usdt_krw_upbit]] as const) {
        for (const [vs, cmp] of [["onchain", oc?.price_usd ?? null], ["global", g?.usd ?? null]] as const) {
          const p = premiumPct(q.last_krw, divisor, cmp);
          if (p !== null) premiums.push({ exchange: q.exchange, vs, basis: basisName, pct: p });
        }
      }
      if (q.exchange === "upbit") {
        if (!upEv.ok) flags.add("upbit_status_unknown");
        const ev = upEv.map.get(`KRW-${q.base}`);
        if (ev?.warning) flags.add("upbit_warning");
        if (ev && ev.caution.length) flags.add("upbit_caution");
      }
      if (q.exchange === "bithumb") {
        if (!btStat.ok) flags.add("bithumb_status_unknown");
        const st = btStat.map.get(q.base.toUpperCase());
        if (st && !st.deposit) flags.add("bithumb_deposit_off");
        if (st && !st.withdrawal) flags.add("bithumb_withdraw_off");
      }
    }
    if (!oc || oc.price_usd === null) flags.add("no_onchain");
    else if ((oc.pool_reserve_usd ?? 0) < THIN_LIQUIDITY_USD) flags.add("thin_liquidity");
    if (premiums.some((p) => p.vs === "onchain" && p.basis === "fx" && Math.abs(p.pct) > MISMATCH_PCT)) flags.add("mismatch_suspect");
    // The reference pool must agree with Coingecko's global price for the coin, or its price is not fair.
    const vsGlobal = referenceVsGlobalPct(oc?.price_usd, g?.usd);
    if (vsGlobal !== null && Math.abs(vsGlobal) > PRICE_DISAGREE_PCT && !flags.has("mismatch_suspect")) flags.add("price_disagrees");
    // A coin also issued on other chains whose native chain is not Solana: Upbit most likely credits
    // deposits on the native chain, so a Solana-side buy may not be deliverable.
    const otherChains = otherChainsOf(id);
    const native = natives.get(id);
    if (otherChains.length && native !== "solana") flags.add("native_elsewhere");
    if (STABLE_IDS.has(id) || (g?.usd && Math.abs(g.usd - 1) < 0.03 && /usd|eur|dai/i.test(c?.symbol ?? ""))) flags.add("stablecoin");
    // Size impact only where it means something: priced, not thin, decimals known, not a stablecoin.
    let impact: SizeImpact[] = [];
    let fresh: FreshPremium | null = null;
    let reverse: ReverseLeg | null = null;
    if (oc?.price_usd && oc.decimals !== null && !flags.has("thin_liquidity") && !flags.has("mismatch_suspect") && !flags.has("price_disagrees") && !flags.has("stablecoin")) {
      try {
        const up = qs.find((x) => x.exchange === "upbit");
        const market = up ? `KRW-${up.base.toUpperCase()}` : null;
        // One size at a time: the Jupiter quote, then the Upbit books right after it, so the two are seconds apart.
        for (const size of IMPACT_SIZES_USD) {
          const [q] = await sizeImpact(mint, oc.decimals, [size]);
          if (!q) continue;
          const row: SizeImpact = { ...q, vs_onchain_pct: round(pct(q.effective_price_usd, oc.price_usd!)) };
          if (market) {
            try {
              const books = await upbitBooks([market, "KRW-USDT"]);
              const tb = books.get(market), ub = books.get("KRW-USDT");
              if (tb && ub) {
                row.korea = koreaLeg(q.size_usd, q.out_tokens, tb, ub, COSTS.cex_taker_pct, q.as_of);
                if (size === ALERT.size_usd) row.korea.levels = { token_bids: tb.bids, usdt_asks: ub.asks };
                const tt = topOfBook(tb), tu = topOfBook(ub);
                // Same-moment premium from the smallest size: book mids against the Jupiter buy price, seconds apart.
                if (!fresh && size === IMPACT_SIZES_USD[0] && tt.mid && tu.mid && tt.bid && tt.ask) {
                  // Solana mid from a Jupiter round trip at the same size, so DEX fees and impact cancel out.
                  const back = await sellQuote(mint, oc.decimals!, q.out_tokens);
                  if (back) {
                    const sellUsd = back.usdc_out / q.out_tokens;
                    const midUsd = (q.effective_price_usd + sellUsd) / 2;
                    fresh = { upbit_bid_krw: tt.bid, upbit_ask_krw: tt.ask, upbit_mid_krw: tt.mid, usdt_mid_krw: tu.mid, jupiter_1k_buy_usd: q.effective_price_usd, jupiter_1k_sell_usd: sellUsd,
                      solana_mid_usd: midUsd, premium_pct: round(pct(tt.mid / tu.mid, midUsd)), roundtrip_spread_pct: round(pct(q.effective_price_usd, sellUsd)),
                      gap_s: Math.round(Math.abs(Date.parse(back.as_of) - Date.parse(tb.fetched_at ?? tb.as_of)) / 1000), book_read_at: tb.fetched_at ?? tb.as_of, quote_as_of: back.as_of };
                  }
                }
                // Reverse direction at the alert size: USDT to KRW at the bids, token at the asks, then a Jupiter sell quote.
                if (size === ALERT.size_usd && oc.decimals !== null) {
                  const k = koreaBuyLeg(size, tb, ub, COSTS.cex_taker_pct);
                  const sq = k.tokens > 0 ? await sellQuote(mint, oc.decimals, k.tokens) : null;
                  const complete = k.complete && !!sq;
                  reverse = { size_usdt: size, krw_after_fee: k.krw, tokens_bought: k.tokens, token_avg_krw: k.token_avg_krw, usdc_out: sq?.usdc_out ?? null, route: sq?.route ?? null,
                    complete, net_pct: complete ? round(pct(sq!.usdc_out, size)) : null,
                    gap_s: sq ? Math.round(Math.abs(Date.parse(sq.as_of) - Date.parse(tb.fetched_at ?? tb.as_of)) / 1000) : 0, as_of: sq?.as_of ?? new Date().toISOString() };
                }
              }
            } catch (e) { log(`upbit orderbook failed for ${id}: ${String(e)}`); }
          }
          impact.push(row);
        }
      } catch (e) { log(`jupiter failed for ${id}: ${String(e)}`); }
    }
    tokens.push({
      coin_id: id, symbol: (c?.symbol ?? qs[0].base).toUpperCase(), name: c?.name ?? qs[0].base, mint,
      quotes: qs, global_usd: g?.usd ?? null, global_krw: g?.krw ?? null, onchain: oc, premiums, impact, flags: [...flags], other_chains: otherChains, native_platform: natives.get(id), fresh, reverse,
    });
  }
  sources.push({ name: "Upbit orderbook (KRW bids for the token, KRW-USDT asks; fetched right after each Jupiter quote)", url: "https://api.upbit.com/v1/orderbook", as_of: new Date().toISOString(), ok: tokens.some((t) => t.impact.some((i) => i.korea)) });
  sources.push({ name: "Jupiter lite quote API (buy quotes at $1k, $10k, $50k USDC; quotes only)", url: "https://lite-api.jup.ag/swap/v1/quote", as_of: new Date().toISOString(), ok: tokens.some((t) => t.impact.length > 0) });
  tokens.sort((a, b) => (b.onchain?.pool_reserve_usd ?? 0) - (a.onchain?.pool_reserve_usd ?? 0));

  const snap: Snapshot = {
    version: 1, generated_at: new Date().toISOString(), basis, tokens,
    counts: {
      upbit_krw_markets: upbit.length, bithumb_krw_markets: bithumb.length, solana_tokens: tokens.length,
      with_onchain: tokens.filter((t) => !t.flags.includes("no_onchain")).length,
      cg_anomaly: tokens.filter((t) => t.flags.includes("cg_anomaly")).length,
    },
    sources,
    attribution: { text: "Powered by Coingecko API", url: "https://www.coingecko.com/en/api/" },
  };

  mkdirSync(join(outDir, "history"), { recursive: true });
  writeFileSync(join(outDir, "latest.json"), JSON.stringify(snap, null, 1));
  writeFileSync(join(outDir, "history", `${snap.generated_at.replace(/[:.]/g, "-")}.json`), JSON.stringify(snap));
  const hist = await appendHistory(outDir, snap, { url: process.env.HISTORY_URL || undefined });
  const alerts = writeAlerts(outDir, snap, process.env.SITE_URL ?? "https://0xjuno.github.io/kimchi-gap/");
  log(`wrote ${join(outDir, "latest.json")} tokens ${tokens.length}, coingecko calls ${cg.calls}, history points ${hist.points.length}, alerts ${alerts.length}`);
  console.log(JSON.stringify({ generated_at: snap.generated_at, basis, counts: snap.counts, sources: sources.map((s) => `${s.ok ? "ok" : "FAIL"} ${s.name}`) }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
