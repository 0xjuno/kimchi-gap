// Rolling history of the numbers that move: the two dollars, the dollar premium, and each token's
// premium on the USDT basis (Upbit vs Solana onchain). Kept as a small JSON next to latest.json.
// In GitHub Actions the previous history is fetched from the live site (HISTORY_URL) because the
// deploy replaces files; locally the file on disk is used. Capped at MAX_POINTS (default 288, two
// days at ten-minute snapshots).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { History, HistoryPoint, Snapshot } from "./types.js";

export const DEFAULT_MAX_POINTS = 288;

async function loadPrevious(outDir: string, url: string | undefined): Promise<History | null> {
  if (url) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" } as RequestInit);
      if (res.ok) return (await res.json()) as History;
      console.error(`[history] ${url} -> ${res.status}, starting from local or empty`);
    } catch (e) {
      console.error(`[history] fetch failed: ${String(e)}`);
    }
  }
  const p = join(outDir, "history.json");
  if (existsSync(p)) {
    try { return JSON.parse(readFileSync(p, "utf8")) as History; } catch { return null; }
  }
  return null;
}

export function pointFrom(snap: Snapshot): HistoryPoint {
  const premium: Record<string, number | null> = {};
  for (const t of snap.tokens) {
    const p = t.premiums.find((x) => x.exchange === "upbit" && x.vs === "onchain" && x.basis === "usdt_upbit")
      ?? t.premiums.find((x) => x.vs === "onchain" && x.basis === "usdt_upbit");
    premium[t.coin_id] = p ? p.pct : null;
  }
  return { t: snap.generated_at, fx: snap.basis.fx_krw_per_usd, usdt: snap.basis.usdt_krw_upbit, dollar_premium_pct: snap.basis.usdt_premium_pct_upbit, premium };
}

export async function appendHistory(outDir: string, snap: Snapshot, opts: { url?: string; max?: number } = {}): Promise<History> {
  const max = opts.max ?? DEFAULT_MAX_POINTS;
  const prev = (await loadPrevious(outDir, opts.url)) ?? { version: 1 as const, max_points: max, points: [] };
  const point = pointFrom(snap);
  const points = prev.points.filter((p) => p.t !== point.t);
  points.push(point);
  points.sort((a, b) => a.t.localeCompare(b.t));
  const hist: History = { version: 1, max_points: max, points: points.slice(-max) };
  writeFileSync(join(outDir, "history.json"), JSON.stringify(hist));
  return hist;
}
