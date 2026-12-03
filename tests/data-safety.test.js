/* Regression tests for js/data-safety.js — run with: node tests/data-safety.test.js
   Covers backup validation (untrusted input) and spreadsheet-safe CSV export. */
"use strict";
var assert = require("assert");
var DS = require("../js/data-safety.js");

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

function goodEntry(over) {
  return Object.assign({
    date: "2026-01-02T03:04:05.000Z", mode: "conjunctiva", pallorIndex: 31.5,
    L: 60.1, a: 18.2, b: 9.9, ita: 40.2, tier: "good", label: "Looks typical", flagged: false
  }, over || {});
}

console.log("csv export");
test("text cells starting with a formula trigger are neutralised", function () {
  ["=1+1", "+SUM(A1)", "-2+3", "@cmd", "\tx", "\rx"].forEach(function (s) {
    var out = DS.csvTextCell(s);
    assert.ok(out.charAt(0) === "'" || out.charAt(0) === '"' && out.charAt(1) === "'", s + " -> " + out);
  });
});
test("ordinary text is untouched; commas/quotes/newlines are quoted", function () {
  assert.strictEqual(DS.csvTextCell("Looks typical"), "Looks typical");
  assert.strictEqual(DS.csvTextCell('a,"b"'), '"a,""b"""');
  assert.strictEqual(DS.csvTextCell("a\nb"), '"a\nb"');
});
test("negative numbers are NOT prefixed (they are numbers, not text)", function () {
  var csv = DS.historyToCsv([goodEntry({ a: -3.456 })]);
  var row = csv.split("\n")[1].split(",");
  assert.strictEqual(row[6], "-3.46");
});
test("a malicious label cannot start a formula in the exported row", function () {
  var csv = DS.historyToCsv([goodEntry({ label: "=HYPERLINK(\"http://x\")" })]);
  assert.ok(csv.indexOf(",=HYPERLINK") === -1 && csv.indexOf(",\"=HYPERLINK") === -1);
});
test("header + one row per entry", function () {
  assert.strictEqual(DS.historyToCsv([goodEntry(), goodEntry()]).split("\n").length, 3);
});

console.log("sanitizeHistoryEntry");
test("a valid entry round-trips", function () {
  assert.deepStrictEqual(DS.sanitizeHistoryEntry(goodEntry()), goodEntry());
});
test("rejects non-objects, bad tier, bad mode, bad date", function () {
  assert.strictEqual(DS.sanitizeHistoryEntry(null), null);
  assert.strictEqual(DS.sanitizeHistoryEntry("x"), null);
  assert.strictEqual(DS.sanitizeHistoryEntry(goodEntry({ tier: "evil" })), null);
  assert.strictEqual(DS.sanitizeHistoryEntry(goodEntry({ mode: "x" })), null);
  assert.strictEqual(DS.sanitizeHistoryEntry(goodEntry({ date: "not a date" })), null);
});
test("non-finite numbers are dropped to null rather than stored", function () {
  var e = DS.sanitizeHistoryEntry(goodEntry({ L: Infinity, a: "7", pallorIndex: NaN }));
  assert.strictEqual(e.L, null);
  assert.strictEqual(e.a, null);
  assert.strictEqual(e.pallorIndex, null);
});
test("label is coerced to a bounded string; unknown extra fields are stripped", function () {
  var e = DS.sanitizeHistoryEntry(goodEntry({ label: new Array(500).join("x"), __proto__x: 1, evil: "<script>" }));
  assert.ok(e.label.length <= 120);
  assert.ok(!("evil" in e));
});

console.log("sanitizeCalibration / sanitizeProfile");
test("calibration with out-of-range or non-numeric factors is rejected", function () {
  assert.strictEqual(DS.sanitizeCalibration({ rFactor: 9, gFactor: 1, bFactor: 1 }), null);
  assert.strictEqual(DS.sanitizeCalibration({ rFactor: 0, gFactor: 1, bFactor: 1 }), null);
  assert.strictEqual(DS.sanitizeCalibration({ rFactor: "1", gFactor: 1, bFactor: 1 }), null);
  assert.strictEqual(DS.sanitizeCalibration({ rFactor: NaN, gFactor: 1, bFactor: 1 }), null);
  assert.strictEqual(DS.sanitizeCalibration(null), null);
});
test("a sane calibration is kept", function () {
  var c = DS.sanitizeCalibration({ rFactor: 1.1, gFactor: 0.9, bFactor: 1.3, capturedAt: "2026-01-01T00:00:00Z" });
  assert.strictEqual(c.rFactor, 1.1);
  assert.strictEqual(c.capturedAt, "2026-01-01T00:00:00Z");
});
test("profile: unknown keys dropped, bad values replaced by defaults", function () {
  var p = DS.sanitizeProfile({ age: 500, sex: "alien", diet: "carnivore", pregnant: "yes", evil: 1, familyHistory: true });
  assert.strictEqual(p.age, null);
  assert.strictEqual(p.sex, "");
  assert.strictEqual(p.diet, "omnivore");
  assert.strictEqual(p.pregnant, false);
  assert.strictEqual(p.familyHistory, true);
  assert.ok(!("evil" in p));
});
test("profile: pregnancy flags are cleared unless sex is female", function () {
  var p = DS.sanitizeProfile({ sex: "male", pregnant: true, heavyPeriods: true });
  assert.strictEqual(p.pregnant, false);
  assert.strictEqual(p.heavyPeriods, false);
});
test("profile: valid age is kept", function () {
  assert.strictEqual(DS.sanitizeProfile({ age: 34 }).age, 34);
});

console.log("validateBackup");
function backup(over) {
  return Object.assign({ format: "anemiacheck-backup", version: 1, history: [goodEntry()] }, over || {});
}
test("valid backup is accepted and sanitised", function () {
  var r = DS.validateBackup(backup({ calibration: { rFactor: 1, gFactor: 1, bFactor: 1 }, profile: { age: 40 } }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.history.length, 1);
  assert.strictEqual(r.profile.age, 40);
  assert.strictEqual(r.calibration.rFactor, 1);
  assert.strictEqual(r.dropped, 0);
});
test("wrong format / missing history / non-object are rejected", function () {
  assert.strictEqual(DS.validateBackup(null).ok, false);
  assert.strictEqual(DS.validateBackup([]).ok, false);
  assert.strictEqual(DS.validateBackup(backup({ format: "other" })).ok, false);
  assert.strictEqual(DS.validateBackup(backup({ history: "x" })).ok, false);
});
test("a newer backup version is rejected with a distinct reason", function () {
  var r = DS.validateBackup(backup({ version: 99 }));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.reason, "unsupportedVersion");
});
test("invalid entries are dropped and counted; history capped at 60", function () {
  var hist = [goodEntry(), { junk: true }, goodEntry({ tier: "nope" })];
  for (var i = 0; i < 80; i++) hist.push(goodEntry());
  var r = DS.validateBackup(backup({ history: hist }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.history.length, 60);
  assert.strictEqual(r.dropped, 2);
});
test("a bad calibration is ignored, not fatal", function () {
  var r = DS.validateBackup(backup({ calibration: { rFactor: 50, gFactor: 1, bFactor: 1 } }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.calibration, null);
});
test("a backup whose every entry is invalid is rejected (nothing to restore)", function () {
  var r = DS.validateBackup(backup({ history: [{ x: 1 }] }));
  assert.strictEqual(r.ok, false);
});
test("an empty history is a valid (empty) backup", function () {
  var r = DS.validateBackup(backup({ history: [] }));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.history.length, 0);
});

console.log("\n" + passed + " assertion group(s) passed.");
