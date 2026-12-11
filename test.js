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
{ // 48 kHz microphone input is decimated without shifting timing
  const sim = D.simulate({ seed: 6 }), up = new Float32Array(sim.pcg.data.length * 12);
  for (let i = 0; i < up.length; i++) up[i] = sim.pcg.data[Math.floor(i / 12)];
  const ref = D.analyze(D.simulate({ seed: 6 }));
  sim.pcg.data = D.decimateAudio(up, 48000);
  const r = D.analyze(sim);
  ok(r.label === 'good' && near(r.metrics.delayMed, ref.metrics.delayMed, 10), '48 kHz input decimated, timing kept');
}
console.log(fails ? `\n${fails} test(s) FAILED` : '\nall tests passed');
process.exit(fails ? 1 : 0);
