// Exchange-side risk signals from public, keyless endpoints. Best effort: each returns ok=false
// instead of throwing so the snapshot still builds and the UI shows "unknown" rather than a guess.

export interface UpbitMarketEvent { warning: boolean; caution: string[] }
export interface BithumbAssetStatus { deposit: boolean; withdrawal: boolean }

async function getJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, { headers: { Accept: "application/json", "User-Agent": "kimchi-gap/0.1", ...headers } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return (await res.json()) as T;
}

/** Upbit market list with event flags. Key is the market code, e.g. KRW-SOL. */
export async function fetchUpbitMarketEvents(): Promise<{ ok: boolean; asOf: string; url: string; map: Map<string, UpbitMarketEvent>; note?: string }> {
  const url = "https://api.upbit.com/v1/market/all?is_details=true";
  const asOf = new Date().toISOString();
  try {
    type Row = { market: string; market_event?: { warning?: boolean; caution?: Record<string, boolean> } };
    const rows = await getJson<Row[]>(url);
    const map = new Map<string, UpbitMarketEvent>();
    for (const r of rows) {
      const caution = Object.entries(r.market_event?.caution ?? {}).filter(([, v]) => v).map(([k]) => k);
      map.set(r.market, { warning: !!r.market_event?.warning, caution });
    }
    return { ok: true, asOf, url, map };
  } catch (e) {
    return { ok: false, asOf, url, map: new Map(), note: String(e) };
  }
}

/** Bithumb deposit and withdrawal status per currency symbol. */
export async function fetchBithumbAssetStatus(): Promise<{ ok: boolean; asOf: string; url: string; map: Map<string, BithumbAssetStatus>; note?: string }> {
  const url = "https://api.bithumb.com/public/assetsstatus/ALL";
  const asOf = new Date().toISOString();
  try {
    type R = { status: string; data?: Record<string, { deposit_status?: number | string; withdrawal_status?: number | string }> };
    const d = await getJson<R>(url);
    if (d.status !== "0000" || !d.data) throw new Error(`bithumb status ${d.status}`);
    const map = new Map<string, BithumbAssetStatus>();
    for (const [sym, s] of Object.entries(d.data)) {
      map.set(sym.toUpperCase(), { deposit: Number(s.deposit_status) === 1, withdrawal: Number(s.withdrawal_status) === 1 });
    }
    return { ok: true, asOf, url, map };
  } catch (e) {
    return { ok: false, asOf, url, map: new Map(), note: String(e) };
  }
}
