/* =========================================================
   AnemiaCheck — color-engine.js

   Pure, dependency-free colour-science + statistics functions used by the
   capture pipeline in app.js. Pulled out into its own module (rather than
   left inline) for two production-grade reasons:
     1. It can be loaded and unit-tested under plain Node (see
        tests/color-engine.test.js) with no browser/DOM required — the
        numbers behind every result in this app are now covered by
        automated regression tests, not just eyeballed once and shipped.
     2. It keeps the "science" (colour math, robust statistics, confidence
        scoring) cleanly separated from the "plumbing" (camera, DOM,
        localStorage) in app.js.

   Works as a plain global (window.ColorEngine) in the browser, and as a
   CommonJS module under Node — see the export shim at the bottom.
========================================================= */
(function (root) {
  "use strict";

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function srgbToLinear(c) {
    c = c / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  // sRGB (0-255 per channel) -> XYZ (D65) -> CIE L*a*b*
  function rgbToLab(r, g, b) {
    var rl = srgbToLinear(r), gl = srgbToLinear(g), bl = srgbToLinear(b);
    var X = rl * 0.4124 + gl * 0.3576 + bl * 0.1805;
    var Y = rl * 0.2126 + gl * 0.7152 + bl * 0.0722;
    var Z = rl * 0.0193 + gl * 0.1192 + bl * 0.9505;
    var Xn = 0.95047, Yn = 1.0, Zn = 1.08883;
    function f(t) { return t > 0.008856 ? Math.cbrt(t) : (7.787 * t + 16 / 116); }
    var fx = f(X / Xn), fy = f(Y / Yn), fz = f(Z / Zn);
    return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
  }

  function rgbToHsv(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b);
    var d = max - min, h = 0;
    if (d !== 0) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
      if (h < 0) h += 360;
    }
    var s = max === 0 ? 0 : d / max;
    return { h: h, s: s, v: max };
  }

  /* ---------------- Robust statistics ----------------
     Real eyelid photos always contain a few pixels that don't represent
     tissue colour at all: a specular glint off moist tissue, a strand of
     eyelash, a shadow at the fold. A plain mean lets a handful of such
     pixels drag the whole reading — a classic cause of "same eye, two
     different numbers". Trimmed statistics discard the extremes first. */

  function sortedCopy(nums) { return nums.slice().sort(function (a, b) { return a - b; }); }

  function median(nums) {
    if (!nums.length) return NaN;
    var s = sortedCopy(nums);
    var mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function mean(nums) {
    if (!nums.length) return NaN;
    var sum = 0;
    for (var i = 0; i < nums.length; i++) sum += nums[i];
    return sum / nums.length;
  }

  function stddev(nums) {
    if (nums.length < 2) return 0;
    var m = mean(nums);
    var sq = 0;
    for (var i = 0; i < nums.length; i++) sq += (nums[i] - m) * (nums[i] - m);
    return Math.sqrt(sq / (nums.length - 1));
  }

  // Linear-interpolated percentile (0-100) over an already-sorted array.
  function percentileOfSorted(sorted, p) {
    if (!sorted.length) return NaN;
    if (sorted.length === 1) return sorted[0];
    var idx = (p / 100) * (sorted.length - 1);
    var lo = Math.floor(idx), hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  // Mean of values strictly between the loPct/hiPct percentiles — resistant
  // to outlier clusters (glare, eyelash strands) without needing to know in
  // advance how many "bad" pixels there are.
  function trimmedMean(nums, loPct, hiPct) {
    if (!nums.length) return NaN;
    var s = sortedCopy(nums);
    var lo = percentileOfSorted(s, loPct);
    var hi = percentileOfSorted(s, hiPct);
    var sum = 0, n = 0;
    for (var i = 0; i < s.length; i++) {
      if (s[i] >= lo && s[i] <= hi) { sum += s[i]; n++; }
    }
    if (n === 0) return mean(s); // degenerate (all-identical) input
    return sum / n;
  }

  /* ---------------- White balance ---------------- */

  // Gray-world assumption: a neutral (white/grey) reference should have
  // equal R, G, B. Any imbalance is treated as the phone/lighting's colour
  // cast and corrected for by scaling each channel toward the average.
  // Factors are clamped so a badly-lit reference can't wildly distort
  // downstream readings.
  function computeGrayWorldFactors(avgR, avgG, avgB, lo, hi) {
    lo = typeof lo === "number" ? lo : 0.6;
    hi = typeof hi === "number" ? hi : 1.6;
    var gray = Math.max(1, (avgR + avgG + avgB) / 3);
    function factorFor(c) { return clamp(gray / Math.max(1, c), lo, hi); }
    return { rFactor: factorFor(avgR), gFactor: factorFor(avgG), bFactor: factorFor(avgB) };
  }

  // Blend a strong, user-captured manual calibration with a weaker
  // automatically-estimated one taken from the current frame's own
  // surrounding skin/background. `weight` is how much the automatic
  // estimate should influence the final factor when a manual calibration
  // already exists (0 = ignore auto entirely, 1 = trust auto as much as
  // manual). When there is no manual calibration, the automatic estimate is
  // used at full strength on its own — much better than no correction at
  // all for a phone that's never been calibrated.
  function blendCalibration(manual, auto, weight) {
    if (!auto) return manual || null;
    if (!manual) return auto;
    weight = clamp(typeof weight === "number" ? weight : 0.25, 0, 1);
    function blend(m, a) { return m * (1 - weight) + a * weight; }
    return {
      rFactor: blend(manual.rFactor, auto.rFactor),
      gFactor: blend(manual.gFactor, auto.gFactor),
      bFactor: blend(manual.bFactor, auto.bFactor)
    };
  }

  /* ---------------- Scoring ----------------
     CUTOFFS is the single place every screening threshold lives. They are
     ILLUSTRATIVE HEURISTICS, NOT clinically validated: no labelled
     haemoglobin dataset has been used to fit or test them (see README ->
     "Clinical validation status"). VALIDATED stays false until a real
     calibration study replaces these numbers; the UI/README key off it so
     the app can never silently claim more than it has earned. */
  var CUTOFFS = {
    VALIDATED: false,
    pallor: { mid: 34, warn: 44, pregnancyShift: 3, seniorShift: 2, seniorAge: 65 },
    jaundiceB: { mid: 12, warn: 18 },
    saturationPallorPct: { mid: 58, warn: 70 },
    chroma: { good: 28, mid: 20 },
    jaundiceHue: { min: 40, max: 75, minSat: 0.12 }
  };

  // Heuristic Pallor Index: higher lightness + lower redness (a*) reads as
  // paler tissue. A simple, documented starting point — not a
  // clinically-validated regression (see About > Roadmap in the app).
  function pallorIndex(L, a) {
    return (L * 0.6) - (a * 1.1);
  }

  // WHO Hb thresholds for anemia differ by group (e.g. non-pregnant women
  // <12 g/dL, pregnant women <11 g/dL — a *milder* degree of anemia already
  // counts; older adults also trend lower). Rather than model Hb directly
  // (this heuristic never touches real Hb values), we nudge our own Pallor
  // Index cutoffs down by a small illustrative margin for those groups so
  // the "mild"/"notable" tiers trigger a bit earlier — i.e. more sensitive,
  // not more specific. This is a documented assumption, not a validated
  // clinical adjustment — see About > Roadmap.
  function getAdjustedThresholds(profile) {
    var c = CUTOFFS.pallor;
    var mid = c.mid, warn = c.warn;
    if (profile && profile.pregnant) { mid -= c.pregnancyShift; warn -= c.pregnancyShift; }
    if (profile && typeof profile.age === "number" && profile.age >= c.seniorAge) { mid -= c.seniorShift; warn -= c.seniorShift; }
    return { mid: mid, warn: warn };
  }

  function classifyPallor(value, thresholds) {
    if (value < thresholds.mid) return "good";
    if (value < thresholds.warn) return "mid";
    return "warn";
  }

  function classifyJaundice(bValue) {
    if (bValue < CUTOFFS.jaundiceB.mid) return "good";
    if (bValue < CUTOFFS.jaundiceB.warn) return "mid";
    return "warn";
  }

  /* ---------------- Ensemble cross-checking ----------------
     One formula can look precise while quietly being wrong — a classic
     failure mode of any single heuristic. Rather than claim an accuracy
     jump this app can't back up (there is no labelled dataset available to
     train and validate a real model against — see About > Roadmap), the
     same underlying measurement is instead run through several
     *independent mathematical projections* of the colour data and checked
     for agreement. This doesn't create new information the camera didn't
     already capture, but it does catch the case where the primary formula
     is being thrown off by something (e.g. slightly unusual chroma or
     saturation) that a differently-shaped formula wouldn't be — exactly
     the kind of cross-check an ensemble is for, without pretending it
     substitutes for real training data. Every one of these secondary
     estimators is, like the primary one, an illustrative heuristic — not
     independently clinically validated. */

  function chroma(a, b) { return Math.sqrt(a * a + b * b); }

  // Less-saturated tissue (in HSV terms) tends to read as paler — a second,
  // differently-derived signal for the same underlying "how washed out does
  // this look" question.
  function classifyBySaturation(sat) {
    var pct = (1 - clamp(typeof sat === "number" ? sat : 0, 0, 1)) * 100;
    if (pct < CUTOFFS.saturationPallorPct.mid) return "good";
    if (pct < CUTOFFS.saturationPallorPct.warn) return "mid";
    return "warn";
  }

  // Lower chroma (colourfulness, independent of lightness) is a third,
  // independently-derived signal pointing the same direction as pallor.
  function classifyByChroma(a, b) {
    var c = chroma(a, b);
    if (c > CUTOFFS.chroma.good) return "good";
    if (c > CUTOFFS.chroma.mid) return "mid";
    return "warn";
  }

  // A coarse secondary jaundice check: a yellow hue with real saturation is
  // more consistent with scleral icterus than a neutral/white sclera.
  function classifyJaundiceByHue(hue, sat) {
    var h = typeof hue === "number" ? hue : 0;
    var s = typeof sat === "number" ? sat : 0;
    var j = CUTOFFS.jaundiceHue;
    return (h >= j.min && h <= j.max && s > j.minSat) ? "warn" : "good";
  }

  // How many of the estimators (the primary one, which always counts as
  // agreeing with itself, plus any secondary ones) landed on the same tier
  // as the primary result. This is reported to the user as "X of N
  // independent colour signals agree" and folded into the confidence score
  // — it is a *cross-check*, not a vote that overrides the primary tier.
  function computeEstimatorAgreement(primaryTier, secondaryTiers) {
    secondaryTiers = secondaryTiers || [];
    var matches = secondaryTiers.filter(function (t) { return t === primaryTier; }).length;
    var total = 1 + secondaryTiers.length;
    return { agreement: (1 + matches) / total, matches: 1 + matches, total: total };
  }

  /* ---------------- Personal-baseline comparison ----------------
     Every fixed threshold in this app (34/44 for Pallor Index, and so on)
     is a *population* cutoff — a one-size-fits-all guess, because there is
     no labelled dataset here to fit it properly (see About > Roadmap). A
     genuinely stronger signal, that needs no external dataset at all, is
     comparing a person against *their own* earlier healthy reading: two
     people can have very different baseline conjunctiva colour and both be
     perfectly healthy, so a shift from someone's own normal is more
     meaningful than where they land on a population scale. This is why the
     app lets you mark a screening as your personal baseline (ideally one
     taken around the time of a normal blood test) and compares future
     results against it. */
  function compareToBaseline(currentValue, baselineValue) {
    if (typeof currentValue !== "number" || typeof baselineValue !== "number" ||
        !isFinite(currentValue) || !isFinite(baselineValue) || baselineValue === 0) {
      return null;
    }
    var deltaAbs = currentValue - baselineValue;
    var deltaPct = (deltaAbs / Math.abs(baselineValue)) * 100;
    // Pallor Index rises as tissue looks paler, so a rise relative to your
    // own baseline is the direction worth flagging.
    var level = "none";
    if (deltaPct >= 25) level = "notable";
    else if (deltaPct >= 12) level = "mild";
    return { deltaAbs: deltaAbs, deltaPct: deltaPct, level: level };
  }

  /* ---------------- Confidence scoring ----------------
     A single number can look precise without being trustworthy. This
     combines everything the pipeline already knows — how clean the sampled
     pixels were, how much the repeat shots agreed with each other, and how
     close the result sits to a tier boundary — into one High/Medium/Low
     confidence rating shown alongside every result, so "accurate" isn't
     just claimed, it's qualified.

     `reasons` is returned as a list of short reason CODES (not sentences)
     so callers can localise them — see confidence.reason.* in js/i18n.js
     for the matching translated text. */
  function computeConfidence(params) {
    params = params || {};
    var score = 100;
    var reasons = [];

    var excludedFraction = typeof params.excludedFraction === "number" ? params.excludedFraction : 0;
    if (excludedFraction > 0.35) {
      score -= 25;
      reasons.push("glareHigh");
    } else if (excludedFraction > 0.15) {
      score -= 10;
      reasons.push("glareSome");
    }

    if (typeof params.shotStdDev === "number") {
      if (params.shotStdDev > 8) {
        score -= 30;
        reasons.push("shotsDisagree");
      } else if (params.shotStdDev > 4) {
        score -= 12;
        reasons.push("shotsSpread");
      }
    }

    if (typeof params.boundaryDistance === "number") {
      if (params.boundaryDistance < 1.5) {
        score -= 20;
        reasons.push("boundary");
      } else if (params.boundaryDistance < 3) {
        score -= 8;
      }
    }

    if (typeof params.sharpnessMargin === "number" && params.sharpnessMargin < 0.25) {
      score -= 10;
      reasons.push("sharpness");
    }
    if (typeof params.textureMargin === "number" && params.textureMargin < 0.25) {
      score -= 8;
      reasons.push("texture");
    }
    if (params.flagged) {
      score -= 35;
      reasons.push("flagged");
    }

    if (typeof params.estimatorAgreement === "number") {
      if (params.estimatorAgreement < 0.5) {
        score -= 15;
        reasons.push("estimatorsDisagree");
      } else if (params.estimatorAgreement < 1) {
        score -= 6;
      }
    }

    score = clamp(score, 0, 100);
    var level = score >= 80 ? "high" : (score >= 55 ? "medium" : "low");
    return { score: score, level: level, reasons: reasons };
  }

  var ColorEngine = {
    CUTOFFS: CUTOFFS,
    clamp: clamp,
    srgbToLinear: srgbToLinear,
    rgbToLab: rgbToLab,
    rgbToHsv: rgbToHsv,
    median: median,
    mean: mean,
    stddev: stddev,
    percentileOfSorted: percentileOfSorted,
    trimmedMean: trimmedMean,
    computeGrayWorldFactors: computeGrayWorldFactors,
    blendCalibration: blendCalibration,
    pallorIndex: pallorIndex,
    getAdjustedThresholds: getAdjustedThresholds,
    classifyPallor: classifyPallor,
    classifyJaundice: classifyJaundice,
    chroma: chroma,
    classifyBySaturation: classifyBySaturation,
    classifyByChroma: classifyByChroma,
    classifyJaundiceByHue: classifyJaundiceByHue,
    computeEstimatorAgreement: computeEstimatorAgreement,
    compareToBaseline: compareToBaseline,
    computeConfidence: computeConfidence
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = ColorEngine;
  } else {
    root.ColorEngine = ColorEngine;
  }
})(typeof window !== "undefined" ? window : this);
