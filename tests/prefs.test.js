/* Tests for js/prefs.js — run: node tests/prefs.test.js */
"use strict";
var assert = require("assert");
var P = require("../js/prefs.js");
var passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok - " + name); }
  catch (err) { console.error("  FAIL - " + name); console.error("    " + err.message); process.exitCode = 1; }
}
function fakeEl() {
  var attrs = {};
  return { attrs: attrs, setAttribute: function (k, v) { attrs[k] = v; }, removeAttribute: function (k) { delete attrs[k]; } };
}
console.log("sanitizePrefs");
test("defaults for nothing / junk", function () {
  [undefined, null, "x", 5, []].forEach(function (v) { assert.deepStrictEqual(P.sanitizePrefs(v), P.DEFAULTS); });
});
test("valid values are kept", function () {
  var p = P.sanitizePrefs({ theme: "dark", textSize: "xlarge", voice: true, autoDetect: false, reduceMotion: true, highContrast: true });
  assert.deepStrictEqual(p, { theme: "dark", textSize: "xlarge", voice: true, autoDetect: false, reduceMotion: true, highContrast: true });
});
test("invalid enums fall back; non-boolean flags fall back to the default", function () {
  var p = P.sanitizePrefs({ theme: "neon", textSize: "huge", voice: "yes", autoDetect: 0 });
  assert.strictEqual(p.theme, "auto");
  assert.strictEqual(p.textSize, "normal");
  assert.strictEqual(p.voice, false);
  assert.strictEqual(p.autoDetect, true);
});
test("unknown keys are dropped; DEFAULTS is never mutated", function () {
  var p = P.sanitizePrefs({ evil: 1, theme: "light" });
  assert.ok(!("evil" in p));
  p.theme = "dark";
  assert.strictEqual(P.DEFAULTS.theme, "auto");
});
console.log("applyPrefs");
test("sets data attributes on the root element; auto theme removes the override", function () {
  var el = fakeEl();
  P.applyPrefs(P.sanitizePrefs({ theme: "dark", textSize: "large", reduceMotion: true, highContrast: true }), el);
  assert.strictEqual(el.attrs["data-theme"], "dark");
  assert.strictEqual(el.attrs["data-text-size"], "large");
  assert.strictEqual(el.attrs["data-reduce-motion"], "true");
  assert.strictEqual(el.attrs["data-contrast"], "high");
  P.applyPrefs(P.sanitizePrefs({}), el);
  assert.ok(!("data-theme" in el.attrs));
  assert.ok(!("data-reduce-motion" in el.attrs));
  assert.ok(!("data-contrast" in el.attrs));
  assert.strictEqual(el.attrs["data-text-size"], "normal");
});
console.log("\n" + passed + " assertion group(s) passed.");
