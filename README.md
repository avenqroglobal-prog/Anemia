# AnemiaCheck — Installable PWA (v2.0, premium UI + smart features)

A non-invasive anemia screening app: photograph the inner eyelid (conjunctiva),
get a colour-based pallor screening result, track results over time, and
install it to a phone home screen like a native app.

**Status: working and unit-tested** (78 assertion groups across 4 suites, see "What was tested"). Real-phone testing is still outstanding.
This is v1.3: it builds on v1.2 (multi-language + production features) and the v1.1 accuracy pass, adding safer backup restore, a stronger PIN lock and spreadsheet-safe export — see section 4c. v1.2 added a full
multi-language interface and a batch of production-readiness features (App
Lock, CSV export, Share, background-update handling, on-device Diagnostics)
— see section 4b for exactly what changed and why. Section 4a covers the
earlier v1.1 accuracy work, still fully in effect. It remains a *screening
aid*, not a diagnostic device — see `screen-about` in the app for the honest
limitations and the path to a clinically-validated v2.

---

## 1. Run it locally (2 minutes)

You need any static file server — a PWA's camera + install features require
`https://` or `http://localhost` (plain `http://<ip>` will NOT work).

**Option A — Python (already on most machines):**
```bash
python3 -m http.server 8080
```
Open `http://localhost:8080` in Chrome/Edge/Safari.

**Option B — Node:**
```bash
npx serve -l 8080
```

## 2. Try it on your phone

Local testing on a phone needs HTTPS. The fastest free way:

1. Push this folder to a GitHub repo (the app files sit at the repo root, so a static host can publish the repo as-is).
2. Enable **GitHub Pages** (Settings → Pages → deploy from branch) — free HTTPS
   URL in ~1 minute.
   — or —
   Drag-and-drop the folder onto **Netlify Drop** (app.netlify.com/drop) for
   an instant HTTPS URL, no account needed for a quick test.
3. Open that HTTPS URL on your phone in Chrome (Android) or Safari (iOS).
4. **Android/Chrome:** you'll see an "Install" button appear in the app's top
   bar (or the browser's own "Add to Home Screen" prompt) — tap it.
5. **iPhone/Safari:** Safari doesn't fire the automatic install prompt — tap
   the Share icon → "Add to Home Screen" manually. This is an Apple platform
   restriction, not a bug in this app; the `apple-touch-icon` and manifest
   are already set up correctly for this.

Once installed, it opens full-screen like a native app, works offline for
already-visited screens, and keeps your screening history on-device.

## 3. What was tested

Automated headless-browser and Node tests were run against this build before delivery:

- Nine Node suites, run them all with `for f in tests/*.test.js; do node $f || exit 1; done` (PowerShell: `Get-ChildItem tests/*.test.js | % { node $_.FullName }`):
  - New in v2.0: `hb-estimate` (12), `eye-detect` (6), `voice` (3), `report` (7), `prefs` (5).
  - `color-engine` (38 groups): LAB/HSV maths, trimmed mean, gray-world white balance, pallor scoring, tier classification, estimator agreement, baseline comparison, confidence scoring.
  - `i18n` (9 groups): translation lookup, fallback, and a key-coverage check across all five languages.
  - `data-safety` (21 groups): backup validation of untrusted input and CSV formula-injection protection.
  - `lock-crypto` (10 groups): salted PBKDF2 hashing, legacy-hash migration and attempt lockout.
- All app screens (Home, Capture, History, Profile, About) navigate with
  **zero console/page errors**.
- Full pipeline tested end-to-end: upload a clean synthetic eyelid-tone photo
  → colour analysis runs → result screen renders (badge, confidence pill,
  Pallor Index, L*, a*, ITA) with **High confidence** and no errors.
- Same pipeline re-tested with a synthetic photo containing a large glare
  patch: the Pallor Index came out identical (the outlier-rejection/trimmed-
  mean logic correctly discarded the glare pixels), while the confidence
  rating correctly dropped from High to Medium to reflect the lower-quality
  input — confirming the confidence system responds to real photo problems
  rather than just always reporting High.
- Backup/restore buttons confirmed present and wired up on the Profile screen.
- `manifest.json` is valid JSON and resolves; all icon files exist at the
  sizes declared.
- The service worker installs, activates, and takes control (`activated`
  state confirmed) with no errors; cache name bumped to `anemiacheck-v6` so
  installed users actually receive this update instead of a stale cache.
- Every `.js` file passes a Node syntax check.
- The tests above were written against the logic modules; the lock screen UI and the backup-import wiring in the browser were **not** exercised in an automated browser run for v1.3 — please click through Profile → App lock and Profile → Import backup once on a real device.

What real-device testing still needs your involvement (couldn't be verified
in this environment): actual camera permission flow on your phone's browser,
the native "Add to Home Screen" banner UI (varies by browser/OS version),
and Notification permission behaviour on iOS (iOS Safari only supports
notifications for installed PWAs on iOS 16.4+).

## 4. How the screening algorithm works today (v1)

No machine learning model is bundled yet — this v1 uses a transparent,
documented colour-analysis heuristic so the app is honest about what it
actually does:

1. You align your eyelid inside the on-screen oval guide and capture/upload
   a photo.
2. The app crops exactly the region shown inside that oval (pure `<canvas>`
   pixel math, done on-device — nothing is uploaded anywhere).
3. It converts the average colour of that region from sRGB → CIE **LAB**
   colour space (standard formulas, implemented in `js/color-engine.js`).
4. It computes:
   - **Individual Typology Angle (ITA)** — a published dermatology/vision-
     research metric for classifying photographed skin tone.
   - **Pallor Index** — a simple weighted combination of lightness (L*) and
     redness (a*): `pallorIndex = 0.6·L − 1.1·a`.
   v1.1+ also cross-checks the tier against two independent signals (HSV
   saturation and LAB chroma) and reports how many agree, and lets you mark a
   screening as your **personal baseline** so later results are compared with
   your own normal rather than only a population cutoff.
5. The Pallor Index is bucketed into three tiers (Looks typical / Mild
   pallor / Notable pallor) using placeholder thresholds.

**These thresholds are illustrative, not clinically validated.** They exist
so the app is fully functional end-to-end today. The in-app "About &
Roadmap" screen documents this explicitly to anyone using it.

## 4a. What changed in the v1.1 hardening pass

This pass targeted three concrete problems reported against the v1 build:
wrong risk tier on some photos, inconsistent results between repeat shots,
and unreliable behaviour on real phone cameras. Nothing about the underlying
approach changed (still a documented colour heuristic, still fully
on-device, still no backend) — the changes make that heuristic more rigorous
and more honest about its own reliability.

**Accuracy / consistency (`js/color-engine.js`, new file):**
- The colour math (sRGB→LAB, HSV, gray-world white balance, pallor scoring,
  classification) was pulled out of `app.js` into its own dependency-free
  module, so it can be unit-tested under plain Node — see
  `tests/color-engine.test.js` (26 assertions, run with
  `node tests/color-engine.test.js`).
- **Outlier-robust colour sampling:** pixels that are almost certainly not
  tissue colour (blown-out specular glare, or near-black eyelash/shadow
  pixels) are excluded before averaging, and what's left is combined with a
  **trimmed mean** (drops the extreme 5% at each end) instead of a plain
  average. A single cluster of glare or eyelash pixels can no longer swing
  the whole reading — this is the main fix for "same eye, different number".
- **Automatic white balance:** every captured frame now gets an automatic
  gray-world colour-cast correction estimated from the skin/background just
  outside the guide oval, blended with your optional manual calibration if
  you've set one. Reduces phone-to-phone and lighting-to-lighting drift
  without requiring the user to calibrate first.
- **Shot-consistency check:** the 3-shot sequence now measures the spread
  (standard deviation) between the three readings, not just their median. A
  high spread surfaces an explicit "shots didn't agree" notice instead of
  silently reporting the average as if it were reliable.
- **Confidence rating:** every result now ships with a High/Medium/Low
  confidence badge (and, when not High, the specific reasons) built from
  photo quality margins, shot agreement, and how close the result sits to a
  tier boundary — so a borderline reading is never presented with false
  precision.

**Real-phone camera reliability (`js/app.js`):**
- Camera constraints now request a higher, closer-to-square resolution and
  continuous autofocus where the browser supports it, with a graceful
  fallback to plain constraints for browsers that reject the advanced ones.
- A short warm-up window after the camera starts (shutter disabled, "Adjusting
  focus & exposure…" shown) gives autofocus/auto-exposure time to actually
  converge before the first shot is allowed — a common cause of a soft or
  off-colour first frame.
- A live framing/exposure meter under the viewfinder gives real-time
  "too dark / overexposed / looks good" feedback so problems are caught
  *before* the shutter, not only after a failed quality check.
- A flashlight (torch) toggle appears automatically on devices/browsers that
  support it, for low-light captures.

**Data durability (no backend, by design):** since this stays a fully
offline/local-first app (see section 5), losing the device or clearing
browser storage means losing your history — Profile now has an **Export
backup / Import backup** pair that reads/writes everything (profile,
history, calibration) as a single JSON file.

## 4b. What changed in the v1.2 pass (multi-language + production features)

Everything below is still fully offline/client-side — no backend, no
external service calls, nothing leaves the device. `tests/i18n.test.js`
covers the new translation engine (9 assertion groups); every one of the
224 translation keys is verified (in a scripted check, see below) to have a
non-empty string for all five languages before shipping.

**Multi-language interface (`js/i18n.js`, new file):**
- Full UI translation into **English, Hindi (हिन्दी), Telugu (తెలుగు),
  Tamil (தமிழ்), and Spanish (Español)** — every screen (Home, Capture,
  Result, History, Profile, Calibration, About, Diagnostics) and every
  dynamic label (toasts, confidence reasons, result tiers) is driven from
  one `STRINGS` table, not hardcoded English scattered through `app.js`.
- Switch language any time from **Profile → Language** — it applies
  instantly across the whole app (including the screen you're currently
  on), no reload required, and your choice is remembered on this device.
- Deliberately **not** translated: the About page's longer technical
  explanations (how the algorithm works, the production roadmap, the
  limitations list) and all medical safety notices stay in English, so
  nothing safety-critical is ever a machine/incomplete translation — this
  is stated explicitly in the app (About → "About the languages").
- A previously saved screening's result label stays in the language it was
  recorded in (history entries are frozen at save time, by design) — only
  the surrounding UI changes language.

**App Lock (`js/app.js`, Web Crypto):** screening history is health data
sitting in this browser's local storage — anyone who picks up an unlocked
phone can currently open the app and see it. Profile → **App lock** lets
you set a 4-digit PIN (hashed via the Web Crypto API before it ever
touches storage, checked entirely on-device; strengthened to salted PBKDF2 with a
lockout in v1.3, see 4c) that gates the app on launch.
It's a lightweight local gate, not a security vault, and hides itself
automatically on the rare origin without `crypto.subtle` support.

**CSV export (History screen):** alongside the existing full JSON backup,
**Export as CSV** gives you a spreadsheet-friendly file of your screening
history (date, mode, tier, pallor index/jaundice value, confidence) for
anyone who wants to chart it in Excel/Sheets or hand it to a clinician.

**Share result (Result screen):** a **Share result** button uses the
Web Share API to hand your tier/value off to whatever the phone's native
share sheet offers (Messages, WhatsApp, email, etc.), with a copy-to-toast
fallback on browsers that don't support it.

**Background update handling (`sw.js` + `js/app.js`):** the service worker
no longer force-activates a new version the instant it finishes
downloading — that used to risk swapping the app shell out from under
someone mid-screening. Now it waits; when an update has finished
downloading in the background, a small banner appears ("Update available —
tap to refresh") and the new version only takes over once you act on it.

**On-device Diagnostics (About screen):** a plain-language readout of what
this specific browser/device actually supports right now — camera access,
App Lock support, Share support, local storage, offline/service-worker
support, whether a colour calibration is saved, current language, and how
many screenings are saved — useful both for a demo/report screenshot and
for a real user troubleshooting "why doesn't X work on my phone" without
any logging or telemetry.

## 4c. What changed in the v1.3 pass (data safety + lock hardening)

A review of v1.2 found several robustness and honesty gaps. All are fixed
below; each fix is covered by tests unless noted.

- **Backup restore is now validated** (`js/data-safety.js`). A restored
  file used to be accepted if it merely had the right format tag. Now every
  history entry, the profile and the white-balance calibration are checked
  field by field: bad dates/tiers/modes are rejected, non-finite numbers
  become empty, labels are length-capped, unknown fields are stripped, a
  calibration outside 0.5–2.0 is ignored (an absurd factor would corrupt
  every later reading), files over 2 MB and backups from a newer app version
  are refused, and damaged entries are skipped with a count shown to you.
- **CSV export is formula-safe.** Text cells starting with `=`, `+`, `-`,
  `@` or a control character are prefixed so Excel/Sheets show them as text
  instead of running them. Real numbers (including negatives) are untouched.
- **PIN lock hardened** (`js/lock-crypto.js`, `js/app-lock.js`). The PIN is
  now salted and stretched with PBKDF2-SHA256 (150,000 iterations) instead of
  a single unsalted SHA-256; comparison is constant-time; five wrong PINs
  trigger an escalating, persisted lockout (30 s, doubling, capped at 15 min,
  surviving a page reload). An existing v1.2 PIN keeps working and is
  silently upgraded on the next successful unlock. The old Diagnostics label
  "App lock (encryption)" was misleading and now reads "App lock (PIN)".
- **Fixed: no way out of the lock screen.** Opening *Set up PIN* from
  Profile showed a full-screen keypad with no Cancel button. Profile flows now
  have one; the launch gate intentionally does not.
- **Thresholds centralised.** Every screening cutoff now lives in
  `ColorEngine.CUTOFFS` with `VALIDATED: false` (see "Clinical validation
  status" below) instead of being scattered as magic numbers.
- **`app.js` slimmed down.** The lock UI moved to `js/app-lock.js`; backup,
  CSV and profile sanitising moved to `js/data-safety.js`; two pass-through
  wrappers were removed. `app.js` is still ~1,900 lines — see "Known
  limitations".
- **Offline cache complete.** The service worker now precaches the new scripts
  and the maskable/Apple icons; cache bumped to `anemiacheck-v6`.

## 4d. What changed in v2.0 (premium UI + smart features)

- **Redesigned UI**: glass surfaces, aurora hero, animated gauge, light/dark/auto theme, floating mobile nav and desktop sidebar.
- **Auto eye detection**: MediaPipe Face Landmarker finds the lower eyelid and steers the analysis crop. It needs a visible face and falls back to the manual oval if detection fails or is unavailable. Runs fully on-device.
- **Estimated haemoglobin range + chart**: shown against the WHO cutoff for the profile. **This is an assumption-based illustration, not a fitted or validated model** (see `js/hb-estimate.js`). It is always a range, labelled "not validated". Do not present it as a measurement until fitted on paired photo/lab data.
- **Report + QR share**: printable report with a QR holding a short, ASCII, no-identity summary (tier, index, range, disclaimers).
- **Voice + accessibility**: optional spoken guidance in the app language, text size, high contrast, reduce motion.
- `vendor/` adds about 13 MB (MediaPipe wasm + model). Camera and live detection need a real-device test; they could not be exercised in the automated browser.

### Clinical validation status

**None of the thresholds in this app are clinically validated.** The
Pallor Index cutoffs (34 / 44), the jaundice b* cutoffs (12 / 18), the
saturation and chroma cross-check cutoffs, and the pregnancy/age adjustments
are illustrative heuristics. They have not been fitted to or tested against
haemoglobin lab values. This cannot be fixed in code: it needs a labelled
dataset and ethics approval (see section 5). Until then the app must only be
presented as a screening aid for demonstration/research, never as a way to
rule anemia in or out. `ColorEngine.CUTOFFS.VALIDATED` stays `false` until
a real study replaces the numbers.

## 5. Production / research upgrade path (v2)

This is the same roadmap discussed in the project's IEEE-publication
planning:

1. Replace the heuristic with a trained CNN (e.g. EfficientNet-B3, matching
   the AnemiaVision baseline) trained on labelled conjunctiva datasets:
   - EYES-DEFY-ANEMIA (Kaggle / IEEE DataPort)
   - The Ghana conjunctiva dataset (Mendeley Data) — for skin-tone diversity
2. Export the trained model to **TensorFlow.js** and load it in `app.js`
   in place of `analyseRegion()` — the app's UI, camera pipeline, history,
   and PWA shell all stay the same; only the scoring function changes.
3. Replace the placeholder thresholds with ones calibrated against real
   hemoglobin lab values (report sensitivity/specificity against WHO
   thresholds, plus a Bland-Altman agreement plot — not just accuracy).
4. For real push notifications (not just the local in-app reminder this
   build ships with), add a small backend with the `web-push` library and
   VAPID keys, and a service-worker `push` event handler.
5. Get IRB/ethics approval before collecting any real user photos paired
   with health data, and keep the "screening aid, not a diagnosis" framing
   throughout — both for ethics and to avoid unintended medical-device
   claims.

## 6. File structure

```
./
├── index.html               # single-page app shell (all screens)
├── manifest.json             # PWA manifest (installability)
├── sw.js                      # service worker (offline caching, cache-busted per release)
├── offline.html               # offline fallback page
├── css/styles.css             # design system (warm health palette)
├── js/i18n.js                  # translation engine + string table (en/hi/te/ta/es), unit-tested
├── js/color-engine.js         # pure colour-science + statistics + CUTOFFS (unit-tested, no DOM dependency)
├── js/data-safety.js          # backup validation + formula-safe CSV (unit-tested, no DOM dependency)
├── js/lock-crypto.js          # salted PBKDF2 PIN hashing + lockout rules (unit-tested, no DOM dependency)
├── js/hb-estimate.js          # illustrative Hb range + WHO cutoffs (unit-tested)
├── js/eye-detect.js           # MediaPipe eye-region detection + framing advice (unit-tested)
├── js/voice.js                # spoken guidance via SpeechSynthesis (unit-tested)
├── js/report.js               # printable report + QR share summary (unit-tested)
├── js/prefs.js                # theme / text size / accessibility prefs (unit-tested)
├── js/features.js             # glue: gauge, Hb card, detection overlay, QR modal, prefs UI
├── vendor/                    # MediaPipe + qrcode-generator, bundled offline (see vendor/README.md)
├── js/app-lock.js             # App Lock screen/keypad UI
├── js/app.js                   # routing, camera, capture pipeline, history, install, notifications
├── tests/color-engine.test.js  # automated regression tests — run: node tests/color-engine.test.js
├── tests/i18n.test.js          # translation-engine regression tests — run: node tests/i18n.test.js
├── tests/data-safety.test.js   # backup validation + CSV safety tests
├── tests/lock-crypto.test.js   # PIN hashing + lockout tests
├── icons/                      # app icons (192/512, regular + maskable, apple-touch-icon)
└── gen_icons.py                # regenerate icons if you want to change the mark/colours
```

## 7. Known limitations (be upfront about these in your report/demo)

- **App Lock is a privacy gate, not security.** A 4-digit PIN has only 10,000 possibilities and the data sits unencrypted in this browser's own storage, so someone with developer-tools access to the device can bypass it; the lockout only slows on-screen guessing. Backup/CSV files you export are **not** protected by the PIN either — store them carefully. Real protection would mean encrypting the stored history with a key derived from a longer passphrase, which is a larger change than this pass.
- **`js/app.js` is still ~1,900 lines**, above the 800-line guideline. The remaining code (camera pipeline, capture/analysis, results, history, reports, calibration) shares one closure of state; splitting it further safely needs a small shared-state module and a browser-driven regression run.
- **Old history entries are not re-validated on every launch** (only on restore), so entries saved by very early versions are kept as-is.

- Lighting and camera quality change the colour reading — same as every
  published paper in this space; a real deployment needs illumination
  normalization (e.g. a reference colour card in-frame) for true robustness.
- No trained model yet — see the v2 roadmap above.
- Local notification reminder only works while the app has been opened
  recently in-browser; true scheduled background push needs the backend
  add-on described in step 4 above.
- Guide-crop assumes the user aligns their eye reasonably well inside the
  oval; an automatic eye-landmark detector (e.g. MediaPipe Face Mesh) is the
  natural v1.5 upgrade before the full v2 model swap.
