// Regression tests for dsp.js on simulated data with a known answer. Run: node test.js  (exit code 1 on failure)
const D = require('./dsp.js');
let fails = 0;
const ok = (cond, msg) => { if (!cond) { fails++; console.log('FAIL  ' + msg); } else console.log('ok    ' + msg); };
const near = (a, b, tol) => Number.isFinite(a) && Math.abs(a - b) <= tol;

function check(name, opt, expectDeficits) {
  const r = D.analyze(D.simulate(opt)), m = r.metrics;
  const hr = opt.hr ?? 72, s1s2 = opt.s1s2 ?? 330;
  // measured delay = S1 -> point of steepest pulse upstroke = delay + 90 ms in the simulator, minus any audio clock offset
  const delay = (opt.delay ?? 230) + 90 - (opt.audioOffset ?? 0);
  ok(r.label === 'good', `${name}: quality good (got ${r.label})`);
  ok(near(m.hrPPG, hr, 3), `${name}: pulse HR ${m.hrPPG.toFixed(1)} ~ ${hr}`);
  ok(near(m.hrPCG, hr, 3), `${name}: sound HR ${m.hrPCG.toFixed(1)} ~ ${hr}`);
  ok(near(m.s1s2Med, s1s2, 15), `${name}: S1-S2 ${m.s1s2Med.toFixed(0)} ~ ${s1s2}`);
  ok(near(m.delayMed, delay, 30), `${name}: S1->pulse ${m.delayMed.toFixed(0)} ~ ${delay}`);
  if (expectDeficits != null) ok(m.deficitN === expectDeficits, `${name}: beats without pulse = ${m.deficitN} (expected ${expectDeficits})`);
}
check('clean', {}, 1);
check('fast', { hr: 105, s1s2: 290, seed: 5 }, 0);
check('slow', { hr: 52, s1s2: 360, seed: 9, pvcAt: null }, 0);
check('audio offset', { audioOffset: 120, seed: 11 }, 1);

{ // pure noise on the microphone must not pass as heart sounds
  const raw = D.simulate({ seed: 2 });
  for (let i = 0; i < raw.pcg.data.length; i++) raw.pcg.data[i] = Math.random() - 0.5;
  const r = D.analyze(raw);
  ok(!r.quality.pcgOk && r.label === 'poor', `noise-only microphone rejected (label ${r.label})`);
}
{ // flat camera signal must not pass as a pulse; heart rate then comes from sound alone
  const raw = D.simulate({ seed: 3 });
  raw.ppg.r = raw.ppg.r.map(() => 200 + Math.random() * 2); raw.ppg.g = raw.ppg.g.map(() => 30 + Math.random());
  const r = D.analyze(raw);
  ok(!r.ppg.ok, 'flat camera signal rejected');
  ok(near(r.metrics.hrPCG, 72, 4), `sound-only fallback HR ${r.metrics.hrPCG.toFixed(1)} ~ 72`);
}
{ // save -> load keeps the result
  const raw = D.simulate({ seed: 4 }), a = D.analyze(raw), b = D.analyze(D.deserialize(D.serialize(raw)));
  ok(near(b.metrics.delayMed, a.metrics.delayMed, 3), 'json round trip keeps S1->pulse');
}
{ // the pulse-map grid (16 red + 16 green cell means per frame) is kept in saved recordings
  const raw = D.simulate({ seed: 4 });
  raw.ppg.grid = raw.ppg.t.map((_, i) => i === 3 ? null : Array.from({ length: 32 }, (_, c) => 100 + c + i / 1000));
  const back = D.deserialize(D.serialize(raw)).ppg.grid;
  ok(back && back.length === raw.ppg.t.length && back[3] === null && back[5][31] === 131.01, 'json round trip keeps the pulse-map grid');
}
{ // every camera frame recorded twice (double-started measurement, found on real recordings): same result
  const raw = D.simulate({ seed: 4 }), a = D.analyze(raw), dbl = Object.assign({}, raw, { ppg: {} });
  for (const k of ['t', 'r', 'g']) dbl.ppg[k] = raw.ppg[k].flatMap(v => [v, v]);
  const b = D.analyze(dbl);
  ok(b.duplicateFrames === raw.ppg.t.length && b.label === a.label && near(b.metrics.delayMed, a.metrics.delayMed, 1), 'duplicated camera frames removed, same result');
}
{ // 48 kHz microphone input is decimated without shifting timing
  const sim = D.simulate({ seed: 6 }), up = new Float32Array(sim.pcg.data.length * 12);
  for (let i = 0; i < up.length; i++) up[i] = sim.pcg.data[Math.floor(i / 12)];
  const ref = D.analyze(D.simulate({ seed: 6 }));
  sim.pcg.data = D.decimateAudio(up, 48000);
  const r = D.analyze(sim);
  ok(r.label === 'good' && near(r.metrics.delayMed, ref.metrics.delayMed, 10), '48 kHz input decimated, timing kept');
}
{ // weak pulse wave, clear heart sounds: each pulse is found after its own S1 (sound-anchored fallback)
  for (const [name, opt] of [['weak pulse', { ppgNoise: 1.5, seed: 23, pvcAt: null }], ['weak pulse + extra beat', { ppgNoise: 1.5, seed: 24 }]]) {
    const r = D.analyze(D.simulate(opt)), m = r.metrics;
    ok(r.anchor === 'sound' && r.label === 'fair', `${name}: sound-anchored, quality fair (got ${r.anchor || 'pulse'}, ${r.label})`);
    ok(near(m.hrPPG, 72, 3) && near(m.hrPCG, 72, 3), `${name}: HR ${m.hrPPG.toFixed(1)} / ${m.hrPCG.toFixed(1)} ~ 72`);
    ok(near(m.s1s2Med, 330, 15), `${name}: S1-S2 ${m.s1s2Med.toFixed(0)} ~ 330`);
    ok(near(m.delayMed, 320, 40), `${name}: S1->pulse ${m.delayMed.toFixed(0)} ~ 320`);
    ok(!Number.isFinite(m.deficitN), `${name}: beats without pulse not assessed`);
  }
  const raw = D.simulate({ ppgNoise: 1.5, seed: 23, pvcAt: null });
  for (let i = 0; i < raw.pcg.data.length; i++) raw.pcg.data[i] = Math.random() - 0.5;
  const r = D.analyze(raw);
  ok(r.label === 'poor' && !r.anchor, 'weak pulse + noise-only microphone rejected');
}
// ---------- SPEC_METRICS v1, section 5 ----------
{ // systolic time intervals against simulator ground truth: foot = S1 + IVCT + PTT, dicrotic notch = S2 + PTT
  const cases = [
    ['STI default', { pvcAt: null, seed: 31 }],
    ['STI long IVCT', { pvcAt: null, seed: 32, ivct: 80, ptt: 200, s1s2: 370 }],
    ['STI fast', { pvcAt: null, seed: 33, hr: 95, ivct: 45, ptt: 220, s1s2: 300 }],
    ['STI audio offset', { pvcAt: null, seed: 34, ivct: 60, ptt: 210, audioOffset: 120 }],
  ];
  for (const [name, opt] of cases) {
    const raw = D.simulate(opt), T = raw.truth, r = D.analyze(raw), m = r.metrics, off = opt.audioOffset || 0;
    ok(r.label === 'good', `${name}: quality good (got ${r.label})`);
    ok(near(m.ivct, T.ivct, 15), `${name}: IVCT ${m.ivct?.toFixed(0)} ~ ${T.ivct} (offset cancels)`);
    ok(near(m.lvet, T.lvet, 20), `${name}: LVET ${m.lvet?.toFixed(0)} ~ ${T.lvet}`);
    ok(near(m.ptt, T.ptt - off, 20), `${name}: PTT ${m.ptt?.toFixed(0)} ~ ${T.ptt - off} (includes device offset)`);
    ok(near(m.ivctLvet, T.ivct / T.lvet, 0.07), `${name}: IVCT/LVET ${m.ivctLvet?.toFixed(3)} ~ ${(T.ivct / T.lvet).toFixed(3)}`);
    ok(m.notchQuality > 0 && m.notchQuality <= 1, `${name}: notch quality ${m.notchQuality?.toFixed(2)} in (0, 1]`);
    ok(Number.isFinite(m.nRMSSD) && m.nRMSSD < 0.1, `${name}: nRMSSD ${m.nRMSSD?.toFixed(3)} (regular rhythm)`);
  }
}
{ // no dicrotic notch (flat diastolic part): no notch-based metric, other metrics still there
  const r = D.analyze(D.simulate({ pvcAt: null, seed: 35, notch: false })), m = r.metrics;
  ok(r.label === 'good' && near(m.s1s2Med, 330, 15) && near(m.hrPPG, 72, 3), `no notch: quality, S1-S2 and HR still there (got ${r.label})`);
  ok(['ivct', 'lvet', 'lvetSnd', 'lvetPpg', 'ptt', 'ivctLvet'].every(k => !Number.isFinite(m[k])), `no notch: IVCT, LVET, PTT, IVCT/LVET empty (ivct ${m.ivct}, lvet ${m.lvet}, ptt ${m.ptt})`);
  ok(typeof m.stiReason === 'string' && m.stiReason.length > 0, `no notch: reason given ("${m.stiReason}")`);
}
{ // assessment (SPEC_METRICS v1.1): symptoms, quality, HR, rhythm, beats without pulse, S1-S2 and S1->pulse vs baseline
  const DAY = 864e5, now = Date.parse('2026-12-20T09:00:00Z');
  const meas = (daysAgo, opt) => {
    const r = D.analyze(D.simulate(Object.assign({ pvcAt: null }, opt)));
    return { at: now - daysAgo * DAY, label: r.label, metrics: r.metrics, grip: 'A', cam: 'front' };
  };
  const fake = (m, label = 'good') => ({ at: now, label, grip: 'A', cam: 'front', metrics: Object.assign({ hrPCG: 72, hrPPG: 72, s1s2Med: 330, delayMed: 320, deficitN: 0, nRMSSD: 0.03 }, m) });
  const base = [12, 10, 9, 7, 5, 4].map((d, i) => meas(d, { seed: 40 + i }));
  { // stable series
    const a = D.assess({ current: meas(0, { seed: 52 }), history: base.concat([meas(2, { seed: 50 }), meas(1, { seed: 51 })]), now });
    ok(a.level === 'green', `stable series: green (got ${a.level}: ${a.reasons.join('; ')})`);
    ok(a.baseline && a.baseline.n === 6, `stable series: baseline from 6 measurements, last 2 days excluded (got ${a.baseline && a.baseline.n})`);
  }
  { // "heart weakening" pattern on 3 days: S1-S2 25 ms shorter AND S1->pulse 25 ms longer (IVCT +25, LVET -50)
    const w = (d, seed) => meas(d, { seed, ivct: 75, s1s2: 305 });
    const a = D.assess({ current: w(0, 62), history: base.concat([w(2, 60), w(1, 61)]), now });
    ok(a.level === 'orange', `S1-S2 down + S1->pulse up on 3 days: orange (got ${a.level}: ${a.reasons.join('; ')})`);
  }
  { // only S1->pulse longer (slower pulse travel, e.g. vessels), 3 days: at most yellow
    const w = (d, seed) => meas(d, { seed, ptt: 300 });
    const a = D.assess({ current: w(0, 62), history: base.concat([w(2, 60), w(1, 61)]), now });
    ok(a.level === 'yellow', `only S1->pulse longer on 3 days: yellow, not orange (got ${a.level}: ${a.reasons.join('; ')})`);
  }
  { // only S1-S2 shorter, 3 days: at most yellow
    const w = (d, seed) => meas(d, { seed, s1s2: 300, ptt: 240 });
    const a = D.assess({ current: w(0, 62), history: base.concat([w(2, 60), w(1, 61)]), now });
    ok(a.level === 'yellow', `only S1-S2 shorter on 3 days: yellow, not orange (got ${a.level}: ${a.reasons.join('; ')})`);
  }
  { // pattern only today: yellow
    const a = D.assess({ current: meas(0, { seed: 62, ivct: 75, s1s2: 305 }), history: base.concat([meas(2, { seed: 50 }), meas(1, { seed: 51 })]), now });
    ok(a.level === 'yellow', `pattern on one day only: yellow (got ${a.level})`);
  }
  // thresholds without a baseline
  const lvl = m => D.assess({ current: fake(m), history: [], now }).level;
  ok(lvl({}) === 'green', 'no baseline, normal readings: green');
  ok(lvl({ hrPCG: 125 }) === 'orange' && lvl({ hrPCG: 38 }) === 'orange', 'HR > 120 or < 40: orange');
  ok(lvl({ hrPCG: 105 }) === 'yellow' && lvl({ hrPCG: 45 }) === 'yellow', 'HR 101-120 or 40-49: yellow');
  ok(lvl({ deficitN: 3 }) === 'orange' && lvl({ deficitN: 1 }) === 'yellow', 'beats without pulse: 3 orange, 1 yellow');
  ok(lvl({ nRMSSD: 0.12 }) === 'yellow', 'irregular intervals (nRMSSD > 0.10): yellow');
  ok(lvl({ deficitN: NaN }) === 'green', 'beats without pulse not checked (sound-anchored): no flag');
  { // notch-based metrics are not used, whatever their value
    const a = D.assess({ current: fake({ ivct: 200, lvet: 100, ivctLvet: 2, ptt: 900 }), history: [], now });
    ok(a.level === 'green', `notch-based metrics not used in the assessment (got ${a.level})`);
  }
  { // S1-S2 is compared at 70 bpm: a slower pulse with a longer systole is not a change
    ok(D.s1s2AtRef(330, 70) === 330 && D.s1s2AtRef(350, 60) === 330 && D.s1s2AtRef(300, 85) === 330, 'S1-S2 at 70 bpm: 2.0 ms per bpm');
    ok(Number.isNaN(D.s1s2AtRef(330, NaN)), 'S1-S2 at 70 bpm: no heart rate, no value');
    const hist = [12, 10, 9, 7, 5, 4].map(d => Object.assign(fake({}), { at: now - d * 864e5 }));
    const slow = D.assess({ current: fake({ hrPCG: 60, hrPPG: 60, s1s2Med: 352 }), history: hist, now });
    ok(slow.level === 'green' && !slow.z.s1s2.concern && Math.abs(slow.z.s1s2.value - 332) < 0.01, `slower pulse, longer systole: still green (got ${slow.level})`);
    const short = D.assess({ current: fake({ hrPCG: 60, hrPPG: 60, s1s2Med: 325 }), history: hist, now });
    ok(short.z.s1s2.concern === true, 'same raw S1-S2 range but slow pulse: shorter than baseline at 70 bpm');
  }
  { // poor quality: no verdict and no numbers
    const raw = D.simulate({ seed: 3 });
    raw.ppg.r = raw.ppg.r.map(() => 200 + Math.random() * 2); raw.ppg.g = raw.ppg.g.map(() => 30 + Math.random());
    for (let i = 0; i < raw.pcg.data.length; i++) raw.pcg.data[i] = Math.random() - 0.5;
    const r = D.analyze(raw);
    const a = D.assess({ current: { at: now, label: r.label, metrics: r.metrics, grip: 'A', cam: 'front' }, history: base, now });
    ok(r.label === 'poor' && a.level === 'none' && !a.z, `poor quality: no verdict (got ${a.level})`);
  }
  { // symptoms always come first
    const a = D.assess({ current: fake({}), history: [], now, symptoms: { breathless: true } });
    ok(a.emergency === true, 'symptoms: emergency banner');
    const p = D.assess({ current: fake({}, 'poor'), history: [], now, symptoms: { chestPain: true } });
    ok(p.emergency === true && p.level === 'none', 'symptoms: emergency even when the measurement failed');
  }
}
{ // series: one 60-s recording analysed as 3 parts of 20 s, result = mean of the parts
  const raw = D.simulate({ pvcAt: null, dur: 60, seed: 70 }), parts = [0, 1, 2].map(k => D.analyze(D.sliceRaw(raw, k * 20000, (k + 1) * 20000)));
  ok(parts.every(r => r.label === 'good'), `series: all 3 parts good (got ${parts.map(r => r.label).join(',')})`);
  const s = D.seriesSummary(parts);
  ok(s.used === 3 && s.label === 'good' && near(s.metrics.hrPCG, 72, 3) && near(s.metrics.s1s2Med, 330, 15) && near(s.metrics.delayMed, 320, 30), `series: mean HR ${s.metrics.hrPCG.toFixed(1)}, S1-S2 ${s.metrics.s1s2Med.toFixed(0)}, S1->pulse ${s.metrics.delayMed.toFixed(0)}`);
  ok(Number.isFinite(s.spread.delayMed) && s.spread.delayMed < 15, `series: spread of S1->pulse between parts ${s.spread.delayMed.toFixed(1)} ms`);
  const bad = D.seriesSummary([parts[0], { label: 'poor', metrics: {} }, { label: 'poor', metrics: {} }]);
  ok(bad.label === 'poor' && !Number.isFinite(bad.metrics.delayMed), 'series: fewer than 2 usable parts gives no result');
}
{ // pulse-wave shape from the camera alone ("finger only" check)
  const a = D.ppgWave(D.simulate({ seed: 71 }).ppg), b = D.ppgWave(D.simulate({ seed: 72, hr: 66 }).ppg);
  ok(a.ok && b.ok && a.y.length === 101, `finger only: averaged pulse wave (${a.ok ? a.n + ' beats' : a.reason})`);
  ok(D.waveCorr(a.y, b.y) > 0.9, `finger only: same shape from two recordings, correlation ${D.waveCorr(a.y, b.y).toFixed(2)}`);
  const flat = D.simulate({ seed: 73 }).ppg; flat.r = flat.r.map(() => 200 + Math.random()); flat.g = flat.g.map(() => 30 + Math.random());
  ok(!D.ppgWave(flat).ok, 'finger only: no wave from a flat camera signal');
}
{ // camera diagnostics helpers (not used in the metrics or the assessment)
  // step response: level 100 -> 70 at 3 s, with an auto-exposure overshoot of 20% of the step decaying, and a pulse ripple
  const t = [], v = [], ts = 3000;
  for (let k = 0; k * 40 < 6000; k++) {
    const tt = k * 40; t.push(tt);
    let x = tt < ts ? 100 : 70 - 6 * Math.exp(-(tt - ts) / 300) * ((tt - ts) / 300) * 2.718;
    v.push(x + 0.3 * Math.sin(2 * Math.PI * tt / 850));
  }
  const s = D.stepResponse(t, v, ts);
  ok(s.ok && near(s.step, -30, 1.5), `step response: step ${s.step && s.step.toFixed(1)} (expected -30)`);
  ok(near(s.overshoot.pct, 20, 4) && near(s.overshoot.t, 300, 60), `step response: overshoot ${s.overshoot.pct.toFixed(0)}% at ${s.overshoot.t} ms (expected 20% at ~300 ms)`);
  ok(s.t50 <= 80, `step response: half of the step reached by ${s.t50} ms`);
  const flat = D.stepResponse(t, t.map(x => 100 + 0.3 * Math.sin(x / 100)), ts);
  ok(!flat.ok, 'step response: no step, no result');
  // wave features on the simulated pulse (notch present) and without notch
  const f = D.waveFeatures(D.ppgWave(D.simulate({ seed: 74 }).ppg));
  ok(f && f.first && f.notch && f.second && f.ratio > 0 && f.ratio < 1, `wave features: first hump ${f && f.first && f.first.t} ms, notch ${f && f.notch && f.notch.t} ms, ratio ${f && f.ratio.toFixed(2)}`);
  const g = D.waveFeatures(D.ppgWave(D.simulate({ seed: 75, notch: false }).ppg));
  ok(g && g.first && !g.notch && !Number.isFinite(g.ratio), 'wave features: no notch, no second hump');
  { // real wave (red light, locked exposure, 2026-12-11): no minimum, but a shoulder at about 240-290 ms
    const y = [0.082,0.08,0.073,0.06,0.042,0.024,0.009,0,0,0.01,0.028,0.052,0.08,0.11,0.142,0.181,0.23,0.292,0.37,0.461,0.561,0.664,0.76,0.845,0.912,0.961,0.989,1,0.995,0.978,0.952,0.92,0.882,0.841,0.798,0.756,0.715,0.677,0.643,0.612,0.584,0.561,0.541,0.524,0.509,0.498,0.488,0.48,0.472,0.461,0.447,0.428,0.403,0.373,0.339,0.305,0.273,0.248,0.229,0.217,0.21,0.205,0.201,0.196,0.19,0.184,0.18,0.177,0.175,0.174,0.172,0.166,0.158,0.148,0.136,0.125,0.118,0.116,0.119,0.127,0.137,0.148,0.157,0.162,0.165,0.168,0.17,0.173,0.178,0.182,0.184,0.182,0.176,0.166,0.156,0.147,0.143,0.145,0.154,0.169,0.189];
    const r = D.waveFeatures({ ok: true, tauMin: -200, step: 10, y, hr: 71.1 });
    ok(r && r.notch && r.notch.kind === 'shoulder' && r.notch.t >= 230 && r.notch.t <= 300, `wave features: shoulder on the real red-light wave at ${r && r.notch ? r.notch.t : '—'} ms`);
  }
  { // ripple line: a 10 Hz flicker on top of a 25 fps pulse signal is found; without it there is no strong line
    const tt = [], clean = [], rip = [];
    for (let k = 0; k < 375; k++) { const x = k * 40.03; tt.push(x); const p = Math.sin(2 * Math.PI * x / 880) + 0.02 * Math.sin(k * 12.9898) ; clean.push(p); rip.push(p + 0.15 * Math.sin(2 * Math.PI * 10.04 * x / 1000)); }
    const a = D.specLine(tt, rip), b = D.specLine(tt, clean);
    ok(a && near(a.hz, 10, 0.2) && a.db > 15, `ripple line: found at ${a && a.hz} Hz, ${a && a.db} dB`);
    ok(b && b.db < a.db - 8, `ripple line: clean signal has no such line (${b && b.db} dB)`);
  }
}
{ // real recordings from phones (test-data/real/*.json): regression on what was measured
  const fs = require('fs'), path = require('path'), dir = path.join(__dirname, 'test-data', 'real');
  const REAL = {
    // founder's phone (23090RA98G), front camera + screen light, grip A, 2026-12-11. Clear S1/S2, weak pulse wave
    // (camera-only beat detection found 28 "beats" with 24% spread). Founder confirmed the rate against the wrist pulse.
    '20261211-1011-23090RA98G-front.json': r => {
      const m = r.metrics;
      ok(r.label === 'fair' && r.anchor === 'sound', `real 2026-12-11 10:11: fair, sound-anchored (got ${r.label}, ${r.anchor || 'pulse'})`);
      ok(near(m.hrPCG, 83.5, 3) && near(m.hrPPG, m.hrPCG, 3), `real 2026-12-11 10:11: HR sound ${m.hrPCG.toFixed(1)} / camera ${m.hrPPG.toFixed(1)}`);
      ok(near(m.s1s2Med, 288, 15), `real 2026-12-11 10:11: S1-S2 ${m.s1s2Med.toFixed(0)} ~ 288`);
      ok(near(m.delayMed, 155, 25) && m.delayIQR < 50, `real 2026-12-11 10:11: S1->pulse ${m.delayMed.toFixed(0)} ~ 155, spread ${m.delayIQR.toFixed(0)} ms`);
    },
    // Samsung Galaxy A52 (SM-A525F), rear camera + flashlight, grip A, case removed, 2026-12-11. Clear S1/S2;
    // red channel near saturation (239/255) with a pulse amplitude under 1 level, camera-only path fails (sqi 0.17).
    '20261211-1112-SM-A525F-rear.json': r => {
      const m = r.metrics;
      ok(r.label === 'fair' && r.anchor === 'sound', `real A52 2026-12-11 11:12: fair, sound-anchored (got ${r.label}, ${r.anchor || 'pulse'})`);
      ok(near(m.hrPCG, 71, 3) && near(m.hrPPG, m.hrPCG, 3), `real A52: HR sound ${m.hrPCG.toFixed(1)} / camera ${m.hrPPG.toFixed(1)}`);
      ok(near(m.s1s2Med, 287, 15), `real A52: S1-S2 ${m.s1s2Med.toFixed(0)} ~ 287`);
      ok(near(m.delayMed, 177, 25) && m.delayIQR < 50, `real A52: S1->pulse ${m.delayMed.toFixed(0)} ~ 177, spread ${m.delayIQR.toFixed(0)} ms`);
    },
    // founder's phone, front camera, max brightness, exposure lock OFF, 2026-12-11 12:41. Clear S1/S2.
    '20261211-1241-23090RA98G-front-lockoff.json': r => {
      const m = r.metrics;
      ok(r.label === 'fair' && r.anchor === 'sound', `real 12:41 lock off: fair, sound-anchored (got ${r.label}, ${r.anchor || 'pulse'})`);
      ok(near(m.hrPCG, 65.3, 3) && near(m.hrPPG, m.hrPCG, 3), `real 12:41: HR sound ${m.hrPCG.toFixed(1)} / camera ${m.hrPPG.toFixed(1)}`);
      ok(near(m.s1s2Med, 285, 15), `real 12:41: S1-S2 ${m.s1s2Med.toFixed(0)} ~ 285`);
    },
    // same phone, exposure lock ON, 2026-12-11 12:47. Sound perfectly regular (24 S1/S2 pairs), but the camera shows
    // only a slow ~40/min sway and no pulse locked to S1: poor, no numbers, and the tip must be about the camera only.
    '20261211-1247-23090RA98G-front-lockon.json': r => {
      ok(r.label === 'poor', `real 12:47 lock on: poor (got ${r.label})`);
      ok(r.quality.soundClear === true, 'real 12:47: sound recognised as clear');
      ok(r.tips.includes('ppg_none') && !r.tips.includes('pcg_weak'), `real 12:47: camera tip only (got ${r.tips.join(',')})`);
    },
    // same phone, front camera, GREEN screen light, 2026-12-11 13:47. The camera alone finds the pulse (no sound anchoring).
    // One beat at 7.7 s has a weaker pulse wave of the usual shape that beat detection missed: not a beat without pulse.
    '20261211-1347-23090RA98G-front-green.json': r => {
      const m = r.metrics;
      ok(r.label !== 'poor' && r.anchor !== 'sound', `real 13:47 green: pulse found by the camera (got ${r.label}, ${r.anchor || 'pulse'})`);
      ok(near(m.hrPPG, 71, 3) && near(m.hrPCG, 71, 3), `real 13:47: HR camera ${m.hrPPG.toFixed(1)} / sound ${m.hrPCG.toFixed(1)} ~ 71`);
      ok(near(m.delayMed, 156, 20) && m.delayIQR < 40, `real 13:47: S1->pulse ${m.delayMed.toFixed(0)} ~ 156, spread ${m.delayIQR.toFixed(0)}`);
      ok(m.deficitN === 0, `real 13:47: no beats without pulse (got ${m.deficitN})`);
    },
    // same phone, green light, 2026-12-11 13:50: first "good" on a real recording; sound and camera agree on ~61/min
    '20261211-1350-23090RA98G-front-green.json': r => {
      const m = r.metrics;
      ok(r.label === 'good', `real 13:50 green: good (got ${r.label} ${r.score})`);
      ok(near(m.hrPPG, 61, 3) && near(m.hrPCG, m.hrPPG, 2), `real 13:50: HR camera ${m.hrPPG.toFixed(1)} / sound ${m.hrPCG.toFixed(1)}`);
      ok(near(m.s1s2Med, 293, 15) && m.deficitN === 0, `real 13:50: S1-S2 ${m.s1s2Med.toFixed(0)}, beats without pulse ${m.deficitN}`);
    },
    // three repeats in a row, same position, green light, 2026-12-11 15:05-15:07 (founder). 15:05 and 15:07 were
    // double-started: every camera frame recorded twice. The averaged wave has a first rise ~150 ms after S1 and a
    // second, higher hump ~450-500 ms; S1->pulse must come from the first rise.
    '20261211-1505-23090RA98G-front-green-dupframes.json': r => {
      const m = r.metrics;
      ok(r.duplicateFrames > 400 && r.label !== 'poor', `real 15:05: duplicate frames removed (${r.duplicateFrames}), quality ${r.label}`);
      ok(near(m.hrPPG, 77, 3) && near(m.s1s2Med, 264, 15) && near(m.delayMed, 148, 30), `real 15:05: HR ${m.hrPPG.toFixed(1)}, S1-S2 ${m.s1s2Med.toFixed(0)}, S1->pulse ${m.delayMed.toFixed(0)}`);
    },
    '20261211-1506-23090RA98G-front-green.json': r => {
      const m = r.metrics;
      ok(r.label !== 'poor' && near(m.hrPCG, 74, 3) && near(m.s1s2Med, 262, 15), `real 15:06: ${r.label}, HR ${m.hrPCG.toFixed(1)}, S1-S2 ${m.s1s2Med.toFixed(0)}`);
      ok(m.delayMed > 80 && m.delayMed < 250, `real 15:06: S1->pulse ${m.delayMed.toFixed(0)} from the first rise`);
    },
    '20261211-1507-23090RA98G-front-green-dupframes.json': r => {
      const m = r.metrics;
      ok(r.duplicateFrames > 400 && r.label !== 'poor' && near(m.s1s2Med, 275, 15), `real 15:07: ${r.label}, S1-S2 ${m.s1s2Med.toFixed(0)}`);
      ok(m.delayMed > 80 && m.delayMed < 250, `real 15:07: S1->pulse ${m.delayMed.toFixed(0)} from the first rise, not the second hump (was 429)`);
    },
  };
  for (const [file, check] of Object.entries(REAL)) {
    const p = path.join(dir, file);
    if (!fs.existsSync(p)) { console.log(`skip  real recording ${file} (not on this computer)`); continue; }
    check(D.analyze(D.deserialize(fs.readFileSync(p, 'utf8'))));
  }
}
console.log(fails ? `\n${fails} test(s) FAILED` : '\nall tests passed');
process.exit(fails ? 1 : 0);
