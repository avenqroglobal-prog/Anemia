# Vendored third-party files

Bundled locally so the app works fully offline and sends nothing to a CDN.

| Path | What | Licence |
|------|------|---------|
| `mediapipe/vision_bundle.mjs`, `mediapipe/wasm/*` | MediaPipe Tasks Vision (`@mediapipe/tasks-vision`) runtime | Apache-2.0 |
| `mediapipe/face_landmarker.task` | MediaPipe Face Landmarker model (Google) | Apache-2.0 |
| `qrcode/qrcode.js` | `qrcode-generator` by Kazuhiko Arase | MIT |

Used only for on-device eye-region detection and for drawing the share QR code.
To upgrade, replace the files with a newer release of the same packages and bump `CACHE_NAME` in `sw.js`.
