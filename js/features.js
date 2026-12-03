/* =========================================================
   AnemiaCheck — features.js

   UI wiring for the v2 features, kept out of app.js on purpose:
     - display & accessibility preferences (Prefs)
     - automatic eye detection overlay (EyeDetect)
     - result gauge + illustrative haemoglobin card (HbEstimate)
     - QR summary modal (Report)
     - spoken guidance (Voice)
     - haemoglobin trend chart on the History screen

   app.js calls the hooks exposed on window.Features at well-defined
   moments (camera start/stop, result rendered, history rendered); this
   file never reaches into app.js internals.
========================================================= */
(function () {
  "use strict";

  var deps = { getMode: function () { return "conjunctiva"; }, showToast: function () {}, getLang: function () { return "en"; } };
  var prefs = Prefs.loadPrefs();
  Prefs.applyPrefs(prefs, document.documentElement);

  function byId(id) { return document.getElementById(id); }
  function t(key, vars) { return I18N.t(key, vars); }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function lang() { return I18N.getLang(); }

  /* ======================= Preferences UI ======================= */
  function syncPrefsUi() {
    [["prefTheme", prefs.theme], ["prefSize", prefs.textSize]].forEach(function (pair) {
      var group = byId(pair[0]);
      if (!group) return;
      Array.prototype.forEach.call(group.querySelectorAll("button"), function (b) {
        b.setAttribute("aria-pressed", b.getAttribute("data-value") === pair[1] ? "true" : "false");
      });
    });
    [["prefVoice", "voice"], ["prefAutoDetect", "autoDetect"], ["prefReduceMotion", "reduceMotion"], ["prefContrast", "highContrast"]]
      .forEach(function (p) { var el = byId(p[0]); if (el) el.checked = !!prefs[p[1]]; });
  }

  function updatePrefs(patch) {
    prefs = Prefs.sanitizePrefs(Object.assign({}, prefs, patch));
    Prefs.savePrefs(prefs);
    Prefs.applyPrefs(prefs, document.documentElement);
    syncPrefsUi();
    refreshVoiceButtons();
    if (!prefs.voice) Voice.stop();
  }

  function wirePrefs() {
    [["prefTheme", "theme"], ["prefSize", "textSize"]].forEach(function (pair) {
      var group = byId(pair[0]);
      if (!group) return;
      group.addEventListener("click", function (e) {
        var b = e.target.closest("button[data-value]");
        if (!b) return;
        var patch = {}; patch[pair[1]] = b.getAttribute("data-value");
        updatePrefs(patch);
      });
    });
    [["prefVoice", "voice"], ["prefAutoDetect", "autoDetect"], ["prefReduceMotion", "reduceMotion"], ["prefContrast", "highContrast"]]
      .forEach(function (p) {
        var el = byId(p[0]);
        if (!el) return;
        el.addEventListener("change", function () {
          var patch = {}; patch[p[1]] = el.checked;
          updatePrefs(patch);
          if (p[1] === "voice" && el.checked && !Voice.canSpeak(lang())) deps.showToast(t("voice.unavailable"));
          if (p[1] === "autoDetect") detection.restart();
        });
      });
    syncPrefsUi();
  }

  /* ======================= Voice ======================= */
  function speak(text) {
    if (!Voice.speak(text, lang())) deps.showToast(t("voice.unavailable"));
  }

  function refreshVoiceButtons() {
    var can = Voice.isSupported() && Voice.canSpeak(lang());
    ["tipSpeakBtn", "speakResultBtn"].forEach(function (id) { var b = byId(id); if (b) b.hidden = !can; });
  }
  if (Voice.isSupported() && window.speechSynthesis.addEventListener) {
    window.speechSynthesis.addEventListener("voiceschanged", refreshVoiceButtons);
  }

  /* ======================= Eye detection ======================= */
  var detection = (function () {
    var detector = null, state = "idle"; // idle | loading | ready | failed
    var timer = null, video = null, retryOnNext = true;
    var region = null, regionAt = 0, lastAdvice = "", lastSpokenAt = 0;
    var overlay = byId("eyeOverlay"), chip = byId("detectChip");
    var ADVICE_KEY = { noEye: "detect.noEye", moveCloser: "detect.moveCloser", moveBack: "detect.moveBack", good: "detect.good" };

    function setChip(text, cls) {
      if (!chip) return;
      if (!text) { chip.hidden = true; return; }
      chip.hidden = false;
      chip.textContent = text;
      chip.className = "detect-chip" + (cls ? " " + cls : "");
    }

    function clearOverlay() {
      if (!overlay) return;
      overlay.getContext("2d").clearRect(0, 0, overlay.width, overlay.height);
    }

    function draw(box, advice) {
      if (!overlay || !video || !video.videoWidth) return;
      var S = overlay.clientWidth || 300, dpr = window.devicePixelRatio || 1;
      var px = Math.round(S * dpr);
      if (overlay.width !== px) { overlay.width = px; overlay.height = px; }
      var ctx = overlay.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, S, S);
      if (!box) return;
      var vw = video.videoWidth, vh = video.videoHeight, scale = S / Math.min(vw, vh);
      var offX = (S - vw * scale) / 2, offY = (S - vh * scale) / 2;
      var x = box.x * scale + offX, y = box.y * scale + offY, w = box.w * scale, h = box.h * scale;
      var color = advice === "good" ? "#2dd4bf" : "#fbbf24";
      ctx.lineWidth = 2.5; ctx.strokeStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 12;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, w, h, 14); else ctx.rect(x, y, w, h);
      ctx.stroke();
    }

    function stopLoop() { if (timer) { clearInterval(timer); timer = null; } }

    function tick() {
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      if (deps.getMode() !== "conjunctiva") { region = null; clearOverlay(); setChip(""); return; }
      var pts;
      try { pts = detector.detect(video, performance.now()); } catch (e) { pts = null; }
      var vw = video.videoWidth, vh = video.videoHeight;
      var best = pts ? EyeDetect.pickBestRegion(
        EyeDetect.eyeRegionFromLandmarks(pts, vw, vh, "right"),
        EyeDetect.eyeRegionFromLandmarks(pts, vw, vh, "left")) : null;
      var advice = EyeDetect.framingAdvice(best, vw, vh);
      region = advice === "good" ? best : null;
      regionAt = Date.now();
      draw(best, advice);
      var text = t(ADVICE_KEY[advice]);
      setChip(text, advice === "good" ? "found" : "adjust");
      if (advice !== lastAdvice) {
        lastAdvice = advice;
        if (prefs.voice && advice !== "noEye" && Date.now() - lastSpokenAt > 2500) { lastSpokenAt = Date.now(); Voice.speak(text, lang()); }
      }
    }

    function begin() {
      stopLoop();
      if (state === "failed" && prefs.autoDetect && retryOnNext) { state = "idle"; retryOnNext = false; }
      if (!prefs.autoDetect || !video) { setChip(""); clearOverlay(); return; }
      if (state === "failed") { setChip(t("detect.unavailable"), "adjust"); return; }
      if (state === "ready") { timer = setInterval(tick, 140); return; }
      if (state === "loading") return;
      state = "loading";
      setChip(t("detect.loading"));
      EyeDetect.loadDetector().then(function (d) {
        detector = d; state = "ready";
        if (video) begin();
      }, function (err) {
        state = "failed";
        EyeDetect.lastError = String((err && err.message) || err);
        if (window.console && console.warn) console.warn("Eye detector unavailable:", err);
        if (chip) chip.title = EyeDetect.lastError;
        setChip(t("detect.unavailable"), "adjust");
      });
    }

    return {
      start: function (v) { video = v; lastAdvice = ""; begin(); },
      stop: function () { stopLoop(); Voice.stop(); retryOnNext = true; video = null; region = null; setChip(""); clearOverlay(); },
      restart: function () { if (video) { region = null; begin(); } else { setChip(""); } },
      // video-pixel box of a fresh, well-framed eye, else null (=> manual oval)
      current: function () { return (region && Date.now() - regionAt < 1200) ? region : null; }
    };
  })();

  /* ======================= Result extras ======================= */
  var GAUGE_CIRC = 326.7;
  var HB_MIN = 4, HB_MAX = 16;
  var lastResultCtx = null;

  function hbPct(v) { return clamp((v - HB_MIN) / (HB_MAX - HB_MIN), 0, 1) * 100; }

  function computeHb(ctx) {
    if (ctx.mode === "sclera") return null;
    var est = HbEstimate.estimateHb(ctx.result.pallorIndex, ctx.confidenceLevel);
    if (!est) return null;
    var threshold = HbEstimate.whoThresholdHb(ctx.profile);
    return { est: est, threshold: threshold, relation: HbEstimate.classifyAgainstThreshold(est, threshold) };
  }

  function renderGauge(ctx) {
    var gauge = byId("gauge"), fill = byId("gaugeFill"), val = byId("gaugeValue");
    if (!gauge || !fill || !val) return;
    var isSclera = ctx.mode === "sclera";
    var v = isSclera ? ctx.result.b : ctx.result.pallorIndex;
    var frac = isSclera ? clamp(v / 30, 0, 1) : clamp((v - 10) / 50, 0, 1);
    gauge.className = "gauge tier-" + ctx.cls.tier;
    val.textContent = v.toFixed(0);
    fill.setAttribute("stroke-dasharray", "0 " + GAUGE_CIRC);
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { fill.setAttribute("stroke-dasharray", (frac * GAUGE_CIRC).toFixed(1) + " " + GAUGE_CIRC); });
    });
  }

  function renderHbCard(ctx) {
    var card = byId("hbCard");
    if (!card) return;
    var hb = computeHb(ctx);
    if (!hb) { card.hidden = true; return; }
    card.hidden = false;
    byId("hbLow").textContent = hb.est.low.toFixed(1);
    byId("hbHigh").textContent = hb.est.high.toFixed(1);
    var band = byId("hbBand");
    band.style.left = "0%"; band.style.width = "0%";
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        band.style.left = hbPct(hb.est.low) + "%";
        band.style.width = Math.max(2, hbPct(hb.est.high) - hbPct(hb.est.low)) + "%";
      });
    });
    byId("hbCutoffMark").style.left = hbPct(hb.threshold) + "%";
    var relKey = { above: "result.hbAbove", below: "result.hbBelow", overlaps: "result.hbOverlaps" }[hb.relation];
    byId("hbCutoffText").textContent = t("result.hbCutoff", { t: hb.threshold.toFixed(1) }) + " · " + t(relKey);
  }

  function onResultRendered(ctx) {
    lastResultCtx = ctx;
    renderGauge(ctx);
    renderHbCard(ctx);
    refreshVoiceButtons();
    if (prefs.voice) speak(resultSpeech(ctx));
  }

  function resultSpeech(ctx) {
    var parts = [t("voice.resultIntro"), ctx.cls.label + ".", ctx.cls.sub];
    var hb = computeHb(ctx);
    if (hb) parts.push(t("voice.hbSpoken", { lo: hb.est.low.toFixed(1), hi: hb.est.high.toFixed(1) }));
    return parts.join(" ");
  }

  function buildSummaryFor(ctx) {
    var hb = computeHb(ctx);
    return {
      dateIso: new Date().toISOString(), mode: ctx.mode,
      tierLabel: Report.tierEnglish(ctx.cls.tier, ctx.mode),
      pallorIndex: ctx.result.pallorIndex,
      hbRange: hb ? { low: hb.est.low, high: hb.est.high } : null,
      thresholdHb: hb ? hb.threshold : null, hbRelation: hb ? hb.relation : null,
      confidence: ctx.confidenceLevel, flagged: !!ctx.flagged
    };
  }

  /* ---- QR modal ---- */
  var qrModal = byId("qrModal");
  function closeQr() { if (qrModal) qrModal.hidden = true; var b = byId("qrBtn"); if (b) b.focus(); }
  function openQr() {
    if (!lastResultCtx) { deps.showToast(t("toast.exportRunFirst")); return; }
    var svg = Report.makeQrSvg(Report.buildShareSummary(buildSummaryFor(lastResultCtx)));
    if (!svg) { deps.showToast(t("result.qrUnavailable")); return; }
    byId("qrBox").innerHTML = svg; // markup produced by the bundled QR library from text only
    qrModal.hidden = false;
    byId("qrCloseBtn").focus();
  }

  /* ======================= History Hb chart ======================= */
  function drawHbChart(history, profile) {
    var card = byId("hbChartCard"), canvas = byId("hbChart");
    if (!card || !canvas) return;
    var series = HbEstimate.buildSeries(history, "medium");
    if (series.length < 1) { card.hidden = true; return; }
    card.hidden = false;
    var dpr = window.devicePixelRatio || 1, W = canvas.clientWidth || 300, H = 160;
    canvas.width = W * dpr; canvas.height = H * dpr;
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var cs = getComputedStyle(document.documentElement);
    var accent = cs.getPropertyValue("--accent").trim() || "#0d9488";
    var accent2 = cs.getPropertyValue("--accent-2").trim() || "#4f46e5";
    var grid = cs.getPropertyValue("--line").trim() || "#e1e6f0";
    var ink = cs.getPropertyValue("--ink-soft").trim() || "#55627a";
    var padL = 30, padR = 10, padT = 12, padB = 18, pw = W - padL - padR, ph = H - padT - padB;
    var yMin = 4, yMax = 17;
    function xAt(i) { return series.length === 1 ? padL + pw / 2 : padL + (pw * i) / (series.length - 1); }
    function yAt(v) { return padT + ph - ((v - yMin) / (yMax - yMin)) * ph; }

    ctx.font = "10px sans-serif"; ctx.textBaseline = "middle"; ctx.lineWidth = 1;
    [6, 9, 12, 15].forEach(function (g) {
      ctx.strokeStyle = grid; ctx.beginPath(); ctx.moveTo(padL, yAt(g)); ctx.lineTo(W - padR, yAt(g)); ctx.stroke();
      ctx.fillStyle = ink; ctx.fillText(String(g), 6, yAt(g));
    });
    var thr = HbEstimate.whoThresholdHb(profile);
    ctx.setLineDash([5, 4]); ctx.strokeStyle = "#e11d48"; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(padL, yAt(thr)); ctx.lineTo(W - padR, yAt(thr)); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = "#e11d48"; ctx.textAlign = "right"; ctx.fillText("WHO " + thr, W - padR, yAt(thr) - 7); ctx.textAlign = "left";

    ctx.beginPath();
    series.forEach(function (p, i) { var x = xAt(i), y = yAt(p.high); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    for (var i = series.length - 1; i >= 0; i--) ctx.lineTo(xAt(i), yAt(series[i].low));
    ctx.closePath(); ctx.fillStyle = accent2 + "33"; ctx.fill();

    ctx.strokeStyle = accent; ctx.lineWidth = 2.5; ctx.lineJoin = "round"; ctx.beginPath();
    series.forEach(function (p, i) { var x = xAt(i), y = yAt(p.hb); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.stroke();
    series.forEach(function (p, i) {
      ctx.fillStyle = p.flagged ? "#fbbf24" : accent; ctx.beginPath(); ctx.arc(xAt(i), yAt(p.hb), 4, 0, Math.PI * 2); ctx.fill();
    });
  }

  /* ======================= Wiring ======================= */
  function on(id, ev, fn) { var el = byId(id); if (el) el.addEventListener(ev, fn); }
  on("qrBtn", "click", openQr);
  on("qrCloseBtn", "click", closeQr);
  if (qrModal) {
    qrModal.addEventListener("click", function (e) { if (e.target === qrModal) closeQr(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !qrModal.hidden) closeQr(); });
  }
  on("speakResultBtn", "click", function () { if (lastResultCtx) speak(resultSpeech(lastResultCtx)); });
  on("tipSpeakBtn", "click", function () { speak(t("voice.captureTip")); });
  wirePrefs();
  refreshVoiceButtons();

  window.Features = {
    init: function (d) { deps = Object.assign(deps, d); },
    onCameraStarted: function (video) { detection.start(video); },
    onCameraStopped: function () { detection.stop(); },
    onCaptureShown: function () { refreshVoiceButtons(); if (prefs.voice) Voice.speak(t("voice.captureTip"), lang()); },
    onResultRendered: onResultRendered,
    onHistoryRendered: drawHbChart,
    currentRegion: detection.current,
    refresh: function () { refreshVoiceButtons(); syncPrefsUi(); },
    getPrefs: function () { return Object.assign({}, prefs); },
    buildSummaryFor: buildSummaryFor,
    getLastSummary: function () { return lastResultCtx ? buildSummaryFor(lastResultCtx) : null; }
  };
})();
