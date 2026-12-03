/* =========================================================
   AnemiaCheck — voice.js

   Spoken guidance via the browser's built-in Speech Synthesis (on-device
   voices; nothing is sent to a server by this app). Supports the app's five
   languages where the device has a matching voice; otherwise it reports
   "unavailable" and the app stays silent rather than reading Hindi/Telugu/
   Tamil text in an English voice.

   Works as a plain global (window.Voice) and as a CommonJS module.
========================================================= */
(function (root) {
  "use strict";

  var BCP47 = { en: "en-US", hi: "hi-IN", te: "te-IN", ta: "ta-IN", es: "es-ES" };

  function langToBcp47(code) { return BCP47[code] || BCP47.en; }

  function norm(l) { return String(l || "").replace("_", "-").toLowerCase(); }

  // Exact language-region match first, then any voice of the same language.
  function pickVoice(voices, bcp47) {
    if (!voices || !voices.length) return null;
    var want = norm(bcp47), prefix = want.split("-")[0], partial = null, i;
    for (i = 0; i < voices.length; i++) {
      var l = norm(voices[i].lang);
      if (l === want) return voices[i];
      if (!partial && l.split("-")[0] === prefix) partial = voices[i];
    }
    return partial;
  }

  function synth() {
    return (typeof window !== "undefined" && window.speechSynthesis && window.SpeechSynthesisUtterance)
      ? window.speechSynthesis : null;
  }

  function isSupported() { return !!synth(); }

  // True if a voice exists for this app language on this device.
  function canSpeak(appLang) {
    var s = synth();
    return !!(s && pickVoice(s.getVoices(), langToBcp47(appLang)));
  }

  function stop() {
    var s = synth();
    if (s) { try { s.cancel(); } catch (e) { /* non-fatal */ } }
  }

  // Returns true if speech was started.
  function speak(text, appLang) {
    var s = synth();
    if (!s || !text) return false;
    var bcp = langToBcp47(appLang);
    var voice = pickVoice(s.getVoices(), bcp);
    if (!voice) return false;
    stop();
    var u = new window.SpeechSynthesisUtterance(String(text));
    u.voice = voice;
    u.lang = voice.lang || bcp;
    u.rate = 0.95;
    s.speak(u);
    return true;
  }

  var Voice = {
    langToBcp47: langToBcp47, pickVoice: pickVoice,
    isSupported: isSupported, canSpeak: canSpeak, speak: speak, stop: stop
  };

  if (typeof module !== "undefined" && module.exports) module.exports = Voice;
  else root.Voice = Voice;
})(typeof window !== "undefined" ? window : this);
