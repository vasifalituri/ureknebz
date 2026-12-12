# ÜrəkNəbz: project rules

## Language
- Talk to the user (the founder) in **Russian**: simply, without jargon. He is a medical student, not a programmer. Give exact steps: which button to press and what he should see.
- Code, comments, commit messages and docs are in **English**. The app interface has three languages (English, Russian, Azerbaijani) in the `I18N` table of `index.src.html`: every new patient-facing text needs all three. Phone diagnostics and the technical test are developer tools and stay in English. The Azerbaijani texts were machine-written and need a native proofread.

## What this is
A research prototype. A smartphone records heart sounds (microphone over the cardiac apex) and the fingertip pulse wave (finger on the camera) at the same time. The app pairs every heartbeat with its own pulse wave, measures intervals (S1→pulse, S1–S2) and compares them with the person's own baseline.
Target use case: home monitoring after discharge for heart failure.

## Files
- `dsp.js`: signal processing. No dependencies; runs in the browser and in Node.
- `index.src.html`: the interface. The build inlines `dsp.js` at the `/*DSP_INLINE*/` marker.
- `build.mjs` builds `index.html` (one static file, which is what gets published) and `sw.js`, the service worker that caches the app for offline use (its cache name is a hash of `index.html`).
- Storage on the phone: `localStorage` (settings, personal history `urek.hist`, technical-test log `urek.test`), IndexedDB `ureknebz` (`recs`: test recordings, `kv`: reference recording).
- `test.js`: regression tests on simulated data with a known answer (exit code 1 on failure).

## Commands
- `npm run build` builds `index.html`.
- `npm test` runs the tests.
- After any change to `dsp.js` or `index.src.html`, build and test. Never commit with failing tests.

## Hard rules
1. No diagnoses anywhere in the interface or texts. Use "observation", "trend", "differs from your baseline", never "heart failure detected". The disclaimer "Research prototype, does not diagnose" is always visible.
2. Simulated data is always clearly labelled (SIMULATION). Never present synthetic data as real, and never invent result numbers.
3. Poor signal means no numbers: only "please measure again" plus a tip on what to fix.
4. Data never leaves the phone: no servers, analytics or external requests from the app. Storage is localStorage, IndexedDB and files the user saves himself.
   One exception since v0.8.0 (founder's request, 2026-12-12): the optional AI explanation. It is off until the owner saves an own API key in More (Google Gemini free tier, OpenRouter free models or Claude; the kind of key picks the service). Only a press on the AI button sends a request, and only the numbers shown on the screen go out (no sound, no video, no name, no file). The key lives in localStorage and never in the repository. The AI text carries its own "not a diagnosis" line, and the app's verdict, thresholds and history never depend on it.
5. Camera and microphone work only over HTTPS (GitHub Pages) or on localhost.
6. Keep standard medical terms (S1, S2, PPG, systole, bpm).
7. The app stays one static file with no frameworks unless there is a strong reason.
8. The S1→pulse delay includes this phone's camera and microphone latency. Show it as a relative value and compare it only on the same device.
9. Emergency numbers in Azerbaijan: 103 (ambulance) and 112.

## Risks to check on a real phone
- The microphone and the OS audio processing may cut low frequencies, while S1 and S2 sit roughly at 20–150 Hz. We request `echoCancellation`, `noiseSuppression` and `autoGainControl` = false. Check with `track.getSettings()` what was actually applied.
- iOS Safari cannot turn on the flashlight from the browser and cannot light the area next to the front camera. Android + Chrome is the priority.
- Needs getUserMedia, AudioWorklet and requestVideoFrameCallback (the last two have fallbacks).
