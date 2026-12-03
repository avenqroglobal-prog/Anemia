/* Regression tests for js/lock-crypto.js — run with: node tests/lock-crypto.test.js
   Covers salted PBKDF2 PIN hashing, legacy-hash migration and attempt lockout. */
"use strict";
var assert = require("assert");
var LC = require("../js/lock-crypto.js");
var cryptoImpl = require("crypto").webcrypto;

var passed = 0;
var queue = Promise.resolve();
function test(name, fn) {
  queue = queue.then(function () { return fn(); }).then(function () {
    passed++;
    console.log("  ok - " + name);
  }, function (err) {
    console.error("  FAIL - " + name);
    console.error("    " + err.message);
    process.exitCode = 1;
  });
}

console.log("pin format");
test("only exactly four digits are valid", function () {
  assert.ok(LC.isValidPin("0123"));
  ["", "123", "12345", "12a4", " 123", null, 1234].forEach(function (p) {
    assert.ok(!LC.isValidPin(p), String(p));
  });
});

console.log("hashing");
test("a created record verifies the right PIN and rejects a wrong one", function () {
  return LC.createRecord("4821", cryptoImpl).then(function (rec) {
    assert.strictEqual(rec.v, 2);
    assert.ok(rec.salt.length >= 32 && rec.hash.length === 64);
    assert.ok(rec.iter >= 100000);
    return Promise.all([LC.verifyPin("4821", rec, cryptoImpl), LC.verifyPin("4822", rec, cryptoImpl)]);
  }).then(function (r) {
    assert.strictEqual(r[0], true);
    assert.strictEqual(r[1], false);
  });
});
test("two records for the same PIN get different salts and hashes", function () {
  return Promise.all([LC.createRecord("1111", cryptoImpl), LC.createRecord("1111", cryptoImpl)]).then(function (r) {
    assert.notStrictEqual(r[0].salt, r[1].salt);
    assert.notStrictEqual(r[0].hash, r[1].hash);
  });
});
test("the PIN itself is never stored in the record", function () {
  return LC.createRecord("7391", cryptoImpl).then(function (rec) {
    assert.ok(JSON.stringify(rec).indexOf("7391") === -1);
  });
});
test("a legacy unsalted SHA-256 record still verifies", function () {
  var legacy = { hash: require("crypto").createHash("sha256").update("2468").digest("hex") };
  return Promise.all([LC.verifyPin("2468", legacy, cryptoImpl), LC.verifyPin("0000", legacy, cryptoImpl)]).then(function (r) {
    assert.strictEqual(r[0], true);
    assert.strictEqual(r[1], false);
    assert.ok(LC.isLegacyRecord(legacy));
  });
});

console.log("record validation");
test("isValidRecord accepts v2 and legacy, rejects junk", function () {
  return LC.createRecord("9999", cryptoImpl).then(function (rec) {
    assert.ok(LC.isValidRecord(rec));
    assert.ok(LC.isValidRecord({ hash: "a".repeat(64) }));
    assert.ok(!LC.isValidRecord(null));
    assert.ok(!LC.isValidRecord({ hash: 5 }));
    assert.ok(!LC.isValidRecord(Object.assign({}, rec, { iter: -1 })));
    assert.ok(!LC.isValidRecord(Object.assign({}, rec, { salt: "zz" })));
  });
});

console.log("lockout");
test("no delay for the first four failures; 30s on the fifth, doubling, capped", function () {
  assert.strictEqual(LC.delayForFailures(0), 0);
  assert.strictEqual(LC.delayForFailures(4), 0);
  assert.strictEqual(LC.delayForFailures(5), 30000);
  assert.strictEqual(LC.delayForFailures(6), 60000);
  assert.strictEqual(LC.delayForFailures(7), 120000);
  assert.strictEqual(LC.delayForFailures(50), 15 * 60 * 1000);
});
test("registerFailure is immutable and sets lockedUntil once the threshold is hit", function () {
  var rec = { v: 2, hash: "h", salt: "s", iter: 1, fails: 4, lockedUntil: 0 };
  var next = LC.registerFailure(rec, 1000);
  assert.strictEqual(rec.fails, 4);
  assert.strictEqual(next.fails, 5);
  assert.strictEqual(next.lockedUntil, 1000 + 30000);
  assert.strictEqual(LC.registerFailure({ v: 2, fails: 0 }, 1000).lockedUntil, 0);
});
test("lockoutRemainingMs counts down and never goes negative", function () {
  var rec = { fails: 5, lockedUntil: 31000 };
  assert.strictEqual(LC.lockoutRemainingMs(rec, 1000), 30000);
  assert.strictEqual(LC.lockoutRemainingMs(rec, 40000), 0);
  assert.strictEqual(LC.lockoutRemainingMs({}, 1000), 0);
});
test("registerSuccess clears the failure counter without mutating", function () {
  var rec = { v: 2, hash: "h", fails: 3, lockedUntil: 5 };
  var next = LC.registerSuccess(rec);
  assert.strictEqual(next.fails, 0);
  assert.strictEqual(next.lockedUntil, 0);
  assert.strictEqual(rec.fails, 3);
});

queue.then(function () {
  console.log("\n" + passed + " assertion group(s) passed.");
});
