/* =========================================================
   AnemiaCheck — hb-estimate.js

   An *illustrative* haemoglobin range derived from the Pallor Index, plus
   WHO anemia cutoffs to compare it against. Pure, no DOM — unit-tested.

   HONESTY NOTE (read before changing anything):
   The mapping below is NOT a fitted regression. No paired
   photo/lab-haemoglobin dataset has been used. It simply anchors the app's
   existing, unvalidated Pallor-Index tier boundary (34) to the WHO adult-
   female cutoff (12 g/dL) with an assumed slope. That is why the output is
   always a wide RANGE (never a single number), why the range widens when
   confidence is lower, and why `validated` is always false. Replace
   MODEL with coefficients fitted on real labelled data (see README §5)
   before presenting any of this as a measurement.

   Works as a plain global (window.HbEstimate) and as a CommonJS module.
========================================================= */
(function (root) {
  "use strict";

  var VALIDATED = false;

  var MODEL = {
    anchorPallor: 34,   // Good/Mild tier boundary of the heuristic
    anchorHb: 12,       // g/dL — WHO cutoff for non-pregnant adult women
    slope: -0.2,        // g/dL per Pallor-Index point (ASSUMED, not fitted)
    baseHalfWidth: 1.8, // g/dL either side at High confidence
    confidenceWiden: { high: 1.0, medium: 1.3, low: 1.7 },
    minHb: 3,
    maxHb: 20
  };

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  // WHO haemoglobin anemia cutoffs (g/dL). Unknown sex -> the lower adult
  // cutoff, so the app never over-reports "above threshold" by guessing.
  function whoThresholdHb(profile) {
    var p = profile || {};
    if (p.pregnant) return 11;
    if (typeof p.age === "number" && isFinite(p.age)) {
      if (p.age < 12) return 11.5;
      if (p.age < 15) return 12;
    }
    return p.sex === "male" ? 13 : 12;
  }

  function estimateHb(pallorIndex, confidenceLevel) {
    if (typeof pallorIndex !== "number" || !isFinite(pallorIndex)) return null;
    var widen = MODEL.confidenceWiden[confidenceLevel];
    if (typeof widen !== "number") widen = MODEL.confidenceWiden.low;
    var hb = clamp(MODEL.anchorHb + (pallorIndex - MODEL.anchorPallor) * MODEL.slope, MODEL.minHb, MODEL.maxHb);
    var half = MODEL.baseHalfWidth * widen;
    return {
      hb: hb,
      low: clamp(hb - half, MODEL.minHb, MODEL.maxHb),
      high: clamp(hb + half, MODEL.minHb, MODEL.maxHb),
      halfWidth: half,
      validated: VALIDATED
    };
  }

  // Where does the whole range sit relative to the cutoff?
  function classifyAgainstThreshold(range, threshold) {
    if (range.low >= threshold) return "above";
    if (range.high < threshold) return "below";
    return "overlaps";
  }

  // Trend points for the chart: conjunctiva entries only, oldest first.
  function buildSeries(history, confidenceLevel) {
    var out = [];
    (history || []).forEach(function (e) {
      if (!e || (e.mode && e.mode !== "conjunctiva")) return;
      var t = new Date(e.date).getTime();
      if (isNaN(t)) return;
      var est = estimateHb(e.pallorIndex, e.flagged ? "low" : (confidenceLevel || "medium"));
      if (!est) return;
      out.push({ date: e.date, t: t, hb: est.hb, low: est.low, high: est.high, flagged: !!e.flagged });
    });
    out.sort(function (a, b) { return a.t - b.t; });
    return out;
  }

  var HbEstimate = {
    VALIDATED: VALIDATED,
    MODEL: MODEL,
    whoThresholdHb: whoThresholdHb,
    estimateHb: estimateHb,
    classifyAgainstThreshold: classifyAgainstThreshold,
    buildSeries: buildSeries
  };

  if (typeof module !== "undefined" && module.exports) module.exports = HbEstimate;
  else root.HbEstimate = HbEstimate;
})(typeof window !== "undefined" ? window : this);
