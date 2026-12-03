/* Tests for the pure helpers in js/voice.js — run: node tests/voice.test.js */
"use strict";
var assert = require("assert");
var V = require("../js/voice.js");
var passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok - " + name); }
  catch (err) { console.error("  FAIL - " + name); console.error("    " + err.message); process.exitCode = 1; }
}
console.log("langToBcp47");
test("maps every supported app language", function () {
  assert.strictEqual(V.langToBcp47("en"), "en-US");
  assert.strictEqual(V.langToBcp47("hi"), "hi-IN");
  assert.strictEqual(V.langToBcp47("te"), "te-IN");
  assert.strictEqual(V.langToBcp47("ta"), "ta-IN");
  assert.strictEqual(V.langToBcp47("es"), "es-ES");
});
test("unknown code falls back to English", function () {
  assert.strictEqual(V.langToBcp47("zz"), "en-US");
  assert.strictEqual(V.langToBcp47(undefined), "en-US");
});
console.log("pickVoice");
var voices = [{ lang: "en-GB", name: "a" }, { lang: "hi-IN", name: "b" }, { lang: "ta_IN", name: "c" }, { lang: "es-MX", name: "d" }];
test("exact match wins, then same-language prefix (also with underscore), else null", function () {
  assert.strictEqual(V.pickVoice(voices, "hi-IN").name, "b");
  assert.strictEqual(V.pickVoice(voices, "ta-IN").name, "c");
  assert.strictEqual(V.pickVoice(voices, "es-ES").name, "d");
  assert.strictEqual(V.pickVoice(voices, "te-IN"), null);
  assert.strictEqual(V.pickVoice([], "en-US"), null);
  assert.strictEqual(V.pickVoice(null, "en-US"), null);
});
console.log("\n" + passed + " assertion group(s) passed.");
