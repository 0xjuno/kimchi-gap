import { test } from "node:test";
import assert from "node:assert/strict";
import { pct, round, krwToUsd, premiumPct, dollarPremiumPct, netEdgePct } from "./premium.js";

test("pct and round", () => {
  assert.equal(round(pct(102, 100), 10), 2); // raw pct carries float noise (2.0000000000000018)
  assert.equal(round(2.149, 2), 2.15);
  assert.equal(round(-0.005, 2), -0); // Math.round half toward +inf; -0 compares equal to 0
  assert.equal(round(1.23456, 3), 1.235);
});

test("krwToUsd on both dollars", () => {
  assert.equal(krwToUsd(1354, 1354), 1);
  assert.equal(krwToUsd(77300, 1325.5), 77300 / 1325.5);
  assert.equal(krwToUsd(77300, null), null);
  assert.equal(krwToUsd(77300, 0), null);
});

test("dollar premium from the 2026-12-11 snapshot", () => {
  // FX 1325.5073931370987 KRW/USD, Upbit USDT 1354 KRW -> 2.15%
  assert.equal(dollarPremiumPct(1354, 1325.5073931370987), 2.15);
  assert.equal(dollarPremiumPct(null, 1325.5), null);
  assert.equal(dollarPremiumPct(1354, null), null);
});

test("token premium on FX basis minus dollar premium is roughly the USDT-basis premium", () => {
  const fx = 1325.5073931370987, usdt = 1354, onchain = 57.1108370657, upbit = 77400;
  const onFx = premiumPct(upbit, fx, onchain)!; // 2.24 in the snapshot
  const onUsdt = premiumPct(upbit, usdt, onchain)!; // 0.09 in the snapshot
  assert.equal(onFx, 2.24);
  assert.equal(onUsdt, 0.09);
  // (1 + onFx) = (1 + onUsdt) * (1 + dollar premium), so the difference is close but not exactly the dollar premium
  const dp = dollarPremiumPct(usdt, fx)!;
  assert.ok(Math.abs((1 + onFx / 100) / (1 + onUsdt / 100) - (1 + dp / 100)) < 1e-4);
});

test("premium returns null without inputs", () => {
  assert.equal(premiumPct(1000, null, 1), null);
  assert.equal(premiumPct(1000, 1300, null), null);
  assert.equal(premiumPct(1000, 1300, 0), null);
});

test("net edge subtracts costs", () => {
  // Sell at 57.35, buy at 57.26 -> gross 0.157%, costs 0.15% -> about 0.01%
  assert.equal(netEdgePct(57.35, 57.26, 0.15), 0.01);
  assert.equal(netEdgePct(57.35, 57.28, 0.15), -0.03);
});
