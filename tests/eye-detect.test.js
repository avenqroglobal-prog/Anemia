/* Tests for the pure geometry in js/eye-detect.js — run: node tests/eye-detect.test.js */
"use strict";
var assert = require("assert");
var ED = require("../js/eye-detect.js");
var passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok - " + name); }
  catch (err) { console.error("  FAIL - " + name); console.error("    " + err.message); process.exitCode = 1; }
}

// 478-point fake mesh, normalised coords; place the right eye's lower lid in a known box.
function mesh(fill) {
  var pts = [];
  for (var i = 0; i < 478; i++) pts.push({ x: 0.5, y: 0.5, z: 0 });
  return fill ? fill(pts) : pts;
}
function placeLid(pts, idx, x0, x1, y) {
  idx.forEach(function (k, i) { pts[k] = { x: x0 + (x1 - x0) * (i / (idx.length - 1)), y: y, z: 0 }; });
  return pts;
}

console.log("eyeRegionFromLandmarks");
test("returns a pixel box that covers the lower lid and extends below it", function () {
  var pts = mesh(function (p) { return placeLid(p, ED.RIGHT_LOWER_LID, 0.30, 0.40, 0.40); });
  var r = ED.eyeRegionFromLandmarks(pts, 1000, 1000, "right");
  assert.ok(r.x <= 300 && r.x + r.w >= 400, "covers lid width");
  assert.ok(r.y <= 400 && r.y + r.h > 400, "extends below the lid line");
});
test("box is clamped inside the frame", function () {
  var pts = mesh(function (p) { return placeLid(p, ED.LEFT_LOWER_LID, 0.90, 1.10, 0.98); });
  var r = ED.eyeRegionFromLandmarks(pts, 640, 480, "left");
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 640 && r.y + r.h <= 480);
});
test("returns null for missing/short landmark arrays", function () {
  assert.strictEqual(ED.eyeRegionFromLandmarks(null, 100, 100, "right"), null);
  assert.strictEqual(ED.eyeRegionFromLandmarks([{ x: 0, y: 0 }], 100, 100, "right"), null);
});
test("returns null when the lid collapses to a point (no usable size)", function () {
  var pts = mesh();
  assert.strictEqual(ED.eyeRegionFromLandmarks(pts, 1000, 1000, "right"), null);
});

console.log("pickBestRegion");
test("prefers the larger region and tolerates nulls", function () {
  var a = { x: 0, y: 0, w: 10, h: 10 }, b = { x: 0, y: 0, w: 30, h: 20 };
  assert.strictEqual(ED.pickBestRegion(a, b), b);
  assert.strictEqual(ED.pickBestRegion(null, a), a);
  assert.strictEqual(ED.pickBestRegion(null, null), null);
});

console.log("framingAdvice");
test("too small -> moveCloser, too big -> moveBack, fine -> good", function () {
  assert.strictEqual(ED.framingAdvice({ x: 0, y: 0, w: 20, h: 10 }, 1000, 1000), "moveCloser");
  assert.strictEqual(ED.framingAdvice({ x: 0, y: 0, w: 900, h: 800 }, 1000, 1000), "moveBack");
  assert.strictEqual(ED.framingAdvice({ x: 300, y: 300, w: 300, h: 200 }, 1000, 1000), "good");
  assert.strictEqual(ED.framingAdvice(null, 1000, 1000), "noEye");
});

console.log("\n" + passed + " assertion group(s) passed.");
