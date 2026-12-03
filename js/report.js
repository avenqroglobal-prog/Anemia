/* =========================================================
   AnemiaCheck — report.js

   Builders for the shareable result summary (QR payload) and the printable
   one-page report. Pure string functions (unit-tested) plus a thin QR
   wrapper around the locally-bundled qrcode-generator library.

   The QR carries a SHORT, plain-ASCII text summary (no name, no photo, no
   identifiers) so anyone can scan it into any notes app. It is text, not a
   link: nothing is uploaded anywhere.

   Works as a plain global (window.Report) and as a CommonJS module.
========================================================= */
(function (root) {
  "use strict";

  var TIER_ENGLISH = {
    conjunctiva: { good: "Looks typical", mid: "Mild pallor", warn: "Notable pallor" },
    sclera: { good: "Looks typical", mid: "Mild yellowing", warn: "Notable yellowing" }
  };

  function tierEnglish(tier, mode) {
    var set = TIER_ENGLISH[mode === "sclera" ? "sclera" : "conjunctiva"];
    return set[tier] || "Result";
  }

  function escapeHtml(s) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // printable ASCII only (the QR library encodes Latin-1; keep it robust), capped
  function asciiClean(s, max) {
    return String(s === null || s === undefined ? "" : s)
      .replace(/[^\x20-\x7E]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  }

  function fmt1(v) { return (typeof v === "number" && isFinite(v)) ? v.toFixed(1) : "-"; }

  function buildShareSummary(o) {
    var date = asciiClean(o.dateIso, 10);
    var label = asciiClean(o.tierLabel, 40) || "Result";
    var parts = ["AnemiaCheck " + date, label];
    if (o.mode !== "sclera") parts.push("Pallor index " + fmt1(o.pallorIndex));
    if (o.hbRange && o.mode !== "sclera") {
      parts.push("Illustrative Hb " + fmt1(o.hbRange.low) + "-" + fmt1(o.hbRange.high) + " g/dL (not validated)");
    }
    if (o.flagged) parts.push("LOW CONFIDENCE photo");
    parts.push("Screening aid, not a diagnosis.");
    return parts.join(" | ");
  }

  function hbBlock(o) {
    if (!o.hbRange || o.mode === "sclera") return "";
    var rel = { above: "wholly above", below: "wholly below", overlaps: "overlapping" }[o.hbRelation] || "";
    return "<div class='hb'><h2>Illustrative haemoglobin range</h2>" +
      "<p class='big'>" + escapeHtml(fmt1(o.hbRange.low)) + " &ndash; " + escapeHtml(fmt1(o.hbRange.high)) + " g/dL</p>" +
      (typeof o.thresholdHb === "number"
        ? "<p>WHO anemia cutoff for this profile: " + escapeHtml(fmt1(o.thresholdHb)) + " g/dL" +
          (rel ? " &middot; range is " + rel + " the cutoff" : "") + ".</p>" : "") +
      "<p class='warn'><strong>Not validated.</strong> This range is an assumption-based illustration from colour, " +
      "not a lab measurement. Only a blood test can measure haemoglobin.</p></div>";
  }

  function buildReportHtml(o, qrSvg) {
    var date = new Date(o.dateIso);
    var when = isNaN(date.getTime()) ? "" : date.toLocaleString();
    return "<h1>AnemiaCheck screening summary</h1>" +
      "<p class='sub'>Generated " + escapeHtml(when) + "</p>" +
      "<table><tr><th>Result</th><td>" + escapeHtml(o.tierLabel) + "</td></tr>" +
      "<tr><th>Mode</th><td>" + (o.mode === "sclera" ? "Jaundice / sclera check" : "Conjunctiva pallor check") + "</td></tr>" +
      (o.mode === "sclera" ? "" : "<tr><th>Pallor Index</th><td>" + escapeHtml(fmt1(o.pallorIndex)) + "</td></tr>") +
      (o.confidence ? "<tr><th>Confidence</th><td>" + escapeHtml(o.confidence) + "</td></tr>" : "") +
      "</table>" +
      hbBlock(o) +
      (o.flagged ? "<div class='notice'>This photo failed the app's quality check and was used anyway &mdash; treat this reading as low-confidence.</div>" : "") +
      (qrSvg ? "<div class='qr'>" + qrSvg + "<p class='sub'>Scan to copy this summary as text (nothing is uploaded).</p></div>" : "") +
      "<div class='disclaimer'><strong>Not a diagnosis.</strong> This is output from a student-built screening heuristic " +
      "(AnemiaCheck), not a validated medical device. Please discuss this result with a qualified clinician, " +
      "especially alongside symptoms or blood-test results.</div>";
  }

  // SVG string for the QR, or "" if the library is unavailable / text too long.
  function makeQrSvg(text) {
    try {
      var lib = (typeof window !== "undefined") ? window.qrcode : null;
      if (!lib) return "";
      var qr = lib(0, "M");
      qr.addData(text);
      qr.make();
      return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    } catch (e) { return ""; }
  }

  var Report = {
    tierEnglish: tierEnglish, buildShareSummary: buildShareSummary,
    buildReportHtml: buildReportHtml, makeQrSvg: makeQrSvg, escapeHtml: escapeHtml
  };

  if (typeof module !== "undefined" && module.exports) module.exports = Report;
  else root.Report = Report;
})(typeof window !== "undefined" ? window : this);
