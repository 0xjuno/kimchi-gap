// Listing-day replay panel: for 2026 Upbit KRW listings of Solana tokens, the premium on the USDT
// basis hour by hour around the listing notice, with the Solana onchain price on a second axis.
import { Chart, LineController, LineElement, PointElement, LinearScale, CategoryScale, Tooltip, Legend, Filler } from "chart.js";
import { fmtPct, fmtTime, fmtUsd } from "./format";

Chart.register(LineController, LineElement, PointElement, LinearScale, CategoryScale, Tooltip, Legend, Filler);

interface Point { t: number; hours_from_notice: number; onchain_usd: number | null; upbit_krw: number | null; usdt_krw: number | null; premium_usdt_basis_pct: number | null }
interface Series { coin_id: string; symbol: string; name: string; notice_title: string; notice_at: string; pool: { address: string; name: string; dex: string }; flags?: string[]; points: Point[]; summary: { first_premium_pct: number | null; max_premium_pct: number | null; hours_to_under_1pct: number | null; premium_at_72h_pct: number | null }; sources: string[] }
interface Replay { version: 1; generated_at: string; window_hours: number; notice_source: string; series: Series[] }

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string | null | undefined)[]): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k === "class" ? (n.className = v) : n.setAttribute(k, v);
  for (const c of children) if (c !== null && c !== undefined) n.append(c);
  return n;
};

let chart: Chart | null = null;

export async function mountReplay(host: HTMLElement, baseUrl: string) {
  let data: Replay;
  try {
    const res = await fetch(`${baseUrl}data/replay.json`, { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    data = (await res.json()) as Replay;
  } catch {
    host.replaceChildren(el("div", { class: "msg" }, "Listing-day replay not generated yet (npm run replay)."));
    return;
  }
  if (!data.series.length) { host.replaceChildren(el("div", { class: "msg" }, "No replay series.")); return; }
  const css = getComputedStyle(document.documentElement);
  const color = (v: string) => css.getPropertyValue(v).trim();
  const select = el("select", {});
  for (const s of data.series) select.append(el("option", { value: s.coin_id }, `${s.symbol} | notice ${s.notice_at.slice(0, 16).replace("T", " ")} KST`));
  const summary = el("div", { class: "s", style: "margin:6px 0" });
  const canvasWrap = el("div", { style: "position:relative;height:320px" });
  const canvas = el("canvas");
  canvasWrap.append(canvas);
  const sources = el("div", { class: "s" });
  const peakAt = (pts: { hours_from_notice: number; premium_usdt_basis_pct: number | null }[]) => {
    let best: { h: number; v: number } | null = null;
    for (const p of pts) if (p.premium_usdt_basis_pct !== null && (best === null || p.premium_usdt_basis_pct > best.v)) best = { h: p.hours_from_notice, v: p.premium_usdt_basis_pct };
    return best ? `${best.h >= 0 ? "+" : ""}${best.h}h` : "n/a";
  };
  const draw = () => {
    const s = data.series.find((x) => x.coin_id === select.value) ?? data.series[0];
    const pts = s.points;
    const labels = pts.map((p) => `${p.hours_from_notice >= 0 ? "+" : ""}${p.hours_from_notice}h`);
    const prem = pts.map((p) => p.premium_usdt_basis_pct);
    const price = pts.map((p) => p.onchain_usd);
    summary.replaceChildren(
      `Upbit KRW listing of ${s.symbol} | first hour ${fmtPct(s.summary.first_premium_pct)} | peak ${fmtPct(s.summary.max_premium_pct)} at ${peakAt(pts)} | first hour within ±1%: ${s.summary.hours_to_under_1pct === null ? "n/a" : `+${s.summary.hours_to_under_1pct}h`} | at +72h ${fmtPct(s.summary.premium_at_72h_pct)} | pool ${s.pool.dex} ${s.pool.name}`,
    );
    const FLAGS: Record<string, string> = { thin_liquidity: "pool under $100k today: read the line as indicative", native_elsewhere: "native to another chain: Upbit most likely credits deposits there, not on Solana", price_disagrees: "pool price off Coingecko global today", mismatch_suspect: "symbol collision suspected" };
    const notes = (s.flags ?? []).filter((f) => FLAGS[f]).map((f) => FLAGS[f]);
    if (notes.length) summary.append(el("div", { class: "warnline" }, `Caution for ${s.symbol}: ${notes.join("; ")}.`));
    const gt = s.sources.some((x) => /GeckoTerminal/.test(x));
    sources.replaceChildren(gt ? el("span", {}, el("a", { href: "https://www.coingecko.com/en/api/", target: "_blank", rel: "noopener" }, "Powered by Coingecko API"), " | On-chain data provided by ", el("a", { href: "https://www.geckoterminal.com", target: "_blank", rel: "noopener" }, "GeckoTerminal"), " | ") : el("span", {}, el("a", { href: "https://www.coingecko.com/en/api/", target: "_blank", rel: "noopener" }, "Powered by Coingecko API"), " | "), `Sources: ${s.sources.join(" | ")} | premium = (Upbit KRW close ÷ Upbit KRW-USDT close) over the Solana pool hourly close, USD. Hours before the notice have no KRW price, so the premium starts at listing.`);
    chart?.destroy();
    chart = new Chart(canvas, {
      type: "line",
      data: {
        labels,
        datasets: [
          { label: "Premium, USDT basis (%)", data: prem, yAxisID: "y", borderColor: color("--accent"), backgroundColor: color("--accent") + "33", fill: "origin", spanGaps: false, pointRadius: 0, borderWidth: 2, tension: 0.2 },
          { label: "Solana pool price (USD)", data: price, yAxisID: "y2", borderColor: color("--muted"), pointRadius: 0, borderWidth: 1, borderDash: [4, 3], tension: 0.2, spanGaps: true },
        ],
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
        plugins: { legend: { labels: { color: color("--muted"), usePointStyle: true, pointStyle: "line", boxWidth: 28 } }, tooltip: { callbacks: { label: (c) => c.datasetIndex === 0 ? ` premium ${fmtPct(c.parsed.y)}` : ` onchain ${fmtUsd(c.parsed.y)}` } } },
        scales: {
          x: { ticks: { color: color("--muted"), maxTicksLimit: 13 }, grid: { color: color("--line") } },
          y: { position: "left", ticks: { color: color("--muted"), callback: (v) => `${v}%` }, grid: { color: color("--line") } },
          y2: { position: "right", ticks: { color: color("--muted") }, grid: { display: false } },
        },
      },
    });
  };
  select.addEventListener("change", draw);
  host.replaceChildren(
    el("div", { class: "section-title" }, "Listing replay"),
    el("div", { class: "section-head" }, "What did the Korean premium do when Upbit listed a Solana token?"),
    el("div", { class: "k" }, `Listing-day replay: Solana tokens Upbit listed in KRW during 2026, ${data.window_hours} hours before and after the listing notice. How big was the Korean premium at listing and how fast did it close? Generated ${fmtTime(data.generated_at)}.`),
    el("div", { class: "row", style: "margin:8px 0" }, select),
    summary, canvasWrap, sources,
  );
  draw();
}
