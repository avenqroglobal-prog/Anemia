/* Tests for js/hb-estimate.js — run with: node tests/hb-estimate.test.js */
"use strict";
var assert = require("assert");
var HB = require("../js/hb-estimate.js");

var passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok - " + name); }
  catch (err) { console.error("  FAIL - " + name); console.error("    " + err.message); process.exitCode = 1; }
}

console.log("WHO thresholds");
test("adult female 12, adult male 13, pregnant 11", function () {
  assert.strictEqual(HB.whoThresholdHb({ sex: "female", age: 30 }), 12);
  assert.strictEqual(HB.whoThresholdHb({ sex: "male", age: 30 }), 13);
  assert.strictEqual(HB.whoThresholdHb({ sex: "female", age: 30, pregnant: true }), 11);
});
test("unknown sex falls back to the lower adult cutoff (12), not a guess upward", function () {
  assert.strictEqual(HB.whoThresholdHb({ sex: "", age: null }), 12);
  assert.strictEqual(HB.whoThresholdHb(null), 12);
});
test("children use the WHO paediatric cutoffs", function () {
  assert.strictEqual(HB.whoThresholdHb({ sex: "male", age: 8 }), 11.5);
  assert.strictEqual(HB.whoThresholdHb({ sex: "male", age: 13 }), 12);
});

console.log("estimateHb");
test("the Good/Mild boundary maps to the anchor Hb and Hb falls as pallor rises", function () {
  var a = HB.estimateHb(34, "high");
  assert.ok(Math.abs(a.hb - 12) < 1e-9);
  assert.ok(HB.estimateHb(44, "high").hb < a.hb);
  assert.ok(HB.estimateHb(24, "high").hb > a.hb);
});
test("estimate is always flagged unvalidated", function () {
  assert.strictEqual(HB.estimateHb(30, "high").validated, false);
  assert.strictEqual(HB.VALIDATED, false);
});
test("the range is never narrower than the base width and widens as confidence drops", function () {
  var h = HB.estimateHb(34, "high"), m = HB.estimateHb(34, "medium"), l = HB.estimateHb(34, "low");
  assert.ok(h.halfWidth >= 1.5);
  assert.ok(m.halfWidth > h.halfWidth);
  assert.ok(l.halfWidth > m.halfWidth);
});
test("values are clamped to a physiological range and low<=hb<=high", function () {
  var e = HB.estimateHb(500, "low"), f = HB.estimateHb(-500, "low");
  [e, f].forEach(function (x) {
    assert.ok(x.low >= 3 && x.high <= 20);
    assert.ok(x.low <= x.hb && x.hb <= x.high);
  });
});
test("non-finite pallor returns null instead of a made-up number", function () {
  assert.strictEqual(HB.estimateHb(NaN, "high"), null);
  assert.strictEqual(HB.estimateHb(undefined, "high"), null);
});
test("unknown confidence is treated as the widest (most cautious) range", function () {
  assert.strictEqual(HB.estimateHb(34, "???").halfWidth, HB.estimateHb(34, "low").halfWidth);
});

console.log("classifyAgainstThreshold");
test("range wholly above / below / straddling the threshold", function () {
  assert.strictEqual(HB.classifyAgainstThreshold({ low: 12.5, high: 15 }, 12), "above");
  assert.strictEqual(HB.classifyAgainstThreshold({ low: 7, high: 9 }, 12), "below");
  assert.strictEqual(HB.classifyAgainstThreshold({ low: 10, high: 13 }, 12), "overlaps");
});

console.log("buildSeries");
test("keeps conjunctiva entries with a pallor value, oldest first, skips the rest", function () {
  var list = [
    { date: "2026-03-01T00:00:00Z", mode: "conjunctiva", pallorIndex: 30, flagged: false },
    { date: "2026-02-01T00:00:00Z", mode: "conjunctiva", pallorIndex: 40, flagged: true },
    { date: "2026-02-15T00:00:00Z", mode: "sclera", pallorIndex: 20 },
    { date: "bad", mode: "conjunctiva", pallorIndex: 20 },
    { date: "2026-01-01T00:00:00Z", mode: "conjunctiva", pallorIndex: null }
  ];
  var s = HB.buildSeries(list);
  assert.strictEqual(s.length, 2);
  assert.strictEqual(s[0].date, "2026-02-01T00:00:00Z");
  assert.strictEqual(s[1].date, "2026-03-01T00:00:00Z");
  assert.ok(s[0].high > s[0].low);
});
test("old entries without a mode field are treated as conjunctiva", function () {
  var s = HB.buildSeries([{ date: "2026-01-01T00:00:00Z", pallorIndex: 33 }]);
  assert.strictEqual(s.length, 1);
});

console.log("\n" + passed + " assertion group(s) passed.");
