// Pure premium arithmetic, shared by the snapshot builder and the checker, covered by unit tests.

export const pct = (a: number, b: number): number => (a / b - 1) * 100;
export const round = (x: number, d = 2): number => Math.round(x * 10 ** d) / 10 ** d;

/** KRW price expressed in USD on a given dollar (KRW per USD or KRW per USDT). */
export function krwToUsd(krw: number, krwPerDollar: number | null): number | null {
  return krwPerDollar && krwPerDollar > 0 && isFinite(krw) ? krw / krwPerDollar : null;
}

/** Premium of a KRW price over a USD comparison price, percent, rounded to 2 decimals. */
export function premiumPct(lastKrw: number, krwPerDollar: number | null, comparisonUsd: number | null): number | null {
  const usd = krwToUsd(lastKrw, krwPerDollar);
  if (usd === null || !comparisonUsd || comparisonUsd <= 0) return null;
  return round(pct(usd, comparisonUsd));
}

/** The dollar premium every KRW market carries: USDT/KRW on the exchange over the FX rate. */
export function dollarPremiumPct(usdtKrw: number | null, fxKrwPerUsd: number | null): number | null {
  if (!usdtKrw || !fxKrwPerUsd) return null;
  return round(pct(usdtKrw, fxKrwPerUsd));
}

/** Paper edge of buying at buyUsd and selling at sellUsd, minus percentage costs. */
export function netEdgePct(sellUsd: number, buyUsd: number, costsPct: number): number {
  return round(pct(sellUsd, buyUsd) - costsPct);
}
