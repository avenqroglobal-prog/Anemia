/* AnemiaCheck service worker — app-shell caching for offline + installability. */
var CACHE_NAME = "anemiacheck-v10";
// Large offline detection assets: cached best-effort so a slow network can't block install.
var HEAVY_ASSETS = [
  "./vendor/mediapipe/vision_bundle.mjs",
  "./vendor/mediapipe/wasm/vision_wasm_internal.js",
  "./vendor/mediapipe/wasm/vision_wasm_internal.wasm",
  "./vendor/mediapipe/face_landmarker.task"
];
var APP_SHELL = [
  "./",
  "./index.html",
  "./css/styles.css",
  "./js/i18n.js",
  "./js/color-engine.js",
  "./js/prefs.js",
  "./js/data-safety.js",
  "./js/hb-estimate.js",
  "./js/eye-detect.js",
  "./js/voice.js",
  "./js/report.js",
  "./js/features.js",
  "./vendor/qrcode/qrcode.js",
  "./js/lock-crypto.js",
  "./js/app-lock.js",
  "./js/app.js",
  "./manifest.json",
  "./offline.html",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-192.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(APP_SHELL).then(function () {
        return Promise.all(HEAVY_ASSETS.map(function (u) { return cache.add(u).catch(function () {}); }));
      });
    })
    // Deliberately no self.skipWaiting() here: a new SW should wait until
    // the page explicitly asks it to take over (see the "update available"
    // banner in app.js), not swap the app shell out from under someone
    // mid-screening. The page tells this worker to skip waiting via
    // postMessage once the user taps the banner.
  );
});

self.addEventListener("message", function (event) {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return k !== CACHE_NAME; })
            .map(function (k) { return caches.delete(k); })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

// Network-first for navigation requests (so updates show up quickly),
// falling back to the cached shell / offline page when there's no connection.
// Cache-first for static assets (css/js/icons) for speed.
self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req).catch(function () {
        return caches.match("./index.html").then(function (cached) {
          return cached || caches.match("./offline.html");
        });
      })
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(function (cached) {
      return cached || fetch(req).then(function (res) {
        // opportunistically cache same-origin assets fetched after install
        if (res && res.status === 200 && req.url.indexOf(self.location.origin) === 0) {
          var resClone = res.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(req, resClone); });
        }
        return res;
      }).catch(function () {
        return caches.match("./offline.html");
      });
    })
  );
});
