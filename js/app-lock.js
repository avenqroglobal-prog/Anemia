/* =========================================================
   AnemiaCheck — app-lock.js

   The App Lock feature's UI: keypad state machine, lock screen, Profile
   toggle buttons. The crypto and lockout rules live in lock-crypto.js; this
   file only wires them to the DOM and localStorage. It is deliberately
   self-contained (it needs just I18N and LockCrypto) and exposes a small
   window.AppLock API for app.js:
     AppLock.isSupported        boolean
     AppLock.refreshUI()        re-render the Profile lock row (call on language change)
     AppLock.bootUnlock(cb)     show the lock screen at launch if a PIN is set,
                                else call cb() immediately

   Honest scope: a privacy gate against casual access, not a vault — see
   the note at the top of lock-crypto.js.
========================================================= */
(function () {
  "use strict";

  var LOCK_KEY = "anemiacheck.lock.v1";
  var LC = window.LockCrypto;
  var cryptoImpl = window.crypto;
  var supported = !!(LC && cryptoImpl && cryptoImpl.subtle && cryptoImpl.subtle.digest &&
    cryptoImpl.subtle.importKey && cryptoImpl.getRandomValues);

  /* ---------------- Storage ---------------- */
  function loadRecord() {
    try {
      var raw = localStorage.getItem(LOCK_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return LC.isValidRecord(parsed) ? parsed : null;
    } catch (e) { return null; }
  }
  function saveRecord(rec) {
    try { localStorage.setItem(LOCK_KEY, JSON.stringify(rec)); return true; } catch (e) { return false; }
  }
  function clearRecord() {
    try { localStorage.removeItem(LOCK_KEY); } catch (e) { /* non-fatal */ }
  }

  /* ---------------- Profile row ---------------- */
  function refreshUI() {
    var statusEl = document.getElementById("lockStatus");
    var toggleBtn = document.getElementById("lockToggleBtn");
    var disableBtn = document.getElementById("lockDisableBtn");
    if (!statusEl || !toggleBtn) return;
    if (!supported) {
      statusEl.textContent = I18N.t("profile.notifUnsupported");
      toggleBtn.hidden = true;
      if (disableBtn) disableBtn.hidden = true;
      return;
    }
    var locked = !!loadRecord();
    statusEl.textContent = I18N.t(locked ? "profile.lockOn" : "profile.lockOff");
    toggleBtn.textContent = I18N.t(locked ? "profile.lockChange" : "profile.lockEnable");
    if (disableBtn) disableBtn.hidden = !locked;
  }

  /* ---------------- Lock-screen state machine ---------------- */
  var screenEl = document.getElementById("lockScreen");
  var titleEl = document.getElementById("lockTitle");
  var errorEl = document.getElementById("lockError");
  var keypadEl = document.getElementById("lockKeypad");
  var cancelEl = document.getElementById("lockCancelBtn");
  var dotEls = screenEl ? Array.prototype.slice.call(screenEl.querySelectorAll(".lock-dot")) : [];

  var buffer = "";
  var mode = null;        // 'boot-unlock' | 'change-verify' | 'disable-verify' | 'setup-new' | 'setup-confirm'
  var firstEntry = null;  // first PIN while awaiting confirmation
  var successCb = null;   // called once on successful completion
  var busy = false;       // true while a PBKDF2 derivation is in flight
  var countdownTimer = null;
  var blockedUntilCancel = false; // true while a lockout countdown is running
  // Bumped every time the screen is opened or closed. Async steps (PBKDF2,
  // the 150 ms pause, the wrong-PIN flash) capture it and do nothing if it
  // changed, so Cancel can never let a stale step remove/enable the lock.
  var gen = 0;

  function updateDots(errorState) {
    dotEls.forEach(function (dot, i) {
      dot.classList.toggle("filled", i < buffer.length);
      dot.classList.toggle("error", !!errorState);
    });
  }

  function showError(text) {
    if (errorEl) { errorEl.textContent = text; errorEl.hidden = false; }
  }
  function clearError() {
    if (errorEl) { errorEl.textContent = ""; errorEl.hidden = true; }
  }

  function stopCountdown() {
    if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
  }

  function showScreen(newMode, titleKey, onSuccess) {
    gen++;
    stopCountdown();
    mode = newMode;
    buffer = "";
    firstEntry = null;
    successCb = onSuccess || null;
    busy = false;
    clearError();
    if (titleEl) titleEl.textContent = I18N.t(titleKey);
    updateDots(false);
    if (cancelEl) cancelEl.hidden = newMode === "boot-unlock"; // can always back out of Profile flows, never out of the launch gate
    if (screenEl) screenEl.hidden = false;
    applyLockoutIfAny();
  }

  function hideScreen() {
    gen++;
    stopCountdown();
    if (screenEl) screenEl.hidden = true;
    mode = null;
    buffer = "";
    firstEntry = null;
    busy = false;
  }

  // While a lockout is active, show a live countdown and ignore keypad input.
  function applyLockoutIfAny() {
    var verifying = mode === "boot-unlock" || mode === "change-verify" || mode === "disable-verify";
    var rec = loadRecord();
    var remaining = verifying && rec ? LC.lockoutRemainingMs(rec, Date.now()) : 0;
    if (remaining <= 0) { blockedUntilCancel = false; return false; }
    blockedUntilCancel = true;
    function tick() {
      var left = LC.lockoutRemainingMs(loadRecord(), Date.now());
      if (left <= 0) { stopCountdown(); blockedUntilCancel = false; clearError(); updateDots(false); return; }
      showError(I18N.t("lock.locked", { s: Math.ceil(left / 1000) }));
      updateDots(true);
    }
    tick();
    stopCountdown();
    countdownTimer = setInterval(tick, 1000);
    return true;
  }

  function flashWrong(msgKey) {
    showError(I18N.t(msgKey));
    updateDots(true);
    var g = gen;
    setTimeout(function () {
      if (g !== gen) return;
      buffer = "";
      updateDots(false);
      busy = false;
    }, 500);
  }

  function onVerified(rec) {
    var pin = buffer;
    var done;
    if (mode === "boot-unlock") {
      done = function () { hideScreen(); if (successCb) successCb(); };
    } else if (mode === "change-verify") {
      done = function () { showScreen("setup-new", "lock.setupTitle"); };
    } else {
      done = function () { clearRecord(); hideScreen(); refreshUI(); };
    }
    // Upgrade an old unsalted record to salted PBKDF2 on the first good unlock.
    if (LC.isLegacyRecord(rec) && mode !== "disable-verify") {
      var gUp = gen;
      return LC.createRecord(pin, cryptoImpl).then(function (fresh) {
        saveRecord(fresh);
        if (gUp === gen) done();
      }, function () { saveRecord(LC.registerSuccess(rec)); if (gUp === gen) done(); });
    }
    if (mode !== "disable-verify" && (rec.fails || rec.lockedUntil)) saveRecord(LC.registerSuccess(rec));
    done();
    return Promise.resolve();
  }

  function processEntry() {
    if (mode === "setup-new") {
      firstEntry = buffer;
      buffer = "";
      mode = "setup-confirm";
      if (titleEl) titleEl.textContent = I18N.t("lock.confirmTitle");
      updateDots(false);
      return;
    }
    if (mode === "setup-confirm") {
      if (buffer !== firstEntry) {
        flashWrong("lock.mismatch");
        mode = "setup-new";
        firstEntry = null;
        if (titleEl) titleEl.textContent = I18N.t("lock.setupTitle");
        return;
      }
      busy = true;
      var gSetup = gen;
      LC.createRecord(buffer, cryptoImpl).then(function (rec) {
        if (gSetup !== gen) return; // cancelled meanwhile: do not enable the lock
        saveRecord(rec);
        var cb = successCb;
        hideScreen();
        refreshUI();
        if (cb) cb();
      }, function () { if (gSetup !== gen) return; busy = false; flashWrong("lock.wrong"); });
      return;
    }

    // Verification modes.
    var stored = loadRecord();
    if (!stored) { hideScreen(); return; }
    if (LC.lockoutRemainingMs(stored, Date.now()) > 0) { buffer = ""; applyLockoutIfAny(); return; }
    busy = true;
    var gVerify = gen;
    LC.verifyPin(buffer, stored, cryptoImpl).then(function (ok) {
      if (!ok) {
        var failed = LC.registerFailure(stored, Date.now());
        saveRecord(failed); // a wrong guess always counts, even if the screen was closed
        if (gVerify !== gen) return;
        if (LC.lockoutRemainingMs(failed, Date.now()) > 0) {
          buffer = "";
          busy = false;
          applyLockoutIfAny();
        } else {
          flashWrong("lock.wrong");
        }
        return;
      }
      if (gVerify !== gen) return; // cancelled meanwhile: a correct PIN must not disable/change the lock
      return onVerified(stored).then(function () { busy = false; });
    }, function () { if (gVerify !== gen) return; busy = false; flashWrong("lock.wrong"); });
  }

  if (keypadEl) {
    keypadEl.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-key]");
      if (!btn || busy || blockedUntilCancel) return;
      var key = btn.getAttribute("data-key");
      if (key === "back") {
        buffer = buffer.slice(0, -1);
        updateDots(false);
        return;
      }
      if (!/^\d$/.test(key) || buffer.length >= 4) return;
      buffer += key;
      updateDots(false);
      if (buffer.length === 4) {
        busy = true; // block further taps during the brief pause below
        var gPause = gen;
        setTimeout(function () {
          if (gPause !== gen) return; // screen closed/reopened during the pause
          busy = false;
          processEntry();
        }, 150);
      }
    });
  }

  if (cancelEl) cancelEl.addEventListener("click", function () { if (mode !== "boot-unlock") hideScreen(); });

  var toggleBtn = document.getElementById("lockToggleBtn");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", function () {
      if (!supported) return;
      if (loadRecord()) showScreen("change-verify", "lock.title");
      else showScreen("setup-new", "lock.setupTitle");
    });
  }
  var disableBtn = document.getElementById("lockDisableBtn");
  if (disableBtn) {
    disableBtn.addEventListener("click", function () {
      if (!supported || !loadRecord()) return;
      showScreen("disable-verify", "lock.title");
    });
  }

  window.AppLock = {
    isSupported: supported,
    refreshUI: refreshUI,
    bootUnlock: function (onUnlocked) {
      if (supported && loadRecord()) showScreen("boot-unlock", "lock.title", onUnlocked);
      else onUnlocked();
    }
  };
})();
