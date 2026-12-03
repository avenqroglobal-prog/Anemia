/* =========================================================
   AnemiaCheck — prefs.js

   User display / accessibility preferences: theme, text size, reduced
   motion, high contrast, voice guidance and automatic eye detection.
   sanitizePrefs() validates anything read from storage; applyPrefs() maps
   the result onto data-attributes on <html>, which css/styles.css reads.

   Works as a plain global (window.Prefs) and as a CommonJS module.
========================================================= */
(function (root) {
  "use strict";

  var KEY = "anemiacheck.prefs.v1";
  var THEMES = ["auto", "light", "dark"];
  var SIZES = ["normal", "large", "xlarge"];
  var DEFAULTS = Object.freeze({
    theme: "auto", textSize: "normal", voice: false,
    autoDetect: true, reduceMotion: false, highContrast: false
  });

  function bool(v, fallback) { return typeof v === "boolean" ? v : fallback; }

  function sanitizePrefs(raw) {
    var r = (raw && typeof raw === "object" && !Array.isArray(raw)) ? raw : {};
    return {
      theme: THEMES.indexOf(r.theme) !== -1 ? r.theme : DEFAULTS.theme,
      textSize: SIZES.indexOf(r.textSize) !== -1 ? r.textSize : DEFAULTS.textSize,
      voice: bool(r.voice, DEFAULTS.voice),
      autoDetect: bool(r.autoDetect, DEFAULTS.autoDetect),
      reduceMotion: bool(r.reduceMotion, DEFAULTS.reduceMotion),
      highContrast: bool(r.highContrast, DEFAULTS.highContrast)
    };
  }

  function applyPrefs(prefs, el) {
    if (!el) return;
    if (prefs.theme === "auto") el.removeAttribute("data-theme"); else el.setAttribute("data-theme", prefs.theme);
    el.setAttribute("data-text-size", prefs.textSize);
    if (prefs.reduceMotion) el.setAttribute("data-reduce-motion", "true"); else el.removeAttribute("data-reduce-motion");
    if (prefs.highContrast) el.setAttribute("data-contrast", "high"); else el.removeAttribute("data-contrast");
  }

  function loadPrefs() {
    try { return sanitizePrefs(JSON.parse(localStorage.getItem(KEY))); } catch (e) { return sanitizePrefs(null); }
  }
  function savePrefs(prefs) {
    try { localStorage.setItem(KEY, JSON.stringify(sanitizePrefs(prefs))); return true; } catch (e) { return false; }
  }

  var Prefs = { KEY: KEY, DEFAULTS: DEFAULTS, sanitizePrefs: sanitizePrefs, applyPrefs: applyPrefs, loadPrefs: loadPrefs, savePrefs: savePrefs };
  if (typeof module !== "undefined" && module.exports) module.exports = Prefs;
  else root.Prefs = Prefs;
})(typeof window !== "undefined" ? window : this);
