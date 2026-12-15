// Rolling history of the numbers that move: the two dollars, the dollar premium, and each token's
// premium on the USDT basis (Upbit vs Solana onchain). Kept as a small JSON next to latest.json.
// In GitHub Actions the previous history is fetched from the live site (HISTORY_URL) because the
// deploy replaces files; locally the file on disk is used. Capped at MAX_POINTS (default 288, two
// days at ten-minute snapshots).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { buildAlerts } from "./alerts.js";
import { join } from "node:path";
import type { History, HistoryPoint, Snapshot } from "./types.js";

export const DEFAULT_MAX_POINTS = 288;

async function loadPrevious(outDir: string, url: string | undefined): Promise<{ hist: History | null; note?: string }> {
  if (url) {
    try {
      const res = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" } as RequestInit);
      if (res.ok) return { hist: (await res.json()) as History };
      console.error(`[history] ${url} -> ${res.status}, falling back to the local file (live history may reset)`);
    } catch (e) {
      console.error(`[history] fetch failed: ${String(e)}, falling back to the local file (live history may reset)`);
    }
  }
  const p = join(outDir, "history.json");
  if (existsSync(p)) {
    try { return { hist: JSON.parse(readFileSync(p, "utf8")) as History, note: url ? `live history unreachable, continued from the local file at ${new Date().toISOString()}` : undefined }; } catch { return { hist: null }; }
  }
  return { hist: null, note: url ? `live history unreachable, started empty at ${new Date().toISOString()}` : undefined };
}

export function pointFrom(snap: Snapshot): HistoryPoint {
  const premium: Record<string, number | null> = {};
  for (const t of snap.tokens) {
    const p = t.premiums.find((x) => x.exchange === "upbit" && x.vs === "onchain" && x.basis === "usdt_upbit")
      ?? t.premiums.find((x) => x.vs === "onchain" && x.basis === "usdt_upbit");
    premium[t.coin_id] = p ? p.pct : null;
  }
  const alerts = buildAlerts(snap).map((a) => ({ kind: a.kind, symbol: a.symbol, value_pct: a.value_pct }));
  return { t: snap.generated_at, fx: snap.basis.fx_krw_per_usd, usdt: snap.basis.usdt_krw_upbit, dollar_premium_pct: snap.basis.usdt_premium_pct_upbit, premium, alerts };
}

export async function appendHistory(outDir: string, snap: Snapshot, opts: { url?: string; max?: number } = {}): Promise<History> {
  const max = opts.max ?? DEFAULT_MAX_POINTS;
  const loaded = await loadPrevious(outDir, opts.url);
  const prev = loaded.hist ?? { version: 1 as const, max_points: max, points: [] };
  const point = pointFrom(snap);
  const points = prev.points.filter((p) => p.t !== point.t);
  points.push(point);
  points.sort((a, b) => a.t.localeCompare(b.t));
  const notes = [...(prev.notes ?? []), ...(loaded.note ? [loaded.note] : [])].slice(-10);
  const hist: History = { version: 1, max_points: max, points: points.slice(-max), ...(notes.length ? { notes } : {}) };
  writeFileSync(join(outDir, "history.json"), JSON.stringify(hist));
  return hist;
}
