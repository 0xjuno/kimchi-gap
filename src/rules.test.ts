import { test } from "node:test";
import assert from "node:assert/strict";
import { isReference, isLiquid, referenceVsGlobalPct, PRICE_DISAGREE_PCT } from "./rules.js";
import type { TokenRow } from "./types.js";

const row = (flags: string[]): TokenRow => ({ flags } as unknown as TokenRow);

test("referenceVsGlobalPct: a pool 11% off the global price is beyond the limit", () => {
  const v = referenceVsGlobalPct(0.0330, 0.0297)!;
  assert.ok(Math.abs(v) > PRICE_DISAGREE_PCT);
  assert.equal(referenceVsGlobalPct(null, 1), null);
  assert.equal(referenceVsGlobalPct(1, 0), null);
});

test("isReference and isLiquid: every disqualifying flag removes the row", () => {
  assert.equal(isReference(row(["cg_anomaly"])), true);
  for (const f of ["no_onchain", "thin_liquidity", "mismatch_suspect", "price_disagrees"]) assert.equal(isReference(row([f])), false, f);
  assert.equal(isLiquid(row(["stablecoin"])), false);
  assert.equal(isLiquid(row(["cg_anomaly", "native_elsewhere"])), true);
});
