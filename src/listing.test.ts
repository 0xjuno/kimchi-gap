import { test } from "node:test";
import assert from "node:assert/strict";
import { parseKrwListing } from "./replay.js";

test("Upbit listing notice titles: KRW markets only, several symbols per notice", () => {
  assert.deepEqual(parseKrwListing("메타플렉스(MPLX) KRW 마켓 디지털 자산 추가"), ["MPLX"]);
  assert.deepEqual(parseKrwListing("레이디움(RAY) KRW, USDT 마켓 디지털 자산 추가"), ["RAY"]);
  assert.deepEqual(parseKrwListing("에이(AAA), 비(BBB) KRW 마켓 디지털 자산 추가"), ["AAA", "BBB"]);
  assert.deepEqual(parseKrwListing("씨(CCC) BTC 마켓 디지털 자산 추가"), []);
  assert.deepEqual(parseKrwListing("거래 유의 종목 지정 안내"), []);
});
