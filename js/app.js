/* =========================================================
   AnemiaCheck — app.js
   Vanilla JS, no external dependencies. Handles:
   - screen routing
   - camera capture + manual guided crop
   - LAB / ITA colour analysis (pure JS, canvas pixel data)
   - heuristic pallor risk scoring
   - history (localStorage) + canvas sparkline
   - PWA install prompt
   - local notification reminder
========================================================= */
(function () {
  "use strict";

  /* ---------------- Router ---------------- */
  var screens = Array.prototype.slice.call(document.querySelectorAll("[data-screen]"));
  var navButtons = Array.prototype.slice.call(document.querySelectorAll("[data-nav]"));

  function showScreen(name) {
    screens.forEach(function (s) {
      s.hidden = s.id !== "screen-" + name;
    });
    document.querySelectorAll(".nav-btn").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-nav") === name);
    });

    if (name === "capture") {
      startCamera();
      if (window.Features) Features.onCaptureShown();
      setCaptureMode(shotFlow.mode); // re-apply guide/labels in case mode changed elsewhere
      updateShotDots();
      updateShotProgressLabel();
      var sp = document.getElementById("shotProgress");
      if (sp) sp.hidden = false;
    } else {
      stopCamera();
    }

    if (name === "calibrate") startCalibCamera();
    else stopCalibCamera();

    if (name === "history") renderHistory();
    if (name === "profile") { populateProfileForm(); refreshCalibrationUI(); AppLock.refreshUI(); refreshBaselineUI(); }
    if (name === "about") renderDiagnostics();

    window.scrollTo(0, 0);
  }

  navButtons.forEach(function (btn) {
    btn.addEventListener("click", function (e) {
      e.preventDefault();
      var target = btn.getAttribute("data-nav");
      if (target === "precheck") {
        enterPrecheck("conjunctiva");
        return;
      }
      if (target === "capture") {
        // Only reset the 3-shot sequence when this is a *fresh* entry into
        // capture (Home/precheck/"Test again") — not the "Retake photo"
        // button on the quality-gate screen, which should let the user redo
        // just the one bad shot without losing shots already collected.
        if (!btn.closest("#screen-quality")) resetShotFlow();
        showScreen("capture");
        return;
      }
      showScreen(target);
    });
  });

  /* ---------------- Pre-test checklist state ---------------- */
  // Collected fresh each time the user presses "Continue to camera" on the
  // precheck screen. Read later by renderResult() for the urgent-escalation
  // and confounder notices — kept as simple id arrays, defensive against an
  // empty/missing DOM (querySelectorAll just returns nothing).
  var precheckState = { confounders: [], symptoms: [], urgentSymptoms: [] };

  var SYMPTOM_LABELS = {
    fatigue: "unusual tiredness/weakness",
    dizziness: "dizziness or light-headedness",
    cold_extremities: "cold hands/feet often",
    hair_nails: "brittle nails or hair loss",
    pica: "craving ice, dirt, or starch"
  };
  var URGENT_LABELS = {
    chest_pain: "chest pain",
    fainting: "fainting or recent loss of consciousness",
    breathless_rest: "severe shortness of breath at rest"
  };
  var CONFOUNDER_LABELS = {
    cold_fever: "a cold, fever, or flu",
    cold_hands: "cold hands/face right now",
    exercise: "recent exercise",
    makeup: "eye makeup"
  };

  function describeIds(ids, map) {
    return ids.map(function (id) { return map[id] || id; }).join(", ");
  }

  function collectPrecheckState() {
    var confounders = [];
    document.querySelectorAll("[data-confounder]").forEach(function (cb) {
      if (cb.checked) confounders.push(cb.getAttribute("data-confounder"));
    });
    var symptoms = [];
    document.querySelectorAll("[data-symptom]").forEach(function (cb) {
      if (cb.checked) symptoms.push(cb.getAttribute("data-symptom"));
    });
    var urgentSymptoms = [];
    document.querySelectorAll("[data-symptom-urgent]").forEach(function (cb) {
      if (cb.checked) urgentSymptoms.push(cb.getAttribute("data-symptom-urgent"));
    });
    precheckState = { confounders: confounders, symptoms: symptoms, urgentSymptoms: urgentSymptoms };
  }

  var precheckContinueBtn = document.getElementById("precheckContinueBtn");
  if (precheckContinueBtn) {
    precheckContinueBtn.addEventListener("click", collectPrecheckState);
  }

  /* ---------------- Capture mode (conjunctiva vs sclera/jaundice) -------- */
  var guideConjunctiva = document.getElementById("guideConjunctiva");
  var guideSclera = document.getElementById("guideSclera");
  var captureTitle = document.getElementById("captureTitle");
  var cameraHint = document.getElementById("cameraHint");

  function setCaptureMode(mode) {
    shotFlow.mode = mode === "sclera" ? "sclera" : "conjunctiva";
    var isSclera = shotFlow.mode === "sclera";
    if (guideConjunctiva) guideConjunctiva.hidden = isSclera;
    if (guideSclera) guideSclera.hidden = !isSclera;
    if (captureTitle) captureTitle.textContent = I18N.t(isSclera ? "capture.titleSclera" : "capture.titleConjunctiva");
    if (cameraHint) {
      cameraHint.textContent = I18N.t(isSclera ? "capture.hintSclera" : "capture.hintConjunctiva");
    }
  }

  function enterPrecheck(mode) {
    setCaptureMode(mode);
    resetShotFlow();
    showScreen("precheck");
  }

  var jaundiceEntryBtn = document.getElementById("jaundiceEntryBtn");
  if (jaundiceEntryBtn) {
    jaundiceEntryBtn.addEventListener("click", function () {
      enterPrecheck("sclera");
    });
  }

  /* ---------------- Multi-shot capture state ---------------- */
  // Live-camera captures take 3 shots and aggregate (median) to reduce
  // single-frame noise; a file upload stays single-shot (see fileInput
  // handler below) since there's no live framing to retake.
  var shotFlow = { mode: "conjunctiva", shots: [], target: 3 };
  var pendingQuality = null; // { canvas, result, isUpload } awaiting the quality-gate decision

  function resetShotFlow() {
    shotFlow.shots = [];
    updateShotDots();
    updateShotProgressLabel();
  }

  function updateShotDots() {
    var dots = document.querySelectorAll("#shotProgress .shot-dot");
    dots.forEach(function (dot, i) {
      dot.classList.toggle("filled", i < shotFlow.shots.length);
      dot.classList.toggle("active", i === shotFlow.shots.length);
    });
  }

  function updateShotProgressLabel() {
    var label = document.getElementById("shotProgressLabel");
    if (!label) return;
    var next = Math.min(shotFlow.shots.length + 1, shotFlow.target);
    label.textContent = I18N.t("capture.shotProgress", { n: next, total: shotFlow.target });
  }


  // Consistency between shots is itself signal, not noise to throw away —
  // three photos of the same eyelid a few seconds apart should agree
  // closely. A high spread usually means camera shake, a shifted crop, or a
  // lighting change mid-sequence, and is surfaced to the user rather than
  // silently averaged away.
  var SHOT_INCONSISTENT_STDDEV = 6;

  function aggregateShots(shots) {
    var pallorValues = shots.map(function (s) { return s.result.pallorIndex; });
    var pallor = ColorEngine.median(pallorValues);
    var L = ColorEngine.median(shots.map(function (s) { return s.result.L; }));
    var a = ColorEngine.median(shots.map(function (s) { return s.result.a; }));
    var b = ColorEngine.median(shots.map(function (s) { return s.result.b; }));
    var ita = ColorEngine.median(shots.map(function (s) { return s.result.ita; }));
    var sat = ColorEngine.median(shots.map(function (s) { return s.result.quality ? s.result.quality.sat : 0; }));
    var hue = ColorEngine.median(shots.map(function (s) { return s.result.quality ? s.result.quality.hue : 0; }));
    var shotStdDev = ColorEngine.stddev(pallorValues);
    var excludedFraction = ColorEngine.median(shots.map(function (s) {
      return (s.result.quality && typeof s.result.quality.excludedFraction === "number") ? s.result.quality.excludedFraction : 0;
    }));
    var sharpnessMargin = ColorEngine.median(shots.map(function (s) {
      var sharp = s.result.quality ? s.result.quality.sharpness : 0;
      return QUALITY.MIN_SHARPNESS > 0 ? (sharp - QUALITY.MIN_SHARPNESS) / QUALITY.MIN_SHARPNESS : 1;
    }));
    var textureMargin = ColorEngine.median(shots.map(function (s) {
      var std = s.result.quality ? s.result.quality.stdL : 0;
      return QUALITY.MIN_TEXTURE > 0 ? (std - QUALITY.MIN_TEXTURE) / QUALITY.MIN_TEXTURE : 1;
    }));
    // Use the shot whose Pallor Index is closest to the aggregate as the
    // "representative" frame for the crop preview shown on the result screen.
    var rep = shots.reduce(function (best, s) {
      return Math.abs(s.result.pallorIndex - pallor) < Math.abs(best.result.pallorIndex - pallor) ? s : best;
    }, shots[0]);
    return {
      L: L, a: a, b: b, ita: ita, sat: sat, hue: hue, pallorIndex: pallor,
      mode: shotFlow.mode, crop: rep.result.crop, shotsUsed: shots.length,
      repCanvas: rep.canvas,
      shotStdDev: shotStdDev,
      inconsistent: shots.length > 1 && shotStdDev > SHOT_INCONSISTENT_STDDEV,
      excludedFraction: excludedFraction,
      sharpnessMargin: sharpnessMargin,
      textureMargin: textureMargin
    };
  }

  function addShotAndContinue(result, canvas, flagged) {
    shotFlow.shots.push({ result: result, canvas: canvas, flagged: flagged });
    updateShotDots();
    if (shotFlow.shots.length >= shotFlow.target) {
      var agg = aggregateShots(shotFlow.shots);
      var anyFlagged = shotFlow.shots.some(function (s) { return s.flagged; });
      lastAnalysis = agg;
      lastCanvas = agg.repCanvas;
      lastWasFlagged = anyFlagged;
      renderResult(agg, agg.repCanvas, anyFlagged);
      showScreen("result");
    } else {
      updateShotProgressLabel();
      showScreen("capture");
      showToast(I18N.t("capture.shotCaptured", { n: shotFlow.shots.length, total: shotFlow.target }));
    }
  }

  /* ---------------- Camera ---------------- */
  var video = document.getElementById("video");
  var frameCanvas = document.getElementById("frameCanvas");
  var cameraError = document.getElementById("cameraError");
  var cameraSettling = document.getElementById("cameraSettling");
  var captureBtn = document.getElementById("captureBtn");
  var torchBtn = document.getElementById("torchBtn");
  var currentStream = null;
  var facingMode = "user"; // front camera is easier for a self-exam
  var cameraReady = false;      // false while autofocus/autoexposure are still settling
  var settleTimer = null;
  var torchOn = false;
  var torchSupported = false;

  // Real phones need a beat after getUserMedia resolves before autofocus and
  // auto-exposure have actually converged — capturing immediately on the
  // first frame is a common source of a soft/off-colour first shot that
  // then disagrees with the next two. We disable the shutter for a short
  // warm-up window and show a hint, rather than silently accepting whatever
  // frame happens to be first.
  var CAMERA_SETTLE_MS = 700;

  function setCameraReady(ready) {
    cameraReady = ready;
    if (captureBtn) captureBtn.disabled = !ready;
    if (cameraSettling) cameraSettling.classList.toggle("visible", !ready);
  }

  function buildVideoConstraints(mode) {
    // Ask for a reasonably high, square-ish resolution (more pixels inside
    // the guide oval = less noise in the colour average) and continuous
    // autofocus where the browser supports it. Constraints the device
    // doesn't understand are ignored by getUserMedia rather than rejected,
    // but Safari/some Android WebViews throw on unsupported `advanced`
    // entries, so this is attempted first and gracefully degraded below.
    return {
      facingMode: mode,
      width: { ideal: 1280 },
      height: { ideal: 1280 },
      advanced: [{ focusMode: "continuous" }]
    };
  }

  var camReq = 0, camPending = false;

  function attachStream(stream, req) {
    if (req !== camReq || currentStream) { // stale request: screen left or duplicate start
      stream.getTracks().forEach(function (t) { t.stop(); });
      return;
    }
    currentStream = stream;
    video.srcObject = stream;
    setCameraReady(false);
    clearTimeout(settleTimer);
    settleTimer = setTimeout(function () { setCameraReady(true); }, CAMERA_SETTLE_MS);
    setupTorch(stream);
    startLiveMeter();
    if (window.Features) Features.onCameraStarted(video);
  }

  function startCamera() {
    if (currentStream || camPending) return; // already running or starting
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showCameraError(I18N.t("capture.errNoCamera"));
      return;
    }
    cameraError.hidden = true;
    var req = ++camReq;
    camPending = true;
    function attach(s) { camPending = false; attachStream(s, req); }
    navigator.mediaDevices
      .getUserMedia({ video: buildVideoConstraints(facingMode), audio: false })
      .then(attach)
      .catch(function () {
        // Retry with plain constraints in case `advanced`/ideal resolution
        // was rejected outright by this browser.
        navigator.mediaDevices
          .getUserMedia({ video: { facingMode: facingMode }, audio: false })
          .then(attach)
          .catch(function () {
            camPending = false;
            if (req === camReq) showCameraError(I18N.t("capture.errPermission"));
          });
      });
  }

  function stopCamera() {
    camReq++; camPending = false;
    stopLiveMeter();
    if (window.Features) Features.onCameraStopped();
    clearTimeout(settleTimer);
    if (currentStream) {
      currentStream.getTracks().forEach(function (t) { t.stop(); });
      currentStream = null;
    }
    setCameraReady(false);
    torchSupported = false;
    torchOn = false;
    if (torchBtn) { torchBtn.hidden = true; torchBtn.setAttribute("aria-pressed", "false"); }
  }

  function showCameraError(msg) {
    cameraError.textContent = msg;
    cameraError.hidden = false;
  }

  // Torch (flashlight) support — a real, common fix for "photo too dark"
  // on phones without good low-light auto-exposure. Not all devices/browsers
  // expose this MediaStreamTrack capability, so the button stays hidden
  // unless the current camera actually supports it.
  function setupTorch(stream) {
    torchSupported = false;
    torchOn = false;
    if (!torchBtn) return;
    torchBtn.hidden = true;
    try {
      var track = stream.getVideoTracks()[0];
      var caps = track && track.getCapabilities ? track.getCapabilities() : null;
      if (caps && caps.torch) {
        torchSupported = true;
        torchBtn.hidden = false;
        torchBtn.setAttribute("aria-pressed", "false");
      }
    } catch (e) { /* getCapabilities unsupported — leave torch hidden */ }
  }

  if (torchBtn) {
    torchBtn.addEventListener("click", function () {
      if (!torchSupported || !currentStream) return;
      var track = currentStream.getVideoTracks()[0];
      if (!track) return;
      torchOn = !torchOn;
      track.applyConstraints({ advanced: [{ torch: torchOn }] }).catch(function () {
        torchOn = !torchOn; // revert optimistic toggle on failure
      }).then(function () {
        torchBtn.setAttribute("aria-pressed", String(torchOn));
      });
    });
  }

  // Lightweight live framing/exposure meter — samples the guide-oval region
  // roughly every 500ms while the capture screen is open (not on every
  // frame — cheap enough not to jank the preview) so the user can correct
  // framing/lighting *before* pressing the shutter, instead of only finding
  // out after a failed quality gate. Uses the same ellipse-mask sampler as
  // the real analysis but skips the expensive gradient/sharpness pass.
  var liveMeterTimer = null;
  function startLiveMeter() {
    stopLiveMeter();
    liveMeterTimer = setInterval(updateLiveMeter, 500);
  }
  function stopLiveMeter() {
    if (liveMeterTimer) { clearInterval(liveMeterTimer); liveMeterTimer = null; }
    var el = document.getElementById("liveMeter");
    if (el) el.hidden = true;
  }
  function updateLiveMeter() {
    var el = document.getElementById("liveMeter");
    var dot = document.getElementById("liveMeterDot");
    var text = document.getElementById("liveMeterText");
    if (!el || !video || !video.videoWidth) return;
    var w = video.videoWidth, h = video.videoHeight;
    var tmp = document.createElement("canvas");
    tmp.width = w; tmp.height = h;
    tmp.getContext("2d").drawImage(video, 0, 0, w, h);
    if (window.Features && shotFlow.mode === "conjunctiva") tmp.__autoRegion = Features.currentRegion();
    var avg = sampleAvgColor(tmp, shotFlow.mode);
    el.hidden = false;
    dot.className = "live-meter-dot";
    if (!avg || avg.n < QUALITY.MIN_SAMPLES) {
      dot.classList.add("meter-bad");
      text.textContent = I18N.t("capture.liveTooFar");
      return;
    }
    var luma = 0.2126 * avg.avgR + 0.7152 * avg.avgG + 0.0722 * avg.avgB;
    if (luma < QUALITY.MIN_LUMA) {
      dot.classList.add("meter-bad");
      text.textContent = I18N.t(torchSupported ? "capture.liveDarkTorch" : "capture.liveDark");
    } else if (luma > QUALITY.MAX_LUMA) {
      dot.classList.add("meter-warn");
      text.textContent = I18N.t("capture.liveOver");
    } else {
      dot.classList.add("meter-good");
      text.textContent = I18N.t("capture.liveGood");
    }
  }

  document.getElementById("switchCamBtn").addEventListener("click", function () {
    facingMode = facingMode === "user" ? "environment" : "user";
    stopCamera();
    startCamera();
  });

  document.getElementById("captureBtn").addEventListener("click", function () {
    if (!currentStream) {
      showCameraError(I18N.t("capture.errNotReady"));
      return;
    }
    if (!cameraReady) {
      showCameraError(I18N.t("capture.errSettling"));
      return;
    }
    var w = video.videoWidth, h = video.videoHeight;
    if (!w || !h) return;
    var shotCanvas = document.createElement("canvas");
    shotCanvas.width = w;
    shotCanvas.height = h;
    shotCanvas.getContext("2d").drawImage(video, 0, 0, w, h);
    if (window.Features && shotFlow.mode === "conjunctiva") shotCanvas.__autoRegion = Features.currentRegion();
    processCapturedFrame(shotCanvas, false);
  });

  document.getElementById("uploadBtn").addEventListener("click", function () {
    document.getElementById("fileInput").click();
  });

  document.getElementById("fileInput").addEventListener("change", function (e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    var img = new Image();
    img.onload = function () {
      frameCanvas.width = img.naturalWidth;
      frameCanvas.height = img.naturalHeight;
      var ctx = frameCanvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      processCapturedFrame(frameCanvas, true);
      URL.revokeObjectURL(img.src);
    };
    img.onerror = function () {
      showCameraError(I18N.t("capture.errBadFile"));
      try { URL.revokeObjectURL(img.src); } catch (e2) { /* ignore */ }
    };
    img.src = URL.createObjectURL(file);
  });

  /* ---------------- Colour analysis ---------------- */
  // The on-screen guide is an ellipse centred in a 400x400 viewBox
  // (rx=120, ry=70 around cx=200, cy=200) laid over a square (aspect-ratio 1/1)
  // camera preview. We reproduce the same relative ellipse on the *captured*
  // frame (which may have different pixel dimensions) to crop the region
  // the user was shown, then sample only the pixels inside that ellipse.
  function getGuideCrop(canvas, mode) {
    var auto = canvas.__autoRegion; // set by the capture/meter code when an eye was auto-detected
    if (auto && mode !== "sclera") {
      var acx = auto.x + auto.w / 2, acy = auto.y + auto.h / 2;
      var arx = (auto.w / 2) * 0.9, ary = (auto.h / 2) * 0.9;
      return { cx: acx, cy: acy, rx: arx, ry: ary, boxX: acx - arx, boxY: acy - ary, boxW: arx * 2, boxH: ary * 2 };
    }
    var w = canvas.width, h = canvas.height;
    var side = Math.min(w, h); // the preview shows a centre-cropped square
    var offsetX = (w - side) / 2;
    var offsetY = (h - side) / 2;
    var cx = offsetX + side * 0.5;
    var cy = offsetY + side * 0.5;
    // Sclera guide oval is drawn larger in the HTML (rx=150,ry=95 vs 120,70)
    // to fit more of the visible white of the eye — mirror that here so we
    // sample the same region the user was shown.
    var isSclera = mode === "sclera";
    var rx = side * ((isSclera ? 150 : 120) / 400);
    var ry = side * ((isSclera ? 95 : 70) / 400);
    return { cx: cx, cy: cy, rx: rx, ry: ry, boxX: cx - rx, boxY: cy - ry, boxW: rx * 2, boxH: ry * 2 };
  }

  // Colour math (sRGB->LAB, HSV, robust statistics, white balance, pallor
  // scoring, confidence) all lives in js/color-engine.js — a dependency-free
  // module that's also covered by its own Node test suite
  // (tests/color-engine.test.js). app.js only calls into it.

  // Photo-quality thresholds for the pre-analysis gate below. These are
  // heuristic starting points (documented as such in About > Roadmap), tuned
  // against this app's own test images — treat as a first pass to calibrate
  // further against real user photos, not a validated clinical cutoff.
  var QUALITY = {
    MIN_SAMPLES: 500,     // guide area must have enough sampled pixels
    MIN_LUMA: 40,         // below this = too dark
    MAX_LUMA: 235,        // above this = overexposed / flash glare
    MIN_SHARPNESS: 6,     // below this average gradient-energy = looks blurry
    MIN_TEXTURE: 2.2,     // below this std-dev = flat/uniform (lens blocked, wall, etc.)
    MIN_HUE_SAT: 0.12     // only apply the skin-hue check above this saturation
  };

  /* ---------------- White-balance calibration ---------------- */
  var CALIBRATION_KEY = "anemiacheck.calibration.v1";

  function loadCalibration() {
    try {
      var raw = localStorage.getItem(CALIBRATION_KEY);
      if (!raw) return null;
      var c = JSON.parse(raw);
      if (!c || typeof c.rFactor !== "number" || typeof c.gFactor !== "number" || typeof c.bFactor !== "number") return null;
      return c;
    } catch (e) {
      return null;
    }
  }

  function saveCalibration(c) {
    try { localStorage.setItem(CALIBRATION_KEY, JSON.stringify(c)); } catch (e) { /* storage unavailable — non-fatal */ }
  }

  function clearCalibrationData() {
    try { localStorage.removeItem(CALIBRATION_KEY); } catch (e) { /* ignore */ }
  }

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  // Lightweight average-colour sampler (no quality/gradient metrics) used
  // only by the calibration flow, reusing the same ellipse-mask logic as
  // the main analysis pipeline.
  function sampleAvgColor(canvas, mode) {
    var crop = getGuideCrop(canvas, mode);
    var ctx = canvas.getContext("2d");
    var bw = Math.max(1, Math.round(crop.boxW));
    var bh = Math.max(1, Math.round(crop.boxH));
    var data;
    try {
      data = ctx.getImageData(Math.round(crop.boxX), Math.round(crop.boxY), bw, bh).data;
    } catch (e) {
      return null;
    }
    var rx = crop.rx, ry = crop.ry, sumR = 0, sumG = 0, sumB = 0, n = 0;
    for (var y = 0; y < bh; y++) {
      for (var x = 0; x < bw; x++) {
        var nx = (x - rx) / rx, ny = (y - ry) / ry;
        if (nx * nx + ny * ny <= 1) {
          var idx = (y * bw + x) * 4;
          sumR += data[idx]; sumG += data[idx + 1]; sumB += data[idx + 2];
          n++;
        }
      }
    }
    if (n === 0) return null;
    return { avgR: sumR / n, avgG: sumG / n, avgB: sumB / n, n: n };
  }

  // Pixels this extreme are almost never real tissue colour: below MIN is a
  // shadow fold or eyelash strand, above MAX is a specular glint off moist
  // conjunctiva or a flash reflection. Excluding them before averaging (and
  // using a trimmed mean on what's left) is what keeps a couple of stray
  // pixels from swinging the whole reading — the single biggest fix for
  // "same eye, different number between shots".
  var OUTLIER_LUMA_MIN = 18;
  var OUTLIER_LUMA_MAX = 248;

  function analyseRegion(canvas, mode) {
    var crop = getGuideCrop(canvas, mode);
    var ctx = canvas.getContext("2d");
    var bw = Math.max(1, Math.round(crop.boxW));
    var bh = Math.max(1, Math.round(crop.boxH));
    var data;
    try {
      data = ctx.getImageData(Math.round(crop.boxX), Math.round(crop.boxY), bw, bh).data;
    } catch (err) {
      return null; // e.g. tainted canvas from a cross-origin upload — shouldn't happen for local files
    }

    var rx = crop.rx, ry = crop.ry;
    var sumL = 0, sumL2 = 0, n = 0;
    var lum = new Float32Array(bw * bh);
    var mask = new Uint8Array(bw * bh);
    var rVals = [], gVals = [], bVals = [];
    var excludedN = 0;

    for (var y = 0; y < bh; y++) {
      for (var x = 0; x < bw; x++) {
        var idx4 = (y * bw + x) * 4;
        var r = data[idx4], g = data[idx4 + 1], b = data[idx4 + 2];
        var l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        var pos = y * bw + x;
        lum[pos] = l;

        // keep only pixels inside the ellipse (matches the guide the user saw)
        var nx = (x - rx) / rx, ny = (y - ry) / ry;
        var inside = (nx * nx + ny * ny) <= 1;
        mask[pos] = inside ? 1 : 0;
        if (inside) {
          // Brightness/texture stats (used for the quality gate) are
          // computed on every in-guide pixel, glare/shadow included — the
          // quality gate needs to *see* those problems, not have them
          // filtered out from under it.
          sumL += l; sumL2 += l * l;
          n++;
          if (l >= OUTLIER_LUMA_MIN && l <= OUTLIER_LUMA_MAX) {
            rVals.push(r); gVals.push(g); bVals.push(b);
          } else {
            excludedN++;
          }
        }
      }
    }
    if (n === 0) return null;

    // If almost everything got excluded (a near-uniformly blown-out or
    // near-black frame), fall back to the full pixel set rather than
    // computing colour stats from a handful of leftover pixels.
    if (rVals.length < Math.max(20, n * 0.15)) {
      rVals = []; gVals = []; bVals = [];
      for (var yy = 0; yy < bh; yy++) {
        for (var xx = 0; xx < bw; xx++) {
          var pp = yy * bw + xx;
          if (!mask[pp]) continue;
          var i4 = pp * 4;
          rVals.push(data[i4]); gVals.push(data[i4 + 1]); bVals.push(data[i4 + 2]);
        }
      }
    }

    var excludedFraction = n > 0 ? excludedN / n : 0;

    // Robust colour estimate: trimmed mean (drops the extreme 5% at each
    // end) instead of a plain average, on top of the hard glare/shadow
    // exclusion above.
    var avgR = ColorEngine.trimmedMean(rVals, 5, 95);
    var avgG = ColorEngine.trimmedMean(gVals, 5, 95);
    var avgB = ColorEngine.trimmedMean(bVals, 5, 95);

    // Automatic per-shot white balance: estimate a gray-world correction
    // from the skin/background ring just outside the guide ellipse (still
    // inside the cropped box), then blend it with the user's manual
    // calibration if one exists — full auto-correction when there's no
    // manual calibration yet, a gentle nudge on top of it when there is.
    var autoFactors = null;
    try {
      var surroundSum = { r: 0, g: 0, b: 0 }, surroundN = 0;
      for (var y3 = 0; y3 < bh; y3++) {
        for (var x3 = 0; x3 < bw; x3++) {
          var pos3 = y3 * bw + x3;
          if (mask[pos3]) continue; // only the area *outside* the ellipse
          var idx3 = pos3 * 4;
          surroundSum.r += data[idx3]; surroundSum.g += data[idx3 + 1]; surroundSum.b += data[idx3 + 2];
          surroundN++;
        }
      }
      if (surroundN > 50) {
        autoFactors = ColorEngine.computeGrayWorldFactors(
          surroundSum.r / surroundN, surroundSum.g / surroundN, surroundSum.b / surroundN
        );
      }
    } catch (e) { /* non-fatal — proceed without auto white balance */ }

    var cal = ColorEngine.blendCalibration(loadCalibration(), autoFactors, 0.25);
    if (cal) {
      avgR = clamp(avgR * cal.rFactor, 0, 255);
      avgG = clamp(avgG * cal.gFactor, 0, 255);
      avgB = clamp(avgB * cal.bFactor, 0, 255);
    }

    var meanL = sumL / n;
    var varL = Math.max(0, sumL2 / n - meanL * meanL);
    var stdL = Math.sqrt(varL);

    // Simple blur proxy: average squared gradient magnitude between
    // neighbouring pixels, restricted to the interior of the guide ellipse
    // (skips ellipse-boundary pixels so the crop edge itself isn't read as
    // "sharp detail").
    var gradSum = 0, gradN = 0;
    for (var y2 = 1; y2 < bh - 1; y2++) {
      for (var x2 = 1; x2 < bw - 1; x2++) {
        var p = y2 * bw + x2;
        if (!mask[p] || !mask[p - 1] || !mask[p + 1] || !mask[p - bw] || !mask[p + bw]) continue;
        var gx = lum[p + 1] - lum[p - 1];
        var gy = lum[p + bw] - lum[p - bw];
        gradSum += gx * gx + gy * gy;
        gradN++;
      }
    }
    var sharpness = gradN > 0 ? gradSum / gradN : 0;

    var lab = ColorEngine.rgbToLab(avgR, avgG, avgB);
    var hsv = ColorEngine.rgbToHsv(avgR, avgG, avgB);

    // Individual Typology Angle — used in dermatology/vision research to
    // classify photographed skin tone independent of lighting brand.
    var ita = Math.atan2(lab.L - 50, lab.b) * (180 / Math.PI);

    var pallorIndex = ColorEngine.pallorIndex(lab.L, lab.a);

    return {
      avgR: avgR, avgG: avgG, avgB: avgB,
      L: lab.L, a: lab.a, b: lab.b,
      ita: ita,
      pallorIndex: pallorIndex,
      mode: mode === "sclera" ? "sclera" : "conjunctiva",
      crop: crop,
      quality: {
        n: n, meanL: meanL, stdL: stdL, sharpness: sharpness, hue: hsv.h, sat: hsv.s,
        excludedFraction: excludedFraction
      }
    };
  }

  // Decide whether a captured photo is actually usable for analysis, and
  // explain exactly why not when it isn't — this is the "check the photo
  // before trusting it" gate: bad photos get sent back for a retake instead
  // of silently producing a number that looks precise but isn't meaningful.
  function assessQuality(result, mode) {
    var q = result.quality;
    var issues = [];
    var isSclera = mode === "sclera" || result.mode === "sclera";

    if (q.n < QUALITY.MIN_SAMPLES) {
      issues.push(I18N.t("quality.issue.tooSmall"));
    }
    if (q.meanL < QUALITY.MIN_LUMA) {
      issues.push(I18N.t("quality.issue.tooDark"));
    }
    if (q.meanL > QUALITY.MAX_LUMA) {
      issues.push(I18N.t("quality.issue.overexposed"));
    }
    if (q.sharpness < QUALITY.MIN_SHARPNESS) {
      issues.push(I18N.t("quality.issue.blurry"));
    }
    if (q.stdL < QUALITY.MIN_TEXTURE) {
      issues.push(I18N.t("quality.issue.flat"));
    }
    // The skin-hue check assumes a conjunctiva capture — a healthy sclera is
    // whitish/low-saturation, not in the pink/red skin-hue range, so this
    // check doesn't apply in jaundice/sclera mode.
    if (!isSclera) {
      var hueLooksLikeTissue = q.sat < QUALITY.MIN_HUE_SAT || (q.hue <= 60 || q.hue >= 330);
      if (!hueLooksLikeTissue) {
        issues.push(I18N.t("quality.issue.notTissue"));
      }
    }

    return { ok: issues.length === 0, issues: issues };
  }

  // Both result objects that reach classify()/classifyJaundice() (the
  // 3-shot aggregate and the single-upload result) carry saturation/hue,
  // just under different shapes — this normalises the lookup once.
  function extractSatHue(result) {
    if (result.quality) return { sat: result.quality.sat, hue: result.quality.hue };
    return { sat: result.sat, hue: result.hue };
  }

  function classify(pallorIndex, profile, result) {
    var t = ColorEngine.getAdjustedThresholds(profile);
    var tier = ColorEngine.classifyPallor(pallorIndex, t);
    var ensemble = null;
    if (result && result.a !== undefined) {
      var sh = extractSatHue(result);
      var secondary = [
        ColorEngine.classifyBySaturation(sh.sat),
        ColorEngine.classifyByChroma(result.a, result.b)
      ];
      ensemble = ColorEngine.computeEstimatorAgreement(tier, secondary);
    }
    return {
      tier: tier,
      label: I18N.t("result.tier." + tier + ".label"),
      sub: I18N.t("result.tier." + tier + ".sub"),
      thresholds: t,
      ensemble: ensemble
    };
  }

  // Jaundice/sclera heuristic: higher b* (yellow-blue axis) = more yellow.
  // Illustrative thresholds only — not diagnostic. See About > Roadmap.
  function classifyJaundice(bValue, result) {
    var tier = ColorEngine.classifyJaundice(bValue);
    var ensemble = null;
    if (result) {
      var sh = extractSatHue(result);
      var secondary = [ColorEngine.classifyJaundiceByHue(sh.hue, sh.sat)];
      ensemble = ColorEngine.computeEstimatorAgreement(tier, secondary);
    }
    return {
      tier: tier,
      label: I18N.t("result.jaundiceTier." + tier + ".label"),
      sub: I18N.t("result.jaundiceTier." + tier + ".sub"),
      ensemble: ensemble
    };
  }

  /* ---------------- Capture -> Result pipeline ---------------- */
  var lastAnalysis = null;
  var lastCanvas = null;
  var lastWasFlagged = false;

  function finalizeSingleResult(result, canvas, flagged) {
    lastAnalysis = result;
    lastCanvas = canvas;
    lastWasFlagged = flagged;
    renderResult(result, canvas, flagged);
    showScreen("result");
  }

  function processCapturedFrame(canvas, isUpload) {
    showScreen("processing");
    // small delay so the processing state is visibly perceptible/trustworthy
    setTimeout(function () {
      var mode = isUpload ? "conjunctiva" : shotFlow.mode; // uploads are always analysed as conjunctiva
      var result = analyseRegion(canvas, mode);
      if (!result) {
        showScreen("capture");
        showCameraError(I18N.t("capture.errUnclear"));
        return;
      }
      window.__debugLastAnalysis = result; // dev aid: inspect via console, e.g. __debugLastAnalysis.quality

      var qc = assessQuality(result, mode);
      if (!qc.ok) {
        pendingQuality = { canvas: canvas, result: result, isUpload: !!isUpload };
        renderQualityIssues(qc.issues, canvas, result.crop);
        showScreen("quality");
        return;
      }
      if (isUpload) {
        finalizeSingleResult(result, canvas, false);
      } else {
        addShotAndContinue(result, canvas, false);
      }
    }, 700);
  }

  function renderQualityIssues(issues, canvas, crop) {
    var list = document.getElementById("qualityIssues");
    list.innerHTML = "";
    issues.forEach(function (msg) {
      var li = document.createElement("li");
      li.textContent = msg;
      list.appendChild(li);
    });
    var prev = document.getElementById("qualityCropPreview");
    var pctx = prev.getContext("2d");
    pctx.clearRect(0, 0, prev.width, prev.height);
    pctx.drawImage(canvas, crop.boxX, crop.boxY, crop.boxW, crop.boxH, 0, 0, prev.width, prev.height);
  }

  document.getElementById("useAnywayBtn").addEventListener("click", function () {
    if (!pendingQuality) return;
    var pq = pendingQuality;
    pendingQuality = null;
    if (pq.isUpload) {
      finalizeSingleResult(pq.result, pq.canvas, true);
    } else {
      addShotAndContinue(pq.result, pq.canvas, true);
    }
  });

  // Jaundice tier cutoffs, kept in sync with ColorEngine.classifyJaundice —
  // needed here only to compute how close a result sits to a boundary for
  // the confidence score.
  var JAUNDICE_THRESHOLDS = { mid: 12, warn: 18 };

  function renderResult(result, sourceCanvas, flagged) {
    var profile = loadProfile();
    var mode = result.mode || "conjunctiva";
    var isSclera = mode === "sclera";
    var cls = isSclera ? classifyJaundice(result.b, result) : classify(result.pallorIndex, profile, result);

    var badge = document.getElementById("resultBadge");
    badge.textContent = cls.label;
    badge.className = "result-badge badge-" + cls.tier;
    document.getElementById("resultLabel").textContent = cls.label;
    document.getElementById("resultSub").textContent = cls.sub;
    document.getElementById("unreliableNotice").hidden = !flagged;

    /* ---- confidence rating: combines photo quality, shot agreement, and
       how close the result sits to a tier boundary into one High/Medium/Low
       badge, so the number on screen never looks more precise than it is */
    var thresholds = isSclera ? JAUNDICE_THRESHOLDS : cls.thresholds;
    var scoreValue = isSclera ? result.b : result.pallorIndex;
    var boundaryDistance = Math.min(Math.abs(scoreValue - thresholds.mid), Math.abs(scoreValue - thresholds.warn));
    var singleQuality = result.quality || {};
    var confInputs = {
      excludedFraction: typeof result.excludedFraction === "number" ? result.excludedFraction : singleQuality.excludedFraction,
      shotStdDev: typeof result.shotStdDev === "number" ? result.shotStdDev : null,
      boundaryDistance: boundaryDistance,
      sharpnessMargin: typeof result.sharpnessMargin === "number" ? result.sharpnessMargin
        : (QUALITY.MIN_SHARPNESS > 0 && typeof singleQuality.sharpness === "number" ? (singleQuality.sharpness - QUALITY.MIN_SHARPNESS) / QUALITY.MIN_SHARPNESS : null),
      textureMargin: typeof result.textureMargin === "number" ? result.textureMargin
        : (QUALITY.MIN_TEXTURE > 0 && typeof singleQuality.stdL === "number" ? (singleQuality.stdL - QUALITY.MIN_TEXTURE) / QUALITY.MIN_TEXTURE : null),
      flagged: !!flagged,
      estimatorAgreement: cls.ensemble ? cls.ensemble.agreement : undefined
    };
    var confidence = ColorEngine.computeConfidence(confInputs);

    var ensembleEl = document.getElementById("estimatorAgreementNote");
    if (ensembleEl) {
      if (cls.ensemble) {
        ensembleEl.textContent = I18N.t("result.estimatorAgreement", { matches: cls.ensemble.matches, total: cls.ensemble.total });
        ensembleEl.hidden = false;
      } else {
        ensembleEl.hidden = true;
      }
    }
    var confDot = document.getElementById("confidenceDot");
    var confText = document.getElementById("confidenceText");
    if (confDot && confText) {
      confDot.className = "confidence-dot conf-" + confidence.level;
      confText.textContent = I18N.t("confidence." + confidence.level);
    }
    var reasonsEl = document.getElementById("confidenceReasons");
    if (reasonsEl) {
      reasonsEl.innerHTML = "";
      if (confidence.level !== "high" && confidence.reasons.length) {
        confidence.reasons.forEach(function (code) {
          var li = document.createElement("li");
          var text = I18N.t("confidence.reason." + code);
          li.textContent = text.charAt(0).toUpperCase() + text.slice(1) + ".";
          reasonsEl.appendChild(li);
        });
        reasonsEl.hidden = false;
      } else {
        reasonsEl.hidden = true;
      }
    }

    var inconsistentEl = document.getElementById("inconsistentNotice");
    var inconsistentText = document.getElementById("inconsistentNoticeText");
    if (inconsistentEl) {
      if (result.inconsistent) {
        if (inconsistentText) inconsistentText.textContent = I18N.t("result.inconsistentBody");
        inconsistentEl.hidden = false;
      } else {
        inconsistentEl.hidden = true;
      }
    }

    var pallorLabelEl = document.getElementById("metricPallorLabel");
    var aLabelEl = document.getElementById("metricAlabel");
    var itaLabelEl = document.getElementById("metricITAlabel");
    if (isSclera) {
      if (pallorLabelEl) pallorLabelEl.textContent = I18N.t("result.metricJaundice");
      document.getElementById("metricPallor").textContent = result.b.toFixed(1);
      if (aLabelEl) aLabelEl.textContent = I18N.t("result.metricRatio");
      document.getElementById("metricA").textContent = (result.b / Math.max(1, result.L)).toFixed(2);
      if (itaLabelEl) itaLabelEl.textContent = I18N.t("result.metricYellowAngle");
    } else {
      if (pallorLabelEl) pallorLabelEl.textContent = I18N.t("result.metricPallor");
      document.getElementById("metricPallor").textContent = result.pallorIndex.toFixed(1);
      if (aLabelEl) aLabelEl.textContent = I18N.t("result.metricRedness");
      document.getElementById("metricA").textContent = result.a.toFixed(1);
      if (itaLabelEl) itaLabelEl.textContent = I18N.t("result.metricITA");
    }
    document.getElementById("metricL").textContent = result.L.toFixed(1);
    document.getElementById("metricITA").textContent = result.ita.toFixed(1) + "°";

    var prev = document.getElementById("cropPreview");
    var pctx = prev.getContext("2d");
    var c = result.crop;
    pctx.clearRect(0, 0, prev.width, prev.height);
    pctx.drawImage(sourceCanvas, c.boxX, c.boxY, c.boxW, c.boxH, 0, 0, prev.width, prev.height);

    /* ---- urgent escalation: the most safety-critical bit — must fire
       reliably whenever an urgent symptom was flagged, or a "warn" result
       lines up with a profile risk factor. ---- */
    var reasons = [];
    if (precheckState.urgentSymptoms && precheckState.urgentSymptoms.length) {
      reasons.push("you flagged " + describeIds(precheckState.urgentSymptoms, URGENT_LABELS) + " on the pre-test checklist");
    }
    var profileRisk = !!(profile.pregnant || profile.heavyPeriods || profile.chronicCondition ||
      profile.familyHistory || (typeof profile.age === "number" && profile.age >= 65));
    if (cls.tier === "warn" && profileRisk) {
      reasons.push("this result together with your profile risk factors (pregnancy, age 65+, heavy periods, a chronic condition, or family history)");
    }
    var urgentNotice = document.getElementById("urgentNotice");
    var urgentText = document.getElementById("urgentNoticeText");
    if (reasons.length) {
      if (urgentText) urgentText.textContent = "Because " + reasons.join(", and ") + " — please arrange prompt in-person medical care rather than relying on this tool alone.";
      if (urgentNotice) urgentNotice.hidden = false;
    } else if (urgentNotice) {
      urgentNotice.hidden = true;
    }

    /* ---- risk-context notice ---- */
    var riskNotes = [];
    if (profile.pregnant) riskNotes.push("pregnancy");
    if (profile.heavyPeriods) riskNotes.push("frequently heavy periods");
    if (profile.familyHistory) riskNotes.push("family history of thalassemia/sickle cell disease");
    if (profile.chronicCondition) riskNotes.push("a chronic kidney/GI condition");
    if (profile.diet === "vegan" || profile.diet === "vegetarian") riskNotes.push(profile.diet + " diet");
    if (typeof profile.age === "number" && profile.age >= 65) riskNotes.push("age 65+");
    var riskEl = document.getElementById("riskContextNotice");
    if (riskEl) {
      if (riskNotes.length) {
        riskEl.textContent = "Your profile notes " + riskNotes.join(", ") + " — these raise baseline anemia risk, so treat this colour reading as one input among several, not the full picture.";
        riskEl.hidden = false;
      } else {
        riskEl.hidden = true;
      }
    }

    /* ---- confounder notice ---- */
    var confEl = document.getElementById("confounderNotice");
    if (confEl) {
      if (precheckState.confounders && precheckState.confounders.length) {
        confEl.textContent = "Before this test you noted: " + describeIds(precheckState.confounders, CONFOUNDER_LABELS) + " — these can temporarily shift skin colour, so consider retesting under different conditions if this result surprises you.";
        confEl.hidden = false;
      } else {
        confEl.hidden = true;
      }
    }

    /* ---- trend notice ---- */
    var trendEl = document.getElementById("trendNoticeResult");
    if (trendEl) {
      var trendMsg = detectTrend(loadHistory());
      if (trendMsg) { trendEl.textContent = trendMsg; trendEl.hidden = false; } else { trendEl.hidden = true; }
    }

    /* ---- personal-baseline notice: see compareToBaseline() in
       color-engine.js — a dataset-free way to make this result more
       meaningful for THIS person, not just against a population cutoff */
    var baselineEl = document.getElementById("baselineNoticeResult");
    if (baselineEl) {
      var baseline = !isSclera ? loadBaseline() : null;
      var cmp = baseline ? ColorEngine.compareToBaseline(result.pallorIndex, baseline.pallorIndex) : null;
      if (cmp && cmp.level !== "none") {
        baselineEl.textContent = I18N.t("result.baseline." + cmp.level, {
          pct: Math.abs(cmp.deltaPct).toFixed(0),
          date: new Date(baseline.date).toLocaleDateString()
        });
        baselineEl.hidden = false;
      } else {
        baselineEl.hidden = true;
      }
    }

    if (window.Features) {
      try { Features.onResultRendered({ result: result, mode: mode, cls: cls, profile: profile, flagged: !!flagged, confidenceLevel: confidence.level }); } catch (e) { /* extras must never break the result */ }
    }
  }

  /* ---------------- Health profile (localStorage) ---------------- */
  var PROFILE_KEY = "anemiacheck.profile.v1";

  function defaultProfile() { return DataSafety.defaultProfile(); }

  function loadProfile() {
    try {
      var raw = localStorage.getItem(PROFILE_KEY);
      return raw ? DataSafety.sanitizeProfile(JSON.parse(raw)) : defaultProfile();
    } catch (e) {
      return defaultProfile();
    }
  }

  function saveProfile(p) {
    try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch (e) { /* storage unavailable — non-fatal */ }
  }

  function updateProfileConditionalRows() {
    var sexEl = document.getElementById("profSex");
    var sex = sexEl ? sexEl.value : "";
    var pregnantRow = document.getElementById("profPregnantRow");
    var heavyRow = document.getElementById("profHeavyPeriodsRow");
    var femaleFieldsBlock = document.getElementById("profFemaleFieldsBlock");
    var showFemaleFields = sex === "female";
    if (pregnantRow) pregnantRow.hidden = !showFemaleFields;
    if (heavyRow) heavyRow.hidden = !showFemaleFields;
    if (femaleFieldsBlock) femaleFieldsBlock.hidden = !showFemaleFields;
  }

  function populateProfileForm() {
    var p = loadProfile();
    var ageEl = document.getElementById("profAge");
    var sexEl = document.getElementById("profSex");
    var pregnantEl = document.getElementById("profPregnant");
    var heavyEl = document.getElementById("profHeavyPeriods");
    var dietEl = document.getElementById("profDiet");
    var famEl = document.getElementById("profFamilyHistory");
    var chronicEl = document.getElementById("profChronicCondition");
    var ironEl = document.getElementById("profIronSupplement");
    if (ageEl) ageEl.value = (typeof p.age === "number" && !isNaN(p.age)) ? p.age : "";
    if (sexEl) sexEl.value = p.sex || "";
    if (pregnantEl) pregnantEl.checked = !!p.pregnant;
    if (heavyEl) heavyEl.checked = !!p.heavyPeriods;
    if (dietEl) dietEl.value = p.diet || "omnivore";
    if (famEl) famEl.checked = !!p.familyHistory;
    if (chronicEl) chronicEl.checked = !!p.chronicCondition;
    if (ironEl) ironEl.checked = !!p.ironSupplement;
    updateProfileConditionalRows();
  }

  var profSexEl = document.getElementById("profSex");
  if (profSexEl) profSexEl.addEventListener("change", updateProfileConditionalRows);

  var saveProfileBtn = document.getElementById("saveProfileBtn");
  if (saveProfileBtn) {
    saveProfileBtn.addEventListener("click", function () {
      var ageRaw = document.getElementById("profAge") ? document.getElementById("profAge").value : "";
      var ageNum = parseInt(ageRaw, 10);
      var p = {
        age: (ageRaw !== "" && !isNaN(ageNum) && ageNum >= 0 && ageNum <= 120) ? ageNum : null,
        sex: document.getElementById("profSex") ? document.getElementById("profSex").value : "",
        pregnant: !!(document.getElementById("profPregnant") && document.getElementById("profPregnant").checked),
        heavyPeriods: !!(document.getElementById("profHeavyPeriods") && document.getElementById("profHeavyPeriods").checked),
        diet: document.getElementById("profDiet") ? document.getElementById("profDiet").value : "omnivore",
        familyHistory: !!(document.getElementById("profFamilyHistory") && document.getElementById("profFamilyHistory").checked),
        chronicCondition: !!(document.getElementById("profChronicCondition") && document.getElementById("profChronicCondition").checked),
        ironSupplement: !!(document.getElementById("profIronSupplement") && document.getElementById("profIronSupplement").checked)
      };
      // A pregnancy/heavy-periods answer only makes sense when it was actually shown.
      if (p.sex !== "female") { p.pregnant = false; p.heavyPeriods = false; }
      saveProfile(p);
      showToast(I18N.t("toast.profileSaved"));
    });
  }

  /* ---------------- Backup & restore ----------------
     Everything in this app lives only in this browser's localStorage —
     there is no account or server, by design (see setup notes). That makes
     losing the device, clearing site data, or switching phones a real way
     to lose your whole screening history, so a plain-JSON export/import is
     the production-necessary safety net for a local-only app. */

  function exportBackup() {
    var payload = {
      format: DataSafety.BACKUP_FORMAT,
      version: DataSafety.BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      profile: loadProfile(),
      history: loadHistory(),
      calibration: loadCalibration()
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    var stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = "anemiacheck-backup-" + stamp + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    showToast(I18N.t("toast.backupDownloaded"));
  }

  var MAX_BACKUP_BYTES = 2 * 1024 * 1024;

  function importBackup(file) {
    if (file.size > MAX_BACKUP_BYTES) { showToast(I18N.t("toast.backupTooLarge")); return; }
    var reader = new FileReader();
    reader.onload = function () {
      var parsed;
      try {
        parsed = JSON.parse(String(reader.result));
      } catch (e) {
        showToast(I18N.t("toast.backupInvalidJson"));
        return;
      }
      var result = DataSafety.validateBackup(parsed);
      if (!result.ok) {
        showToast(I18N.t(result.reason === "unsupportedVersion" ? "toast.backupNewerVersion" : "toast.backupNotRecognized"));
        return;
      }
      try {
        if (result.profile) saveProfile(result.profile);
        if (result.calibration) saveCalibration(result.calibration);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(result.history));
      } catch (e) {
        showToast(I18N.t("toast.backupStorageError"));
        return;
      }
      populateProfileForm();
      refreshCalibrationUI();
      renderHistory();
      showToast(I18N.t("toast.backupRestored", { n: result.history.length }));
      if (result.dropped > 0) showToast(I18N.t("toast.backupSkipped", { n: result.dropped }));
    };
    reader.onerror = function () { showToast(I18N.t("toast.backupReadError")); };
    reader.readAsText(file);
  }

  var exportDataBtn = document.getElementById("exportDataBtn");
  if (exportDataBtn) exportDataBtn.addEventListener("click", exportBackup);

  var importDataBtn = document.getElementById("importDataBtn");
  var importDataInput = document.getElementById("importDataInput");
  if (importDataBtn && importDataInput) {
    importDataBtn.addEventListener("click", function () { importDataInput.click(); });
    importDataInput.addEventListener("change", function (e) {
      var file = e.target.files && e.target.files[0];
      if (file) importBackup(file);
      importDataInput.value = "";
    });
  }

  /* ---------------- Camera calibration (white balance) ---------------- */
  function refreshCalibrationUI() {
    var statusEl = document.getElementById("calibrationStatus");
    var clearBtn = document.getElementById("clearCalibrationBtn");
    var cal = loadCalibration();
    if (statusEl) {
      statusEl.textContent = cal
        ? (cal.capturedAt ? I18N.t("profile.calibDoneOn", { date: new Date(cal.capturedAt).toLocaleDateString() }) : I18N.t("profile.calibDone"))
        : I18N.t("profile.calibNot");
    }
    if (clearBtn) clearBtn.hidden = !cal;
  }

  var calibrateBtn = document.getElementById("calibrateBtn");
  if (calibrateBtn) calibrateBtn.addEventListener("click", function () { showScreen("calibrate"); });

  var clearCalibrationBtn = document.getElementById("clearCalibrationBtn");
  if (clearCalibrationBtn) {
    clearCalibrationBtn.addEventListener("click", function () {
      clearCalibrationData();
      refreshCalibrationUI();
      showToast(I18N.t("toast.calibrationCleared"));
    });
  }

  /* ---------------- Personal baseline ----------------
     Fixed thresholds are population averages — a genuinely stronger,
     dataset-free signal is comparing someone against their OWN earlier
     healthy reading (see the explanation in js/color-engine.js next to
     compareToBaseline). This stores that one reference reading and
     re-checks every future result against it, alongside — never instead
     of — the population-threshold tier. */
  var BASELINE_KEY = "anemiacheck.baseline.v1";

  function loadBaseline() {
    try {
      var raw = localStorage.getItem(BASELINE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed.pallorIndex === "number") ? parsed : null;
    } catch (e) { return null; }
  }
  function saveBaseline(b) {
    try { localStorage.setItem(BASELINE_KEY, JSON.stringify(b)); } catch (e) { /* non-fatal */ }
  }
  function clearBaseline() {
    try { localStorage.removeItem(BASELINE_KEY); } catch (e) { /* non-fatal */ }
  }

  function refreshBaselineUI() {
    var statusEl = document.getElementById("baselineStatus");
    var clearBtn = document.getElementById("clearBaselineBtn");
    var setBtn = document.getElementById("setBaselineBtn");
    var b = loadBaseline();
    if (statusEl) {
      statusEl.textContent = b
        ? I18N.t("profile.baselineSetOn", { date: new Date(b.date).toLocaleDateString(), value: b.pallorIndex.toFixed(1) })
        : I18N.t("profile.baselineNotSet");
    }
    if (clearBtn) clearBtn.hidden = !b;
    if (setBtn) setBtn.disabled = !lastAnalysis || lastAnalysis.mode === "sclera";
  }

  var setBaselineBtn = document.getElementById("setBaselineBtn");
  if (setBaselineBtn) {
    setBaselineBtn.addEventListener("click", function () {
      if (!lastAnalysis || lastAnalysis.mode === "sclera") {
        showToast(I18N.t("toast.baselineNeedsResult"));
        return;
      }
      saveBaseline({ pallorIndex: lastAnalysis.pallorIndex, L: lastAnalysis.L, a: lastAnalysis.a, date: Date.now() });
      refreshBaselineUI();
      showToast(I18N.t("toast.baselineSet"));
    });
  }
  var clearBaselineBtn = document.getElementById("clearBaselineBtn");
  if (clearBaselineBtn) {
    clearBaselineBtn.addEventListener("click", function () {
      clearBaseline();
      refreshBaselineUI();
      showToast(I18N.t("toast.baselineCleared"));
    });
  }

  var calibVideo = document.getElementById("calibVideo");
  var calibCanvas = document.getElementById("calibCanvas");
  var calibErrorEl = document.getElementById("calibError");
  var currentCalibStream = null;

  function startCalibCamera() {
    if (currentCalibStream || !calibVideo) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showCalibError("Camera access isn't supported in this browser.");
      return;
    }
    if (calibErrorEl) calibErrorEl.hidden = true;
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: facingMode }, audio: false })
      .then(function (stream) {
        currentCalibStream = stream;
        calibVideo.srcObject = stream;
      })
      .catch(function () {
        showCalibError("Couldn't access the camera (permission denied or unavailable).");
      });
  }

  function stopCalibCamera() {
    if (currentCalibStream) {
      currentCalibStream.getTracks().forEach(function (t) { t.stop(); });
      currentCalibStream = null;
    }
  }

  function showCalibError(msg) {
    if (!calibErrorEl) return;
    calibErrorEl.textContent = msg;
    calibErrorEl.hidden = false;
  }

  var calibCaptureBtn = document.getElementById("calibCaptureBtn");
  if (calibCaptureBtn) {
    calibCaptureBtn.addEventListener("click", function () {
      if (!currentCalibStream || !calibVideo || !calibCanvas) {
        showCalibError("Camera isn't active yet — try again in a moment.");
        return;
      }
      var w = calibVideo.videoWidth, h = calibVideo.videoHeight;
      if (!w || !h) {
        showCalibError("Camera isn't ready yet — wait a moment and try again.");
        return;
      }
      calibCanvas.width = w;
      calibCanvas.height = h;
      calibCanvas.getContext("2d").drawImage(calibVideo, 0, 0, w, h);
      var avg = sampleAvgColor(calibCanvas, "conjunctiva");
      if (!avg || avg.n < 200) {
        showCalibError("Couldn't get a clear enough sample — fill the oval fully with the plain white/grey surface and try again.");
        return;
      }
      var factors = ColorEngine.computeGrayWorldFactors(avg.avgR, avg.avgG, avg.avgB);
      saveCalibration({
        rFactor: factors.rFactor, gFactor: factors.gFactor, bFactor: factors.bFactor,
        capturedAt: new Date().toISOString()
      });
      stopCalibCamera();
      showToast(I18N.t("toast.calibrationSaved"));
      showScreen("profile");
    });
  }

  /* ---------------- History (localStorage) ---------------- */
  var STORAGE_KEY = "anemiacheck.history.v1";

  function loadHistory() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    } catch (e) {
      return [];
    }
  }

  function saveHistoryEntry(entry) {
    try {
      var list = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      list.unshift(entry);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 60)));
      return true;
    } catch (e) {
      return false;
    }
  }

  document.getElementById("saveResultBtn").addEventListener("click", function () {
    if (!lastAnalysis) return;
    var mode = lastAnalysis.mode || "conjunctiva";
    var profile = loadProfile();
    var cls = mode === "sclera" ? classifyJaundice(lastAnalysis.b, lastAnalysis) : classify(lastAnalysis.pallorIndex, profile, lastAnalysis);
    var saved = saveHistoryEntry({
      date: new Date().toISOString(),
      mode: mode,
      pallorIndex: lastAnalysis.pallorIndex,
      L: lastAnalysis.L,
      a: lastAnalysis.a,
      b: lastAnalysis.b,
      ita: lastAnalysis.ita,
      tier: cls.tier,
      label: cls.label,
      flagged: lastWasFlagged
    });
    if (!saved) {
      showToast(I18N.t("toast.historySaveFailed"));
      return;
    }
    showToast(lastWasFlagged ? I18N.t("toast.savedHistoryFlagged") : I18N.t("toast.savedHistory"));
    showScreen("history");
  });

  function tierColor(tier) {
    if (tier === "good") return "#3f7d6e";
    if (tier === "mid") return "#b8863a";
    return "#c0564a";
  }

  // Looks for a worsening (rising Pallor Index) pattern across the most
  // recent conjunctiva screenings — a signal worth a doctor visit even if
  // every individual reading looked only mildly pale. Defensive against old
  // history entries that predate the `mode`/`pallorIndex` fields.
  function detectTrend(list) {
    var relevant = (list || []).filter(function (e) {
      return e && (e.mode || "conjunctiva") === "conjunctiva" && typeof e.pallorIndex === "number" && !isNaN(e.pallorIndex);
    }).slice(0, 5); // list is newest-first; take up to the last 5
    if (relevant.length < 3) return null;
    var chron = relevant.slice().reverse(); // oldest -> newest
    var nonDecreasing = 0;
    for (var i = 1; i < chron.length; i++) {
      if (chron[i].pallorIndex >= chron[i - 1].pallorIndex - 0.5) nonDecreasing++;
    }
    var totalDelta = chron[chron.length - 1].pallorIndex - chron[0].pallorIndex;
    if (nonDecreasing >= chron.length - 1 && totalDelta >= 3) {
      return "Your last " + chron.length + " screenings show a gradual rise in Pallor Index (a worsening trend) — even if each result alone looked mild, this pattern is worth mentioning to a doctor.";
    }
    return null;
  }

  function renderHistory() {
    var list = loadHistory();
    var container = document.getElementById("historyList");
    var empty = document.getElementById("historyEmpty");
    container.innerHTML = "";
    empty.hidden = list.length !== 0;

    list.forEach(function (item, i) {
      var row = document.createElement("div");
      row.className = "history-item";
      var d = new Date(item.date);
      var validDate = !isNaN(d.getTime());
      // Note: item.label was localised at the moment it was saved to
      // history, so an older entry keeps the language it was recorded in
      // even after the app's language is switched — only the surrounding
      // chrome (tags, date fallback, Remove button) re-localises live.
      var flagTag = item.flagged ? ' <span class="hi-flag">' + escapeHtml(I18N.t("history.lowConfidence")) + '</span>' : '';
      var modeTag = item.mode === "sclera" ? ' <span class="hi-flag">' + escapeHtml(I18N.t("history.jaundiceCheck")) + '</span>' : '';
      var pallorText = (typeof item.pallorIndex === "number" && !isNaN(item.pallorIndex)) ? item.pallorIndex.toFixed(1) : "—";
      row.innerHTML =
        '<div class="hi-left">' +
          '<span class="hi-dot" style="background:' + tierColor(item.tier) + '"></span>' +
          '<div><div class="hi-label">' + escapeHtml(item.label || "") + flagTag + modeTag + '</div>' +
          '<div class="hi-date">' + (validDate ? d.toLocaleDateString() : escapeHtml(I18N.t("history.unknownDate"))) + ' · ' + escapeHtml(I18N.t("result.metricPallor")) + ' ' + pallorText + '</div></div>' +
        '</div>' +
        '<button class="hi-del" data-idx="' + i + '">' + escapeHtml(I18N.t("history.remove")) + '</button>';
      container.appendChild(row);
    });

    container.querySelectorAll(".hi-del").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var idx = parseInt(btn.getAttribute("data-idx"), 10);
        var l = loadHistory();
        l.splice(idx, 1);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(l));
        renderHistory();
      });
    });

    var trendHistEl = document.getElementById("trendNoticeHistory");
    if (trendHistEl) {
      var trendMsg = detectTrend(list);
      if (trendMsg) { trendHistEl.textContent = trendMsg; trendHistEl.hidden = false; } else { trendHistEl.hidden = true; }
    }

    drawTrendChart(list.slice().reverse()); // chronological order for the chart
    if (window.Features) try { Features.onHistoryRendered(list, loadProfile()); } catch (e) { /* chart is optional */ }
  }

  function drawTrendChart(list) {
    list = (list || []).filter(function (i) { return i && typeof i.pallorIndex === "number" && !isNaN(i.pallorIndex); });
    var canvas = document.getElementById("trendChart");
    var ctx = canvas.getContext("2d");
    var dpr = window.devicePixelRatio || 1;
    var cssW = canvas.clientWidth || 300;
    var cssH = 140;
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    var styles = getComputedStyle(document.documentElement);
    var lineColor = styles.getPropertyValue("--accent").trim() || "#3f7d6e";
    var gridColor = styles.getPropertyValue("--line").trim() || "#e7ddd0";
    var textColor = styles.getPropertyValue("--ink-soft").trim() || "#6b5f56";

    var padL = 30, padR = 10, padT = 14, padB = 20;
    var plotW = cssW - padL - padR, plotH = cssH - padT - padB;

    // gridlines
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    for (var g = 0; g <= 3; g++) {
      var gy = padT + (plotH / 3) * g;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(cssW - padR, gy);
      ctx.stroke();
    }

    if (list.length === 0) {
      ctx.fillStyle = textColor;
      ctx.font = "12px sans-serif";
      ctx.fillText("No data yet — run your first screening", padL, cssH / 2);
      return;
    }

    var values = list.map(function (i) { return i.pallorIndex; });
    var minV = Math.min.apply(null, values) - 3;
    var maxV = Math.max.apply(null, values) + 3;
    var range = Math.max(1, maxV - minV);

    function xAt(i) {
      return list.length === 1 ? padL + plotW / 2 : padL + (plotW * i) / (list.length - 1);
    }
    function yAt(v) {
      return padT + plotH - ((v - minV) / range) * plotH;
    }

    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    list.forEach(function (item, i) {
      var x = xAt(i), y = yAt(item.pallorIndex);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.stroke();

    list.forEach(function (item, i) {
      var x = xAt(i), y = yAt(item.pallorIndex);
      ctx.fillStyle = tierColor(item.tier);
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  /* ---------------- Toast ---------------- */
  var toastTimer = null;
  function showToast(msg) {
    var t = document.getElementById("toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2600);
  }

  /* ---------------- Printable / exportable report ---------------- */
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  var REPORT_STYLE =
    "body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#251f1a;max-width:640px;margin:24px auto;padding:0 20px;}" +
    "h1{font-size:1.3rem;margin-bottom:2px;}" +
    "p.sub{color:#6b5f56;margin-top:0;font-size:0.85rem;}" +
    "table{width:100%;border-collapse:collapse;margin:14px 0;}" +
    "th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #e7ddd0;font-size:0.88rem;}" +
    "th{color:#6b5f56;font-weight:600;}" +
    ".notice{background:#fbe0da;border:1px solid #a32f22;border-radius:8px;padding:10px 14px;font-size:0.85rem;margin:14px 0;}" +
    ".disclaimer{background:#f5ecdb;border-radius:8px;padding:12px 14px;font-size:0.82rem;margin-top:20px;}" +
    ".hb{border:1px solid #e7ddd0;border-radius:10px;padding:10px 14px;margin:14px 0;}.hb h2{font-size:0.95rem;margin:0 0 4px;}.hb .big{font-size:1.5rem;font-weight:800;margin:0;}.hb .warn{color:#a32f22;font-size:0.82rem;}" +
    ".qr{text-align:center;margin:16px 0;}.qr svg{width:160px;height:160px;}" +
    "@media print{ .no-print{ display:none; } }";

  function openReportWindow(title, bodyHtml) {
    var html = "<!doctype html><html><head><meta charset='utf-8'><title>" + escapeHtml(title) +
      "</title><style>" + REPORT_STYLE + "</style></head><body>" + bodyHtml +
      "<p class='no-print'><button onclick='window.print()'>Print / Save as PDF</button></p></body></html>";
    var win = null;
    try {
      win = window.open("", "_blank");
    } catch (e) {
      win = null;
    }
    if (!win) {
      showToast(I18N.t("toast.reportPopupBlocked"));
      return;
    }
    try {
      win.document.open();
      win.document.write(html);
      win.document.close();
      setTimeout(function () {
        try { win.focus(); win.print(); } catch (e2) { /* non-fatal: user can still use the on-page print button */ }
      }, 300);
    } catch (e) {
      showToast(I18N.t("toast.reportFailed"));
    }
  }

  var exportResultBtn = document.getElementById("exportResultBtn");
  if (exportResultBtn) {
    exportResultBtn.addEventListener("click", function () {
      if (!lastAnalysis) { showToast(I18N.t("toast.exportRunFirst")); return; }
      var mode = lastAnalysis.mode || "conjunctiva";
      var profile = loadProfile();
      var cls = mode === "sclera" ? classifyJaundice(lastAnalysis.b, lastAnalysis) : classify(lastAnalysis.pallorIndex, profile, lastAnalysis);
      var summary = window.Features ? Features.getLastSummary() : null; // same numbers the result screen showed
      var reportOpts = Object.assign({
        dateIso: new Date().toISOString(), mode: mode, tierLabel: cls.label,
        pallorIndex: lastAnalysis.pallorIndex, flagged: lastWasFlagged
      }, summary ? { hbRange: summary.hbRange, thresholdHb: summary.thresholdHb, hbRelation: summary.hbRelation, confidence: summary.confidence } : {});
      reportOpts.tierLabel = cls.label;
      var qr = Report.makeQrSvg(Report.buildShareSummary(Object.assign({}, reportOpts, { tierLabel: Report.tierEnglish(cls.tier, mode) })));
      var body = Report.buildReportHtml(reportOpts, qr) +
        "<p>" + escapeHtml(cls.sub) + "</p>";
      openReportWindow("AnemiaCheck result", body);
    });
  }

  var exportHistoryBtn = document.getElementById("exportHistoryBtn");
  if (exportHistoryBtn) {
    exportHistoryBtn.addEventListener("click", function () {
      var list = loadHistory();
      var rows = list.map(function (item) {
        var d = new Date(item.date);
        var dateText = isNaN(d.getTime()) ? "Unknown date" : d.toLocaleDateString();
        var pallorText = (typeof item.pallorIndex === "number" && !isNaN(item.pallorIndex)) ? item.pallorIndex.toFixed(1) : "—";
        return "<tr><td>" + escapeHtml(dateText) + "</td><td>" + escapeHtml(item.label || "Result") + "</td>" +
          "<td>" + escapeHtml(item.mode === "sclera" ? "Jaundice" : "Pallor") + "</td>" +
          "<td>" + pallorText + "</td><td>" + (item.flagged ? "Low-confidence" : "") + "</td></tr>";
      }).join("");
      var body =
        "<h1>AnemiaCheck history report</h1>" +
        "<p class='sub'>Generated " + escapeHtml(new Date().toLocaleString()) + " · " + list.length + " screening(s)</p>" +
        (list.length
          ? "<table><tr><th>Date</th><th>Result</th><th>Type</th><th>Pallor Index</th><th>Flag</th></tr>" + rows + "</table>"
          : "<p>No screenings saved yet.</p>") +
        "<div class='disclaimer'><strong>Not a diagnosis.</strong> This is a history of results from a student-built screening heuristic (AnemiaCheck), not a validated medical device. Please discuss these results with a qualified clinician.</div>";
      openReportWindow("AnemiaCheck history", body);
    });
  }

  // CSV export — a plain, spreadsheet-friendly companion to the printable
  // PDF-style report above. Useful for anyone who wants to chart their own
  // history in Excel/Sheets, or hand raw numbers to a clinician rather than
  // a formatted page.
  var exportCsvBtn = document.getElementById("exportCsvBtn");
  if (exportCsvBtn) {
    exportCsvBtn.addEventListener("click", function () {
      var list = loadHistory();
      if (!list.length) { showToast(I18N.t("toast.csvEmpty")); return; }
      var csv = DataSafety.historyToCsv(list);
      var blob = new Blob([csv], { type: "text/csv" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "anemiacheck-history-" + new Date().toISOString().slice(0, 10) + ".csv";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      showToast(I18N.t("toast.csvExported"));
    });
  }

  // Share result — Web Share API where supported (most mobile browsers),
  // so a result can go straight to a messaging app or a doctor's contact
  // card without the export-then-manually-attach detour. Falls back to a
  // toast pointing at Export report on unsupported browsers (mainly desktop
  // Firefox/older Safari) rather than failing silently.
  var shareResultBtn = document.getElementById("shareResultBtn");
  if (shareResultBtn) {
    shareResultBtn.addEventListener("click", function () {
      if (!lastAnalysis) { showToast(I18N.t("toast.exportRunFirst")); return; }
      if (!navigator.share) { showToast(I18N.t("toast.shareUnsupported")); return; }
      var mode = lastAnalysis.mode || "conjunctiva";
      var profile = loadProfile();
      var cls = mode === "sclera" ? classifyJaundice(lastAnalysis.b, lastAnalysis) : classify(lastAnalysis.pallorIndex, profile, lastAnalysis);
      var text = I18N.t("app.name") + ": " + cls.label +
        (mode === "sclera" ? " (" + I18N.t("result.metricJaundice") + " " + lastAnalysis.b.toFixed(1) + ")"
                            : " (" + I18N.t("result.metricPallor") + " " + lastAnalysis.pallorIndex.toFixed(1) + ")") +
        " — " + I18N.t("home.disclaimerStrong");
      navigator.share({ title: I18N.t("app.name"), text: text }).catch(function () {
        /* user cancelled the native share sheet — not an error */
      });
    });
  }

  /* ---------------- Nearby lab finder ---------------- */
  var findLabBtn = document.getElementById("findLabBtn");
  if (findLabBtn) {
    findLabBtn.addEventListener("click", function () {
      if (!("geolocation" in navigator)) {
        showToast(I18N.t("toast.locationUnsupported"));
        return;
      }
      showToast(I18N.t("toast.locationFinding"));
      navigator.geolocation.getCurrentPosition(
        function (pos) {
          var lat = pos.coords.latitude, lng = pos.coords.longitude;
          var url = "https://www.google.com/maps/search/blood+test+lab+near+me/@" + lat + "," + lng + ",14z";
          try {
            var win = window.open(url, "_blank");
            if (!win) showToast(I18N.t("toast.locationPopupBlocked"));
          } catch (e) {
            showToast(I18N.t("toast.locationPopupBlocked"));
          }
        },
        function () {
          showToast(I18N.t("toast.locationDenied"));
        },
        { timeout: 8000, maximumAge: 300000 }
      );
    });
  }

  /* ---------------- PWA install prompt ---------------- */
  var deferredInstallPrompt = null;
  var installBtn = document.getElementById("installBtn");

  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault();
    deferredInstallPrompt = e;
    installBtn.hidden = false;
  });

  installBtn.addEventListener("click", function () {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    deferredInstallPrompt.userChoice.finally(function () {
      deferredInstallPrompt = null;
      installBtn.hidden = true;
    });
  });

  window.addEventListener("appinstalled", function () {
    installBtn.hidden = true;
    showToast(I18N.t("toast.installed"));
  });

  /* ---------------- Notifications (local reminder) ---------------- */
  var notifBtn = document.getElementById("notifBtn");
  var REMINDER_KEY = "anemiacheck.reminder.enabled";

  function refreshNotifBtn() {
    var enabled = localStorage.getItem(REMINDER_KEY) === "1";
    if (!("Notification" in window)) {
      notifBtn.textContent = I18N.t("profile.notifUnsupported");
      notifBtn.disabled = true;
      return;
    }
    notifBtn.textContent = I18N.t(enabled ? "profile.notifEnabled" : "profile.notifEnable");
  }

  notifBtn.addEventListener("click", function () {
    if (!("Notification" in window)) return;
    Notification.requestPermission().then(function (perm) {
      if (perm === "granted") {
        localStorage.setItem(REMINDER_KEY, "1");
        showToast(I18N.t("toast.remindersEnabled"));
        scheduleLocalReminderCheck();
        try {
          new Notification("AnemiaCheck", { body: "Reminders are on — we'll nudge you weekly to run a quick screening.", icon: "icons/icon-192.png" });
        } catch (e) { /* some browsers require SW-based notifications; ignore */ }
      } else {
        showToast(I18N.t("toast.permissionNotGranted"));
      }
      refreshNotifBtn();
    });
  });

  // Lightweight client-side reminder: while the app is open, check once a
  // day whether 7+ days have passed since the last screening and nudge.
  // (True background push requires a server + VAPID keys — see README for
  // the production upgrade path.)
  function scheduleLocalReminderCheck() {
    checkReminderDue();
    setInterval(checkReminderDue, 60 * 60 * 1000); // hourly check while open
  }

  function checkReminderDue() {
    if (localStorage.getItem(REMINDER_KEY) !== "1") return;
    if (Notification.permission !== "granted") return;
    var list = loadHistory();
    var last = list[0] ? new Date(list[0].date) : null;
    var daysSince = last ? (Date.now() - last.getTime()) / 86400000 : Infinity;
    if (daysSince >= 7) {
      try {
        new Notification("Time for your weekly screening", {
          body: "It's been a week since your last AnemiaCheck screening.",
          icon: "icons/icon-192.png"
        });
      } catch (e) { /* ignore */ }
    }
  }

  refreshNotifBtn();
  if (localStorage.getItem(REMINDER_KEY) === "1" && "Notification" in window && Notification.permission === "granted") {
    scheduleLocalReminderCheck();
  }

  /* ---------------- Diagnostics ----------------
     A quick, honest read-out of what this browser/device actually supports
     — useful for a capstone demo (screenshot this) and for a real user
     troubleshooting "why doesn't X work on my phone" without needing a
     backend or logging service. Every check is a pure client-side feature
     test; nothing here is sent anywhere. */
  function renderDiagnostics() {
    var list = document.getElementById("diagList");
    if (!list) return;
    var rows = [
      { key: "diag.camera", ok: !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) },
      { key: "diag.lock", ok: AppLock.isSupported },
      { key: "diag.share", ok: !!navigator.share },
      { key: "diag.storage", ok: (function () { try { localStorage.setItem("__t", "1"); localStorage.removeItem("__t"); return true; } catch (e) { return false; } })() },
      { key: "diag.serviceWorker", ok: "serviceWorker" in navigator },
      { key: "diag.calibration", ok: !!loadCalibration() },
      { key: "diag.language", ok: true, valueText: I18N.getLang().toUpperCase() },
      { key: "diag.historyCount", ok: true, valueText: String(loadHistory().length) }
    ];
    list.innerHTML = rows.map(function (r) {
      var valueHtml = r.valueText !== undefined
        ? escapeHtml(r.valueText)
        : ("<span class=\"diag-val " + (r.ok ? "diag-ok" : "diag-bad") + "\">" + I18N.t(r.ok ? "diag.yes" : "diag.no") + "</span>");
      return "<div class=\"diag-row\"><span class=\"diag-key\">" + escapeHtml(I18N.t(r.key)) + "</span>" +
        (r.valueText !== undefined ? "<span class=\"diag-val\">" + valueHtml + "</span>" : valueHtml) + "</div>";
    }).join("");
  }

  /* ---------------- Language selector ---------------- */
  var langSelectEl = document.getElementById("langSelect");
  if (langSelectEl) {
    I18N.getSupportedLangs().forEach(function (lang) {
      var opt = document.createElement("option");
      opt.value = lang.code;
      opt.textContent = lang.native;
      langSelectEl.appendChild(opt);
    });
    langSelectEl.value = I18N.getLang();
    langSelectEl.addEventListener("change", function () {
      I18N.setLang(langSelectEl.value);
      refreshAllTranslatedUI();
    });
  }

  // Re-run every piece of UI that renders text dynamically (i.e. not just
  // a static data-i18n attribute) so a language switch takes effect
  // everywhere immediately, without a page reload.
  function refreshAllTranslatedUI() {
    I18N.applyTranslations();
    populateHowToRead();
    setCaptureMode(shotFlow.mode);
    updateShotProgressLabel();
    refreshCalibrationUI();
    refreshNotifBtn();
    AppLock.refreshUI();
    refreshBaselineUI();
    if (window.Features) Features.refresh();
    if (langSelectEl) langSelectEl.value = I18N.getLang();
    var activeScreen = screens.filter(function (s) { return !s.hidden; })[0];
    var activeName = activeScreen ? activeScreen.id.replace("screen-", "") : "";
    if (activeName === "history") renderHistory();
    if (activeName === "about") renderDiagnostics();
    if (activeName === "result" && lastAnalysis && lastCanvas) renderResult(lastAnalysis, lastCanvas, lastWasFlagged);
  }

  // The "How to read this" notice has a link in the middle of a sentence —
  // rebuilding it with innerHTML on every translation would destroy the
  // <a> element's structure and risk losing its data-nav handler, so
  // instead the sentence is split on the literal "{{link}}" token (the
  // template is fetched WITHOUT vars, so the token is left un-interpolated)
  // and poured into two static spans either side of a persistent <a>.
  function populateHowToRead() {
    var beforeEl = document.getElementById("howToReadBefore");
    var afterEl = document.getElementById("howToReadAfter");
    if (!beforeEl || !afterEl) return;
    var template = I18N.t("result.howToReadBody");
    var parts = template.split("{{link}}");
    beforeEl.textContent = parts[0] || "";
    afterEl.textContent = parts[1] || "";
  }

  /* ---------------- Service worker ---------------- */
  var swRegistration = null;
  var updateBannerEl = document.getElementById("updateBanner");

  function showUpdateBanner(worker) {
    if (!updateBannerEl) return;
    updateBannerEl.hidden = false;
    updateBannerEl.onclick = function () {
      worker.postMessage({ type: "SKIP_WAITING" });
    };
  }

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").then(function (reg) {
        swRegistration = reg;

        // A worker may already be waiting from a previous visit (e.g. the
        // page was closed before the user tapped "update").
        if (reg.waiting && navigator.serviceWorker.controller) {
          showUpdateBanner(reg.waiting);
        }

        reg.addEventListener("updatefound", function () {
          var newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener("statechange", function () {
            if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
              // controller already exists => this is an update, not the
              // very first install, so it's safe to prompt.
              showUpdateBanner(newWorker);
            }
          });
        });
      }).catch(function () {
        // registration can fail on http (non-secure) origins during local dev — non-fatal
      });

      var reloadedForUpdate = false;
      navigator.serviceWorker.addEventListener("controllerchange", function () {
        if (reloadedForUpdate) return;
        reloadedForUpdate = true;
        window.location.reload();
      });
    });
  }

  /* ---------------- Init ---------------- */
  I18N.applyTranslations();
  populateHowToRead();
  if (window.Features) Features.init({ getMode: function () { return shotFlow.mode; }, showToast: showToast });
  AppLock.bootUnlock(function () { showScreen("home"); });
})();
