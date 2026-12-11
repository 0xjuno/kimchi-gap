// Number and time formatting. Every number on screen carries its unit; every time carries its zone.

export const fmtKrw = (v: number | null | undefined): string => {
  if (v === null || v === undefined || !isFinite(v)) return "n/a";
  const d = v >= 1000 ? 0 : v >= 10 ? 1 : v >= 1 ? 2 : v >= 0.01 ? 4 : 6;
  return `${v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })} KRW`;
};

export const fmtUsd = (v: number | null | undefined): string => {
  if (v === null || v === undefined || !isFinite(v)) return "n/a";
  const d = v >= 1000 ? 0 : v >= 1 ? 2 : v >= 0.01 ? 4 : v >= 0.0001 ? 6 : 8;
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
};

export const fmtUsdCompact = (v: number | null | undefined): string => {
  if (v === null || v === undefined || !isFinite(v)) return "n/a";
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}k`;
  return `$${v.toFixed(0)}`;
};

export const fmtPct = (v: number | null | undefined, digits = 2): string => {
  if (v === null || v === undefined || !isFinite(v)) return "n/a";
  const s = v > 0 ? "+" : "";
  return `${s}${v.toFixed(digits)}%`;
};

export function fmtTime(iso: string | null | undefined, zone: "KST" | "UTC" = "KST"): string {
  if (!iso) return "n/a";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "n/a";
  if (zone === "UTC") return d.toISOString().replace("T", " ").slice(0, 19) + " UTC";
  const k = new Date(d.getTime() + 9 * 3600 * 1000);
  return k.toISOString().replace("T", " ").slice(0, 19) + " KST";
}

export function ageSeconds(iso: string | null | undefined, now = Date.now()): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return isNaN(t) ? null : Math.round((now - t) / 1000);
}

export const fmtAge = (s: number | null): string => {
  if (s === null) return "n/a";
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 172800) return `${(s / 3600).toFixed(1)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

export const shortAddr = (a: string, n = 4): string => (a.length > 2 * n + 3 ? `${a.slice(0, n)}…${a.slice(-n)}` : a);
