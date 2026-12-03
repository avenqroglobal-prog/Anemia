/* Plain-Node regression tests for js/color-engine.js — no build step, no
   test framework dependency. Run with:

     node tests/color-engine.test.js

   Exits non-zero (and prints which assertion failed) on any failure, so it
   can be wired into CI as-is. This is the automated check that stands
   behind the "accuracy" claims in the app: every time the colour/statistics
   math changes, run this file before shipping. */
"use strict";
var assert = require("assert");
var CE = require("../js/color-engine.js");

var passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log("  ok - " + name);
  } catch (err) {
    console.error("  FAIL - " + name);
    console.error("    " + err.message);
    process.exitCode = 1;
  }
}

function approx(a, b, eps, msg) {
  eps = eps || 0.01;
  assert.ok(Math.abs(a - b) <= eps, (msg || "") + " expected " + a + " ~= " + b);
}

console.log("rgbToLab");
test("pure white maps to L*=100, a*=0, b*=0", function () {
  var lab = CE.rgbToLab(255, 255, 255);
  approx(lab.L, 100, 0.1);
  approx(lab.a, 0, 0.1);
  approx(lab.b, 0, 0.1);
});
test("pure black maps to L*=0", function () {
  var lab = CE.rgbToLab(0, 0, 0);
  approx(lab.L, 0, 0.1);
});
test("mid-grey is roughly neutral (a*, b* near 0)", function () {
  var lab = CE.rgbToLab(128, 128, 128);
  approx(lab.a, 0, 0.5);
  approx(lab.b, 0, 0.5);
  assert.ok(lab.L > 40 && lab.L < 65, "grey L* should be mid-range, got " + lab.L);
});
test("a redder pixel has higher a* than a paler one of similar lightness", function () {
  var redder = CE.rgbToLab(210, 110, 110);   // typical healthy conjunctiva tone
  var paler = CE.rgbToLab(215, 170, 165);    // pallor: lighter, less red
  assert.ok(paler.a < redder.a, "paler tone should have lower a* (less red)");
});

console.log("rgbToHsv");
test("pure red -> hue 0, full saturation", function () {
  var hsv = CE.rgbToHsv(255, 0, 0);
  approx(hsv.h, 0, 0.1);
  approx(hsv.s, 1, 0.01);
});
test("grey -> zero saturation", function () {
  var hsv = CE.rgbToHsv(100, 100, 100);
  approx(hsv.s, 0, 0.001);
});

console.log("robust statistics");
test("median of odd-length array", function () {
  approx(CE.median([5, 1, 3]), 3);
});
test("median of even-length array", function () {
  approx(CE.median([1, 2, 3, 4]), 2.5);
});
test("stddev of identical values is 0", function () {
  approx(CE.stddev([7, 7, 7]), 0);
});
test("trimmedMean discards a single extreme outlier", function () {
  var withGlare = [50, 51, 49, 52, 50, 250]; // one blown-out highlight pixel
  var plainMean = CE.mean(withGlare);
  var trimmed = CE.trimmedMean(withGlare, 5, 95);
  assert.ok(trimmed < plainMean, "trimmed mean should be pulled less by the outlier");
  assert.ok(trimmed < 60, "trimmed mean should stay close to the cluster, got " + trimmed);
});
test("trimmedMean on uniform input equals the mean", function () {
  var flat = [40, 40, 40, 40, 40];
  approx(CE.trimmedMean(flat, 5, 95), 40);
});

console.log("gray-world white balance");
test("neutral input yields factors of 1", function () {
  var f = CE.computeGrayWorldFactors(120, 120, 120);
  approx(f.rFactor, 1, 0.01);
  approx(f.gFactor, 1, 0.01);
  approx(f.bFactor, 1, 0.01);
});
test("a blue-heavy cast gets corrected toward neutral", function () {
  var f = CE.computeGrayWorldFactors(100, 100, 160); // cool/blue lighting cast
  assert.ok(f.bFactor < 1, "blue channel should be scaled down");
  assert.ok(f.rFactor > 1, "red channel should be scaled up to compensate");
});
test("factors are clamped to a sane range even for extreme input", function () {
  var f = CE.computeGrayWorldFactors(255, 1, 1);
  assert.ok(f.gFactor <= 1.6 && f.bFactor <= 1.6, "correction factor should be clamped");
});
test("blendCalibration with no auto estimate returns manual unchanged", function () {
  var manual = { rFactor: 1.1, gFactor: 0.95, bFactor: 1.2 };
  var blended = CE.blendCalibration(manual, null);
  assert.deepStrictEqual(blended, manual);
});
test("blendCalibration with no manual calibration uses auto at full strength", function () {
  var auto = { rFactor: 1.3, gFactor: 0.9, bFactor: 1.05 };
  var blended = CE.blendCalibration(null, auto);
  assert.deepStrictEqual(blended, auto);
});
test("blendCalibration nudges manual toward auto without overriding it", function () {
  var manual = { rFactor: 1.0, gFactor: 1.0, bFactor: 1.0 };
  var auto = { rFactor: 1.4, gFactor: 1.0, bFactor: 1.0 };
  var blended = CE.blendCalibration(manual, auto, 0.25);
  assert.ok(blended.rFactor > 1.0 && blended.rFactor < 1.4, "blended factor should sit between manual and auto");
});

console.log("pallor scoring & classification");
test("pallorIndex increases with lightness, decreases with redness", function () {
  var base = CE.pallorIndex(50, 20);
  var lighter = CE.pallorIndex(60, 20);
  var lessRed = CE.pallorIndex(50, 10);
  assert.ok(lighter > base, "more lightness should raise the pallor index");
  assert.ok(lessRed > base, "less redness should raise the pallor index");
});
test("getAdjustedThresholds lowers cutoffs for pregnancy and 65+", function () {
  var base = CE.getAdjustedThresholds({});
  var pregnant = CE.getAdjustedThresholds({ pregnant: true });
  var older = CE.getAdjustedThresholds({ age: 70 });
  assert.ok(pregnant.mid < base.mid && pregnant.warn < base.warn);
  assert.ok(older.mid < base.mid && older.warn < base.warn);
});
test("classifyPallor respects tier boundaries", function () {
  var t = { mid: 34, warn: 44 };
  assert.strictEqual(CE.classifyPallor(20, t), "good");
  assert.strictEqual(CE.classifyPallor(34, t), "mid");
  assert.strictEqual(CE.classifyPallor(40, t), "mid");
  assert.strictEqual(CE.classifyPallor(44, t), "warn");
  assert.strictEqual(CE.classifyPallor(60, t), "warn");
});
test("classifyJaundice respects tier boundaries", function () {
  assert.strictEqual(CE.classifyJaundice(5), "good");
  assert.strictEqual(CE.classifyJaundice(15), "mid");
  assert.strictEqual(CE.classifyJaundice(20), "warn");
});

console.log("confidence scoring");
test("clean input with no risk factors scores high confidence", function () {
  var c = CE.computeConfidence({ excludedFraction: 0.02, shotStdDev: 1, boundaryDistance: 10, sharpnessMargin: 1, textureMargin: 1 });
  assert.strictEqual(c.level, "high");
});
test("inconsistent shots pull confidence down", function () {
  var c = CE.computeConfidence({ excludedFraction: 0.02, shotStdDev: 12, boundaryDistance: 10, sharpnessMargin: 1, textureMargin: 1 });
  assert.notStrictEqual(c.level, "high");
  assert.ok(c.reasons.indexOf("shotsDisagree") !== -1);
});
test("confidence reasons are returned as short codes, not sentences (for localisation)", function () {
  var c = CE.computeConfidence({ excludedFraction: 0.5, shotStdDev: 10, boundaryDistance: 0.5, flagged: true });
  c.reasons.forEach(function (r) {
    assert.ok(/^[a-zA-Z]+$/.test(r), "expected a short code, got: " + r);
  });
});
test("a flagged (quality-failed) photo is never high confidence", function () {
  var c = CE.computeConfidence({ excludedFraction: 0, shotStdDev: 0, boundaryDistance: 10, flagged: true });
  assert.notStrictEqual(c.level, "high");
});
test("borderline result near a tier boundary loses confidence points", function () {
  var far = CE.computeConfidence({ boundaryDistance: 10 });
  var near = CE.computeConfidence({ boundaryDistance: 0.5 });
  assert.ok(near.score < far.score);
});
test("confidence score is always clamped to [0, 100]", function () {
  var c = CE.computeConfidence({ excludedFraction: 1, shotStdDev: 999, boundaryDistance: 0, flagged: true, sharpnessMargin: 0, textureMargin: 0 });
  assert.ok(c.score >= 0 && c.score <= 100);
});

console.log("ensemble cross-checking");
test("classifyBySaturation: fully saturated (0 pallor) reads good, low saturation reads warn", function () {
  assert.strictEqual(CE.classifyBySaturation(1), "good");
  assert.strictEqual(CE.classifyBySaturation(0.1), "warn");
});
test("classifyByChroma: vivid colour reads good, near-neutral (low chroma) reads warn", function () {
  assert.strictEqual(CE.classifyByChroma(40, 20), "good"); // chroma ~44.7
  assert.strictEqual(CE.classifyByChroma(2, 2), "warn");   // chroma ~2.8
});
test("classifyJaundiceByHue: a saturated yellow hue reads warn, neutral/white reads good", function () {
  assert.strictEqual(CE.classifyJaundiceByHue(55, 0.3), "warn");
  assert.strictEqual(CE.classifyJaundiceByHue(200, 0.05), "good");
});
test("computeEstimatorAgreement: unanimous agreement is 1.0 (N of N)", function () {
  var r = CE.computeEstimatorAgreement("good", ["good", "good"]);
  approx(r.agreement, 1);
  assert.strictEqual(r.matches, 3);
  assert.strictEqual(r.total, 3);
});
test("computeEstimatorAgreement: partial agreement counts only matching secondaries plus the primary itself", function () {
  var r = CE.computeEstimatorAgreement("mid", ["mid", "warn"]);
  approx(r.agreement, 2 / 3);
  assert.strictEqual(r.matches, 2);
});
test("computeEstimatorAgreement: no secondary estimators still counts the primary alone (1 of 1)", function () {
  var r = CE.computeEstimatorAgreement("good", []);
  approx(r.agreement, 1);
  assert.strictEqual(r.total, 1);
});
test("low estimator agreement pulls confidence down and surfaces a reason code", function () {
  var high = CE.computeConfidence({ estimatorAgreement: 1 });
  var low = CE.computeConfidence({ estimatorAgreement: 1 / 3 });
  assert.ok(low.score < high.score, "low agreement should score below full agreement");
  assert.ok(low.reasons.indexOf("estimatorsDisagree") !== -1);
});

console.log("personal-baseline comparison");
test("compareToBaseline: no meaningful change reports level 'none'", function () {
  var r = CE.compareToBaseline(31, 30);
  assert.strictEqual(r.level, "none");
});
test("compareToBaseline: a moderate rise reports level 'mild'", function () {
  var r = CE.compareToBaseline(34, 30); // +13.3%
  assert.strictEqual(r.level, "mild");
});
test("compareToBaseline: a large rise reports level 'notable'", function () {
  var r = CE.compareToBaseline(40, 30); // +33%
  assert.strictEqual(r.level, "notable");
  assert.ok(r.deltaPct > 25);
});
test("compareToBaseline: returns null when there's no baseline or bad input", function () {
  assert.strictEqual(CE.compareToBaseline(34, null), null);
  assert.strictEqual(CE.compareToBaseline(34, 0), null);
  assert.strictEqual(CE.compareToBaseline(NaN, 30), null);
});

console.log("\n" + passed + " assertion group(s) passed" + (process.exitCode ? " — SOME FAILED" : "."));
