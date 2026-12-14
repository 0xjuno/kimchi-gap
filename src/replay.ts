// Listing-day replay: for Solana tokens Upbit listed in KRW during 2026, rebuild the 72 hours before
// and after the listing notice: Solana top-pool hourly price (Coingecko onchain OHLCV, or the
// GeckoTerminal public stand-in), Upbit KRW hourly closes, Upbit KRW-USDT hourly closes, and the
// premium on the USDT basis hour by hour. Output: <SNAPSHOT_DIR>/replay.json. Read-only, no keys needed.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createCoingecko } from "./coingecko.js";
import { fetchPoolOhlcv } from "./onchain.js";
import { pct, round } from "./premium.js";
import type { Snapshot, TokenRow } from "./types.js";

const HOURS = 72;
const MAX_TOKENS = Number(process.env.REPLAY_MAX_TOKENS ?? 14);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const UA = { "User-Agent": "Mozilla/5.0 (kimchi-gap replay)", Accept: "application/json" };

interface Notice { id: number; title: string; listed_at: string; first_listed_at: string; category: string }

async function upbitListingNotices(sinceIso: string): Promise<Notice[]> {
  const out: Notice[] = [];
  for (let page = 1; page <= 30; page++) {
    const res = await fetch(`https://api-manager.upbit.com/api/v1/announcements?os=web&page=${page}&per_page=20&category=trade`, { headers: UA });
    if (!res.ok) throw new Error(`upbit announcements ${res.status}`);
    const j = (await res.json()) as { data: { notices: Notice[] } };
    const n = j.data.notices;
    out.push(...n.filter((x) => /마켓 디지털 자산 추가/.test(x.title)));
    if (!n.length || n[n.length - 1].listed_at < sinceIso) break;
    await sleep(400);
  }
  return out.filter((x) => x.first_listed_at >= sinceIso);
}

/** "레이디움(RAY) KRW, USDT 마켓 디지털 자산 추가" -> [RAY]; "에이(A), 비(B) KRW 마켓 ..." -> [A, B]. Empty when KRW is not among the markets. */
export function parseKrwListing(title: string): string[] {
  const m = title.match(/^(.*)\)\s*(.*?)마켓 디지털 자산 추가/);
  if (!m || !/KRW|원화/.test(m[2])) return [];
  return [...(m[1] + ")").matchAll(/\(([A-Z0-9]{2,10})\)/g)].map((x) => x[1]);
}

interface UpbitCandle { candle_date_time_utc: string; trade_price: number; candle_acc_trade_price: number }
async function upbitHourly(market: string, toIso: string, count: number): Promise<Map<number, UpbitCandle>> {
  const res = await fetch(`https://api.upbit.com/v1/candles/minutes/60?market=${market}&to=${encodeURIComponent(toIso)}&count=${count}`, { headers: UA });
  await sleep(250);
  if (res.status === 404) return new Map();
  if (!res.ok) throw new Error(`upbit candles ${market} ${res.status}`);
  const rows = (await res.json()) as UpbitCandle[];
  return new Map(rows.map((c) => [Math.floor(Date.parse(c.candle_date_time_utc + "Z") / 1000), c]));
}

export interface ReplayPoint { t: number; hours_from_notice: number; onchain_usd: number | null; onchain_vol_usd: number | null; upbit_krw: number | null; upbit_krw_volume: number | null; usdt_krw: number | null; premium_usdt_basis_pct: number | null }
export interface ReplaySeries { coin_id: string; symbol: string; name: string; notice_title: string; notice_at: string; pool: { address: string; name: string; dex: string }; flags?: string[]; points: ReplayPoint[]; summary: { first_premium_pct: number | null; max_premium_pct: number | null; hours_to_under_1pct: number | null; premium_at_72h_pct: number | null }; sources: string[] }

async function main() {
  const outDir = process.env.SNAPSHOT_DIR ?? "web/public/data";
  const latestPath = join(outDir, "latest.json");
  if (!existsSync(latestPath)) throw new Error(`run the snapshot first: ${latestPath} missing`);
  const snap = JSON.parse(readFileSync(latestPath, "utf8")) as Snapshot;
  const cg = createCoingecko();
  const log = (s: string) => console.error(`[replay] ${s}`);

  let notices: Notice[];
  try {
    notices = await upbitListingNotices("2026-01-01T00:00:00+09:00");
  } catch (e) {
    // The Upbit announcements API refuses some datacenter IPs (403 from GitHub runners).
    // The replay covers past listings, so the committed replay.json stays as it is.
    log(`announcements unavailable (${(e as Error).message}); keeping the existing replay.json`);
    return;
  }
  const bySymbol = new Map<string, TokenRow>();
  for (const t of snap.tokens) for (const q of t.quotes) if (q.exchange === "upbit") bySymbol.set(q.base.toUpperCase(), t);
  // One notice per symbol: the earliest original listing notice. Follow-ups such as
  // "(거래지원 개시 시점 추가 변경 안내)" repeat the same title stem and are skipped.
  const firstBySymbol = new Map<string, Notice>();
  for (const n of notices) {
    if (/변경|연기|취소/.test(n.title)) continue;
    for (const sym of parseKrwListing(n.title)) {
      const prev = firstBySymbol.get(sym);
      if (!prev || n.first_listed_at < prev.first_listed_at) firstBySymbol.set(sym, n);
    }
  }
  const candidates: { t: TokenRow; n: Notice }[] = [];
  for (const [sym, n] of firstBySymbol) {
    const t = bySymbol.get(sym);
    if (t && t.onchain?.top_pool && !t.flags.includes("mismatch_suspect")) candidates.push({ t, n });
  }
  candidates.sort((a, b) => (b.t.onchain?.total_reserve_usd ?? 0) - (a.t.onchain?.total_reserve_usd ?? 0));
  log(`2026 Upbit KRW listing notices ${notices.length}, matching Solana tokens with a pool ${candidates.length}, taking ${Math.min(MAX_TOKENS, candidates.length)}`);

  const series: ReplaySeries[] = [];
  for (const { t, n } of candidates.slice(0, MAX_TOKENS)) {
    const noticeSec = Math.floor(Date.parse(n.first_listed_at) / 1000);
    const startSec = Math.floor(noticeSec / 3600) * 3600 - HOURS * 3600;
    const endSec = Math.floor(noticeSec / 3600) * 3600 + HOURS * 3600;
    const pool = t.onchain!.top_pool!;
    let onchain: Map<number, { c: number; v: number }>;
    try {
      const rows = await fetchPoolOhlcv(cg, pool.address, "hour", { aggregate: 1, before: endSec + 3600, limit: HOURS * 2 + 2, currency: "usd", token: t.mint });
      onchain = new Map(rows.map((r) => [r.t, { c: r.c, v: r.v }]));
    } catch (e) { log(`${t.symbol}: pool ohlcv failed ${String(e)}`); continue; }
    const toIso = new Date((endSec + 3600) * 1000).toISOString();
    const market = `KRW-${t.quotes.find((q) => q.exchange === "upbit")?.base ?? t.symbol}`; // Upbit's own symbol, not Coingecko's
    const krw = await upbitHourly(market, toIso, HOURS * 2 + 2);
    const usdt = await upbitHourly("KRW-USDT", toIso, HOURS * 2 + 2);
    const points: ReplayPoint[] = [];
    for (let s = startSec; s <= endSec; s += 3600) {
      const oc = onchain.get(s);
      const k = krw.get(s);
      const u = usdt.get(s);
      const prem = oc && k && u ? round(pct(k.trade_price / u.trade_price, oc.c)) : null;
      points.push({ t: s, hours_from_notice: Math.round((s - (startSec + HOURS * 3600)) / 3600), onchain_usd: oc?.c ?? null, onchain_vol_usd: oc?.v ?? null, upbit_krw: k?.trade_price ?? null, upbit_krw_volume: k?.candle_acc_trade_price ?? null, usdt_krw: u?.trade_price ?? null, premium_usdt_basis_pct: prem });
    }
    const withPrem = points.filter((p) => p.premium_usdt_basis_pct !== null);
    const first = withPrem[0]?.premium_usdt_basis_pct ?? null;
    const max = withPrem.length ? Math.max(...withPrem.map((p) => p.premium_usdt_basis_pct!)) : null;
    const under1 = withPrem.find((p) => p.hours_from_notice >= 0 && Math.abs(p.premium_usdt_basis_pct!) < 1);
    const at72 = withPrem.filter((p) => p.hours_from_notice <= HOURS).at(-1)?.premium_usdt_basis_pct ?? null;
    series.push({
      coin_id: t.coin_id, symbol: t.symbol, name: t.name, notice_title: n.title, notice_at: n.first_listed_at,
      pool: { address: pool.address, name: pool.name, dex: pool.dex }, flags: t.flags.filter((f) => f !== "cg_anomaly"), points,
      summary: { first_premium_pct: first, max_premium_pct: max, hours_to_under_1pct: under1 ? under1.hours_from_notice : null, premium_at_72h_pct: at72 },
      sources: [
        cg.hasKey ? `Coingecko onchain pools/${pool.address}/ohlcv/hour` : `GeckoTerminal public pools/${pool.address}/ohlcv/hour (keyless stand-in)`,
        `Upbit candles/minutes/60 ${market}`, "Upbit candles/minutes/60 KRW-USDT", `Upbit announcement ${n.id}`,
      ],
    });
    log(`${t.symbol}: notice ${n.first_listed_at}, onchain hours ${onchain.size}, upbit hours ${krw.size}, premium points ${withPrem.length}, first ${first}% max ${max}% under1 at h${under1?.hours_from_notice ?? "n/a"}`);
  }
  const out = { version: 1, generated_at: new Date().toISOString(), window_hours: HOURS, notice_source: "https://api-manager.upbit.com/api/v1/announcements?category=trade", series };
  writeFileSync(join(outDir, "replay.json"), JSON.stringify(out));
  console.log(JSON.stringify({ generated_at: out.generated_at, series: series.map((s) => ({ symbol: s.symbol, notice_at: s.notice_at, ...s.summary })) }, null, 1));
}

if (process.argv[1] && /replay\.(ts|js)$/.test(process.argv[1])) main().catch((e) => { console.error(e); process.exit(1); });
