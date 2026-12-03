/* =========================================================
   AnemiaCheck — eye-detect.js

   Automatic eye finding for the capture screen.
     - Pure geometry (unit-tested): turn MediaPipe face-mesh landmarks into
       a pixel crop box around the lower eyelid, and give framing advice.
     - Detector loader (browser only): lazily loads the locally-bundled
       MediaPipe Face Landmarker (vendor/mediapipe/) — no network request to
       any third party, works offline once cached, and every frame is
       processed on-device.

   Honest limit: a face mesh needs enough of the face in view. In a very
   close-up eyelid shot detection can fail; the app then keeps the manual
   oval guide, so detection only ever *adds* convenience, never blocks use.

   Works as a plain global (window.EyeDetect) and as a CommonJS module.
========================================================= */
(function (root) {
  "use strict";

  // MediaPipe Face Mesh lower-eyelid landmark indices (subject's right / left eye).
  var RIGHT_LOWER_LID = [33, 7, 163, 144, 145, 153, 154, 155, 133];
  var LEFT_LOWER_LID = [362, 382, 381, 380, 374, 373, 390, 249, 263];

  var MIN_AREA_FRACTION = 0.02;
  var MAX_AREA_FRACTION = 0.5;

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  // Pixel box around the lower lid, extended downward to take in the
  // conjunctiva. Returns null if landmarks are missing or the lid is degenerate.
  function eyeRegionFromLandmarks(pts, w, h, side) {
    if (!pts || pts.length < 468) return null;
    var idx = side === "left" ? LEFT_LOWER_LID : RIGHT_LOWER_LID;
    var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (var i = 0; i < idx.length; i++) {
      var p = pts[idx[i]];
      if (!p || !isFinite(p.x) || !isFinite(p.y)) return null;
      var px = p.x * w, py = p.y * h;
      if (px < minX) minX = px; if (px > maxX) maxX = px;
      if (py < minY) minY = py; if (py > maxY) maxY = py;
    }
    var lidW = maxX - minX;
    if (lidW < 2) return null;
    var padX = lidW * 0.25;
    var x0 = clamp(minX - padX, 0, w);
    var x1 = clamp(maxX + padX, 0, w);
    var y0 = clamp(minY - lidW * 0.1, 0, h);
    var y1 = clamp(maxY + lidW * 0.7, 0, h);
    if (x1 - x0 < 2 || y1 - y0 < 2) return null;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  function pickBestRegion(a, b) {
    if (!a) return b || null;
    if (!b) return a;
    return (b.w * b.h > a.w * a.h) ? b : a;
  }

  // "noEye" | "moveCloser" | "moveBack" | "good"
  function framingAdvice(box, w, h) {
    if (!box) return "noEye";
    var frac = (box.w * box.h) / (w * h);
    if (frac < MIN_AREA_FRACTION) return "moveCloser";
    if (frac > MAX_AREA_FRACTION) return "moveBack";
    return "good";
  }

  /* ---------------- Browser-only detector ---------------- */
  function absolute(path) {
    return new URL(path, document.baseURI).href;
  }

  // Some static hosts / dev servers serve .mjs with a non-JavaScript MIME type,
  // which makes a direct import() fail. Retry through a Blob with the right type.
  function importBundle() {
    var url = absolute("vendor/mediapipe/vision_bundle.mjs");
    return import(url).catch(function (firstErr) {
      return fetch(url).then(function (r) {
        if (!r.ok) throw new Error("bundle HTTP " + r.status);
        return r.text();
      }).then(function (code) {
        var blobUrl = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
        return import(blobUrl).then(function (m) { URL.revokeObjectURL(blobUrl); return m; });
      }).catch(function (e) { e.firstError = firstErr; throw e; });
    });
  }

  // Resolves to { detect(video, timestampMs) -> landmarks | null, close() }.
  // Rejects if the model cannot load (offline & uncached, old browser, ...).
  function loadDetector() {
    return importBundle().then(function (mod) {
      return mod.FilesetResolver.forVisionTasks(absolute("vendor/mediapipe/wasm")).then(function (fileset) {
        function make(delegate) {
          return mod.FaceLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: absolute("vendor/mediapipe/face_landmarker.task"), delegate: delegate },
            runningMode: "VIDEO",
            numFaces: 1
          });
        }
        return make("GPU").catch(function () { return make("CPU"); });
      });
    }).then(function (landmarker) {
      var lastTs = -1;
      return {
        detect: function (video, nowMs) {
          var ts = Math.max(nowMs, lastTs + 1); // MediaPipe requires strictly increasing timestamps
          lastTs = ts;
          var res = landmarker.detectForVideo(video, ts);
          return res && res.faceLandmarks && res.faceLandmarks[0] ? res.faceLandmarks[0] : null;
        },
        close: function () { try { landmarker.close(); } catch (e) { /* already closed */ } }
      };
    });
  }

  var EyeDetect = {
    RIGHT_LOWER_LID: RIGHT_LOWER_LID,
    LEFT_LOWER_LID: LEFT_LOWER_LID,
    eyeRegionFromLandmarks: eyeRegionFromLandmarks,
    pickBestRegion: pickBestRegion,
    framingAdvice: framingAdvice,
    loadDetector: loadDetector,
    lastError: ""
  };

  if (typeof module !== "undefined" && module.exports) module.exports = EyeDetect;
  else root.EyeDetect = EyeDetect;
})(typeof window !== "undefined" ? window : this);
