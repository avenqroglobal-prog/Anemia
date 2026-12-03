/* Tests for js/report.js — run: node tests/report.test.js */
"use strict";
var assert = require("assert");
var R = require("../js/report.js");
var passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok - " + name); }
  catch (err) { console.error("  FAIL - " + name); console.error("    " + err.message); process.exitCode = 1; }
}
var base = {
  dateIso: "2026-12-03T10:00:00.000Z", mode: "conjunctiva", tierLabel: "Mild pallor",
  pallorIndex: 38.24, hbRange: { low: 9.8, high: 13.4 }, thresholdHb: 12, flagged: false
};
console.log("buildShareSummary");
test("is short enough for a small QR and states it is unvalidated", function () {
  var s = R.buildShareSummary(base);
  assert.ok(s.length <= 230, "len " + s.length);
  assert.ok(/not validated/i.test(s) && /not a diagnosis/i.test(s));
  assert.ok(s.indexOf("38.2") !== -1 && s.indexOf("9.8") !== -1 && s.indexOf("13.4") !== -1);
});
test("sclera mode omits the Hb range", function () {
  var s = R.buildShareSummary(Object.assign({}, base, { mode: "sclera", hbRange: null }));
  assert.ok(s.indexOf("g/dL") === -1);
});
test("flagged results say low confidence", function () {
  assert.ok(/low.confidence/i.test(R.buildShareSummary(Object.assign({}, base, { flagged: true }))));
});
test("hostile text in the label is stripped of control characters and capped", function () {
  var s = R.buildShareSummary(Object.assign({}, base, { tierLabel: "x\n\r\t" + new Array(400).join("y") }));
  assert.ok(!/[\r\n\t]/.test(s));
  assert.ok(s.length <= 230);
});
console.log("buildReportHtml");
test("escapes HTML in user-controlled fields", function () {
  var h = R.buildReportHtml(Object.assign({}, base, { tierLabel: "<script>alert(1)</script>" }), "<svg></svg>");
  assert.ok(h.indexOf("<script>alert(1)</script>") === -1);
  assert.ok(h.indexOf("&lt;script&gt;") !== -1);
});
test("includes the QR svg, the Hb range with an unvalidated notice, and the disclaimer", function () {
  var h = R.buildReportHtml(base, "<svg id=\"qr\"></svg>");
  assert.ok(h.indexOf("<svg id=\"qr\"></svg>") !== -1);
  assert.ok(/9\.8.{1,12}13\.4/.test(h));
  assert.ok(/not validated/i.test(h));
  assert.ok(/not a diagnosis/i.test(h));
});
test("works with no Hb range and no QR", function () {
  var h = R.buildReportHtml(Object.assign({}, base, { hbRange: null }), "");
  assert.ok(h.indexOf("g/dL") === -1);
});
console.log("\n" + passed + " assertion group(s) passed.");
