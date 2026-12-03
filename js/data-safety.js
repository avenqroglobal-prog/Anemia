/* =========================================================
   AnemiaCheck — data-safety.js

   Everything that touches *untrusted* data lives here, free of DOM and
   storage so it can be unit-tested under plain Node:
     - validateBackup(): a restored backup file is attacker/accident
       controlled input. Every field is checked, coerced or dropped before
       anything reaches localStorage, so a corrupt or hostile file cannot
       break later readings (e.g. an absurd white-balance factor) or inject
       unexpected data.
     - historyToCsv(): spreadsheet-safe export. Text cells that begin with
       = + - @ (or a control char) would be executed as formulas by
       Excel/Sheets ("CSV injection"), so they are neutralised.

   Works as a plain global (window.DataSafety) and as a CommonJS module.
========================================================= */
(function (root) {
  "use strict";

  var BACKUP_FORMAT = "anemiacheck-backup";
  var BACKUP_VERSION = 1;
  var MAX_HISTORY = 60;
  var MAX_LABEL_LEN = 120;
  var MAX_DATE_LEN = 40;
  var MAX_SCAN = MAX_HISTORY * 4;   // never even look at more than this many raw entries
  var VALUE_LIMIT = 10000;          // |colour values| are tiny; anything beyond this is junk
  var CAL_MIN = 0.5, CAL_MAX = 2.0;

  var MODES = ["conjunctiva", "sclera"];
  var TIERS = ["good", "mid", "warn"];
  var SEXES = ["", "female", "male", "other"];
  var DIETS = ["omnivore", "vegetarian", "vegan"];

  function isFiniteNumber(v) { return typeof v === "number" && isFinite(v); }
  function numOrNull(v) { return isFiniteNumber(v) && Math.abs(v) <= VALUE_LIMIT ? v : null; }
  function isPlainObject(v) { return !!v && typeof v === "object" && !Array.isArray(v); }

  /* ---------------- CSV ---------------- */

  function quoteIfNeeded(s) {
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  // Text cell: neutralise leading formula triggers, then CSV-quote.
  function csvTextCell(v) {
    var s = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return quoteIfNeeded(s);
  }

  // Number cell: genuine numbers (including negatives) are emitted as-is.
  function csvNumberCell(v, digits) {
    return isFiniteNumber(v) ? v.toFixed(digits) : "";
  }

  var CSV_HEADER = ["date", "mode", "tier", "label", "pallor_index", "L", "a", "b", "ita", "flagged"];

  function historyToCsv(list) {
    var lines = [CSV_HEADER.join(",")];
    (list || []).forEach(function (item) {
      lines.push([
        csvTextCell(item.date || ""),
        csvTextCell(item.mode || "conjunctiva"),
        csvTextCell(item.tier || ""),
        csvTextCell(item.label || ""),
        csvNumberCell(item.pallorIndex, 2),
        csvNumberCell(item.L, 2),
        csvNumberCell(item.a, 2),
        csvNumberCell(item.b, 2),
        csvNumberCell(item.ita, 2),
        item.flagged ? "true" : "false"
      ].join(","));
    });
    return lines.join("\n");
  }

  /* ---------------- Sanitisers ---------------- */

  function sanitizeHistoryEntry(raw) {
    if (!isPlainObject(raw)) return null;
    if (typeof raw.date !== "string" || raw.date.length > MAX_DATE_LEN || isNaN(new Date(raw.date).getTime())) return null;
    if (MODES.indexOf(raw.mode) === -1) return null;
    if (TIERS.indexOf(raw.tier) === -1) return null;
    return {
      date: raw.date,
      mode: raw.mode,
      pallorIndex: numOrNull(raw.pallorIndex),
      L: numOrNull(raw.L),
      a: numOrNull(raw.a),
      b: numOrNull(raw.b),
      ita: numOrNull(raw.ita),
      tier: raw.tier,
      label: typeof raw.label === "string" ? raw.label.slice(0, MAX_LABEL_LEN) : "",
      flagged: raw.flagged === true
    };
  }

  function sanitizeCalibration(raw) {
    if (!isPlainObject(raw)) return null;
    var keys = ["rFactor", "gFactor", "bFactor"];
    for (var i = 0; i < keys.length; i++) {
      var v = raw[keys[i]];
      if (!isFiniteNumber(v) || v < CAL_MIN || v > CAL_MAX) return null;
    }
    var out = { rFactor: raw.rFactor, gFactor: raw.gFactor, bFactor: raw.bFactor };
    if (typeof raw.capturedAt === "string" && !isNaN(new Date(raw.capturedAt).getTime())) {
      out.capturedAt = raw.capturedAt;
    }
    return out;
  }

  function defaultProfile() {
    return {
      age: null, sex: "", pregnant: false, heavyPeriods: false,
      diet: "omnivore", familyHistory: false, chronicCondition: false, ironSupplement: false
    };
  }

  function sanitizeProfile(raw) {
    var p = defaultProfile();
    if (!isPlainObject(raw)) return p;
    if (typeof raw.age === "number" && Math.floor(raw.age) === raw.age && raw.age >= 0 && raw.age <= 120) p.age = raw.age;
    if (SEXES.indexOf(raw.sex) !== -1) p.sex = raw.sex;
    if (DIETS.indexOf(raw.diet) !== -1) p.diet = raw.diet;
    p.pregnant = raw.pregnant === true;
    p.heavyPeriods = raw.heavyPeriods === true;
    p.familyHistory = raw.familyHistory === true;
    p.chronicCondition = raw.chronicCondition === true;
    p.ironSupplement = raw.ironSupplement === true;
    // These two answers are only asked when sex is female (see Profile).
    if (p.sex !== "female") { p.pregnant = false; p.heavyPeriods = false; }
    return p;
  }

  /* ---------------- Backup ----------------
     Returns { ok:true, profile, calibration, history, dropped } or
     { ok:false, reason } where reason is one of
     "notRecognized" | "unsupportedVersion" | "noValidEntries". */
  function validateBackup(parsed) {
    if (!isPlainObject(parsed) || parsed.format !== BACKUP_FORMAT || !Array.isArray(parsed.history)) {
      return { ok: false, reason: "notRecognized" };
    }
    if (!isFiniteNumber(parsed.version) || parsed.version < 1 || parsed.version > BACKUP_VERSION) {
      return { ok: false, reason: "unsupportedVersion" };
    }
    var history = [];
    var dropped = 0;
    parsed.history.slice(0, MAX_SCAN).forEach(function (raw) {
      var e = sanitizeHistoryEntry(raw);
      if (e) history.push(e); else dropped++;
    });
    if (parsed.history.length > 0 && history.length === 0) {
      return { ok: false, reason: "noValidEntries" };
    }
    return {
      ok: true,
      profile: parsed.profile === undefined ? null : sanitizeProfile(parsed.profile),
      calibration: sanitizeCalibration(parsed.calibration),
      history: history.slice(0, MAX_HISTORY),
      dropped: dropped
    };
  }

  var DataSafety = {
    BACKUP_FORMAT: BACKUP_FORMAT,
    BACKUP_VERSION: BACKUP_VERSION,
    MAX_HISTORY: MAX_HISTORY,
    csvTextCell: csvTextCell,
    historyToCsv: historyToCsv,
    sanitizeHistoryEntry: sanitizeHistoryEntry,
    sanitizeCalibration: sanitizeCalibration,
    sanitizeProfile: sanitizeProfile,
    defaultProfile: defaultProfile,
    validateBackup: validateBackup
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = DataSafety;
  } else {
    root.DataSafety = DataSafety;
  }
})(typeof window !== "undefined" ? window : this);
