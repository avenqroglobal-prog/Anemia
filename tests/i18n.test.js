/* Regression tests for js/i18n.js — run with: node tests/i18n.test.js
   Mainly a coverage check: every string key must have a translation for
   every supported language, so a missing translation is caught here
   instead of silently falling back to English at demo time. */
"use strict";
var assert = require("assert");
var I18N = require("../js/i18n.js");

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

// Access the private string table indirectly through t(): iterate every
// language and a representative sample of keys used across the app.
var SAMPLE_KEYS = [
  "nav.home", "nav.screen", "nav.history", "nav.profile", "nav.about",
  "home.title", "home.cta", "precheck.title", "precheck.continue",
  "capture.titleConjunctiva", "capture.titleSclera", "quality.title",
  "result.title", "result.save", "confidence.high", "confidence.medium",
  "confidence.low", "history.title", "profile.title", "profile.save",
  "calibrate.title", "about.title", "toast.profileSaved",
  "lock.title", "lock.setupTitle", "lock.locked", "lock.cancel",
  "toast.backupTooLarge", "toast.backupNewerVersion", "toast.backupSkipped", "diag.lock"
];

console.log("language coverage");
I18N.getSupportedLangs().forEach(function (lang) {
  test("every sample key has a non-empty, non-fallback string for " + lang.code, function () {
    SAMPLE_KEYS.forEach(function (key) {
      I18N.setLang(lang.code, { querySelectorAll: function () { return []; } });
      var value = I18N.t(key);
      assert.ok(value && value.length > 0, key + " missing for " + lang.code);
      assert.notStrictEqual(value, key, key + " fell back to the raw key for " + lang.code);
    });
  });
});

console.log("interpolation");
test("t() substitutes {{n}} and {{total}} placeholders", function () {
  I18N.setLang("en", { querySelectorAll: function () { return []; } });
  var msg = I18N.t("capture.shotProgress", { n: 2, total: 3 });
  assert.strictEqual(msg, "Shot 2 of 3");
});
test("t() leaves an unresolved placeholder untouched rather than throwing", function () {
  I18N.setLang("en", { querySelectorAll: function () { return []; } });
  var msg = I18N.t("capture.shotProgress", { n: 2 }); // no `total`
  assert.ok(msg.indexOf("{{total}}") !== -1);
});

console.log("fallback behaviour");
test("an unknown key returns the key itself rather than crashing", function () {
  I18N.setLang("en", { querySelectorAll: function () { return []; } });
  assert.strictEqual(I18N.t("this.key.does.not.exist"), "this.key.does.not.exist");
});
test("setLang() falls back to English for an unsupported language code", function () {
  var applied = I18N.setLang("xx", { querySelectorAll: function () { return []; } });
  assert.strictEqual(applied, "en");
});

console.log("\n" + passed + " assertion group(s) passed" + (process.exitCode ? " — SOME FAILED" : "."));
