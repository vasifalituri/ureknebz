# ÜrəkNəbz: metrics, formulas and assessment (spec v1.1)

**v1.1 (2026-12-11), founder's decision before the forum:** the dicrotic notch is not reliable on real recordings yet (on the founder's recordings IVCT came out negative, which is impossible). Until it is:
- Notch-based metrics (IVCT, LVET, LVETI, IVCT/LVET, PTT) are shown as **"in development"** and are **not used** in the assessment. The code still computes them for research recordings.
- The traffic light uses only: symptoms, signal quality, HR (thresholds below), rhythm irregularity (nRMSSD), beats without pulse, and deviation of S1–S2 and S1→pulse from the personal baseline.
- **Series mode** (3 measurements in a row, result = mean) and the **"Finger only"** diagnostics test are added (sections 6–7).

Implement this in `dsp.js` (metrics) and `index.src.html` (result screen). Follow CLAUDE.md. All texts in the UI are in English.
Never invent a value: if an input event is missing or unreliable, the metric is empty ("—") with a short reason, not a guess.

## 0. Events detected per beat (inputs to all formulas)

| Event | Channel | How |
|---|---|---|
| `S1` | microphone | already detected (ensemble + per-beat peak) |
| `S2` | microphone | already detected |
| `foot` | camera (PPG) | point of steepest upstroke (already detected) |
| `notch` | camera (PPG) | **new**: dicrotic notch = first local minimum of the PPG (or of its 2nd derivative zero-crossing, if no true minimum) in the window `[peak + 80 ms, peak + 0.45·RR]`, after the systolic peak. Mark `notchQuality` 0–1 (depth of the minimum relative to pulse amplitude). |

Use the median over valid beats for every interval below, plus IQR as its spread. A beat is valid for a metric only if all events it needs were found.

## 1. Metrics and formulas

### Rhythm
| Metric | Formula | Unit |
|---|---|---|
| `HR_cam` | 60000 / median(RR_ppg) | bpm |
| `HR_snd` | 60000 / median(S1–S1 intervals) | bpm |
| `nRMSSD` | RMSSD(RR_ppg) / mean(RR_ppg), RR filtered to 0.6–1.6 × median | — |
| `pulseDeficit` | count of S1 events with no pulse wave arriving (already implemented) | beats / recording |

### Heart mechanics (systolic time intervals, phone version)

v1.1: `S1S2` and `S1toPulse` are used. The rows from `S2toNotch` down are **in development** (need the notch).

| Metric | Formula | Meaning |
|---|---|---|
| `S1S2` | S2 − S1 | mechanical systole (sound only; no device latency) |
| `S1S2_70` | `S1S2 + 2.0 × (HR − 70)` | S1–S2 brought to 70 bpm (app v0.7.3). The baseline comparison uses this value, so days with a different pulse can be compared. Slope 2.0 ms/bpm: Weissler 1968 gives 2.1 (men) and 2.0 (women) for total systole QS2; our 11 real recordings (one person, 61–84 bpm) give 2.1. **Provisional**, to be tuned on more people. |
| `S1toPulse` | foot − S1 | = IVCT + PTT (+ device offset). Keep, but show as relative |
| `S2toNotch` | notch − S2 | ≈ PTT (+ the same device offset) |
| `IVCT` | `S1toPulse − S2toNotch` | isovolumic contraction time; **device offset cancels** |
| `LVET_snd` | `S1S2 − IVCT` | ejection time from sound |
| `LVET_ppg` | notch − foot | ejection time from the pulse wave |
| `LVET` | mean(LVET_snd, LVET_ppg) if they differ by ≤ 30 ms, else LVET_snd and set `lvetAgreement = false` | ejection time |
| `LVETI` | LVET + 1.7·HR (male), LVET + 1.6·HR (female) | heart-rate-corrected LVET (Weissler index); needs sex in the profile |
| `IVCT_LVET` | IVCT / LVET | phone analogue of PEP/LVET; rises when the LV weakens |

### Vessels

v1.1: PTT is **in development** (needs the notch).

| Metric | Formula | Meaning |
|---|---|---|
| `PTT` | S2toNotch | pulse travel time to the finger, relative (includes device offset); trend only |

## 2. Personal baseline

- Profile (stored locally): sex, age group, phone model; optional: "I have heart failure" checkbox.
- Baseline uses measurements with quality ≥ fair, same grip + camera + phone, made at rest (instructions: sit 5 minutes first).
- Baseline = mean and SD of the last 14 days, excluding the last 2 days, at least 3 measurements. SD floor: max(SD, 3% of mean, 5 ms for intervals, 3 bpm for HR).
- For every metric: `z = (value − baselineMean) / SD`.
- v1.1: baseline metrics are HR (shown, no baseline flag), `S1S2` and `S1toPulse`. Direction of concern: `S1S2 ↓`, `S1toPulse ↑`. The notch metrics have no baseline flag until they are reliable.

## 3. Assessment (traffic light, no diagnoses)

Evaluate in this order; the highest level reached wins. Show the level, one-line reason(s), and what to do.

| Level | Shown text | Rule (any one is enough) |
|---|---|---|
| **Symptoms first** (red banner, always above the numbers) | "Call 103 or 112 now." | User answered yes to: chest pain now, severe shortness of breath at rest, fainting. Since app v0.7.0 (2026-12-12, founder's decision) the 3 questions are no longer asked before a measurement; the emergency line with 103/112 stays on the home screen. `assess()` still accepts `symptoms` and shows the banner if a recording carries them. Numbers never lower this. |
| **No result** (grey) | "Measurement failed. Please measure again." + tip | quality = poor. No numbers, no verdict. |
| **Contact your doctor in the next 1–2 days** (orange) | "Some readings differ from the reference range or from your baseline." | (a) on **≥ 2 of the last 3 days**, at the same time `S1S2` z ≤ −2 **and** `S1toPulse` z ≥ +2 (pattern "the heart pushes more weakly": shorter systole and slower pulse arrival); (b) resting HR > 120 or < 40 bpm; (c) ≥ 3 beats without pulse in one recording. |
| **Show this report to your doctor at your next visit** (yellow) | "Some readings are outside the reference range or your baseline." | resting HR 101–120 or 40–49; `nRMSSD > 0.10` (irregular rhythm, **provisional threshold, tune on data**); 1–2 beats without pulse; **one** of the two baseline deviations (S1S2 ↓ or S1toPulse ↑), on any number of days; or both together on one day only. A single metric never gives orange: S1→pulse also changes with the blood vessels. |
| **Within reference** (green) | "Readings are within the reference range and your baseline." | none of the above. Never write "healthy" or "normal heart". |

Always under the verdict: "Research prototype. This is not a diagnosis. The phone cannot rule out heart disease."

## 4. Result screen order

1. Symptoms banner (if any) → verdict card (colour + text + reasons + what to do).
2. Signal quality.
3. **Rhythm**: HR (camera), HR (sound), rhythm irregularity, beats without pulse.
4. **Heart mechanics**: S1–S2, S1→pulse (relative); IVCT, LVET, LVETI, IVCT/LVET as "in development".
5. **Vessels**: PTT "in development".
6. **Compared with your baseline**: table metric / now / baseline mean ± SD / z / arrow ↑↓ / status.
7. Recording chart, average heart cycle (add the notch marker and IVCT/LVET/PTT brackets like the explainer diagram).
8. Trend charts (history screen): IVCT_LVET, LVETI, HR over days with the baseline band.
9. Report PNG and JSON export include all of the above.

## 5. Tests (`test.js`)

- Extend `simulate()` with ground truth: `IVCT_true` (e.g. 50 ms), `PTT_true` (e.g. 200 ms), `LVET_true`; pulse foot = S1 + IVCT + PTT; dicrotic notch = S2 + PTT (a real minimum between the systolic and diastolic waves).
- Assert: IVCT within ±15 ms, LVET within ±20 ms, PTT within ±20 ms (with a known audio offset, IVCT must stay correct because the offset cancels).
- v1.1 asserts: S1S2 shorter **and** S1→pulse longer on 3 days → orange; only S1→pulse longer, or only S1S2 shorter → yellow; the pattern on one day only → yellow; a stable series → green; poor quality → no verdict; symptoms → emergency banner; notch metrics have no effect on the level.
- Series: one recording split into 3 parts gives the mean of the parts; fewer than 2 usable parts → no result.
- Finger only: the averaged pulse-wave shape is found and is the same for two recordings; no shape from a flat signal.
- Assert: no metric is produced when the notch is absent (flat diastolic part).

## 6. Series mode (v1.1)

- Home screen option "Measurement: Single / Series of 3". A series is **one continuous recording** of 3 × the chosen duration (the person does not move between parts; no new start, no new permission prompts). Each part is analysed on its own.
- Result = mean of the parts with quality ≥ fair (need at least 2); the tiles show the spread between parts. Beats without pulse: the highest count in one part (thresholds are per recording).
- History and the assessment use the series mean. Reason: S1→pulse varies by about ±20 ms between single 20-s measurements.
- Not used in the technical test.

## 7. "Finger only" test (Diagnostics, v1.1)

- Phone flat on a table, fingertip on the camera, nothing else touching the phone; 15 s, camera only.
- Shows the pulse wave averaged over beats (aligned on the pulse rise, −200…+800 ms, scaled 0–1) next to the same shape from the last measurement in grip A on this phone, plus their correlation.
- Purpose: check whether the heartbeat moving the phone on the chest changes the pulse-wave shape (e.g. the second hump at ~450–500 ms after S1). Both shapes go into the diagnostics report.
