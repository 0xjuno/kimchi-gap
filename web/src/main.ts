// Kimchi Gap watchboard. Reads data/latest.json produced by the snapshot builder and renders:
// basis strip (two dollars), filterable table, per-token detail, and the source list.
import type { Snapshot, TokenRow, Premium, Flag, ExchangeId, History } from "../../src/types";
import { fmtKrw, fmtUsd, fmtUsdCompact, fmtPct, fmtTime, ageSeconds, fmtAge, shortAddr } from "./format";
import { fetchHoldings, connectWallet, injectedProvider, looksLikeAddress, DEFAULT_RPC, type Holding } from "./wallet";
import { mountReplay } from "./replay";
import { netEdgePct } from "../../src/premium";
import { COSTS, ALERT } from "../../src/costs";
import type { Alert } from "../../src/types";
let alertsData: { generated_at: string; alerts: Alert[] } | null = null;
// Attribution wording per the Coingecko attribution guide, fixed here so older snapshots render the same.
const ATTR = { text: "Powered by Coingecko API", url: "https://www.coingecko.com/en/api/" };

type Basis = Premium["basis"];
type Vs = Premium["vs"];
interface View { basis: Basis; vs: Vs; exchange: ExchangeId | "any"; hideStable: boolean; liquidOnly: boolean; q: string; sortKey: string; sortDir: 1 | -1; selected: string | null }

const view: View = { basis: "usdt_upbit", vs: "onchain", exchange: "any", hideStable: true, liquidOnly: true, q: "", sortKey: "premium", sortDir: -1, selected: null };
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
  thin_liquidity: { label: "thin pool", title: "Total Solana onchain reserve under $100k. The onchain price is easy to move; do not read the premium as capturable.", level: "warn" },
  no_onchain: { label: "no onchain price", title: "Coingecko lists a Solana address for this coin but no priced pool was found.", level: "warn" },
  mismatch_suspect: { label: "mismatch?", title: "Premium beyond 30% on the FX basis. Usually a symbol collision or a dead bridged pool, not a real gap. Excluded from ranking.", level: "bad" },
  upbit_warning: { label: "Upbit warning", title: "Upbit market_event.warning is on (investment warning designation).", level: "bad" },
  upbit_caution: { label: "Upbit caution", title: "Upbit market_event.caution flags are on (price spike, volume spike, deposit surge, concentration or global price gap).", level: "warn" },
  bithumb_deposit_off: { label: "Bithumb deposit off", title: "Bithumb reports deposits for this asset are suspended. A premium you cannot deliver into is not capturable.", level: "bad" },
  bithumb_withdraw_off: { label: "Bithumb withdraw off", title: "Bithumb reports withdrawals for this asset are suspended.", level: "bad" },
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
  if (view.liquidOnly) rows = rows.filter((t) => !t.flags.includes("thin_liquidity") && !t.flags.includes("no_onchain") && !t.flags.includes("mismatch_suspect"));
  if (view.exchange !== "any") rows = rows.filter((t) => t.quotes.some((q) => q.exchange === view.exchange));
  if (view.q) { const q = view.q.toLowerCase(); rows = rows.filter((t) => t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q) || t.coin_id.includes(q)); }
  const key = (t: TokenRow): number => {
    switch (view.sortKey) {
      case "premium": return premiumOf(t, view.exchange, view.basis, view.vs)?.pct ?? -Infinity;
      case "liquidity": return t.onchain?.total_reserve_usd ?? -Infinity;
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

  app.append(el("header", { class: "top" },
    el("h1", {}, "Kimchi Gap"),
    el("span", { class: "sub" }, "Korean premium of Solana tokens on Upbit and Bithumb against Solana DEX prices. Two dollars, every number sourced and timestamped."),
    el("div", { class: "meta" }, el("a", { href: ATTR.url, target: "_blank", rel: "noopener" }, ATTR.text), ` | snapshot ${fmtTime(gen)} (${fmtTime(gen, "UTC")}) | ${fmtAge(ageSeconds(gen))}`, el("br"), `${s.counts.solana_tokens} tokens | ${s.counts.upbit_krw_markets} Upbit KRW markets | ${s.counts.bithumb_krw_markets} Bithumb KRW markets | ${s.counts.cg_anomaly} flagged is_anomaly by Coingecko`),
  ));

  const dollarPremium = b.usdt_premium_pct_upbit;
  app.append(el("section", { class: "basis" },
    card("Dollar basis A: FX", b.fx_krw_per_usd ? `${b.fx_krw_per_usd.toFixed(2)} KRW / USD` : "n/a", `${b.fx_source} | ${fmtTime(b.fx_as_of)}`),
    card("Dollar basis B: Upbit KRW-USDT", b.usdt_krw_upbit ? `${b.usdt_krw_upbit.toLocaleString()} KRW / USDT` : "n/a", `Coingecko exchanges/upbit/tickers | Bithumb ${b.usdt_krw_bithumb ?? "n/a"} KRW`),
    (() => { const c = card("Dollar premium in Korea", fmtPct(dollarPremium), "USDT on Upbit over FX. Every KRW market carries at least this."); const sp = hist ? spark(hist.points.map((p) => p.dollar_premium_pct), 120, 22, `dollar premium, last ${hist.points.length} snapshots`) : null; if (sp) c.append(el("div", { class: "s" }, sp, ` last ${hist!.points.length} snapshots`)); return c; })(),
    el("div", { class: "card note" }, "Reading the board: on the FX basis almost every Solana token in Korea shows this same premium, because the dollar itself is dear in KRW markets. On the Upbit USDT basis that dollar premium is removed and what is left is the token's own gap against its Solana onchain price. Flags tell you whether that gap is real and whether it is deliverable."),
  ));

  // Headline: the three numbers that answer "is there anything to look at right now?"
  const liquid = s.tokens.filter((t) => !t.flags.includes("thin_liquidity") && !t.flags.includes("no_onchain") && !t.flags.includes("mismatch_suspect") && !t.flags.includes("stablecoin"));
  const beyond = liquid.filter((t) => Math.abs(premiumOf(t, "upbit", "usdt_upbit", "onchain")?.pct ?? 0) >= ALERT.premium_abs_pct);
  const positive = liquid.filter((t) => (netAt(s, t, ALERT.size_usd) ?? -1) >= 0);
  app.append(el("section", { class: "headline card" },
    el("div", { class: "hl" }, el("span", { class: "n" }, fmtPct(dollarPremium)), " dollar premium in Korea right now"),
    el("div", { class: "hl" }, el("span", { class: "n" }, String(beyond.length)), ` of ${liquid.length} liquid tokens beyond ±${ALERT.premium_abs_pct}% on the USDT basis`),
    el("div", { class: "hl" }, el("span", { class: "n" }, String(positive.length)), ` with a positive paper result at $${ALERT.size_usd.toLocaleString()} after ${COSTS.total_pct.toFixed(2)}% assumed costs`),
    el("div", { class: "hl s" }, `snapshot ${fmtTime(gen)} | `, el("a", { href: ATTR.url, target: "_blank", rel: "noopener" }, ATTR.text)),
  ));
  if (alertsData && alertsData.alerts.length) {
    const strip = el("section", { class: "alerts card" }, el("div", { class: "k" }, `Alerts (${alertsData.alerts.length}) | `, el("a", { href: `${import.meta.env.BASE_URL}data/alerts.xml` }, "RSS"), " | ", el("a", { href: `${import.meta.env.BASE_URL}data/alerts.json` }, "JSON"), " | paper numbers under stated assumptions, not advice"));
    const ul = el("ul");
    for (const a of alertsData.alerts.slice(0, 8)) {
      const li = el("li", {}, el("span", { class: a.value_pct >= 0 ? "pos" : "neg" }, fmtPct(a.value_pct)), ` ${a.text}`);
      li.addEventListener("click", () => { const t = s.tokens.find((x) => x.coin_id === a.coin_id); if (t) { view.selected = t.coin_id; renderTable(s); renderDetail(s, t); } });
      ul.append(li);
    }
    strip.append(ul);
    app.append(strip);
  }

  const controls = el("div", { class: "controls" });
  controls.append(seg("Basis", [["usdt_upbit", "Upbit USDT"], ["fx", "FX"]], view.basis, (v) => { view.basis = v as Basis; render(s); }));
  controls.append(seg("Compare with", [["onchain", "Solana onchain"], ["global", "Coingecko global"]], view.vs, (v) => { view.vs = v as Vs; render(s); }));
  controls.append(seg("Exchange", [["any", "Any"], ["upbit", "Upbit"], ["bithumb", "Bithumb"]], view.exchange, (v) => { view.exchange = v as ExchangeId | "any"; render(s); }));
  controls.append(check("Hide stablecoins", view.hideStable, (v) => { view.hideStable = v; render(s); }));
  controls.append(check("Liquid and consistent only (reserve ≥ $100k, no mismatch)", view.liquidOnly, (v) => { view.liquidOnly = v; render(s); }));
  const search = el("input", { type: "search", placeholder: "symbol or name", value: view.q });
  search.addEventListener("input", () => { view.q = search.value; renderTable(s); });
  controls.append(el("label", {}, "Search ", search));
  app.append(controls);

  app.append(el("div", { id: "table" }));
  app.append(el("section", { class: "detail", id: "detail" }));
  app.append(el("section", { class: "holdings card", id: "holdings" }));
  app.append(el("section", { class: "replay card", id: "replay", style: "margin-top:14px" }));
  renderTable(s);
  renderHoldings(s);
  mountReplay(document.getElementById("replay")!, import.meta.env.BASE_URL);

  const srcList = el("ul", {}, ...s.sources.map((x) => el("li", {}, el("span", { class: x.ok ? "ok" : "fail" }, x.ok ? "ok " : "FAIL "), `${x.name} | ${fmtTime(x.as_of)} | `, el("a", { href: x.url, target: "_blank", rel: "noopener" }, x.url), x.note ? ` | ${x.note}` : "")));
  app.append(el("footer", { class: "sources" },
    el("div", {}, "Sources in this snapshot (each number on the board comes from one of these, at the time shown):"), srcList,
    el("div", { class: "attribution" }, el("a", { href: ATTR.url, target: "_blank", rel: "noopener" }, ATTR.text), " | ", s.tokens.find((t) => t.onchain)?.onchain?.source === "coingecko-onchain" ? "On-chain data from the Coingecko onchain endpoints" : el("span", {}, "On-chain data provided by ", el("a", { href: "https://www.geckoterminal.com", target: "_blank", rel: "noopener" }, "GeckoTerminal"), " (keyless stand-in for the Coingecko onchain endpoints)"), " | Read-only. Paper numbers. Nothing here is advice or an executable quote."),
  ));
}

function card(k: string, v: string, s: string) { return el("div", { class: "card" }, el("div", { class: "k" }, k), el("div", { class: "v" }, v), el("div", { class: "s" }, s)); }
function seg(label: string, opts: [string, string][], cur: string, on: (v: string) => void) {
  const w = el("div", { class: "seg" });
  for (const [v, text] of opts) { const bt = el("button", { class: v === cur ? "on" : "" }, text); bt.addEventListener("click", () => on(v)); w.append(bt); }
  return el("label", {}, `${label} `, w);
}
function check(label: string, cur: boolean, on: (v: boolean) => void) {
  const c = el("input", { type: "checkbox" }); c.checked = cur; c.addEventListener("change", () => on(c.checked));
  return el("label", {}, c, label);
}

function renderTable(s: Snapshot) {
  const host = document.getElementById("table")!;
  const rows = rowsFor(s);
  const th = (key: string, text: string, left = false) => {
    const h = el("th", { class: left ? "l" : "" }, text + (view.sortKey === key ? (view.sortDir === -1 ? " ▼" : " ▲") : ""));
    h.addEventListener("click", () => { if (view.sortKey === key) view.sortDir = view.sortDir === -1 ? 1 : -1; else { view.sortKey = key; view.sortDir = -1; } renderTable(s); });
    return h;
  };
  const basisText = view.basis === "fx" ? "FX" : "Upbit USDT";
  const vsText = view.vs === "onchain" ? "Solana onchain" : "Coingecko global";
  const table = el("table", { class: "board" },
    el("thead", {}, el("tr", {}, th("symbol", "Token", true), el("th", {}, "Upbit KRW"), el("th", {}, "Bithumb KRW"), el("th", {}, vsText + " USD"), th("premium", `Premium (${basisText} basis)`), th("liquidity", "Solana reserve"), th("volume", "KRW volume 24h"), th("net10k", "After costs @ $10k"), el("th", { class: "l" }, "Flags"))),
  );
  const tbody = el("tbody");
  if (!rows.length) tbody.append(el("tr", {}, el("td", { class: "empty", colspan: "9" }, "No rows match the filters.")));
  const maxAbs = Math.max(0.5, ...rows.map((t) => Math.abs(premiumOf(t, view.exchange, view.basis, view.vs)?.pct ?? 0)).filter((x) => isFinite(x) && x < 50));
  for (const t of rows) {
    const up = t.quotes.find((q) => q.exchange === "upbit");
    const bt = t.quotes.find((q) => q.exchange === "bithumb");
    const p = premiumOf(t, view.exchange, view.basis, view.vs);
    const cmp = view.vs === "onchain" ? t.onchain?.price_usd ?? null : t.global_usd;
    const tr = el("tr", { class: (t.flags.includes("mismatch_suspect") || t.flags.includes("thin_liquidity") ? "dim " : "") + (view.selected === t.coin_id ? "sel" : "") });
    tr.append(el("td", { class: "l" }, el("span", { class: "sym" }, t.symbol), el("span", { class: "name" }, t.name), el("span", { class: "mint" }, shortAddr(t.mint, 6))));
    tr.append(cellQuote(up), cellQuote(bt));
    tr.append(el("td", {}, fmtUsd(cmp), el("span", { class: "sub" }, view.vs === "onchain" ? (t.onchain?.top_pool ? `${t.onchain.top_pool.dex} ${t.onchain.top_pool.name}` : "no pool") : "simple/price")));
    const pcell = el("td", {});
    if (p) {
      const w = Math.min(60, Math.round((Math.abs(p.pct) / maxAbs) * 60));
      pcell.append(el("span", { class: "bar" + (p.pct < 0 ? " neg" : ""), style: `width:${w}px` }), el("span", { class: p.pct >= 0 ? "pos" : "neg" }, fmtPct(p.pct)), el("span", { class: "sub" }, `${p.exchange} vs ${vsText}`));
      if (view.basis === "usdt_upbit" && view.vs === "onchain") {
        const sp = spark(tokenSeries(t.coin_id), 84, 18, `Upbit vs onchain, USDT basis, last ${tokenSeries(t.coin_id).length} snapshots`);
        if (sp) pcell.append(el("span", { class: "sub" }, sp));
      }
    } else pcell.append("n/a");
    tr.append(pcell);
    tr.append(el("td", {}, fmtUsdCompact(t.onchain?.pool_reserve_usd), el("span", { class: "sub", title: "Token-level reserve is the token endpoint's own figure, measured separately from the chosen pool's reserve: it can be lower than one pool, or inflated by fake pools." }, t.onchain?.top_pool ? `pool vol 24h ${fmtUsdCompact(t.onchain.top_pool.volume_24h_usd)} | token-level ${fmtUsdCompact(t.onchain.total_reserve_usd)}` : "")));
    tr.append(el("td", {}, fmtUsdCompact(t.quotes.reduce((a, q) => a + (q.volume_24h_usd_cg ?? 0), 0)), el("span", { class: "sub" }, "Coingecko converted")));
    const n10 = netAt(s, t, 10_000);
    tr.append(el("td", {}, n10 === null ? el("span", { class: "sub" }, "no size quote") : el("span", { class: n10 >= 0 ? "pos" : "neg" }, fmtPct(n10)), el("span", { class: "sub" }, n10 === null ? "" : "paper, under assumptions")));
    tr.append(el("td", { class: "l" }, chips(t.flags)));
    tr.addEventListener("click", () => { view.selected = t.coin_id; renderTable(s); renderDetail(s, t); });
    tbody.append(tr);
  }
  table.append(tbody);
  host.replaceChildren(table);
  if (view.selected) { const t = s.tokens.find((x) => x.coin_id === view.selected); if (t) renderDetail(s, t); }
}

function cellQuote(q: TokenRow["quotes"][number] | undefined) {
  if (!q) return el("td", {}, el("span", { class: "sub" }, "not listed"));
  const age = ageSeconds(q.ticker_timestamp ?? q.last_fetch_at);
  return el("td", {}, fmtKrw(q.last_krw), el("span", { class: "sub", title: `ticker time ${fmtTime(q.ticker_timestamp)} | fetched ${fmtTime(q.last_fetch_at)}` }, `${fmtAge(age)}${q.is_anomaly ? " | anomaly" : ""}${q.is_stale ? " | stale" : ""}`));
}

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
    ["Swap on Jupiter (opens in your wallet; this board never signs)", el("a", { href: `https://jup.ag/swap/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v-${t.mint}`, target: "_blank", rel: "noopener" }, `jup.ag USDC to ${t.symbol}`)],
    ["Source", `${oc?.source ?? "n/a"} | ${fmtTime(oc?.as_of)}`],
    ["Coingecko global (simple/price)", `${fmtUsd(t.global_usd)} | ${fmtKrw(t.global_krw)}`],
  ]));
  const premiumBlock = el("div", { class: "card" }, el("div", { class: "k" }, "Premiums (KRW price converted, over the comparison price)"), kv(t.premiums.map((p) => [`${p.exchange} vs ${p.vs} on ${p.basis === "fx" ? "FX" : "Upbit USDT"} basis`, el("span", { class: p.pct >= 0 ? "pos" : "neg" }, fmtPct(p.pct))] as [string, Node])));
  host.replaceChildren(
    el("h2", {}, `${t.symbol} | ${t.name} | `, el("a", { href: `https://www.coingecko.com/en/coins/${t.coin_id}`, target: "_blank", rel: "noopener" }, "Coingecko")),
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
  const b = s.basis;
  const up = t.quotes.find((q) => q.exchange === "upbit") ?? t.quotes[0];
  if (!t.impact.length) {
    const why = t.flags.includes("stablecoin") ? "stablecoin" : t.flags.includes("thin_liquidity") ? "pool under $100k" : t.flags.includes("mismatch_suspect") ? "mismatch suspect" : "no Jupiter route at these sizes";
    return el("div", { class: "card note", style: "margin-top:10px" }, `Can this gap be captured? No size quotes for this token (${why}). Treat the premium as a paper number.`);
  }
  const sellUsd = b.usdt_krw_upbit ? up.last_krw / b.usdt_krw_upbit : null;
  const header = el("tr", {}, ...["Buy size (USDC)", "Tokens out", "Effective buy price", "vs onchain price", "Jupiter impact", "Route", `Sell on ${up.exchange} at ${fmtKrw(up.last_krw)}, as USD (USDT basis)`, "Gross difference", "After costs (assumptions below)"].map((h) => el("th", {}, h)));
  const rows = t.impact.map((i) => {
    const gross = sellUsd ? pctOf(sellUsd, i.effective_price_usd) : null;
    const net = sellUsd ? netEdgePct(sellUsd, i.effective_price_usd, COSTS.total_pct) : null;
    return el("tr", {},
      el("td", {}, `$${i.size_usd.toLocaleString()}`), el("td", {}, i.out_tokens.toLocaleString("en-US", { maximumFractionDigits: 4 })), el("td", {}, fmtUsd(i.effective_price_usd)),
      el("td", { class: (i.vs_onchain_pct ?? 0) > 0 ? "neg" : "pos" }, fmtPct(i.vs_onchain_pct)), el("td", {}, i.jupiter_price_impact_pct === null ? "n/a" : fmtPct(i.jupiter_price_impact_pct)), el("td", { class: "l" }, i.route),
      el("td", {}, fmtUsd(sellUsd)), el("td", { class: (gross ?? 0) >= 0 ? "pos" : "neg" }, fmtPct(gross)), el("td", { class: (net ?? 0) >= 0 ? "pos" : "neg" }, fmtPct(net)),
    );
  });
  const table = el("table", { class: "board", style: "margin-top:8px" }, el("thead", {}, header), el("tbody", {}, ...rows));
  const asOf = t.impact[0].as_of;
  return el("div", { class: "card", style: "margin-top:10px" },
    el("div", { class: "k" }, "What would this gap be worth at size? Buy on Solana at size, sell in Korea, on paper. Quotes from the Jupiter quote API at " + fmtTime(asOf) + ". Nothing is executed and nothing here is advice."),
    el("div", { style: "overflow-x:auto" }, table),
    el("div", { class: "s", style: "margin-top:6px" },
      `Assumptions (not measurements), total ${COSTS.total_pct.toFixed(2)}%: exchange taker fee ${COSTS.cex_taker_pct}% × ${COSTS.cex_trades} trades (token to KRW, KRW to USDT) per `, el("a", { href: COSTS.cex_fee_source.url, target: "_blank", rel: "noopener" }, COSTS.cex_fee_source.text),
      `; KRW/USDT spread ${COSTS.krw_usdt_spread_pct}%, ${COSTS.spread_note}; buy price per `, el("a", { href: COSTS.quote_source.url, target: "_blank", rel: "noopener" }, COSTS.quote_source.text),
      `. ${COSTS.transfer_note} The reverse direction (buy in Korea, sell on Solana) needs a sell quote and is not shown. Execution is yours: the Jupiter link above opens a swap in your own wallet; this board never signs or sends. Edit COSTS in src/costs.ts to use your own numbers.`),
  );
}
const pctOf = (a: number, b: number) => (a / b - 1) * 100;

/** Paper result after costs for a buy of `size` USDC on Solana sold on the token's Upbit (or first) market, USDT basis. */
function netAt(s: Snapshot, t: TokenRow, size: number): number | null {
  const q = t.impact.find((i) => i.size_usd === size);
  const up = t.quotes.find((x) => x.exchange === "upbit") ?? t.quotes[0];
  if (!q || !up || !s.basis.usdt_krw_upbit) return null;
  const sellUsd = up.last_krw / s.basis.usdt_krw_upbit;
  return netEdgePct(sellUsd, q.effective_price_usd, COSTS.total_pct);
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
    el("div", { class: "k" }, "Your holdings in Korea. Paste any Solana address or connect a wallet (read-only, public key only). Balances via the Jupiter balances API with Solana JSON-RPC as fallback, priced with this snapshot."),
    el("div", { class: "row" }, input, go, conn, msg),
  );
  if (!holdings.rows.length) return;
  const byMint = new Map(s.tokens.map((t) => [t.mint, t]));
  const matched = holdings.rows.map((h) => ({ h, t: byMint.get(h.mint) })).filter((x): x is { h: Holding; t: TokenRow } => !!x.t);
  const others = holdings.rows.length - matched.length;
  if (!matched.length) { host.append(el("div", { class: "msg" }, `None of these ${holdings.rows.length} balances has a KRW market on Upbit or Bithumb in this snapshot.`)); return; }
  const table = el("table", { class: "board", style: "margin-top:8px" },
    el("thead", {}, el("tr", {}, el("th", { class: "l" }, "Token"), el("th", {}, "Balance"), el("th", {}, "Value onchain (USD)"), el("th", {}, "Value on Upbit (KRW)"), el("th", {}, "Same KRW as USD (USDT basis)"), el("th", {}, "Korea vs onchain (USDT basis)"), el("th", { class: "l" }, "Flags"))),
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
    tb.append(tr);
  }
  table.append(tb);
  host.append(table, el("div", { class: "msg", style: "margin-top:6px" }, `${matched.length} of ${holdings.rows.length} balances have a KRW market (${others} do not) | matched value onchain ${fmtUsd(totalUsd)} | prices from snapshot ${fmtTime(s.generated_at)}`));
}

/** ?only=board|detail|holdings|replay keeps one part of the page for film captures and screenshots. */
function applyOnly(only: string | null) {
  if (!only) return;
  const keep: Record<string, string[]> = {
    board: ["header.top", "section.basis", "div.controls", "#table"],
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
