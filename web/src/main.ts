// Kimchi Gap watchboard. Reads data/latest.json produced by the snapshot builder and renders:
// basis strip (two dollars), filterable table, per-token detail, and the source list.
import type { Snapshot, TokenRow, Premium, Flag, ExchangeId, History } from "../../src/types";
import { fmtKrw, fmtUsd, fmtUsdCompact, fmtPct, fmtTime, ageSeconds, fmtAge, shortAddr } from "./format";
import { fetchHoldings, connectWallet, injectedProvider, looksLikeAddress, DEFAULT_RPC, type Holding } from "./wallet";
import { mountReplay } from "./replay";
import { paperResult, reversePaper, alertPremium } from "../../src/paper";
import { isReference, isLiquid } from "../../src/rules";
import { sellWhere, type SellWhere } from "../../src/sellwhere";
import { openSwap, USDC } from "./jupplugin";
import { COSTS, ALERT } from "../../src/costs";
import type { Alert } from "../../src/types";
let alertsData: { generated_at: string; alerts: Alert[] } | null = null;
// Attribution wording per the Coingecko attribution guide, fixed here so older snapshots render the same.
const ATTR = { text: "Powered by Coingecko API", url: "https://www.coingecko.com/en/api/" };

type Basis = Premium["basis"];
type Vs = Premium["vs"];
interface View { basis: Basis; vs: Vs; exchange: ExchangeId | "any"; hideStable: boolean; liquidOnly: boolean; q: string; sortKey: string; sortDir: 1 | -1; selected: string | null }

const view: View = { basis: "usdt_upbit", vs: "onchain", exchange: "any", hideStable: true, liquidOnly: true, q: "", sortKey: "now", sortDir: -1, selected: null };
let hist: History | null = null;

/** Inline SVG sparkline. Null gaps break the line. Returns null when fewer than 2 numeric points. */
function spark(values: (number | null)[], w = 84, h = 20, title = ""): SVGSVGElement | null {
  const nums = values.filter((v): v is number => v !== null && isFinite(v));
  if (nums.length < 2) return null;
  const min = Math.min(...nums), max = Math.max(...nums);
  const span = max - min || 1;
  const n = values.length;
  const x = (i: number) => (n === 1 ? 0 : (i / (n - 1)) * (w - 2)) + 1;
  const y = (v: number) => h - 2 - ((v - min) / span) * (h - 4);
  let d = "", pen = false;
  values.forEach((v, i) => { if (v === null || !isFinite(v)) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `; pen = true; });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`); svg.setAttribute("width", String(w)); svg.setAttribute("height", String(h)); svg.setAttribute("class", "spark");
  if (min < 0 && max > 0) { const z = document.createElementNS("http://www.w3.org/2000/svg", "line"); z.setAttribute("x1", "1"); z.setAttribute("x2", String(w - 1)); z.setAttribute("y1", y(0).toFixed(1)); z.setAttribute("y2", y(0).toFixed(1)); z.setAttribute("class", "zero"); svg.append(z); }
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", d.trim()); svg.append(p);
  const last = nums[nums.length - 1];
  const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle"); dot.setAttribute("cx", x(values.length - 1).toFixed(1)); dot.setAttribute("cy", y(last).toFixed(1)); dot.setAttribute("r", "1.8"); svg.append(dot);
  const t = document.createElementNS("http://www.w3.org/2000/svg", "title"); t.textContent = title || `${values.length} snapshots | min ${min.toFixed(2)} | max ${max.toFixed(2)}`; svg.append(t);
  return svg;
}

function tokenSeries(coinId: string): (number | null)[] { return hist ? hist.points.map((p) => p.premium[coinId] ?? null) : []; }

const FLAG_TEXT: Record<Flag, { label: string; title: string; level: "info" | "warn" | "bad" }> = {
  cg_anomaly: { label: "CG anomaly", title: "Coingecko marks this KRW ticker is_anomaly: its price deviates from the global aggregate. Here that deviation is the thing being measured.", level: "info" },
  cg_stale: { label: "stale", title: "Coingecko marks this ticker is_stale: no recent trade update.", level: "warn" },
  thin_liquidity: { label: "thin pool", title: "The chosen Solana pool holds under $100k. The onchain price is easy to move; do not read the premium as capturable.", level: "warn" },
  no_onchain: { label: "no onchain price", title: "Coingecko lists a Solana address for this coin but no priced pool was found.", level: "warn" },
  mismatch_suspect: { label: "mismatch?", title: "Premium beyond 30% on the FX basis. Usually a symbol collision or a dead bridged pool, not a real gap. Excluded from ranking.", level: "bad" },
  price_disagrees: { label: "pool price off", title: "The chosen Solana pool's price is more than 5% away from Coingecko's global price for this coin, so it is not a fair reference (fake reserve, stale pool or wrong pair). Excluded from ranking, headline and alerts.", level: "bad" },
  upbit_warning: { label: "Upbit warning", title: "Upbit market_event.warning is on (investment warning designation).", level: "bad" },
  upbit_caution: { label: "Upbit caution", title: "Upbit market_event.caution flags are on (price spike, volume spike, deposit surge, concentration or global price gap).", level: "warn" },
  bithumb_deposit_off: { label: "Bithumb deposit off", title: "Bithumb reports deposits for this asset are suspended. A premium you cannot deliver into is not capturable.", level: "bad" },
  bithumb_withdraw_off: { label: "Bithumb withdraw off", title: "Bithumb reports withdrawals for this asset are suspended.", level: "bad" },
  native_elsewhere: { label: "native elsewhere", title: "This coin is native to another chain (Coingecko asset_platform_id) and also issued on Solana. Upbit most likely credits deposits on the native chain, not Solana, so a Solana-side buy may not be deliverable. Not counted in paper results.", level: "warn" },
  stablecoin: { label: "stable", title: "Dollar or euro stablecoin. Its KRW premium is the dollar premium itself.", level: "info" },
  upbit_status_unknown: { label: "Upbit status unknown", title: "The Upbit market list could not be read in this snapshot, so warning and caution flags are unknown, not clear.", level: "warn" },
  bithumb_status_unknown: { label: "Bithumb status unknown", title: "Bithumb asset status could not be read in this snapshot, so deposit and withdrawal state is unknown, not open.", level: "warn" },
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string | null | undefined)[]): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k === "class" ? (n.className = v) : n.setAttribute(k, v);
  for (const c of children) if (c !== null && c !== undefined) n.append(c);
  return n;
};

function premiumOf(t: TokenRow, exchange: ExchangeId | "any", basis: Basis, vs: Vs): { pct: number; exchange: ExchangeId } | null {
  const cands = t.premiums.filter((p) => p.basis === basis && p.vs === vs && (exchange === "any" || p.exchange === exchange));
  if (!cands.length) return null;
  // With "any", prefer Upbit (deeper market), else the first.
  const p = cands.find((c) => c.exchange === "upbit") ?? cands[0];
  return { pct: p.pct, exchange: p.exchange };
}

function rowsFor(s: Snapshot): TokenRow[] {
  let rows = s.tokens.slice();
  if (view.hideStable) rows = rows.filter((t) => !t.flags.includes("stablecoin"));
  if (view.liquidOnly) rows = rows.filter(isReference);
  if (view.exchange !== "any") rows = rows.filter((t) => t.quotes.some((q) => q.exchange === view.exchange));
  if (view.q) { const q = view.q.toLowerCase(); rows = rows.filter((t) => t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q) || t.coin_id.includes(q)); }
  const key = (t: TokenRow): number => {
    switch (view.sortKey) {
      case "now": return t.fresh && t.fresh.roundtrip_spread_pct <= COSTS.max_roundtrip_spread_pct ? t.fresh.premium_pct : -Infinity;
      case "premium": return premiumOf(t, view.exchange, view.basis, view.vs)?.pct ?? -Infinity;
      case "rev10k": return reversePaper(t).net ?? -Infinity;
      case "liquidity": return t.onchain?.pool_reserve_usd ?? -Infinity;
      case "volume": return t.quotes.reduce((a, q) => a + (q.volume_24h_usd_cg ?? 0), 0);
      case "net10k": return netAt(s, t, 10_000) ?? -Infinity;
      case "symbol": return 0;
      default: return 0;
    }
  };
  const finite = (v: number) => (isFinite(v) ? v : -1e12); // -Infinity minus -Infinity is NaN and breaks the sort
  rows.sort((a, b) => view.sortKey === "symbol" ? a.symbol.localeCompare(b.symbol) * view.sortDir : (finite(key(b)) - finite(key(a))) * -view.sortDir);
  return rows;
}

function render(s: Snapshot) {
  const app = document.getElementById("app")!;
  app.replaceChildren();
  const b = s.basis;
  const gen = s.generated_at;
  const onchainFromCg = s.tokens.find((t) => t.onchain)?.onchain?.source === "coingecko-onchain";
  const onchainCredit = () => onchainFromCg
    ? el("a", { href: ATTR.url, target: "_blank", rel: "noopener" }, "Onchain data: Coingecko API")
    : el("span", {}, "On-chain data provided by ", el("a", { href: "https://www.geckoterminal.com", target: "_blank", rel: "noopener" }, "GeckoTerminal"));
  const attr = () => el("a", { class: "attr", href: ATTR.url, target: "_blank", rel: "noopener" }, ATTR.text);

  // Top bar: brand, sections, snapshot time and the attribution.
  const tab = (href: string, text: string, on = false) => el("a", { class: `tab${on ? " on" : ""}`, href }, text);
  app.append(el("header", { class: "top" },
    el("div", { class: "brand" }, el("span", { class: "mark", "aria-hidden": "true" }, el("i"), el("i")), el("span", { class: "word" }, "Kimchi Gap")),
    el("nav", { class: "tabs" }, tab("#board", "Board", true), tab("#holdings", "Sell where?"), tab("#replay", "Listing replay"), tab("#alerts", "Alerts")),
    el("div", { class: "meta" }, el("span", { class: "live" }), `Snapshot ${fmtTime(gen)}`, el("span", { class: "age" }, fmtAge(ageSeconds(gen))), attr()),
  ));

  // Hero: the one idea, and the two dollars it rests on.
  const dollarPremium = b.usdt_premium_pct_upbit;
  const liquid = s.tokens.filter((t) => isLiquid(t) && premiumOf(t, "upbit", "usdt_upbit", "onchain"));
  const med = (xs: number[]) => { const a = [...xs].sort((x, y) => x - y); const m = a.length >> 1; return a.length ? (a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) : null; };
  const medFx = med(liquid.map((t) => premiumOf(t, "upbit", "fx", "onchain")?.pct).filter((x): x is number => x !== undefined && x !== null));
  const medUsdt = med(liquid.map((t) => premiumOf(t, "upbit", "usdt_upbit", "onchain")!.pct));
  const same = liquid.map((t) => alertPremium(t, gen)).filter((p) => p && p.kind === "book").map((p) => p!.pct);
  const beyond = same.filter((x) => Math.abs(x) >= ALERT.premium_abs_pct).length;
  const counted = liquid.filter((t) => netAt(s, t, ALERT.size_usd) !== null || reversePaper(t).net !== null);
  const positive = counted.filter((t) => (netAt(s, t, ALERT.size_usd) ?? -1) >= 0 || (reversePaper(t).net ?? -1) >= 0);
  const kr = s.tokens.flatMap((t) => t.quotes);
  const maxBasis = Math.max(b.fx_krw_per_usd ?? 0, b.usdt_krw_upbit ?? 0) || 1;
  const bar = (k: string, src: string, v: number | null, cls: string) => el("div", { class: "drow" },
    el("div", { class: "dline" }, el("div", {}, el("div", { class: "dk" }, k), el("div", { class: "ds" }, src)), el("div", { class: "dv" }, v ? `${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} KRW` : "n/a")),
    el("div", { class: "track" }, el("div", { class: `fill ${cls}`, style: `width:${v ? Math.max(4, (v / maxBasis) * 100 - (cls === "fx" ? 12 : 0)).toFixed(1) : 0}%` })));
  const dcard = el("div", { class: "dollars" },
    el("div", { class: "dhead" }, el("span", {}, "Two dollars, one market"), el("span", { class: "ds" }, `FX read ${fmtTime(b.fx_as_of)}`)),
    bar("FX rate", "Coingecko exchange_rates (on weekends, the last close)", b.fx_krw_per_usd, "fx"),
    bar("Upbit USDT", "Coingecko exchanges/upbit/tickers", b.usdt_krw_upbit, "usdt"),
    el("div", { class: "dprem" }, el("span", {}, "Dollar premium in Korea"), el("span", { class: "n" }, fmtPct(dollarPremium))));
  const sp = hist ? spark(hist.points.map((p) => p.dollar_premium_pct), 160, 24, `dollar premium, last ${hist.points.length} snapshots`) : null;
  if (sp) dcard.append(el("div", { class: "ds" }, sp, ` dollar premium, last ${hist!.points.length} snapshots`));
  app.append(el("section", { class: "hero", id: "board" },
    el("div", { class: "statement" },
      el("div", { class: "eyebrow" }, "Korean premium, Solana tokens"),
      el("h1", {}, `Korea pays ${fmtPct(dollarPremium)} for a dollar.`, el("br"), "The token gap is what is left."),
      el("p", {}, `${s.tokens.length} Solana tokens with a KRW market on Upbit or Bithumb, priced on two dollars against their Solana pool, with every reason a gap might be fake or undeliverable. Coingecko marks ${kr.filter((q) => q.is_anomaly).length} of their ${kr.length} KRW tickers is_anomaly; this board shows how much of that is the dollar.`)),
    dcard));

  // Three numbers that answer "is there anything here right now?"
  const kpi = (label: string, big: string, note: string) => el("div", { class: "kpi" }, el("div", { class: "kl" }, label), el("div", { class: "kv" }, big), el("div", { class: "kn" }, note));
  app.append(el("section", { class: "kpis" },
    kpi(`Median Upbit premium, ${liquid.length} tokens with a fair $100k+ pool`, `${fmtPct(medFx)} → ${fmtPct(medUsdt)}`, "On FX, then on Upbit's own USDT. The anomaly is mostly the dollar."),
    kpi(`Beyond ±${ALERT.premium_abs_pct}% right now`, `${beyond} of ${same.length}`, "Same-moment premium: Upbit book mid against a Jupiter round trip, seconds apart."),
    kpi(`Positive at $${ALERT.size_usd.toLocaleString()} after fees`, `${positive.length} of ${counted.length}`, `Either direction, Jupiter quote and live Upbit books, ${COSTS.cex_taker_pct}% taker on each Upbit trade.`)));

  // Alerts strip.
  const feed = el("span", { class: "feeds" }, el("a", { href: `${import.meta.env.BASE_URL}data/alerts.xml` }, "RSS"), el("a", { href: `${import.meta.env.BASE_URL}data/alerts.json` }, "JSON"));
  const n = alertsData?.alerts.length ?? 0;
  const strip = el("section", { class: `alerts${n ? " on" : ""}`, id: "alerts" },
    el("span", { class: "state" }, el("span", { class: "dot" }), n ? `${n} alert${n > 1 ? "s" : ""}` : "No alerts right now"),
    el("span", { class: "what" }, n ? "Paper numbers under stated assumptions, not advice." : `The feed fills when a token moves past ±${ALERT.premium_abs_pct}% at the same moment or a $${ALERT.size_usd.toLocaleString()} trade pays after fees.`), feed);
  // Past hits: every snapshot records the alerts it raised, so the strip can say how often the feed fires.
  if (hist) {
    const since = Date.parse(gen) - 48 * 3600e3;
    const pts = hist.points.filter((p) => Date.parse(p.t) >= since && p.alerts !== undefined);
    if (pts.length) {
      const hits = pts.flatMap((p) => (p.alerts ?? []).map((a) => ({ ...a, t: p.t })));
      const last = hits.slice(-3).reverse().map((a) => `${a.symbol} ${fmtPct(a.value_pct)} (${a.kind === "net" ? "$10k" : "premium"}, ${fmtTime(a.t).slice(5, 16)})`).join(", ");
      strip.append(el("span", { class: "past" }, `Last 48 h: ${hits.length} alert${hits.length === 1 ? "" : "s"} in ${pts.filter((p) => (p.alerts ?? []).length).length} of ${pts.length} recorded snapshots${last ? `. Latest: ${last}` : ""}.`));
    }
  }
  if (alertsData && n) {
    const ul = el("ul");
    for (const a of alertsData.alerts.slice(0, 8)) {
      const li = el("li", {}, el("span", { class: a.value_pct >= 0 ? "pos" : "neg" }, fmtPct(a.value_pct)), ` ${a.text}`);
      li.addEventListener("click", () => { const t = s.tokens.find((x) => x.coin_id === a.coin_id); if (t) { view.selected = t.coin_id; renderTable(s); renderDetail(s, t); } });
      ul.append(li);
    }
    strip.append(ul);
  }
  app.append(strip);

  const controls = el("div", { class: "controls" });
  controls.append(seg("Dollar", [["usdt_upbit", "Upbit USDT"], ["fx", "FX"]], view.basis, (v) => { view.basis = v as Basis; render(s); }));
  controls.append(seg("Against", [["onchain", "Solana pool"], ["global", "Coingecko global"]], view.vs, (v) => { view.vs = v as Vs; render(s); }));
  controls.append(seg("Exchange", [["any", "All"], ["upbit", "Upbit"], ["bithumb", "Bithumb"]], view.exchange, (v) => { view.exchange = v as ExchangeId | "any"; render(s); }));
  controls.append(check("Hide stablecoins", view.hideStable, (v) => { view.hideStable = v; render(s); }));
  controls.append(check("Fair reference pools only", view.liquidOnly, (v) => { view.liquidOnly = v; render(s); }, "Pool of at least $100k, price within 5% of Coingecko's global price, no symbol collision"));
  const search = el("input", { type: "search", placeholder: "Search symbol or name", value: view.q });
  search.addEventListener("input", () => { view.q = search.value; renderTable(s); });
  controls.append(el("span", { class: "grow" }), search);
  app.append(controls);

  app.append(el("div", { id: "table" }));
  app.append(el("section", { class: "detail", id: "detail" }));
  app.append(el("section", { class: "holdings card", id: "holdings" }));
  app.append(el("section", { class: "replay card", id: "replay" }));
  renderTable(s);
  renderHoldings(s);
  mountReplay(document.getElementById("replay")!, import.meta.env.BASE_URL);

  const srcList = el("ul", {}, ...s.sources.map((x) => el("li", {}, el("span", { class: x.ok ? "ok" : "fail" }, x.ok ? "ok " : "FAIL "), `${x.name} | ${fmtTime(x.as_of)} | `, el("a", { href: x.url, target: "_blank", rel: "noopener" }, x.url), x.note ? ` | ${x.note}` : "")));
  app.append(el("footer", { class: "sources" },
    el("div", {}, "Sources in this snapshot (each number on the board comes from one of these, at the time shown):"), srcList,
    el("div", { class: "attribution" }, attr(), " | ", onchainCredit(), " | Read-only. Paper numbers. Nothing here is advice or an executable quote."),
  ));
}

function seg(label: string, opts: [string, string][], cur: string, on: (v: string) => void) {
  const w = el("div", { class: "seg" });
  for (const [v, text] of opts) { const bt = el("button", { class: v === cur ? "on" : "" }, text); bt.addEventListener("click", () => on(v)); w.append(bt); }
  return el("label", { class: "segl" }, el("span", {}, label), w);
}
function check(label: string, cur: boolean, on: (v: boolean) => void, title = "") {
  const c = el("input", { type: "checkbox", id: "chk-" + label.split(" ")[0].toLowerCase() }); c.checked = cur; c.addEventListener("change", () => on(c.checked));
  return el("label", { class: "chk", title }, c, label);
}

function renderTable(s: Snapshot) {
  const host = document.getElementById("table")!;
  const rows = rowsFor(s);
  const gen = s.generated_at;
  const th = (key: string | null, text: string, cls = "", title = "") => {
    const h = el("th", { class: cls + (key ? " sort" : "") + (view.sortKey === key ? " on" : ""), title }, text + (key && view.sortKey === key ? (view.sortDir === -1 ? " ▾" : " ▴") : ""));
    if (key) h.addEventListener("click", () => { if (view.sortKey === key) view.sortDir = view.sortDir === -1 ? 1 : -1; else { view.sortKey = key; view.sortDir = -1; } renderTable(s); });
    return h;
  };
  const basisText = view.basis === "fx" ? "FX" : "USDT";
  const vsText = view.vs === "onchain" ? "Solana pool" : "Coingecko global";
  const table = el("table", { class: "board" },
    el("thead", {}, el("tr", {},
      th("symbol", "Token", "l"), el("th", {}, "Korea"), el("th", {}, vsText),
      th("now", "Premium now", "", "Upbit order-book mid over the KRW-USDT mid, against the Solana mid of a $1k Jupiter round trip, read seconds apart"),
      th("premium", `Last trade (${basisText})`, "", "Coingecko's last KRW trade converted on the chosen dollar; often minutes old"),
      th("net10k", "$10k Solana → Upbit", "", "Buy on Solana via Jupiter, sell into the Upbit bids, buy USDT at the asks, after fees"),
      th("rev10k", "$10k Upbit → Solana", "", "Sell USDT into the KRW-USDT bids, buy the token at the Upbit asks, sell on Solana via Jupiter, after fees"),
      th("liquidity", "Pool"), el("th", { class: "l" }, "Flags"))),
  );
  const tbody = el("tbody");
  if (!rows.length) tbody.append(el("tr", {}, el("td", { class: "empty", colspan: "9" }, "No rows match the filters.")));
  for (const t of rows) {
    const up = t.quotes.find((q) => q.exchange === "upbit");
    const q0 = (view.exchange === "bithumb" ? t.quotes.find((q) => q.exchange === "bithumb") : up) ?? t.quotes[0];
    const p = premiumOf(t, view.exchange, view.basis, view.vs);
    const cmp = view.vs === "onchain" ? t.onchain?.price_usd ?? null : t.global_usd;
    const tr = el("tr", { class: (!isReference(t) ? "dim " : "") + (view.selected === t.coin_id ? "sel" : "") });
    tr.append(el("td", { class: "l" }, el("div", {}, el("span", { class: "sym" }, t.symbol), el("span", { class: "name" }, t.name)), el("span", { class: "mint" }, shortAddr(t.mint, 4))));
    tr.append(el("td", {}, el("span", { class: "num" }, fmtKrw(q0.last_krw).replace(" KRW", "")), el("span", { class: "sub" }, `${q0.exchange === "upbit" ? "Upbit" : "Bithumb"} KRW`)));
    tr.append(el("td", {}, el("span", { class: "num" }, fmtUsd(cmp)), el("span", { class: "sub" }, view.vs === "onchain" ? (t.onchain?.top_pool ? t.onchain.top_pool.name : "no pool") : "simple/price")));
    // Premium now: same-moment book mid against the Solana mid.
    const f = t.fresh;
    const nowCell = el("td", { class: "now" });
    if (f) {
      const loose = f.roundtrip_spread_pct > COSTS.max_roundtrip_spread_pct;
      const w = Math.min(28, Math.abs(f.premium_pct) * 28);
      nowCell.append(el("div", { class: "nowv" }, el("span", { class: "track" }, el("span", { class: `b ${f.premium_pct >= 0 ? "pos" : "neg"}`, style: `width:${Math.max(2, w).toFixed(1)}px;${f.premium_pct >= 0 ? "left:28px" : `left:${(28 - Math.max(2, w)).toFixed(1)}px`}` })), el("span", { class: `num big ${tone(f.premium_pct)}` }, fmtPct(f.premium_pct))),
        el("span", { class: "sub", title: `Upbit book mid ${fmtKrw(f.upbit_mid_krw)} over USDT mid ${fmtKrw(f.usdt_mid_krw)}, against the Solana mid ${fmtUsd(f.solana_mid_usd)} (Jupiter $1k buy ${fmtUsd(f.jupiter_1k_buy_usd)}, sell back ${fmtUsd(f.jupiter_1k_sell_usd)}), read ${fmtTime(f.book_read_at)}` }, loose ? `Solana spread ${f.roundtrip_spread_pct.toFixed(1)}%, too loose` : `mid to mid, ${f.gap_s}s apart`));
    } else nowCell.append(el("span", { class: "num muted" }, "n/a"), el("span", { class: "sub" }, isReference(t) ? "no $1k route or book" : "not a fair reference"));
    tr.append(nowCell);
    // Last trade: Coingecko's ticker on the chosen basis, greyed when the trade is old.
    const tickAge = ageSecondsAt(q0.ticker_timestamp ?? q0.last_fetch_at, gen);
    const old = tickAge !== null && tickAge > 600;
    const lastCell = el("td", {}, el("span", { class: `num ${old ? "muted" : tone(p?.pct ?? null)}` }, p ? fmtPct(p.pct) : "n/a"), el("span", { class: `sub${old ? " warn" : ""}`, title: `ticker time ${fmtTime(q0.ticker_timestamp)}, snapshot ${fmtTime(gen)}` }, tickAge === null ? "" : `trade ${ageText(tickAge)} old`));
    if (view.basis === "usdt_upbit" && view.vs === "onchain") { const spk = spark(tokenSeries(t.coin_id), 72, 16, "Upbit vs Solana, USDT basis, history"); if (spk) lastCell.append(el("span", { class: "sub" }, spk)); }
    tr.append(lastCell);
    const p10 = paperResult(t, ALERT.size_usd), r10 = reversePaper(t);
    const short = (why: string | null) => t.flags.includes("native_elsewhere") ? `native: ${t.native_platform ?? "other chain"}` : (why ?? "n/a").split(":")[0];
    tr.append(el("td", {}, p10.net === null ? el("span", { class: "num muted" }, "n/a") : el("span", { class: `num ${tone(p10.net)}` }, fmtPct(p10.net)), el("span", { class: "sub", title: p10.why ?? "" }, p10.net === null ? short(p10.why) : "after fees")));
    tr.append(el("td", {}, r10.net === null ? el("span", { class: "num muted" }, "n/a") : el("span", { class: `num ${tone(r10.net)}` }, fmtPct(r10.net)), el("span", { class: "sub", title: r10.why ?? "" }, r10.net === null ? short(r10.why) : "after fees")));
    tr.append(el("td", {}, el("span", { class: "num" }, fmtUsdCompact(t.onchain?.pool_reserve_usd)), el("span", { class: "sub" }, t.onchain?.top_pool?.dex ?? "")));
    tr.append(el("td", { class: "l" }, chips(t.flags)));
    tr.addEventListener("click", () => { view.selected = t.coin_id; renderTable(s); renderDetail(s, t); });
    tbody.append(tr);
  }
  table.append(tbody);
  const all = s.tokens.length;
  host.replaceChildren(el("div", { class: "tablewrap" }, table), el("div", { class: "tfoot" }, el("span", {}, `${rows.length} of ${all} shown.${view.liquidOnly ? " Hidden: pools under $100k, pool price off from Coingecko global, symbol collisions." : ""}${view.hideStable ? " Stablecoins hidden." : ""}`), el("span", { class: "credit" }, el("a", { href: ATTR.url, target: "_blank", rel: "noopener" }, ATTR.text), "  ", s.tokens.find((x) => x.onchain)?.onchain?.source === "coingecko-onchain" ? "Onchain data: Coingecko API" : el("span", {}, "On-chain data provided by ", el("a", { href: "https://www.geckoterminal.com", target: "_blank", rel: "noopener" }, "GeckoTerminal")))));
  if (view.selected) { const t = s.tokens.find((x) => x.coin_id === view.selected); if (t) renderDetail(s, t); }
}

const tone = (v: number | null | undefined) => (v === null || v === undefined ? "muted" : v >= 0.005 ? "pos" : v <= -0.005 ? "neg" : "muted");
const ageText = (sec: number) => (sec < 60 ? `${Math.round(sec)} s` : sec < 3600 ? `${Math.round(sec / 60)} min` : `${(sec / 3600).toFixed(1)} h`);
function ageSecondsAt(iso: string | null | undefined, at: string): number | null { if (!iso) return null; const a = Date.parse(at) - Date.parse(iso); return isFinite(a) ? Math.max(0, a / 1000) : null; }

function chips(flags: Flag[]) {
  const w = el("span", { class: "chips" });
  for (const f of flags) { const m = FLAG_TEXT[f]; w.append(el("span", { class: `chip ${m.level === "info" ? "" : m.level}`, title: m.title }, m.label)); }
  return w;
}

function renderDetail(s: Snapshot, t: TokenRow) {
  const host = document.getElementById("detail")!;
  const b = s.basis;
  const kv = (rows: [string, string | Node][]) => el("table", { class: "kv" }, ...rows.map(([k, v]) => el("tr", {}, el("td", {}, k), el("td", {}, v))));
  const quoteBlocks = t.quotes.map((q) => {
    const usdFx = b.fx_krw_per_usd ? q.last_krw / b.fx_krw_per_usd : null;
    const usdUsdt = b.usdt_krw_upbit ? q.last_krw / b.usdt_krw_upbit : null;
    return el("div", { class: "card" }, el("div", { class: "k" }, `${q.exchange} ${q.pair}`), kv([
      ["Last price", fmtKrw(q.last_krw)],
      ["As USD on FX basis", `${fmtUsd(usdFx)} (÷ ${b.fx_krw_per_usd?.toFixed(2)})`],
      ["As USD on Upbit USDT basis", `${fmtUsd(usdUsdt)} (÷ ${b.usdt_krw_upbit})`],
      ["Coingecko's own USD conversion", fmtUsd(q.converted_usd_cg)],
      ["24h volume", `${q.volume_24h_base === null ? "n/a" : q.volume_24h_base.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${q.base} | ${fmtKrw(q.volume_24h_krw)} (base × last) | ${fmtUsdCompact(q.volume_24h_usd_cg)} (Coingecko converted)`],
      ["Ticker time", `${fmtTime(q.ticker_timestamp)} | fetched ${fmtTime(q.last_fetch_at)}`],
      ["Depth to move 2% (Coingecko)", `down ${fmtUsdCompact(q.depth_down_2pct_usd ?? null)} | up ${fmtUsdCompact(q.depth_up_2pct_usd ?? null)}`],
      ["Coingecko flags", `is_anomaly ${q.is_anomaly} | is_stale ${q.is_stale} | trust ${q.trust_score ?? "n/a"}`],
      ["Market page", q.trade_url ? el("a", { href: q.trade_url, target: "_blank", rel: "noopener" }, q.trade_url) : "n/a"],
    ]));
  });
  const oc = t.onchain;
  const onchainBlock = el("div", { class: "card" }, el("div", { class: "k" }, "Solana onchain"), kv([
    ["Price", fmtUsd(oc?.price_usd)],
    ["Price source", oc ? (oc.price_source === "pool" ? "the chosen pool's price for this token" : "aggregate token price (no paired pool found)") : "n/a"],
    ["Chosen pool reserve", fmtUsdCompact(oc?.pool_reserve_usd)],
    ["Token-level reserve (reported; not comparable to the pool, can be inflated)", fmtUsdCompact(oc?.total_reserve_usd)],
    ["24h volume", fmtUsdCompact(oc?.volume_24h_usd)],
    ["Top pool", oc?.top_pool ? `${oc.top_pool.dex} | ${oc.top_pool.name} | reserve ${fmtUsdCompact(oc.top_pool.reserve_usd)}` : "none"],
    ["Pool address", oc?.top_pool ? el("a", { href: `https://solscan.io/account/${oc.top_pool.address}`, target: "_blank", rel: "noopener" }, shortAddr(oc.top_pool.address, 8)) : "n/a"],
    ["Mint", el("a", { href: `https://solscan.io/token/${t.mint}`, target: "_blank", rel: "noopener" }, t.mint)],
    ["Swap on Jupiter (you review and sign in your own wallet; this board never signs)", (() => {
      const w = el("span", {});
      const buy = el("button", { class: "ghost small" }, `Buy ${t.symbol}`); buy.addEventListener("click", () => openSwap(USDC, t.mint, 1000, 6).catch(() => window.open(`https://jup.ag/swap/${USDC}-${t.mint}`, "_blank")));
      const sl = el("button", { class: "ghost small" }, `Sell ${t.symbol}`); sl.addEventListener("click", () => openSwap(t.mint, USDC).catch(() => window.open(`https://jup.ag/swap/${t.mint}-${USDC}`, "_blank")));
      w.append(buy, " ", sl); return w;
    })()],
    ["Source", `${oc?.source ?? "n/a"} | ${fmtTime(oc?.as_of)}`],
    ["Coingecko global (simple/price)", `${fmtUsd(t.global_usd)} | ${fmtKrw(t.global_krw)}`],
  ]));
  const premiumBlock = el("div", { class: "card" }, el("div", { class: "k" }, "Premiums (KRW price converted, over the comparison price)"), kv([...t.premiums.map((p) => [`${p.exchange} vs ${p.vs} on ${p.basis === "fx" ? "FX" : "Upbit USDT"} basis (last trade)`, el("span", { class: p.pct >= 0 ? "pos" : "neg" }, fmtPct(p.pct))] as [string, Node]),
    ...(t.fresh ? [[`upbit book mid vs Solana mid ($1k Jupiter round trip), same moment (${fmtTime(t.fresh.book_read_at)})`, el("span", { class: t.fresh.premium_pct >= 0 ? "pos" : "neg" }, fmtPct(t.fresh.premium_pct))] as [string, Node]] : [])]));
  host.replaceChildren(
    el("h2", {}, `${t.symbol} | ${t.name} | `, el("a", { href: `https://www.coingecko.com/en/coins/${t.coin_id}`, target: "_blank", rel: "noopener" }, "Coingecko")),
    walkCard(t) ?? "",
    el("div", { class: "grid" }, ...quoteBlocks, onchainBlock, premiumBlock),
    impactBlock(s, t),
  );
  // Not when embedded or in a single-section view: scrollIntoView would scroll the embedding box too.
  if (window.parent === window && !new URLSearchParams(location.search).get("only")) host.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// Cost assumptions for the paper edge. They are assumptions, shown as such on screen with their
// sources; change here if you disagree.
// COSTS and ALERT thresholds live in src/costs.ts, shared with the snapshot builder (alerts).

function impactBlock(s: Snapshot, t: TokenRow) {
  if (!t.impact.length) {
    return el("div", { class: "card note", style: "margin-top:10px" }, `Can this gap be captured? No size quotes for this token (${paperResult(t, 1_000).why}). Treat the premium as a paper number.`);
  }
  const header = el("tr", {}, ...["Buy size (USDC)", "Tokens out", "Effective buy price", "vs onchain price", "Jupiter impact", "Route", "Sold into Upbit bids, avg KRW", "KRW to USDT at asks, avg KRW", "USDT back", `After ${COSTS.total_pct.toFixed(2)}% fees`].map((h) => el("th", {}, h)));
  const rows = t.impact.map((i) => {
    const k = i.korea;
    const p = paperResult(t, i.size_usd);
    return el("tr", {},
      el("td", {}, `$${i.size_usd.toLocaleString()}`), el("td", {}, i.out_tokens.toLocaleString("en-US", { maximumFractionDigits: 4 })), el("td", {}, fmtUsd(i.effective_price_usd)),
      el("td", { class: (i.vs_onchain_pct ?? 0) > 0 ? "neg" : "pos" }, fmtPct(i.vs_onchain_pct)), el("td", {}, i.jupiter_price_impact_pct === null ? "n/a" : fmtPct(i.jupiter_price_impact_pct)), el("td", { class: "l route" }, i.route),
      el("td", {}, k?.sell_avg_krw ? fmtKrw(k.sell_avg_krw) : "n/a", k && !k.complete ? el("span", { class: "sub" }, "book ran out") : null),
      el("td", {}, k?.usdt_avg_krw ? fmtKrw(k.usdt_avg_krw) : "n/a"),
      el("td", {}, k ? `$${k.usdt_received.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : "n/a", k ? el("span", { class: "sub" }, `book ${k.gap_s}s after quote`) : null),
      p.net !== null ? el("td", { class: p.net >= 0 ? "pos" : "neg" }, fmtPct(p.net)) : el("td", { class: "s" }, p.why ?? "n/a"),
    );
  });
  const table = el("table", { class: "board", style: "margin-top:8px" }, el("thead", {}, header), el("tbody", {}, ...rows));
  const asOf = t.impact[0].as_of;
  return el("div", { class: "card", style: "margin-top:10px" },
    el("div", { class: "k" }, "What would this gap be worth at size? Buy on Solana with USDC, sell the same tokens into the Upbit KRW bids, buy USDT with the KRW at the Upbit KRW-USDT asks, compare USDT back with USDC in. On paper: Jupiter quotes at " + fmtTime(asOf) + ", Upbit books seconds later. Nothing is executed and nothing here is advice."),
    el("div", { style: "overflow-x:auto" }, table),
    (() => {
      const r = t.reverse, rp = reversePaper(t);
      if (!r) return null;
      return el("div", { class: "k", style: "margin-top:8px" }, `Reverse at $${r.size_usdt.toLocaleString()}: USDT sold into the KRW-USDT bids for ${fmtKrw(r.krw_after_fee)}, ${r.tokens_bought.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${t.symbol} bought at the Upbit asks (avg ${r.token_avg_krw ? fmtKrw(r.token_avg_krw) : "n/a"}), sold on Solana via Jupiter for ${r.usdc_out === null ? "n/a" : `$${r.usdc_out.toLocaleString("en-US", { maximumFractionDigits: 2 })}`}${r.route ? ` (${r.route})` : ""}, quote ${r.gap_s}s after the book: `, rp.net !== null ? el("span", { class: rp.net >= 0 ? "pos" : "neg" }, fmtPct(rp.net)) : el("span", {}, rp.why ?? "n/a"), " after fees.");
    })(),
    el("div", { class: "s", style: "margin-top:6px" },
      `Fees assumed: taker ${COSTS.cex_taker_pct}% × ${COSTS.cex_trades} Upbit trades per `, el("a", { href: COSTS.cex_fee_source.url, target: "_blank", rel: "noopener" }, COSTS.cex_fee_source.text),
      `. Measured, not assumed: the buy price per `, el("a", { href: COSTS.quote_source.url, target: "_blank", rel: "noopener" }, COSTS.quote_source.text),
      `, and both Korean legs per `, el("a", { href: COSTS.book_source.url, target: "_blank", rel: "noopener" }, COSTS.book_source.text),
      `. A result counts only when both books cover the full size, quote and book are under ${COSTS.max_gap_s}s apart, and the coin is native to Solana or only on Solana (a coin native to another chain is most likely credited there by Upbit). ${COSTS.transfer_note} The reverse line prices the other direction (buy in Korea, sell on Solana) the same way. Execution is yours: the Jupiter link above opens a swap in your own wallet; this board never signs or sends.`),
  );
}

/** The $10k paper trade as three steps, each priced from a live quote or book, and the gates it passed. */
function walkCard(t: TokenRow): HTMLElement | null {
  const i = t.impact.find((x) => x.size_usd === ALERT.size_usd);
  const k = i?.korea;
  const p = paperResult(t, ALERT.size_usd);
  if (!i || !k) return null;
  const n = (v: number, d = 2) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const step = (num: string, title: string, src: string, flow: string, avg: string) => el("div", { class: "step" }, el("span", { class: "n" }, num), el("span", { class: "t" }, title), el("span", { class: "src" }, src), el("span", { class: "f" }, flow), el("span", { class: "a" }, avg));
  const tokens = n(i.out_tokens, i.out_tokens >= 100 ? 2 : 4);
  const native = !t.flags.includes("native_elsewhere");
  const gate = (ok: boolean, text: string) => el("span", { class: ok ? "ok" : "no" }, text);
  return el("div", { class: "card", style: "margin-bottom:12px" },
    el("div", { class: `result ${p.net !== null && p.net >= 0 ? "pos" : "neg"}` }, el("span", {}, `$${ALERT.size_usd.toLocaleString()} bought on Solana, sold in Korea`), el("span", { class: "n" }, p.net !== null ? fmtPct(p.net) : "not counted")),
    el("div", { class: "walk" },
      step("1", "Buy on Solana", `Jupiter quote, ${i.route}`, `$${ALERT.size_usd.toLocaleString()} USDC → ${tokens} ${t.symbol}`, `avg ${fmtUsd(i.effective_price_usd)}`),
      step("2", "Sell into Upbit bids", `KRW-${t.quotes.find((q) => q.exchange === "upbit")?.base ?? t.symbol} book, walked level by level`, `→ ${n(k.krw_received, 0)} KRW`, `avg ${fmtKrw(k.sell_avg_krw)}, after ${COSTS.cex_taker_pct}% fee`),
      step("3", "Buy USDT at Upbit asks", "KRW-USDT book", `→ ${n(k.usdt_received)} USDT`, `avg ${fmtKrw(k.usdt_avg_krw)}, after ${COSTS.cex_taker_pct}% fee`)),
    el("div", { class: "gates" }, gate(k.complete, k.complete ? "both books cover the full size" : "a book ran out before the full size"), gate(k.gap_s <= COSTS.max_gap_s, `quote and book ${k.gap_s}s apart (limit ${COSTS.max_gap_s}s)`), gate(native, native ? "native chain is Solana (Coingecko asset_platform_id)" : `native chain is ${t.native_platform} (Coingecko asset_platform_id)`)),
    p.net === null && p.why ? el("div", { class: "s" }, `Not counted: ${p.why}.`) : null,
    el("div", { class: "s" }, `Not modeled: withdrawal fees, transfer time and the price move meanwhile, travel-rule checks. Book levels walked are stored in the snapshot and walked again by npm run snapshot:check.`));
}

/** Paper result for a buy of `size` USDC (see src/paper.ts). */
function netAt(_s: Snapshot, t: TokenRow, size: number): number | null {
  return paperResult(t, size).net;
}

// Holdings panel: paste an address or connect an injected wallet, then see which of your Solana
// tokens have a KRW market and how they price in Korea right now. Read-only.
const holdings: { address: string; rows: Holding[]; msg: string; rpc: string } = { address: "", rows: [], msg: "", rpc: DEFAULT_RPC };

function renderHoldings(s: Snapshot) {
  const host = document.getElementById("holdings")!;
  const input = el("input", { type: "text", placeholder: "Solana address (paste) or connect a wallet", value: holdings.address, spellcheck: "false" });
  const go = el("button", {}, "Look up");
  const conn = el("button", { class: "ghost" }, injectedProvider() ? "Connect wallet" : "No wallet detected");
  const msg = el("span", { class: "msg" }, holdings.msg);
  const run = async (addr: string) => {
    if (!looksLikeAddress(addr)) { holdings.msg = "That does not look like a Solana address."; renderHoldings(s); return; }
    holdings.address = addr.trim(); holdings.msg = `reading ${holdings.rpc} …`; renderHoldings(s);
    try { const r = await fetchHoldings(holdings.address, holdings.rpc); holdings.rows = r.rows; holdings.msg = `${r.rows.length} balances via ${r.source} | ${fmtTime(new Date().toISOString())}`; }
    catch (e) { holdings.rows = []; holdings.msg = `Could not read balances: ${String(e)}. Try again in a moment.`; }
    renderHoldings(s);
  };
  go.addEventListener("click", () => run(input.value));
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") run(input.value); });
  conn.addEventListener("click", async () => { const a = await connectWallet(); if (a) { input.value = a; run(a); } else { holdings.msg = "No wallet connected."; renderHoldings(s); } });
  host.replaceChildren(
    el("div", { class: "section-title" }, "Sell where?"),
    el("div", { class: "section-head" }, "Holding a token that trades in Korea? See which side pays more for your amount, right now."),
    el("div", { class: "k" }, "Your holdings in Korea. Paste any Solana address or connect a wallet (read-only, public key only). Balances via the Jupiter balances API with Solana JSON-RPC as fallback, priced with this snapshot. ", el("a", { href: ATTR.url, target: "_blank", rel: "noopener" }, ATTR.text), " (KRW markets and Solana mints)", s.tokens.find((t) => t.onchain)?.onchain?.source === "coingecko-onchain" ? " and onchain prices." : el("span", {}, "; on-chain data provided by ", el("a", { href: "https://www.geckoterminal.com", target: "_blank", rel: "noopener" }, "GeckoTerminal"), ".")),
    el("div", { class: "row" }, input, go, conn, msg),
    sellPanel(s),
  );
  if (!holdings.rows.length) return;
  const byMint = new Map(s.tokens.map((t) => [t.mint, t]));
  const matched = holdings.rows.map((h) => ({ h, t: byMint.get(h.mint) })).filter((x): x is { h: Holding; t: TokenRow } => !!x.t);
  const others = holdings.rows.length - matched.length;
  if (!matched.length) { host.append(el("div", { class: "msg" }, `None of these ${holdings.rows.length} balances has a KRW market on Upbit or Bithumb in this snapshot.`)); return; }
  const table = el("table", { class: "board", style: "margin-top:8px" },
    el("thead", {}, el("tr", {}, el("th", { class: "l" }, "Token"), el("th", {}, "Balance"), el("th", {}, "Value onchain (USD)"), el("th", {}, "Value in Korea (KRW)"), el("th", {}, "Same KRW as USD (USDT basis)"), el("th", {}, "Korea vs onchain (USDT basis)"), el("th", { class: "l" }, "Flags"), el("th", {}, ""))),
  );
  const tb = el("tbody");
  let totalUsd = 0;
  for (const { h, t } of matched.sort((a, b) => (b.h.amount * (b.t.onchain?.price_usd ?? 0)) - (a.h.amount * (a.t.onchain?.price_usd ?? 0)))) {
    const up = t.quotes.find((q) => q.exchange === "upbit") ?? t.quotes[0];
    const usd = t.onchain?.price_usd ? h.amount * t.onchain.price_usd : null;
    if (usd) totalUsd += usd;
    const krw = h.amount * up.last_krw;
    const krwAsUsd = s.basis.usdt_krw_upbit ? krw / s.basis.usdt_krw_upbit : null;
    const p = premiumOf(t, up.exchange, "usdt_upbit", "onchain");
    const tr = el("tr", {},
      el("td", { class: "l" }, el("span", { class: "sym" }, t.symbol), el("span", { class: "name" }, t.name)),
      el("td", {}, h.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })), el("td", {}, fmtUsd(usd)), el("td", {}, fmtKrw(krw), el("span", { class: "sub" }, `${up.exchange} ${fmtKrw(up.last_krw)}`)), el("td", {}, fmtUsd(krwAsUsd)),
      el("td", { class: p && p.pct >= 0 ? "pos" : "neg" }, fmtPct(p?.pct)), el("td", { class: "l" }, chips(t.flags)),
    );
    tr.addEventListener("click", () => { view.selected = t.coin_id; renderTable(s); renderDetail(s, t); });
    const sw = el("button", { class: "ghost small" }, "Sell where?");
    sw.addEventListener("click", (e) => { e.stopPropagation(); sell.coin = t.coin_id; sell.amount = String(+h.amount.toPrecision(8)); sell.result = null; runSell(s); });
    tr.append(el("td", {}, up.exchange === "upbit" ? sw : el("span", { class: "sub" }, "no Upbit market")));
    tb.append(tr);
  }
  table.append(tb);
  host.append(table, el("div", { class: "msg", style: "margin-top:6px" }, `${matched.length} of ${holdings.rows.length} balances have a KRW market (${others} do not) | matched value onchain ${fmtUsd(totalUsd)} | prices from snapshot ${fmtTime(s.generated_at)}`, " | ", el("a", { href: ATTR.url, target: "_blank", rel: "noopener" }, ATTR.text), " (KRW markets, Solana mints)"));
}

// Sell where? Live Upbit books and a live Jupiter quote for the same amount, seconds apart.
const sell: { coin: string; amount: string; result: SellWhere | null; busy: boolean; msg: string } = { coin: "", amount: "", result: null, busy: false, msg: "" };
function sellable(s: Snapshot): TokenRow[] {
  return s.tokens.filter((t) => isLiquid(t) && t.onchain?.decimals !== null && t.onchain?.decimals !== undefined && t.quotes.some((q) => q.exchange === "upbit"))
    .sort((a, b) => (b.onchain?.pool_reserve_usd ?? 0) - (a.onchain?.pool_reserve_usd ?? 0));
}
async function runSell(s: Snapshot) {
  const t = s.tokens.find((x) => x.coin_id === sell.coin);
  const amt = Number(sell.amount.replace(/,/g, ""));
  if (!t || !(amt > 0)) { sell.msg = "Pick a token and an amount."; renderHoldings(s); return; }
  const up = t.quotes.find((q) => q.exchange === "upbit");
  if (!up || t.onchain?.decimals === null || t.onchain?.decimals === undefined) { sell.msg = `${t.symbol} has no Upbit KRW market or no Solana decimals in this snapshot.`; renderHoldings(s); return; }
  sell.busy = true; sell.msg = `reading the Upbit KRW-${up.base} and KRW-USDT books, then a Jupiter quote …`; renderHoldings(s);
  try { sell.result = await sellWhere(`KRW-${up.base.toUpperCase()}`, t.mint, t.onchain.decimals, amt); sell.msg = ""; }
  catch (e) { sell.result = null; sell.msg = `Could not read the books or the quote: ${String(e)}`; }
  sell.busy = false; renderHoldings(s);
  document.getElementById("sellwhere")?.scrollIntoView({ block: "nearest" });
}
function sellPanel(s: Snapshot): HTMLElement {
  const list = sellable(s);
  if (!sell.coin && list.length) sell.coin = list.find((t) => t.symbol === "JUP")?.coin_id ?? list[0].coin_id;
  const t = s.tokens.find((x) => x.coin_id === sell.coin);
  const sel = el("select", {});
  for (const x of list) { const o = el("option", { value: x.coin_id }, `${x.symbol}  ${x.name}`); if (x.coin_id === sell.coin) o.setAttribute("selected", ""); sel.append(o); }
  sel.addEventListener("change", () => { sell.coin = sel.value; sell.result = null; renderHoldings(s); });
  const amt = el("input", { type: "text", inputmode: "decimal", placeholder: "amount", value: sell.amount, spellcheck: "false", class: "amt" });
  amt.addEventListener("input", () => { sell.amount = amt.value; });
  amt.addEventListener("keydown", (e) => { if (e.key === "Enter") runSell(s); });
  const go = el("button", {}, sell.busy ? "Reading …" : "Compare now");
  go.addEventListener("click", () => runSell(s));
  const box = el("div", { class: "sellwhere", id: "sellwhere" },
    el("div", { class: "k" }, "Sell where? The same amount sold into the Upbit KRW bids (then KRW to USDT at the asks, 0.05% taker each) against a Jupiter sale to USDC on Solana, both read live from this page."),
    el("div", { class: "row" }, sel, amt, el("span", { class: "unit" }, t?.symbol ?? ""), go, el("span", { class: "msg" }, sell.msg)));
  const r = sell.result;
  if (r && t) {
    const k = r.korea, so = r.solana;
    const side = (title: string, big: string, sub: string, win: boolean) => el("div", { class: `side${win ? " win" : ""}` }, el("div", { class: "k" }, title), el("div", { class: "v" }, big), el("div", { class: "s" }, sub));
    const kBig = k ? (k.complete ? `${fmtUsd(k.usdt)} USDT` : "book too thin") : "not read";
    const kSub = k ? `avg ${fmtKrw(k.sell_avg_krw)} per ${t.symbol}, USDT at ${fmtKrw(k.usdt_avg_krw)} | book ${fmtTime(k.book_as_of)}` : "Upbit books could not be read";
    const sBig = so ? `${fmtUsd(so.usdc)} USDC` : "no route";
    const sSub = so ? `Jupiter: ${so.route} | ${fmtTime(so.as_of)}` : "Jupiter returned no route for this amount";
    const verdict = r.korea_edge_pct === null ? "Not comparable at this amount." : r.better === "korea" ? `Korea pays ${fmtPct(r.korea_edge_pct)} more, before moving the tokens to Upbit.` : `Solana pays ${fmtPct(-r.korea_edge_pct)} more. Selling here also skips the transfer.`;
    const swap = el("button", { class: "ghost" }, `Sell ${t.symbol} on Solana with Jupiter`);
    swap.addEventListener("click", () => openSwap(t.mint, USDC, r.amount, t.onchain?.decimals ?? undefined).catch((e) => { sell.msg = String(e); renderHoldings(s); }));
    box.append(el("div", { class: "sides" }, side(`Sell ${r.amount.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${t.symbol} in Korea`, kBig, kSub, r.better === "korea"), side("Sell on Solana", sBig, sSub, r.better === "solana")),
      el("div", { class: "verdict" }, verdict),
      el("div", { class: "s" }, `Not modeled: the Upbit deposit (network fee, time, travel-rule check), the price move meanwhile, and Upbit's Korean-resident account requirement. USDT counted at par with USDC.${t.flags.includes("native_elsewhere") ? ` Coingecko lists ${t.native_platform} as the native chain: Upbit most likely credits ${t.symbol} deposits there, not on Solana.` : ""}`),
      el("div", { class: "row" }, swap, el("span", { class: "s" }, "Opens the Jupiter swap form (Jupiter shows its own fee); you review and sign in your own wallet.")));
  }
  return box;
}

/** ?only=board|detail|holdings|replay keeps one part of the page for film captures and screenshots. */
function applyOnly(only: string | null) {
  if (!only) return;
  const keep: Record<string, string[]> = {
    board: ["header.top", "section.hero", "section.kpis", "section.alerts", "div.controls", "#table"],
    hero: ["header.top", "section.hero", "section.kpis"],
    table: ["section.alerts", "div.controls", "#table"],
    detail: ["#detail"],
    holdings: ["#holdings"],
    replay: ["#replay"],
    sources: ["footer.sources"],
  };
  const sel = keep[only];
  if (!sel) return;
  for (const child of Array.from(document.getElementById("app")!.children)) {
    const hit = sel.some((s) => child.matches(s));
    child.classList.toggle("only-hidden", !hit);
  }
}

async function boot() {
  const app = document.getElementById("app")!;
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}data/latest.json`, { cache: "no-store" });
    if (!res.ok) throw new Error(`latest.json ${res.status}`);
    const snap = (await res.json()) as Snapshot;
    try {
      const hr = await fetch(`${import.meta.env.BASE_URL}data/history.json`, { cache: "no-store" });
      if (hr.ok) hist = (await hr.json()) as History;
    } catch { hist = null; }
    try {
      const ar = await fetch(`${import.meta.env.BASE_URL}data/alerts.json`, { cache: "no-store" });
      if (ar.ok) alertsData = (await ar.json()) as { generated_at: string; alerts: Alert[] };
    } catch { alertsData = null; }
    const params = new URLSearchParams(location.search);
    // Film and screenshot helpers: ?basis=fx|usdt picks the dollar basis before first paint,
    // ?only=board|detail|holdings|replay shows one section, ?all=1 drops the liquidity filter.
    if (params.get("basis") === "fx") view.basis = "fx";
    if (params.get("basis") === "usdt") view.basis = "usdt_upbit";
    if (params.get("all") === "1") view.liquidOnly = false;
    const pre = params.get("token");
    if (pre && snap.tokens.some((t) => t.coin_id === pre || t.symbol.toLowerCase() === pre.toLowerCase())) {
      view.selected = (snap.tokens.find((t) => t.coin_id === pre) ?? snap.tokens.find((t) => t.symbol.toLowerCase() === pre.toLowerCase()))!.coin_id;
    }
    render(snap);
    const addr = params.get("address");
    if (addr && looksLikeAddress(addr)) {
      holdings.address = addr;
      renderHoldings(snap);
      (document.querySelector("#holdings button") as HTMLButtonElement | null)?.click();
    }
    applyOnly(params.get("only"));
    // Tell an embedding film page that the first paint is done (holdings and replay load on their own).
    try { window.parent?.postMessage({ type: "kg-ready" }, "*"); } catch { /* not embedded */ }
  } catch (e) {
    app.replaceChildren(el("div", { class: "empty" }, `Could not load data/latest.json (${String(e)}). Run "npm run snapshot" first.`));
  }
}
boot();
