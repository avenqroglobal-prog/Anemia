/* =========================================================
   AnemiaCheck — lock-crypto.js

   Pure PIN-lock logic (no DOM, no storage) so it is unit-testable.

   What it does:   salted PBKDF2-SHA256 PIN hashing, constant-time compare,
                   transparent upgrade of the old unsalted SHA-256 record,
                   and an escalating lockout after repeated wrong PINs.
   What it is NOT: a vault. A 4-digit PIN has only 10,000 possibilities, and
                   everything lives in this browser's own storage, so anyone
                   with developer-tools access to the unlocked browser
                   profile can bypass it. It is a privacy gate against
                   someone casually picking up the phone.

   Works as a plain global (window.LockCrypto) and as a CommonJS module.
========================================================= */
(function (root) {
  "use strict";

  var ITERATIONS = 150000;
  var SALT_BYTES = 16;
  var FREE_ATTEMPTS = 4;          // failures allowed before any delay
  var BASE_DELAY_MS = 30000;      // delay after the 5th failure
  var MAX_DELAY_MS = 15 * 60 * 1000;

  function isValidPin(pin) { return typeof pin === "string" && /^\d{4}$/.test(pin); }

  function bytesToHex(bytes) {
    var hex = "";
    for (var i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0");
    return hex;
  }
  function hexToBytes(hex) {
    var out = new Uint8Array(hex.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }
  var HEX_RE = /^[0-9a-f]+$/;

  function constantTimeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  function pbkdf2Hex(pin, saltBytes, iter, cryptoImpl) {
    var subtle = cryptoImpl.subtle;
    return subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"])
      .then(function (key) {
        return subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations: iter }, key, 256);
      })
      .then(function (bits) { return bytesToHex(new Uint8Array(bits)); });
  }

  function sha256Hex(pin, cryptoImpl) {
    return cryptoImpl.subtle.digest("SHA-256", new TextEncoder().encode(pin))
      .then(function (buf) { return bytesToHex(new Uint8Array(buf)); });
  }

  function createRecord(pin, cryptoImpl) {
    var salt = cryptoImpl.getRandomValues(new Uint8Array(SALT_BYTES));
    return pbkdf2Hex(pin, salt, ITERATIONS, cryptoImpl).then(function (hash) {
      return { v: 2, salt: bytesToHex(salt), iter: ITERATIONS, hash: hash, fails: 0, lockedUntil: 0 };
    });
  }

  function isLegacyRecord(rec) {
    return !!rec && typeof rec === "object" && rec.v === undefined &&
      typeof rec.hash === "string" && /^[0-9a-f]{64}$/.test(rec.hash);
  }

  function isValidRecord(rec) {
    if (isLegacyRecord(rec)) return true;
    return !!rec && typeof rec === "object" && rec.v === 2 &&
      typeof rec.hash === "string" && /^[0-9a-f]{64}$/.test(rec.hash) &&
      typeof rec.salt === "string" && rec.salt.length >= 32 && rec.salt.length % 2 === 0 && HEX_RE.test(rec.salt) &&
      typeof rec.iter === "number" && isFinite(rec.iter) && rec.iter >= 100000 && rec.iter <= 5000000;
  }

  function verifyPin(pin, rec, cryptoImpl) {
    if (!isValidPin(pin) || !isValidRecord(rec)) return Promise.resolve(false);
    if (isLegacyRecord(rec)) {
      return sha256Hex(pin, cryptoImpl).then(function (h) { return constantTimeEqual(h, rec.hash); });
    }
    return pbkdf2Hex(pin, hexToBytes(rec.salt), rec.iter, cryptoImpl)
      .then(function (h) { return constantTimeEqual(h, rec.hash); });
  }

  /* ---------------- Lockout (pure; callers persist the result) ---------------- */

  function delayForFailures(n) {
    if (n <= FREE_ATTEMPTS) return 0;
    var d = BASE_DELAY_MS * Math.pow(2, n - FREE_ATTEMPTS - 1);
    return Math.min(d, MAX_DELAY_MS);
  }

  function registerFailure(rec, now) {
    var fails = (typeof rec.fails === "number" && rec.fails > 0 ? rec.fails : 0) + 1;
    var delay = delayForFailures(fails);
    return Object.assign({}, rec, { fails: fails, lockedUntil: delay > 0 ? now + delay : 0 });
  }

  function registerSuccess(rec) {
    return Object.assign({}, rec, { fails: 0, lockedUntil: 0 });
  }

  function lockoutRemainingMs(rec, now) {
    if (!rec || typeof rec.lockedUntil !== "number") return 0;
    return Math.max(0, rec.lockedUntil - now);
  }

  var LockCrypto = {
    isValidPin: isValidPin,
    createRecord: createRecord,
    verifyPin: verifyPin,
    isLegacyRecord: isLegacyRecord,
    isValidRecord: isValidRecord,
    delayForFailures: delayForFailures,
    registerFailure: registerFailure,
    registerSuccess: registerSuccess,
    lockoutRemainingMs: lockoutRemainingMs
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = LockCrypto;
  } else {
    root.LockCrypto = LockCrypto;
  }
})(typeof window !== "undefined" ? window : this);
