// ÜrəkNəbz — signal processing core (PPG from camera + PCG from microphone + accelerometer)
// Pure JS, no dependencies. Works in the browser and in Node (for tests).
const DSP = (() => {
  'use strict';

  // ---------- small helpers ----------
  const fin = Number.isFinite;
  function pct(arr, p) {
    const a = Array.from(arr).filter(fin).sort((x, y) => x - y);
    if (!a.length) return NaN;
    const i = (a.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
    return a[lo] + (a[hi] - a[lo]) * (i - lo);
  }
  const median = a => pct(a, 0.5);
  function mean(a) { let s = 0, n = 0; for (const v of a) if (fin(v)) { s += v; n++; } return n ? s / n : NaN; }
  function std(a) {
    const m = mean(a); let s = 0, n = 0;
    for (const v of a) if (fin(v)) { s += (v - m) ** 2; n++; }
    return n > 1 ? Math.sqrt(s / (n - 1)) : NaN;
  }
  function movAvg(x, w) {
    const n = x.length, y = new Float64Array(n), h = Math.floor(w / 2);
    let s = 0, c = 0, lo = 0, hi = -1;
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - h), b = Math.min(n - 1, i + h);
      while (hi < b) { hi++; s += x[hi]; c++; }
      while (lo < a) { s -= x[lo]; lo++; c--; }
      y[i] = s / c;
    }
    return y;
  }
  function parab(y, i) {
    if (i <= 0 || i >= y.length - 1) return i;
    const a = y[i - 1], b = y[i], c = y[i + 1], d = a - 2 * b + c;
    if (!d) return i;
    const off = 0.5 * (a - c) / d;
    return Math.abs(off) <= 1 ? i + off : i;
  }
  function corr(a, b) {
    const ma = mean(a), mb = mean(b); let sab = 0, saa = 0, sbb = 0;
    for (let i = 0; i < a.length; i++) { const x = a[i] - ma, y = b[i] - mb; sab += x * y; saa += x * x; sbb += y * y; }
    return saa && sbb ? sab / Math.sqrt(saa * sbb) : 0;
  }

  // ---------- filters (RBJ biquads, zero-phase) ----------
  function bq(type, fc, fs, Q) {
    const w0 = 2 * Math.PI * fc / fs, cw = Math.cos(w0), al = Math.sin(w0) / (2 * Q);
    let b0, b1, b2;
    if (type === 'lp') { b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = b0; }
    else { b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = b0; }
    const a0 = 1 + al;
    return [b0 / a0, b1 / a0, b2 / a0, (-2 * cw) / a0, (1 - al) / a0];
  }
  function runBq(x, c) {
    const [b0, b1, b2, a1, a2] = c, y = new Float64Array(x.length);
    let z1 = 0, z2 = 0;
    for (let i = 0; i < x.length; i++) {
      const xi = x[i], yi = b0 * xi + z1;
      z1 = b1 * xi - a1 * yi + z2; z2 = b2 * xi - a2 * yi; y[i] = yi;
    }
    return y;
  }
  const butter = (type, fc, fs, order = 4) =>
    (order === 2 ? [Math.SQRT1_2] : [0.5412, 1.3066]).map(q => bq(type, fc, fs, q));
  const band = (lo, hi, fs, order = 4) => [...butter('hp', lo, fs, order), ...butter('lp', hi, fs, order)];
  function filtfilt(x, secs, padN) {
    const n = x.length;
    if (n < 4) return Float64Array.from(x);
    const p = Math.max(0, Math.min(n - 2, padN | 0)), ext = new Float64Array(n + 2 * p);
    for (let i = 0; i < p; i++) ext[i] = 2 * x[0] - x[p - i];
    for (let i = 0; i < n; i++) ext[p + i] = x[i];
    for (let i = 0; i < p; i++) ext[p + n + i] = 2 * x[n - 1] - x[n - 2 - i];
    let y = ext;
    for (const c of secs) y = runBq(y, c);
    y.reverse();
    for (const c of secs) y = runBq(y, c);
    y.reverse();
    return y.slice(p, p + n);
  }

  // ---------- resampling ----------
  function resampleT(t, v, fs, t0, t1) {
    const dt = 1000 / fs, n = Math.max(0, Math.floor((t1 - t0) / dt) + 1), out = new Float64Array(n);
    let j = 0;
    for (let i = 0; i < n; i++) {
      const tt = t0 + i * dt;
      while (j < t.length - 2 && t[j + 1] < tt) j++;
      const ta = t[j], tb = t[j + 1];
      const f = tb > ta ? Math.min(1, Math.max(0, (tt - ta) / (tb - ta))) : 0;
      out[i] = v[j] + (v[j + 1] - v[j]) * f;
    }
    return out;
  }
  function resampleFs(x, fsIn, fsOut) {
    const n = Math.floor((x.length - 1) * fsOut / fsIn) + 1, out = new Float32Array(n), r = fsIn / fsOut;
    for (let i = 0; i < n; i++) {
      const p = i * r, k = Math.floor(p), f = p - k;
      out[i] = k + 1 < x.length ? x[k] + (x[k + 1] - x[k]) * f : x[k];
    }
    return out;
  }
  // Raw microphone (e.g. 48 kHz) -> 4 kHz, zero-phase anti-alias filter so timing is preserved
  function decimateAudio(x, fsIn, fsOut = 4000) {
    if (Math.abs(fsIn - fsOut) < 1) return Float32Array.from(x);
    const y = filtfilt(x, butter('lp', 900, fsIn, 4), Math.round(fsIn * 0.05));
    return resampleFs(y, fsIn, fsOut);
  }

  // ---------- peak finding ----------
  function findPeaks(y, minDist, thr) {
    const c = [];
    for (let i = 1; i < y.length - 1; i++) if (y[i] > thr && y[i] >= y[i - 1] && y[i] > y[i + 1]) c.push(i);
    c.sort((a, b) => y[b] - y[a]);
    const acc = [];
    for (const i of c) if (acc.every(j => Math.abs(j - i) >= minDist)) acc.push(i);
    return acc.sort((a, b) => a - b);
  }

  // ---------- PPG (finger on camera) ----------
  function processPPG(ppg) {
    const t = ppg && ppg.t;
    if (!t || t.length < 60) return { ok: false, reason: 'few' };
    const fs = 100, t0 = t[0], t1 = t[t.length - 1];
    let best = null;
    for (const name of ['r', 'g']) {
      const v = ppg[name];
      if (!v || v.length !== t.length) continue;
      const m = mean(v), u = resampleT(t, v, fs, t0, t1);
      const yP = filtfilt(u, band(0.6, 4, fs, 2), fs * 2);
      const hf = filtfilt(u, butter('hp', 6, fs, 2), fs);
      const snr = std(yP) / (std(hf) + 1e-9);
      const sat = m > 250 || m < 3;
      const score = sat ? snr * 0.2 : snr;
      if (!best || score > best.score) best = { name, u, yP, snr, score, mean: m };
    }
    if (!best) return { ok: false, reason: 'nodata' };
    // blood volume up -> light intensity down, so invert
    let y = best.yP.map(v => -v);
    let yT = filtfilt(best.u, band(0.6, 8, fs, 2), fs * 2).map(v => -v);
    const d0 = new Float64Array(y.length);
    for (let i = 1; i < y.length; i++) d0[i] = y[i] - y[i - 1];
    if (-pct(d0, 0.01) > pct(d0, 0.99)) { y = y.map(v => -v); yT = yT.map(v => -v); } // upstroke must be the steep side
    const amp = pct(y, 0.95) - pct(y, 0.05);
    const pk = findPeaks(y, 33, median(y) + 0.1 * amp).filter(i => {
      let mn = Infinity;
      for (let k = Math.max(0, i - 50); k <= i; k++) mn = Math.min(mn, y[k]);
      return y[i] - mn >= 0.35 * amp;
    });
    const dT = new Float64Array(yT.length);
    for (let i = 1; i < yT.length - 1; i++) dT[i] = yT[i + 1] - yT[i - 1];
    const beats = [];
    for (const i of pk) {
      let bi = -1;
      for (let k = Math.max(1, i - 35); k <= i; k++) if (bi < 0 || dT[k] > dT[bi]) bi = k;
      if (bi < 0) continue;
      beats.push({ pk: t0 + parab(y, i) * 10, ft: t0 + parab(dT, bi) * 10, amp: y[i] });
    }
    // template correlation = signal quality
    let sqi = 0;
    if (beats.length >= 4) {
      const segs = [];
      for (const b of beats) {
        const s = Math.round((b.ft - t0) / 10) - 10;
        if (s >= 0 && s + 60 <= yT.length) segs.push({ b, seg: yT.slice(s, s + 60) });
      }
      if (segs.length >= 3) {
        const tpl = new Float64Array(60);
        for (const s of segs) for (let j = 0; j < 60; j++) tpl[j] += s.seg[j] / segs.length;
        let good = 0;
        for (const s of segs) { s.b.c = corr(s.seg, tpl); if (s.b.c >= 0.8) good++; }
        sqi = good / segs.length;
      }
    }
    const rr = [];
    for (let i = 1; i < beats.length; i++) rr.push(beats[i].ft - beats[i - 1].ft);
    const medRR = median(rr);
    const rrN = rr.filter(v => v > 0.6 * medRR && v < 1.6 * medRR);
    const ok = beats.length >= 4 && medRR > 300 && medRR < 2000 && sqi >= 0.3 && best.snr >= 1.3;
    return {
      ok, fs, t0, y: yT, beats, sqi, channel: best.name, snr: best.snr, mean: best.mean,
      medRR, hr: ok ? 60000 / medRR : NaN, rrCV: rrN.length > 2 ? std(rrN) / mean(rrN) : NaN,
    };
  }

  // ---------- PCG (microphone on chest) ----------
  function pcgEnvelope(pcg) {
    const fs = pcg.fs;
    const x = filtfilt(pcg.data, band(25, 400, fs, 4), Math.round(fs * 0.25));
    const s = pct(Array.from(x, Math.abs), 0.995) || 1;
    const xn = new Float64Array(x.length);
    for (let i = 0; i < x.length; i++) { let v = x[i] / s; v = v > 1.5 ? 1.5 : v < -1.5 ? -1.5 : v; xn[i] = v / 1.5; }
    const win = Math.round(fs * 0.02), hop = Math.round(fs * 0.005), n = Math.floor((xn.length - win) / hop) + 1;
    const E = new Float64Array(Math.max(0, n));
    for (let k = 0; k < n; k++) {
      let acc = 0;
      for (let j = 0; j < win; j++) { const q = xn[k * hop + j] ** 2; if (q > 1e-12) acc -= q * Math.log(q); }
      E[k] = acc / win;
    }
    const Es = movAvg(E, 5), med = median(Es), sc = (pct(Es, 0.98) - med) || 1;
    const env = Es.map(v => (v - med) / sc);
    return { x: xn, fs, t0: pcg.t0, env, envFs: fs / hop, envT0: pcg.t0 + (win / 2) * 1000 / fs };
  }

  function ensemble(sig, sigT0, sigFs, anchors, tauMin, tauMax) {
    const step = 1000 / sigFs, L = Math.round((tauMax - tauMin) / step) + 1, acc = new Float64Array(L);
    let n = 0;
    for (const f of anchors) {
      const i0 = Math.round((f + tauMin - sigT0) / step);
      if (i0 < 0 || i0 + L > sig.length) continue;
      for (let j = 0; j < L; j++) acc[j] += sig[i0 + j];
      n++;
    }
    if (!n) return null;
    for (let j = 0; j < L; j++) acc[j] /= n;
    return { y: acc, n, step, tauMin };
  }

  function makePeakNear(env, envT0, envFs) {
    const dt = 1000 / envFs;
    return (center, half) => {
      const i0 = Math.max(1, Math.round((center - half - envT0) / dt));
      const i1 = Math.min(env.length - 2, Math.round((center + half - envT0) / dt));
      if (i1 <= i0) return null;
      let bi = i0;
      for (let i = i0; i <= i1; i++) if (env[i] > env[bi]) bi = i;
      return { t: envT0 + parab(env, bi) * dt, amp: env[bi], i: bi };
    };
  }
  function envStats(env, envT0, envFs, a, b) {
    const dt = 1000 / envFs, i0 = Math.max(0, Math.round((a - envT0) / dt)), i1 = Math.min(env.length - 1, Math.round((b - envT0) / dt));
    if (i1 - i0 < 10) return null;
    const seg = env.slice(i0, i1 + 1);
    const m = median(seg);
    return { med: m, spread: Math.max(0.02, pct(seg, 0.75) - m) };
  }

  // PCG-only fallback when the pulse channel failed: S1/S2 by interval alternation
  function pcgOnly(P) {
    const { env, envFs, envT0 } = P, dt = 1000 / envFs, m = median(env), sp = Math.max(0.02, pct(env, 0.75) - m);
    const pk = findPeaks(env, Math.round(150 / dt), m + 4 * sp);
    if (pk.length < 6) return null;
    const ts = pk.map(i => envT0 + parab(env, i) * dt), iv = [];
    for (let i = 1; i < ts.length; i++) iv.push(ts[i] - ts[i - 1]);
    const even = mean(iv.filter((_, i) => i % 2 === 0)), odd = mean(iv.filter((_, i) => i % 2 === 1));
    const s1 = ts.filter((_, i) => (even < odd ? i % 2 === 0 : i % 2 === 1));
    const s1iv = [];
    for (let i = 1; i < s1.length; i++) s1iv.push(s1[i] - s1[i - 1]);
    const med = median(s1iv);
    return { s1, hr: med > 300 && med < 2000 ? 60000 / med : NaN, sys: Math.min(even, odd) };
  }

  // ---------- sound-anchored pairing (fallback for a weak pulse wave) ----------
  // Found on a real recording (front camera + screen light): heart sounds were clear but the pulse
  // wave was so weak that beat detection on the camera alone picked up noise as extra beats.
  // Here every pulse wave is searched for after its own S1 instead.
  function ppgChannel(ppg, name) {
    const t = ppg.t, v = ppg[name];
    if (!t || !v || v.length !== t.length || t.length < 60) return null;
    const fs = 100, t0 = t[0], u = resampleT(t, v, fs, t0, t[t.length - 1]);
    // more blood, less light: invert; the direction is checked later on the averaged wave
    const yT = filtfilt(u, band(0.6, 8, fs, 2), fs * 2).map(x => -x);
    const dT = new Float64Array(yT.length);
    for (let i = 1; i < yT.length - 1; i++) dT[i] = yT[i + 1] - yT[i - 1];
    return { name, fs, t0, y: yT, d: dT, mean: mean(v) };
  }
  // S1 and S2 from the sound alone: the short interval (systole) follows S1, the long one (diastole) follows S2
  function soundBeats(P) {
    const { env, envFs, envT0 } = P, dt = 1000 / envFs, m = median(env), sp = Math.max(0.02, pct(env, 0.75) - m);
    const pk = findPeaks(env, Math.round(150 / dt), m + 4 * sp);
    if (pk.length < 12) return null;
    const ts = pk.map(i => envT0 + parab(env, i) * dt), amp = pk.map(i => env[i]), iv = [];
    for (let i = 1; i < ts.length; i++) iv.push(ts[i] - ts[i - 1]);
    // two interval groups: split at the largest gap between sorted intervals
    const so = iv.slice().sort((a, b) => a - b);
    let cut = -1, gap = 0;
    for (let i = Math.floor(so.length * 0.2); i < Math.ceil(so.length * 0.8) && i < so.length - 1; i++) if (so[i + 1] - so[i] > gap) { gap = so[i + 1] - so[i]; cut = i; }
    if (cut < 0) return null;
    const thr = (so[cut] + so[cut + 1]) / 2, short = median(iv.filter(v => v <= thr)), long = median(iv.filter(v => v > thr));
    if (!(short >= 200 && short <= 450 && long / short >= 1.15)) return null;
    const beats = [];
    for (let i = 0; i < ts.length - 1; i++) {
      const d = ts[i + 1] - ts[i];
      if (d <= thr && d >= 0.7 * short && d <= 1.3 * short) beats.push({ s1: ts[i], s1a: amp[i], s2: ts[i + 1], s2a: amp[i + 1] });
    }
    const s1iv = [];
    for (let i = 1; i < beats.length; i++) s1iv.push(beats[i].s1 - beats[i - 1].s1);
    const T = median(s1iv);
    if (!(beats.length >= 8 && T > 300 && T < 2000)) return null;
    const regular = s1iv.filter(v => v > 0.7 * T && v < 1.3 * T).length / s1iv.length;
    if (regular < 0.7) return null;
    return { beats, T, short, long, s1iv };
  }
  function soundAnchored(ppg, C) {
    const SB = soundBeats(C);
    if (!SB || !ppg) return null;
    const { beats, T } = SB, pre = 100, post = Math.min(700, 0.9 * T);
    let best = null;
    for (const name of ['r', 'g']) {
      const ch = ppgChannel(ppg, name);
      if (!ch) continue;
      const L = Math.round((pre + post) / 10), segs = [];
      for (const b of beats) {
        const i0 = Math.round((b.s1 - pre - ch.t0) / 10);
        if (i0 >= 0 && i0 + L <= ch.y.length) segs.push({ b, seg: ch.y.slice(i0, i0 + L), i0 });
      }
      if (segs.length < 8) continue;
      const tpl = new Float64Array(L);
      for (const s of segs) for (let j = 0; j < L; j++) tpl[j] += s.seg[j] / segs.length;
      for (const s of segs) s.c = corr(s.seg, tpl);
      const mc = median(segs.map(s => s.c));
      if (!best || mc > best.mc) best = { ch, segs, tpl, mc, L };
    }
    if (!best) return null;
    const { ch, segs, tpl, mc } = best;
    // direction: more blood, less light (already inverted), so the pulse is a peak of the averaged wave.
    // mean delay: the steepest upstroke 50-400 ms after S1. Found on real recordings (front camera, green light,
    // 2026-12-11): the averaged wave has a first rise ~150 ms after S1 and a second, higher hump ~450-500 ms;
    // searching before the highest point picked the second hump (429 ms instead of ~150).
    let bj = -1;
    for (let j = 1; j < tpl.length - 1; j++) { const tau = j * 10 - pre; if (tau >= 50 && tau <= 400 && (bj < 0 || tpl[j + 1] - tpl[j - 1] > tpl[bj + 1] - tpl[bj - 1])) bj = j; }
    if (bj < 0) return null;
    const tau = bj * 10 - pre, pairs = [];
    // this beat's pulse arrival: shift the template's upstroke (tau-150 .. tau+250 ms) over the beat,
    // +-80 ms, and take the best match. With a weak, slow upstroke this is steadier than the steepest point.
    const w0 = Math.max(0, bj - 15), w1 = Math.min(tpl.length - 1, bj + 25), W = tpl.slice(w0, w1 + 1);
    for (const s of segs) {
      const xc = [];
      for (let sh = -8; sh <= 8; sh++) {
        const a = s.i0 + w0 + sh;
        xc.push(a < 0 || a + W.length > ch.y.length ? -2 : corr(ch.y.slice(a, a + W.length), W));
      }
      let k = 0;
      for (let i = 1; i < xc.length; i++) if (xc[i] > xc[k]) k = i;
      if (xc[k] <= -2) continue;
      const shift = (parab(xc, k) - 8) * 10;
      pairs.push({ s1: s.b.s1, s1a: s.b.s1a, s2: s.b.s2, s2a: s.b.s2a, ft: s.b.s1 + tau + shift, pk: NaN, c: s.c, valid: s.c >= 0.5 && xc[k] >= 0.5 });
    }
    const good = pairs.filter(p => p.valid), share = pairs.length ? good.length / pairs.length : 0;
    const ok = good.length >= 8 && share >= 0.6 && mc >= 0.5;
    return { ok, SB, ch, pairs, good, share, mc, tau, T };
  }

  // ---------- systolic time intervals (SPEC_METRICS v1) ----------
  // Per beat: S1, S2 (sound), foot (steepest pulse upstroke) and the dicrotic notch of the pulse wave.
  // The notch is found on the pulse wave averaged over beats aligned on S2 (the sound gives S2 to a few ms,
  // and the notch follows S2 by a constant travel time, so this keeps it sharp): first local minimum after the
  // systolic peak, or, without a true minimum, the point where the fall flattens most. It is then located in
  // each beat by matching the shape around it.
  // IVCT = (foot - S1) - (notch - S2): the camera/microphone offset is in both terms and cancels.
  // Thresholds marked "provisional" are set on simulated data and must be checked on real recordings.
  const STI_EMPTY = () => ({ ivct: NaN, ivctIQR: NaN, ptt: NaN, pttIQR: NaN, lvetSnd: NaN, lvetPpg: NaN, lvet: NaN, lvetAgreement: null, ivctLvet: NaN, notchQuality: NaN, stiBeats: 0, stiReason: '' });
  function findNotch(tpl, pj, T, dt) {
    const amp = tpl[pj] - Math.min(...tpl.slice(Math.max(0, pj - Math.round(300 / dt)), pj + 1));
    if (!(amp > 0)) return null;
    const a = pj + Math.round(80 / dt), b = Math.min(tpl.length - 2, pj + Math.round(0.45 * T / dt));
    for (let j = a; j <= b; j++) {
      if (tpl[j] < tpl[j - 1] && tpl[j] <= tpl[j + 1]) {
        let mx = tpl[j];
        for (let k = j; k < Math.min(tpl.length, j + Math.round(150 / dt)); k++) mx = Math.max(mx, tpl[k]);
        return { j, kind: 'minimum', q: Math.min(1, (mx - tpl[j]) / amp) };
      }
    }
    // no true minimum: the fall flattens and steepens again (2nd derivative crosses zero downwards)
    const d1 = j => tpl[j + 1] - tpl[j - 1];
    let maxDown = 0;
    for (let j = pj + 1; j <= b; j++) maxDown = Math.min(maxDown, d1(j));
    for (let j = a + 1; j <= b - 1; j++) {
      if (d1(j) > d1(j - 1) && d1(j) >= d1(j + 1) && d1(j) < 0 && maxDown < 0) return { j, kind: 'inflection', q: 0.5 * Math.max(0, 1 - d1(j) / maxDown) };
    }
    return null;
  }
  function sysTimes(Y, pairs, T) {
    const r = STI_EMPTY(), { y, fs, t0 } = Y, dt = 1000 / fs;
    const use = pairs.filter(p => p.valid && Number.isFinite(p.ft) && Number.isFinite(p.s1) && Number.isFinite(p.s2) && p.s2 > p.s1);
    if (use.length < 4) { r.stiReason = 'too few beats with S1, S2 and a pulse wave'; return r; }
    // average wave aligned on S2, from 500 ms before to 0.75 RR after
    const pre = 500, L = Math.round((pre + 0.75 * T) / dt);
    const tpl = new Float64Array(L); let n = 0;
    for (const p of use) { const i0 = Math.round((p.s2 - pre - t0) / dt); if (i0 >= 0 && i0 + L <= y.length) { for (let j = 0; j < L; j++) tpl[j] += y[i0 + j]; n++; } }
    if (n < 4) { r.stiReason = 'too few complete pulse waves'; return r; }
    for (let j = 0; j < L; j++) tpl[j] /= n;
    // systolic peak: highest point 30-300 ms after the typical foot
    const footS2 = median(use.map(p => p.ft - p.s2));
    let pj = -1;
    for (let j = Math.round((pre + footS2 + 30) / dt); j <= Math.round((pre + footS2 + 300) / dt) && j < L; j++) if (j >= 0 && (pj < 0 || tpl[j] > tpl[pj])) pj = j;
    const N = pj > 0 ? findNotch(tpl, pj, T, dt) : null;
    // provisional: a minimum at least 2% of the pulse amplitude deep, or a fall that flattens to 30% of its steepest slope
    if (!N || (N.kind === 'minimum' ? N.q < 0.02 : N.q < 0.35)) { r.stiReason = 'no dicrotic notch in the pulse wave'; return r; }
    r.notchQuality = N.q; r.notchKind = N.kind; r.notchTpl = { tpl: Array.from(tpl), pre, dt, peak: pj, notch: N.j };
    // each beat: shift the shape around the notch (+-120 ms) by up to +-50 ms, take the best match
    // the foot on the wave averaged over beats aligned on S1 (steepest upstroke)
    const preF = 100, LF = Math.round((preF + Math.min(700, 0.8 * T)) / dt), tF = new Float64Array(LF); let nF = 0;
    for (const p of use) { const i0 = Math.round((p.s1 - preF - t0) / dt); if (i0 >= 0 && i0 + LF <= y.length) { for (let j = 0; j < LF; j++) tF[j] += y[i0 + j]; nF++; } }
    const dF = j => tF[j + 1] - tF[j - 1];
    let fj = -1;
    for (let j = 2; j < LF - 2; j++) if (fj < 0 || dF(j) > dF(fj)) fj = j;
    // sub-sample refinement (10 ms steps)
    const sub = (g, j) => { const a = g(j - 1), b = g(j), c = g(j + 1), den = a - 2 * b + c; return den ? j + Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / den)) : j; };
    const footS1 = sub(dF, fj) * dt - preF, pttT = (N.kind === 'minimum' ? sub(j => -tpl[j], N.j) : N.j) * dt - pre, s1s2 = median(use.map(p => p.s2 - p.s1));
    // detected event times from S1, kept for display even when the derived intervals are not plausible
    r.events = { s2: s1s2, foot: footS1, peak: pj * dt - pre + s1s2, notch: s1s2 + pttT, notchKind: N.kind };
    // per beat (for the spread and to require the events in each beat): shape matching around the foot and the notch
    const match = (TPL, j, anchor, preW) => {
      const w0 = Math.max(0, j - 12), W = TPL.slice(w0, Math.min(TPL.length, j + 13)), i0 = Math.round((anchor - preW - t0) / dt), xc = [];
      for (let sh = -5; sh <= 5; sh++) { const a = i0 + w0 + sh; xc.push(a < 0 || a + W.length > y.length ? -2 : corr(y.slice(a, a + W.length), W)); }
      let k = 0;
      for (let i = 1; i < xc.length; i++) if (xc[i] > xc[k]) k = i;
      return xc[k] >= 0.5 ? (parab(xc, k) - 5) * dt : null;
    };
    const per = [];
    for (const p of use) {
      const sf = match(tF, fj, p.s1, preF), sn = match(tpl, N.j, p.s2, pre);
      if (sf == null || sn == null) continue;
      const foot = p.s1 + footS1 + sf, notch = p.s2 + pttT + sn, ivct = (foot - p.s1) - (notch - p.s2);
      per.push({ ivct, ptt: notch - p.s2, lvetP: notch - foot, lvetS: (p.s2 - p.s1) - ivct });
    }
    if (per.length < 4) { r.stiReason = 'dicrotic notch not found in enough beats'; return r; }
    const col = k => per.map(x => x[k]), iqr = v => pct(v, 0.75) - pct(v, 0.25);
    // values from the averaged waves (more precise than per-beat medians on a noisy camera signal: about
    // 7 vs 10 ms SD of IVCT between simulated recordings); spreads (IQR) from the beats
    r.ivct = footS1 - pttT; r.ivctIQR = iqr(col('ivct'));
    r.ptt = pttT; r.pttIQR = iqr(col('ptt'));
    // LVET from sound (S1S2 - IVCT) and from the pulse wave (notch - foot, per beat). Note: with events from the
    // same beats these are algebraically the same quantity, so they can only differ by averaging.
    r.lvetSnd = s1s2 - r.ivct; r.lvetPpg = median(col('lvetP'));
    r.lvetAgreement = Math.abs(r.lvetSnd - r.lvetPpg) <= 30;
    r.lvet = r.lvetAgreement ? (r.lvetSnd + r.lvetPpg) / 2 : r.lvetSnd;
    r.stiBeats = per.length;
    // physiologically impossible values mean the events were not found correctly: show nothing rather than a guess
    if (!(r.ivct >= 0 && r.ivct <= 200 && r.lvet >= 150 && r.lvet <= 450)) {
      const keep = { notchQuality: r.notchQuality, stiBeats: r.stiBeats, events: r.events };
      return Object.assign(STI_EMPTY(), keep, { stiReason: `implausible values (IVCT ${Math.round(r.ivct)} ms, LVET ${Math.round(r.lvet)} ms)` });
    }
    r.ivctLvet = r.ivct / r.lvet;
    return r;
  }
  // normalised RMSSD of consecutive pulse intervals (RR filtered to 0.6-1.6 x median)
  function nRMSSD(feet) {
    const rr = [];
    for (let i = 1; i < feet.length; i++) rr.push(feet[i] - feet[i - 1]);
    const m = median(rr), okI = v => v > 0.6 * m && v < 1.6 * m, d = [];
    for (let i = 1; i < rr.length; i++) if (okI(rr[i]) && okI(rr[i - 1])) d.push(rr[i] - rr[i - 1]);
    const v = rr.filter(okI);
    return d.length >= 3 ? Math.sqrt(mean(d.map(x => x * x))) / mean(v) : NaN;
  }

  function processAcc(acc, feet) {
    if (!acc || !acc.t || acc.t.length < 120) return null;
    const fs = 50, t0 = acc.t[0], t1 = acc.t[acc.t.length - 1];
    const u = resampleT(acc.t, acc.z, fs, t0, t1);
    const y = filtfilt(u, band(2, 15, fs, 2), fs);
    const ens = feet && feet.length > 3 ? ensemble(y, t0, fs, feet, -800, 400) : null;
    return { t0, fs, y, ens };
  }

  // ---------- main analysis ----------
  // Camera frames with the same timestamp as the previous one are copies (a double-started measurement in
  // v0.5.3 and earlier recorded every frame twice): keep the first.
  function dedupeFrames(ppg) {
    if (!ppg || !ppg.t) return { ppg, dup: 0 };
    const keep = [];
    for (let i = 0; i < ppg.t.length; i++) if (i === 0 || ppg.t[i] !== ppg.t[i - 1]) keep.push(i);
    const dup = ppg.t.length - keep.length;
    if (!dup) return { ppg, dup };
    const o = {};
    for (const k of Object.keys(ppg)) o[k] = Array.isArray(ppg[k]) && ppg[k].length === ppg.t.length ? keep.map(i => ppg[k][i]) : ppg[k];
    return { ppg: o, dup };
  }
  function analyze(raw) {
    const out = { kind: raw.kind || 'live', created: raw.created, mode: raw.mode, cam: raw.cam, tips: [] };
    const DF = dedupeFrames(raw.ppg);
    if (DF.dup) { raw = Object.assign({}, raw, { ppg: DF.ppg }); out.duplicateFrames = DF.dup; }
    const P = processPPG(raw.ppg);
    const C = raw.pcg && raw.pcg.data && raw.pcg.data.length > raw.pcg.fs * 4 ? pcgEnvelope(raw.pcg) : null;
    out.ppg = P; out.pcg = C;
    out.durS = P.ok ? (P.y.length / P.fs) : C ? C.x.length / C.fs : 0;
    out.metrics = { hrPPG: P.ok ? P.hr : NaN, hrPCG: NaN, delayMed: NaN, delayIQR: NaN, s1s2Med: NaN, systFrac: NaN, deficitN: 0, rrCV: P.ok ? P.rrCV : NaN, nRMSSD: P.ok ? nRMSSD(P.beats.map(b => b.ft)) : NaN };
    Object.assign(out.metrics, STI_EMPTY(), { stiReason: 'heart sounds and pulse wave were not both found' });
    out.pairs = []; out.deficits = [];
    let pcgOk = false, pcgSQI = 0;

    if (C && P.ok) {
      const feet = P.beats.map(b => b.ft), T = P.medRR;
      const ens = ensemble(C.env, C.envT0, C.envFs, feet, -800, 400);
      if (ens) {
        const y = ens.y, st = ens.step, L = y.length, ymax = Math.max(...y), ymed = median(y);
        const cands = [];
        for (let j = 5; j < L - 5; j++) {
          const tau = -800 + j * st;
          if (tau < -760 || tau > 360) continue;
          let isMax = true;
          for (let k = -5; k <= 5; k++) if (k && y[j + k] > y[j]) { isMax = false; break; }
          if (isMax) cands.push(j);
        }
        let best = null;
        for (const a of cands) for (const b of cands) {
          if (b <= a) continue;
          const ta = -800 + a * st, tb = -800 + b * st, gap = tb - ta;
          if (ta > -30 || gap < 200 || gap > Math.min(520, 0.62 * T)) continue;
          let sc = y[a] + y[b];
          if (ta < -520) sc -= ((-520 - ta) / 250) * 0.5 * ymax;
          if (!best || sc > best.sc) best = { a, b, ta, tb, gap, sc };
        }
        const mad = median(Array.from(y, v => Math.abs(v - ymed))) * 1.4826 + 1e-6;
        out.ens = { tauMin: -800, step: st, pcg: y, n: ens.n };
        if (best) {
          out.timing = best;
          const snr1 = (y[best.a] - ymed) / mad, snr2 = (y[best.b] - ymed) / mad;
          out.ensSNR = Math.min(snr1, snr2);
          const near = makePeakNear(C.env, C.envT0, C.envFs);
          for (const b of P.beats) {
            const bg = envStats(C.env, C.envT0, C.envFs, b.ft - 0.9 * T, b.ft + 0.1 * T);
            const p1 = near(b.ft + best.ta, 70);
            if (!p1 || !bg) continue;
            const p2 = near(p1.t + best.gap, 70);
            const v1 = p1.amp > bg.med + 4 * bg.spread, v2 = !!p2 && p2.amp > bg.med + 3 * bg.spread;
            out.pairs.push({ ft: b.ft, pk: b.pk, s1: p1.t, s1a: p1.amp, s2: p2 ? p2.t : null, s2a: p2 ? p2.amp : 0, valid: v1 && v2 });
          }
          const good = out.pairs.filter(p => p.valid);
          pcgSQI = out.pairs.length ? good.length / out.pairs.length : 0;
          pcgOk = out.ensSNR >= 4 && pcgSQI >= 0.5 && good.length >= 4;
          if (pcgOk) {
            const d = good.map(p => p.ft - p.s1), s = good.map(p => p.s2 - p.s1);
            out.metrics.delayMed = median(d);
            out.metrics.delayIQR = pct(d, 0.75) - pct(d, 0.25);
            out.metrics.s1s2Med = median(s);
            out.metrics.systFrac = out.metrics.s1s2Med / T;
            // beats heard but with no pulse wave reaching the finger
            const s1med = median(good.map(p => p.s1a));
            // Found on a real recording (green light, 2026-12-11): a beat flagged "no pulse" had a weaker pulse
            // wave of the usual shape (correlation 0.76 with the averaged wave) that beat detection missed.
            // A heard beat counts as "without pulse" only if no wave of the usual shape is near its expected time
            // (shape correlation >= 0.7: the real weak wave 0.83, a simulated premature beat without pulse 0.54).
            const W0 = -100, WL = Math.round(0.35 * P.fs), segAt = ft => { const i0 = Math.round((ft + W0 - P.t0) / 1000 * P.fs); return i0 >= 0 && i0 + WL <= P.y.length ? P.y.slice(i0, i0 + WL) : null; };
            const tpl = new Float64Array(WL); let tn = 0;
            for (const p of good) { const sg = segAt(p.ft); if (sg) { for (let j = 0; j < WL; j++) tpl[j] += sg[j]; tn++; } }
            const waveNear = ft => { if (tn < 4) return -1; let bc = -1; for (let sh = -60; sh <= 60; sh += 10) { const sg = segAt(ft + sh); if (sg) bc = Math.max(bc, corr(sg, tpl)); } return bc; };
            for (let k = 0; k < P.beats.length - 1; k++) {
              const f0 = P.beats[k].ft, f1 = P.beats[k + 1].ft;
              if (f1 - f0 < 1.45 * T) continue;
              const ws = f0 + best.ta + best.gap + 150, we = f1 + best.ta - 150;
              if (we - ws < 100) continue;
              const pk = near((ws + we) / 2, (we - ws) / 2);
              if (!pk || pk.amp < 0.5 * s1med) continue;
              const p2 = near(pk.t + 0.85 * best.gap, 0.25 * best.gap);
              if (!p2 || p2.amp < 0.25 * s1med) continue;
              const wc = waveNear(pk.t - best.ta);
              if (wc >= 0.7) { (out.weakBeats = out.weakBeats || []).push({ t: pk.t, corr: wc }); continue; }
              out.deficits.push({ t: pk.t, s2: p2.t, amp: pk.amp });
            }
            out.metrics.deficitN = out.deficits.length;
            const s1t = good.map(p => p.s1).concat(out.deficits.map(d => d.t)).sort((a, b) => a - b), iv = [];
            for (let i = 1; i < s1t.length; i++) { const v = s1t[i] - s1t[i - 1]; if (v > 250 && v < 2000) iv.push(v); }
            if (iv.length > 2) out.metrics.hrPCG = 60000 / median(iv);
            Object.assign(out.metrics, sysTimes(P, good, T));
          }
        }
      }
      // ensembles of the other channels for the "average heart cycle" view
      if (out.ens) {
        const e2 = ensemble(P.y, P.t0, P.fs, feet, -800, 600);
        out.ens.ppg = e2 ? e2.y : null;
        out.ens.ppgStep = 10;
      }
    }
    let soundClear = false;
    if (C && !pcgOk) {
      const f = pcgOnly(C);
      if (f) { out.pcgOnly = f; if (!P.ok) out.metrics.hrPCG = f.hr; }
      // clear heart sounds but a weak pulse wave: look for each pulse after its own S1
      const A = soundAnchored(raw.ppg, C);
      // S1/S2 were found from the sound alone (regular systole/diastole rhythm), so the sound itself was clear
      soundClear = !!A;
      if (A && A.ok) {
        const { SB, ch, pairs, good, share, T } = A, m = out.metrics;
        const d = good.map(p => p.ft - p.s1), s = good.map(p => p.s2 - p.s1);
        const fiv = [];
        for (let i = 1; i < pairs.length; i++) {
          const a = pairs[i - 1], b = pairs[i], ds = b.s1 - a.s1;
          if (a.valid && b.valid && ds > 0.7 * T && ds < 1.3 * T) fiv.push(b.ft - a.ft);
        }
        const rrN = SB.s1iv.filter(v => v > 0.6 * T && v < 1.6 * T);
        Object.assign(m, {
          hrPPG: fiv.length > 2 ? 60000 / median(fiv) : NaN, hrPCG: 60000 / T,
          delayMed: median(d), delayIQR: pct(d, 0.75) - pct(d, 0.25), s1s2Med: median(s), systFrac: median(s) / T,
          deficitN: NaN, rrCV: rrN.length > 2 ? std(rrN) / mean(rrN) : NaN, nRMSSD: nRMSSD(good.map(p => p.ft)),
        }, sysTimes(ch, good, T));
        const feet = good.map(p => p.ft);
        out.anchor = 'sound';
        out.ppg = { ok: true, fs: ch.fs, t0: ch.t0, y: ch.y, beats: good.map(p => ({ ft: p.ft, pk: p.pk, c: p.c })), sqi: share, channel: ch.name, snr: P.snr, mean: ch.mean, medRR: T, hr: m.hrPPG, rrCV: m.rrCV, anchored: true };
        out.pairs = pairs; out.deficits = [];
        const e1 = ensemble(C.env, C.envT0, C.envFs, feet, -800, 400), e2 = ensemble(ch.y, ch.t0, ch.fs, feet, -800, 600);
        if (e1) {
          out.ens = { tauMin: -800, step: e1.step, pcg: e1.y, n: e1.n, ppg: e2 ? e2.y : null, ppgStep: 10 };
          out.timing = { ta: -m.delayMed, tb: -m.delayMed + m.s1s2Med, gap: m.s1s2Med };
        }
        const expected = Math.max(1, (C.x.length / C.fs * 1000) / T);
        pcgSQI = Math.min(1, SB.beats.length / expected);
        pcgOk = true;
      }
    }
    const PP = out.ppg;
    out.acc = processAcc(raw.acc, PP.ok ? PP.beats.map(b => b.ft) : null);

    // quality verdict
    const ppgSQI = PP.ok ? PP.sqi : 0;
    out.quality = { ppg: ppgSQI, pcg: pcgSQI, pcgOk, soundClear: pcgOk || soundClear, ensSNR: out.ensSNR || 0, anchor: out.anchor || 'pulse' };
    out.score = Math.round(100 * (0.5 * ppgSQI + 0.5 * (pcgOk ? pcgSQI : 0)));
    // sound-anchored results are never better than "fair": the pulse wave itself was weak
    out.label = out.anchor === 'sound' ? 'fair' : P.ok && ppgSQI >= 0.75 && pcgOk && pcgSQI >= 0.75 ? 'good' : P.ok && pcgOk ? 'fair' : 'poor';
    if (out.anchor === 'sound') out.tips.push('ppg_weak_anchored');
    else if (!P.ok) out.tips.push('ppg_none');
    else if (ppgSQI < 0.6) out.tips.push('ppg_unstable');
    if (!C) out.tips.push('pcg_none');
    else if (!pcgOk && !soundClear) out.tips.push('pcg_weak');
    return out;
  }

  // ---------- assessment (SPEC_METRICS v1.1): baseline, z-scores, traffic light ----------
  // No diagnoses: the levels only say how readings compare with reference values and the person's own baseline.
  // v1.1 (founder's decision, 2026-12-11): notch-based metrics (IVCT, LVET, LVETI, IVCT/LVET, PTT) are in
  // development and not used. The baseline part uses only S1-S2 (sound only) and S1->pulse (relative); a
  // baseline "orange" needs both on the same day (S1-S2 shorter AND S1->pulse longer), because S1->pulse
  // alone also changes with the blood vessels.
  const DAYMS = 864e5;
  const LABELS = { hr: 'Heart rate', s1s2: 'S1–S2', delay: 'S1 → pulse' };
  const CONCERN = { s1s2: -1, delay: 1 };
  // S1-S2 gets shorter as the heart beats faster, so days with a different pulse cannot be compared directly.
  // It is brought to 70 bpm with a linear slope of 2.0 ms per bpm. The slope is the one of total systole in
  // Weissler et al., Circulation 1968 (QS2: 2.1 men, 2.0 women); the 11 real recordings of 2026-12-11/12
  // (one person, 61-84 bpm) give 2.1 ms per bpm. Provisional: to be tuned when recordings of more people exist.
  const S1S2_REF_HR = 70, S1S2_SLOPE = 2.0;
  function s1s2AtRef(s1s2, hr) { return Number.isFinite(s1s2) && Number.isFinite(hr) ? s1s2 + S1S2_SLOPE * (hr - S1S2_REF_HR) : NaN; }
  function keyMetrics(e) {
    const m = e.metrics || {}, hr = Number.isFinite(m.hrPCG) ? m.hrPCG : m.hrPPG;
    // the baseline comparison uses S1-S2 at 70 bpm
    return { hr, s1s2: s1s2AtRef(m.s1s2Med, hr), delay: m.delayMed, deficit: m.deficitN, nRMSSD: m.nRMSSD };
  }
  function sdFloor(k, mu, sd) { return Math.max(Number.isFinite(sd) ? sd : 0, 0.03 * Math.abs(mu), k === 'hr' ? 3 : 5); }
  function assess({ current, history = [], now = Date.now(), symptoms = {} } = {}) {
    const out = { emergency: !!(symptoms.chestPain || symptoms.breathless || symptoms.fainted), level: 'none', reasons: [], notes: [], reasonCodes: [], noteCodes: [], z: null, baseline: null };
    if (!current || current.label === 'poor' || !current.metrics) { out.reasons.push('Measurement failed. Please measure again.'); return out; }
    const cur = keyMetrics(current);
    const sameSetup = e => e.grip === current.grip && e.cam === current.cam && (e.phone == null || current.phone == null || e.phone === current.phone) && (e.label === 'good' || e.label === 'fair');
    // baseline: same grip + camera + phone, quality fair or better, made 2-14 days ago, at least 3
    const bl = history.filter(e => sameSetup(e) && e.at >= now - 14 * DAYMS && e.at < now - 2 * DAYMS).map(keyMetrics);
    const base = {};
    for (const k of Object.keys(LABELS)) {
      const v = bl.map(x => x[k]).filter(Number.isFinite);
      if (v.length >= 3) { const mu = mean(v); base[k] = { mean: mu, sd: sdFloor(k, mu, std(v)), n: v.length }; }
    }
    out.baseline = { n: bl.length, metrics: base };
    if (bl.length < 3) out.noteCodes.push({ code: 'base', n: bl.length });
    if (bl.length < 3) out.notes.push(`Personal baseline: ${bl.length} of at least 3 measurements with this grip and camera, made 2–14 days ago.`);
    const zOf = (k, v) => base[k] && Number.isFinite(v) ? (v - base[k].mean) / base[k].sd : NaN;
    const off = (k, z) => Number.isFinite(z) && CONCERN[k] * z >= 2;
    out.z = {};
    for (const k of Object.keys(LABELS)) if (base[k]) { const z = zOf(k, cur[k]); out.z[k] = { value: cur[k], mean: base[k].mean, sd: base[k].sd, z, concern: !!CONCERN[k] && off(k, z) }; }
    const both = e => { const x = keyMetrics(e); return off('s1s2', zOf('s1s2', x.s1s2)) && off('delay', zOf('delay', x.delay)); };
    // reasons are objects { t: English text, code, n }; the interface translates them by code
    const orange = [], yellow = [];
    // baseline pattern: S1-S2 >= 2 SD shorter AND S1->pulse >= 2 SD longer, on >= 2 of the last 3 days
    const recent = history.filter(e => sameSetup(e) && e.at > now - 3 * DAYMS && e.at < now).concat([current]);
    const days = new Set(recent.filter(both).map(e => Math.floor((now - (e.at ?? now)) / DAYMS)));
    if (days.size >= 2) orange.push({ code: 'pattern', n: days.size, t: `S1–S2 shorter and S1 → pulse longer than your baseline on ${days.size} of the last 3 days.` });
    const hr = cur.hr;
    if (hr > 120 || hr < 40) orange.push({ code: 'hr', n: Math.round(hr), t: `Resting heart rate ${Math.round(hr)} bpm.` });
    if (cur.deficit >= 3) orange.push({ code: 'def', n: cur.deficit, t: `${cur.deficit} beats without pulse in this recording.` });
    if ((hr >= 101 && hr <= 120) || (hr >= 40 && hr <= 49)) yellow.push({ code: 'hr', n: Math.round(hr), t: `Resting heart rate ${Math.round(hr)} bpm.` });
    // provisional threshold from the spec, to be tuned on data
    if (cur.nRMSSD > 0.10) yellow.push({ code: 'irr', t: 'Irregular intervals between beats.' });
    if (cur.deficit >= 1 && cur.deficit <= 2) yellow.push({ code: 'def', n: cur.deficit, t: `${cur.deficit} beat${cur.deficit > 1 ? 's' : ''} without pulse in this recording.` });
    if (!days.size || days.size < 2) {
      const zs = out.z.s1s2 && out.z.s1s2.concern, zd = out.z.delay && out.z.delay.concern;
      if (zs && zd) yellow.push({ code: 'both', t: 'S1–S2 shorter and S1 → pulse longer than your baseline today.' });
      else if (zs) yellow.push({ code: 's1s2', t: 'S1–S2 is shorter than your baseline today.' });
      else if (zd) yellow.push({ code: 'delay', t: 'S1 → pulse is longer than your baseline today (it also changes with the blood vessels).' });
    }
    const list = orange.length ? orange.concat(yellow) : yellow;
    out.level = orange.length ? 'orange' : yellow.length ? 'yellow' : 'green';
    out.reasons = list.map(x => x.t); out.reasonCodes = list.map(x => ({ code: x.code, n: x.n }));
    return out;
  }

  // ---------- series: one continuous recording analysed in equal parts ----------
  function sliceRaw(raw, a, b) {
    const p = raw.pcg, i0 = Math.max(0, Math.round((a - p.t0) * p.fs / 1000)), i1 = Math.min(p.data.length, Math.round((b - p.t0) * p.fs / 1000));
    const pick = (o, keys) => {
      if (!o || !o.t) return o;
      const idx = []; o.t.forEach((t, i) => { if (t >= a && t < b) idx.push(i); });
      const r = {}; for (const k of Object.keys(o)) r[k] = Array.isArray(o[k]) && o[k].length === o.t.length ? idx.map(i => o[k][i]) : o[k];
      return r;
    };
    return Object.assign({}, raw, { pcg: { fs: p.fs, t0: p.t0 + i0 * 1000 / p.fs, data: p.data.slice(i0, Math.max(i0, i1)) }, ppg: pick(raw.ppg), acc: raw.acc ? pick(raw.acc) : raw.acc });
  }
  // mean over the parts that are not poor (at least 2); spread = SD between parts
  function seriesSummary(parts) {
    const ok = parts.filter(r => r.label !== 'poor');
    const keys = ['hrPPG', 'hrPCG', 's1s2Med', 'delayMed', 'nRMSSD', 'systFrac'];
    const metrics = {}, spread = {};
    for (const k of keys) { const v = ok.map(r => r.metrics[k]).filter(Number.isFinite); metrics[k] = v.length >= 2 ? mean(v) : NaN; spread[k] = v.length >= 2 ? std(v) : NaN; }
    // beats without pulse: the highest count in one part (the thresholds are per recording)
    const d = ok.map(r => r.metrics.deficitN).filter(Number.isFinite);
    metrics.deficitN = d.length ? Math.max(...d) : NaN;
    const label = ok.length < 2 ? 'poor' : ok.some(r => r.label === 'fair') ? 'fair' : 'good';
    return { n: parts.length, used: ok.length, label, metrics, spread };
  }

  // ---------- pulse-wave shape from the camera alone (diagnostics: "finger only") ----------
  // averaged over beats aligned on the foot, -200..+800 ms, scaled to 0..1
  function ppgWave(ppg) {
    const P = processPPG(ppg);
    if (!P.ok) return { ok: false, reason: P.reason || 'no clear pulse wave' };
    const E = ensemble(P.y, P.t0, P.fs, P.beats.map(b => b.ft), -200, 800);
    if (!E) return { ok: false, reason: 'no complete pulse waves' };
    let mn = Infinity, mx = -Infinity;
    for (const v of E.y) { mn = Math.min(mn, v); mx = Math.max(mx, v); }
    return { ok: true, tauMin: -200, step: E.step, y: Array.from(E.y, v => (v - mn) / ((mx - mn) || 1)), n: E.n, hr: P.hr, sqi: P.sqi, channel: P.channel };
  }
  function waveCorr(a, b) { const n = Math.min(a.length, b.length); return n > 10 ? corr(a.slice(0, n), b.slice(0, n)) : NaN; }

  // ---------- camera diagnostics (not used in metrics or the assessment) ----------
  // shape features of an averaged pulse wave from ppgWave(): first hump, second hump, notch between them
  function waveFeatures(w) {
    if (!w || !w.ok) return null;
    const y = w.y, at = i => w.tauMin + i * w.step, idx = tau => Math.round((tau - w.tauMin) / w.step);
    let foot = Infinity; for (let i = 0; i <= idx(0); i++) foot = Math.min(foot, y[i]);
    const h = i => y[i] - foot;
    const isMax = i => y[i] >= y[i - 1] && y[i] >= y[i + 1] && (y[i] > y[i - 1] || y[i] > y[i + 1]);
    let p1 = -1;
    for (let i = idx(0) + 1; i < Math.min(y.length - 1, idx(450)); i++) if (h(i) > 0.3 && isMax(i)) { p1 = i; break; }
    if (p1 < 0) return { first: null, second: null, notch: null, ratio: NaN };
    let m = -1, p2 = -1;
    // the second hump must come before the next beat starts to rise
    const lim = Math.min(750, Number.isFinite(w.hr) ? 0.7 * 60000 / w.hr : 750);
    for (let i = p1 + 1; i < Math.min(y.length - 1, idx(lim)); i++) {
      if (m < 0 && y[i] <= y[i - 1] && y[i] < y[i + 1]) m = i;
      else if (m >= 0 && isMax(i)) { p2 = i; break; }
    }
    let notch = m >= 0 && p2 >= 0 && y[p2] - y[m] >= 0.02 ? { kind: 'dip', t: at(m), depth: y[p2] - y[m] } : null;
    const second = p2 >= 0 && notch ? { t: at(p2), h: h(p2) } : null;
    if (!notch) {
      // no real minimum: a shoulder, where the fall flattens between two steeper parts
      const d = i => y[i + 1] - y[i - 1], end = Math.min(y.length - 2, idx(lim));
      for (let i = p1 + 4; i < end; i++) {
        if (!(d(i) < 0 && d(i) >= d(i - 1) && d(i) > d(i + 1))) continue;
        let before = 0, after = 0;
        for (let k = p1 + 1; k < i; k++) before = Math.min(before, d(k));
        for (let k = i + 1; k <= Math.min(end, i + 15); k++) after = Math.min(after, d(k));
        if (before < 0 && after <= 0.3 * before && 1 - d(i) / ((before + after) / 2) >= 0.4) { notch = { kind: 'shoulder', t: at(i), level: h(i), flattening: 1 - d(i) / ((before + after) / 2) }; break; }
      }
    }
    return { first: { t: at(p1), h: h(p1) }, second, notch, ratio: second ? second.h / h(p1) : NaN };
  }
  // strongest regular line above 6 Hz in an unevenly sampled camera signal (screen flicker shows up here)
  function specLine(t, v) {
    const n = Math.min(t.length, v.length);
    if (n < 60) return null;
    const m = mean(v.slice(0, n)), fps = (n - 1) * 1000 / (t[n - 1] - t[0]), spec = [];
    for (let fq = 6; fq < fps / 2 - 0.3; fq += 0.1) { // from 6 Hz: below that the harmonics of the pulse itself dominate
      let re = 0, im = 0;
      for (let i = 0; i < n; i++) { const a = 2 * Math.PI * fq * (t[i] - t[0]) / 1000; re += (v[i] - m) * Math.cos(a); im += (v[i] - m) * Math.sin(a); }
      spec.push([fq, re * re + im * im]);
    }
    if (spec.length < 10) return null;
    const bg = median(spec.map(x => x[1])) || 1e-12; let top = spec[0];
    for (const x of spec) if (x[1] > top[1]) top = x;
    return { hz: Math.round(top[0] * 10) / 10, db: Math.round(10 * Math.log10(top[1] / bg) * 10) / 10 };
  }
  // response of the camera signal to a sudden change of the screen light at time ts (ms):
  // x = 0 before, 1 at the new level (mean of ts+2..3 s); overshoot past 1, rebound back, settling
  function stepResponse(t, v, ts) {
    const seg = (a, b) => v.filter((_, i) => t[i] >= a && t[i] < b);
    const preV = seg(ts - 1500, ts - 100), postV = seg(ts + 2000, ts + 3000);
    if (preV.length < 10 || postV.length < 10) return { ok: false, reason: 'too few frames' };
    const pre = mean(preV), post = mean(postV), S = post - pre;
    // pulse ripple before the step (detrended), as share of the step
    const preT = t.filter(x => x >= ts - 1500 && x < ts - 100), b = preT.length ? (preV[preV.length - 1] - preV[0]) / ((preT[preT.length - 1] - preT[0]) || 1) : 0;
    const noise = std(preV.map((x, i) => x - b * (preT[i] - preT[0])));
    const out = { ok: Math.abs(S) > 3 * noise, pre, post, step: S, stepPct: 100 * S / (pre || 1), noisePct: 100 * noise / (Math.abs(S) || 1) };
    if (!out.ok) { out.reason = 'the step is not larger than the pulse ripple'; return out; }
    const pts = []; t.forEach((x, i) => { if (x >= ts && x <= ts + 3000) pts.push({ t: x - ts, x: (v[i] - pre) / S }); });
    const c50 = pts.find(p => p.x >= 0.5); out.t50 = c50 ? c50.t : NaN;
    let o = pts[0]; for (const p of pts) if (p.x > o.x) o = p;
    out.overshoot = { pct: 100 * Math.max(0, o.x - 1), t: o.t };
    let r = null; for (const p of pts) if (p.t > o.t && (!r || p.x < r.x)) r = p;
    out.rebound = r && r.x < 1 ? { pct: 100 * (1 - r.x), t: r.t } : { pct: 0, t: NaN };
    let last = 0; for (const p of pts) if (Math.abs(p.x - 1) > 0.1) last = p.t;
    out.settleMs = last;
    return out;
  }

  // ---------- simulation (clearly labelled demo data) ----------
  function rng(seed) {
    let a = seed >>> 0;
    return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  }
  function simulate(opt = {}) {
    const o = Object.assign({ dur: 20, hr: 72, delay: 230, s1s2: 330, pvcAt: 9, noise: 0.08, ppgNoise: 0.35, seed: 7, audioOffset: 0, ivct: 50, notch: true }, opt);
    // ground truth (SPEC_METRICS v1): pulse foot (steepest upstroke) = S1 + IVCT + PTT, dicrotic notch = S2 + PTT,
    // so LVET = S1S2 - IVCT. Default PTT keeps the old meaning of "delay": foot = S1 + delay + 90 ms.
    const ptt = opt.ptt != null ? opt.ptt : o.delay + 90 - 50;
    const R = rng(o.seed), gauss = () => Math.sqrt(-2 * Math.log(R() + 1e-12)) * Math.cos(2 * Math.PI * R());
    const fs = 4000, N = o.dur * fs, pcg = new Float32Array(N), RR = 60000 / o.hr;
    const beats = []; // {s1, pulse:boolean, s1s2}
    let t = 600;
    while (t < o.dur * 1000 - 400) {
      beats.push({ s1: t, pulse: true, s1s2: o.s1s2 });
      let next = t + RR * (1 + 0.03 * Math.sin(t / 2300) + 0.02 * (R() - 0.5));
      if (o.pvcAt != null && t < o.pvcAt * 1000 && next >= o.pvcAt * 1000) {
        const pvc = t + 0.6 * RR;
        beats.push({ s1: pvc, pulse: false, s1s2: o.s1s2 * 0.82, pvc: true });
        next = t + 2 * RR;
      }
      t = next;
    }
    const burst = (t0, f1, f2, sig, A) => {
      const i0 = Math.max(0, Math.floor((t0 - 4 * sig) * fs / 1000)), i1 = Math.min(N - 1, Math.ceil((t0 + 4 * sig) * fs / 1000));
      for (let i = i0; i <= i1; i++) {
        const tt = i * 1000 / fs - t0, w = Math.exp(-0.5 * (tt / sig) ** 2);
        pcg[i] += A * w * (Math.sin(2 * Math.PI * f1 * tt / 1000) + 0.6 * Math.sin(2 * Math.PI * f2 * tt / 1000 + 0.7));
      }
    };
    for (const b of beats) {
      const a = 1 + 0.1 * (R() - 0.5);
      burst(b.s1, 48, 95, 22, 1.0 * a * (b.pvc ? 1.2 : 1));
      burst(b.s1 + b.s1s2, 70, 140, 16, 0.7 * a * (b.pvc ? 0.6 : 1));
    }
    let hum = 0;
    for (let i = 0; i < N; i++) { hum = 0.995 * hum + 0.05 * gauss(); pcg[i] += o.noise * gauss() + 0.02 * hum; }
    // PPG frames at ~30 fps with jitter
    const pt = [], pr = [], pg = [];
    // s = time from the foot. Systolic wave: rising half-Gaussian whose steepest point is the foot (mean = sigma),
    // slower fall; with a notch: a dip at LVET and the diastolic (reflected) wave after it; without: a smooth fall
    const SR = 70;
    const pulseShape = (s, lvet) => {
      if (s < -3 * SR) return 0;
      let v = s < SR ? Math.exp(-0.5 * ((s - SR) / SR) ** 2) : Math.exp(-0.5 * ((s - SR) / (o.notch ? 0.45 * lvet : 0.6 * lvet)) ** 2);
      if (o.notch) v += 0.35 * Math.exp(-0.5 * ((s - lvet - 60) / 50) ** 2) - 0.1 * Math.exp(-0.5 * ((s - lvet) / 20) ** 2);
      return v;
    };
    for (const b of beats) { b.foot = b.s1 + o.ivct + ptt; b.lvet = b.s1s2 - o.ivct; }
    for (let tt = 0; tt < o.dur * 1000; tt += 33.3 + 2 * (R() - 0.5)) {
      let v = 0;
      for (const b of beats) if (b.pulse) { const s = tt - b.foot; if (s > -250 && s < 1000) v += pulseShape(s, b.lvet); }
      const drift = 2 * Math.sin(tt / 4000) + 0.004 * tt / 10;
      pt.push(+tt.toFixed(2));
      pr.push(170 + drift - 3 * v + o.ppgNoise * gauss());
      pg.push(35 + 0.3 * drift - 0.6 * v + o.ppgNoise * 0.5 * gauss());
    }
    const at = [], az = [];
    for (let tt = 0; tt < o.dur * 1000; tt += 16.7) {
      let v = 0.08 * Math.sin(2 * Math.PI * tt / 4000);
      for (const b of beats) { const s = tt - b.s1 - 40; if (s > -60 && s < 200) v += 0.03 * Math.exp(-0.5 * (s / 25) ** 2) * Math.sin(s / 8); }
      at.push(+tt.toFixed(2)); az.push(v + 0.004 * gauss());
    }
    return {
      v: 1, kind: 'sim', created: new Date().toISOString(), mode: 'sim', cam: 'sim',
      pcg: { fs, t0: o.audioOffset, data: pcg }, ppg: { t: pt, r: pr, g: pg }, acc: { t: at, z: az },
      truth: { beats, delay: o.delay, ivct: o.ivct, ptt, lvet: o.s1s2 - o.ivct, notch: o.notch },
    };
  }

  // ---------- save / load (.json) ----------
  function toB64(u8) {
    if (typeof btoa === 'function') {
      let s = '';
      for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      return btoa(s);
    }
    return Buffer.from(u8).toString('base64');
  }
  function fromB64(b64) {
    if (typeof atob === 'function') { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  function serialize(raw) {
    const d = raw.pcg.data;
    let mx = 0;
    for (let i = 0; i < d.length; i++) mx = Math.max(mx, Math.abs(d[i]));
    const sc = mx > 0 ? 32000 / mx : 1, i16 = new Int16Array(d.length);
    for (let i = 0; i < d.length; i++) i16[i] = Math.round(d[i] * sc);
    const r2 = a => Array.from(a || [], v => Math.round(v * 100) / 100);
    return JSON.stringify({
      app: 'UrekNebz', v: 1, kind: raw.kind, created: raw.created, mode: raw.mode, cam: raw.cam, device: raw.device || '', meta: raw.meta || null,
      pcg: { fs: raw.pcg.fs, t0: raw.pcg.t0, scale: sc, i16: toB64(new Uint8Array(i16.buffer)) },
      ppg: { t: r2(raw.ppg.t), r: r2(raw.ppg.r), g: r2(raw.ppg.g), grid: raw.ppg.grid ? raw.ppg.grid.map(x => x ? r2(x) : null) : undefined },
      acc: raw.acc ? { t: r2(raw.acc.t), z: Array.from(raw.acc.z || [], v => Math.round(v * 1e5) / 1e5) } : null,
    });
  }
  function deserialize(txt) {
    const o = typeof txt === 'string' ? JSON.parse(txt) : txt;
    if (!o || o.app !== 'UrekNebz' || !o.pcg) throw new Error('format');
    const u8 = fromB64(o.pcg.i16), i16 = new Int16Array(u8.buffer, u8.byteOffset, u8.byteLength >> 1), data = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) data[i] = i16[i] / o.pcg.scale;
    return { kind: o.kind === 'sim' ? 'sim' : 'file', created: o.created, mode: o.mode, cam: o.cam, device: o.device, meta: o.meta || null, pcg: { fs: o.pcg.fs, t0: o.pcg.t0, data }, ppg: o.ppg, acc: o.acc };
  }

  return { assess, s1s2AtRef, S1S2_REF_HR, S1S2_SLOPE, sliceRaw, seriesSummary, ppgWave, waveCorr, waveFeatures, stepResponse, specLine, analyze, simulate, serialize, deserialize, decimateAudio, median, pct, mean, std, filtfilt, band, butter };
})();
if (typeof module !== 'undefined') module.exports = DSP;
