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
  };
  for (const [file, check] of Object.entries(REAL)) {
    const p = path.join(dir, file);
    if (!fs.existsSync(p)) { console.log(`skip  real recording ${file} (not on this computer)`); continue; }
    check(D.analyze(D.deserialize(fs.readFileSync(p, 'utf8'))));
  }
}
console.log(fails ? `\n${fails} test(s) FAILED` : '\nall tests passed');
process.exit(fails ? 1 : 0);
