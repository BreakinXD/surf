/* SURF engine: BPM, key, Camelot code, energy and waveform from raw audio.
   Input: mono Float32Array at 22050 Hz. No libraries, runs in a browser worker or in Node. */
function SurfEngine() {
  const SR = 22050, HOP = 256, FPS = SR / HOP;
  const NOTES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

  // Camelot number for a tonic 0..11 (C = 0). C major is 8B and A minor is 8A; a fifth up adds one.
  function camelot(tonic, minor) {
    const major = minor ? (tonic + 3) % 12 : tonic;
    return ((major * 7 + 7) % 12 + 1) + (minor ? 'A' : 'B');
  }

  function makeFFT(n) {
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), rev = new Uint32Array(n);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
    const re = new Float64Array(n), im = new Float64Array(n), win = new Float64Array(n), mag = new Float64Array(n / 2 + 1);
    for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
    return function (x, at) {
      for (let i = 0; i < n; i++) { const s = at + i; re[rev[i]] = s >= 0 && s < x.length ? x[s] * win[i] : 0; }
      im.fill(0);
      for (let size = 2; size <= n; size *= 2) {
        const half = size / 2, step = n / size;
        for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < half; j++, k += step) {
          const a = i + j, b = a + half, tr = re[b] * cos[k] + im[b] * sin[k], ti = im[b] * cos[k] - re[b] * sin[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
      for (let i = 0; i <= n / 2; i++) mag[i] = Math.hypot(re[i], im[i]) * 4 / n;
      return mag;
    };
  }

  // ---------- Onsets: how much louder each frequency band gets, frame by frame ----------
  function onsets(x) {
    const N = 1024, fft = makeFFT(N), frames = Math.max(1, Math.floor(x.length / HOP)), B = 36;
    const edge = [], mel = f => 2595 * Math.log10(1 + f / 700), inv = m => 700 * (10 ** (m / 2595) - 1);
    for (let i = 0; i <= B; i++) edge.push(Math.round(inv(mel(30) + (mel(10500) - mel(30)) * i / B) * N / SR));
    for (let i = 1; i <= B; i++) if (edge[i] <= edge[i - 1]) edge[i] = edge[i - 1] + 1;
    const env = new Float32Array(frames), low = new Float32Array(frames), thump = new Float32Array(frames), prev = new Float64Array(B), prev2 = new Float64Array(B);
    let bright = 0, total = 0, sub0 = 0, sub1 = 0;
    const G = [2, 5, 10, 18, 27, B], bands = G.map(() => new Float32Array(frames)), hits = [0, 1, 2].map(() => new Float32Array(frames));
    for (let t = 0; t < frames; t++) {
      const m = fft(x, t * HOP - N / 2);
      let sum = 0, bass = 0, sub = 0;
      for (let b = 0; b < B; b++) {
        let e = 0; for (let k = edge[b]; k < edge[b + 1]; k++) e += m[k] * m[k];
        if (b > B * 0.6) bright += e; total += e; if (b < 2) sub += e; bands[G.findIndex(g => b < g)][t] += e;
        const v = Math.log(1 + 1000 * Math.sqrt(e)), d = Math.max(0, v - Math.max(prev[b], prev2[b]));
        if (t > 1) { sum += d; if (b < 4) bass += d; hits[b < 4 ? 0 : b < 20 ? 1 : 2][t] += d; }
        prev2[b] = prev[b]; prev[b] = v;
      }
      env[t] = sum / B; low[t] = bass / 4;
      sub = Math.sqrt(sub); if (t > 1) thump[t] = Math.max(0, sub - Math.max(sub0, sub1)); sub1 = sub0; sub0 = sub;
    }
    return { env: flatten(env), low: flatten(low), thump, bands, hits, bright: total ? bright / total : 0 };
  }
  function flatten(e) { // subtract the local average so only real hits stay
    const n = e.length, w = Math.round(FPS * 0.4), out = new Float32Array(n);
    let s = 0; const c = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) c[i + 1] = s += e[i];
    for (let i = 0; i < n; i++) { const a = Math.max(0, i - w), b = Math.min(n, i + w + 1); out[i] = Math.max(0, e[i] - (c[b] - c[a]) / (b - a)); }
    return out;
  }

  // ---------- Tempo ----------
  const LO = 60, HI = 200;
  function acf(e, a, len, maxLag) {
    let mean = 0; for (let i = 0; i < len; i++) mean += e[a + i]; mean /= len;
    const r = new Float64Array(maxLag + 2);
    for (let l = 0; l <= maxLag + 1; l++) { let s = 0; for (let i = 0; i + l < len; i++) s += (e[a + i] - mean) * (e[a + i + l] - mean); r[l] = s / (len - l); }
    const z = r[0] || 1; for (let l = 0; l < r.length; l++) r[l] /= z;
    return r;
  }
  const at = (r, l) => { const i = Math.floor(l), f = l - i; return i + 1 < r.length ? r[i] * (1 - f) + r[i + 1] * f : 0; };
  const prior = b => Math.exp(-0.5 * (Math.log2(b / 138) / 0.75) ** 2);
  function combScore(r, b) {
    const T = FPS * 60 / b;
    return (at(r, T) + 0.7 * at(r, 2 * T) + 0.35 * at(r, 3 * T) + 0.6 * at(r, 4 * T) + 0.4 * at(r, T / 2)) / 3.05;
  }
  function bestTempo(r) {
    let best = { bpm: 0, s: -1 };
    for (let b = LO; b < HI; b *= 1.004) { const s = Math.max(0, combScore(r, b)) * prior(b); if (s > best.s) best = { bpm: b, s }; }
    return best;
  }
  // Strength of a steady pulse at exactly this tempo over the whole track
  function pulse(e, bpm, a, n) {
    let total = 0, tot = 0; for (let i = 0; i < n; i++) tot += e[a + i];
    for (const [h, w] of [[1, 1], [2, 0.7], [4, 0.5]]) {
      const w0 = 2 * Math.PI * bpm * h / 60 / FPS, c = Math.cos(w0), s = Math.sin(w0);
      let pr = 1, pi = 0, re = 0, im = 0;
      for (let i = 0; i < n; i++) { const v = e[a + i]; re += v * pr; im += v * pi; const q = pr * c - pi * s; pi = pr * s + pi * c; pr = q; }
      total += w * Math.hypot(re, im);
    }
    return tot ? total / tot / 2.2 : 0;
  }
  function refine(e, bpm, a, n, span) {
    let best = bpm, top = -1;
    const step = Math.max(0.004, 6 / (n / FPS) * 0.6);
    for (let b = bpm * (1 - span); b <= bpm * (1 + span); b += step) { const s = pulse(e, b, a, n); if (s > top) { top = s; best = b; } }
    for (let d = step / 2; d > 0.004; d /= 2) for (const b of [best - d, best + d]) { const s = pulse(e, b, a, n); if (s > top) { top = s; best = b; } }
    return { bpm: best, s: top };
  }
  function tempo(env, low) {
    const n = env.length, secs = n / FPS, win = Math.min(n, Math.round(FPS * 12)), hop = Math.round(FPS * 6);
    const maxLag = Math.min(win - 2, Math.ceil(FPS * 60 / LO * 4) + 2), sum = new Float64Array(maxLag + 2), parts = [];
    for (let a = 0; a + win <= n; a += hop) {
      let p = 0; for (let i = 0; i < win; i++) p += env[a + i];
      if (p / win < 1e-4) continue;
      const r = acf(env, a, win, maxLag), rl = acf(low, a, win, maxLag);
      for (let l = 0; l < r.length; l++) { r[l] = 0.75 * r[l] + 0.25 * rl[l]; sum[l] += r[l]; }
      parts.push({ a, r });
    }
    if (!parts.length) return null;
    for (let l = 0; l < sum.length; l++) sum[l] /= parts.length;
    const g = bestTempo(sum);
    if (g.s <= 0.02) return null;
    // Local tempo per window, near the overall one, tells us whether the tempo moves
    const local = parts.map(p => { let b0 = g.bpm, s0 = -1; for (let b = g.bpm * 0.92; b < g.bpm * 1.08; b *= 1.002) { const s = combScore(p.r, b); if (s > s0) { s0 = s; b0 = b; } } return s0 > 0.08 ? b0 : null; }).filter(Boolean).sort((a, b) => a - b);
    const q = f => local[Math.min(local.length - 1, Math.floor(local.length * f))];
    const spread = local.length > 3 ? (q(0.85) - q(0.15)) / g.bpm : 0;
    const drift = spread > 0.02;
    let bpm;
    if (drift) bpm = q(0.5);
    else {
      bpm = refine(env, g.bpm, 0, n, 0.015).bpm;
      const near = Math.round(bpm); if (Math.abs(bpm - near) < 0.04 + 1.5 / secs) bpm = near;
    }
    let alt = null, altS = 0;
    for (const m of [0.5, 2, 2 / 3, 1.5, 0.75, 4 / 3]) { const b = bpm * m; if (b < 55 || b > 210) continue; const s = Math.max(0, combScore(sum, b)) * prior(b); if (s > altS) { altS = s; alt = b; } }
    return { bpm, drift, range: drift ? [q(0.15), q(0.85)] : null, sure: Math.max(0, Math.min(1, (g.s - altS) / g.s * 1.6 + (g.s > 0.25 ? 0.25 : 0))), alt };
  }
  // Time in seconds of the first beat, from where the hits line up with the tempo grid
  function firstBeat(env, thump, bpm) {
    const T = FPS * 60 / bpm, steps = 48; let best = 0, top = -1;
    const n = Math.min(env.length, Math.round(FPS * 60));
    let ea = 0, ta = 0; for (let i = 0; i < n; i++) { ea += env[i]; ta += thump[i]; } ea = ea || 1; ta = ta || 1;
    for (let p = 0; p < steps; p++) {
      let s = 0; for (let t = p / steps * T; t < n - 1; t += T) { const i = Math.round(t); s += env[i] / ea + 2 * Math.max(thump[i], thump[i + 1]) / ta; }
      if (s > top) { top = s; best = p / steps * T; }
    }
    return best / FPS;
  }

  // ---------- Key ----------
  // Pitch profiles learned from electronic music (Faraldo et al., "edma", as published in Essentia).
  // Register weights and the lean towards minor were tuned on 150 Beatport previews with known keys.
  const MAJ = [1, .29, .5, .4, .6, .56, .32, .8, .31, .45, .42, .39], MIN = [1, .31, .44, .58, .33, .49, .29, .78, .43, .29, .53, .32];
  const REG = [45, 52, 60, 72, 84, 200], REGW = [1.2, 1.1, .7, 1.2, 1, .7], LEAN = 0.15;
  function corr(a, b, shift) {
    let ma = 0, mb = 0; for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; } ma /= 12; mb /= 12;
    let s = 0, sa = 0, sb = 0;
    for (let i = 0; i < 12; i++) { const u = a[(i + shift) % 12] - ma, v = b[i] - mb; s += u * v; sa += u * u; sb += v * v; }
    return sa ? s / Math.sqrt(sa * sb) : 0;
  }
  function key(x) {
    const times = [], N = 8192, fft = makeFFT(N), hop = Math.max(4096, Math.floor(x.length / 1000)), peaks = [], run = new Float64Array(N / 2 + 2);
    const k0 = Math.ceil(40 * N / SR), k1 = Math.floor(3500 * N / SR);
    let cs = 0, sn = 0;
    for (let a = 0; a + N <= x.length || a === 0; a += hop) {
      const m = fft(x, a), list = [];
      let top = 0; for (let k = k0; k < k1; k++) if (m[k] > top) top = m[k];
      if (top < 1e-4) continue;
      for (let k = 0; k <= N / 2; k++) run[k + 1] = run[k] + m[k];
      for (let k = k0; k < k1; k++) if (m[k] > m[k - 1] && m[k] >= m[k + 1] && m[k] > top * 0.01) {
        // Even out loud and quiet regions of the spectrum so a big sub does not drown the chords
        const w = Math.max(6, k >> 2), lo = Math.max(1, k - w), hi = Math.min(N / 2, k + w), loc = (run[hi + 1] - run[lo]) / (hi - lo + 1);
        if (m[k] < loc * 1.6) continue;
        const l = Math.log(m[k - 1] + 1e-12), c = Math.log(m[k] + 1e-12), r = Math.log(m[k + 1] + 1e-12), d = 0.5 * (l - r) / (l - 2 * c + r || 1);
        const f = (k + d) * SR / N, p = 69 + 12 * Math.log2(f / 440), v = Math.sqrt(m[k] / top) * Math.min(1, m[k] / loc / 6);
        list.push([p, v]);
        if (f > 110) { const o = 2 * Math.PI * (p - Math.round(p)); cs += v * Math.cos(o); sn += v * Math.sin(o); }
      }
      if (list.length) { peaks.push(list); times.push((a + N / 2) / SR); }
    }
    if (!peaks.length) return null;
    const tune = Math.atan2(sn, cs) / (2 * Math.PI), regs = REG.map(() => new Float64Array(12)), moments = [];
    for (const list of peaks) {
      const now = new Float32Array(12); moments.push(now);
      const c = REG.map(() => new Float64Array(12));
      for (const [p0, v] of list) {
        const p = p0 - tune, near = Math.round(p);
        const w = v * Math.cos(Math.PI * (p - near)) ** 2; c[REG.findIndex(e => p < e)][near % 12] += w; now[near % 12] += w;
      }
      // each register votes equally in every frame, so one loud moment cannot decide the key
      c.forEach((a, r) => { const mx = Math.max(...a); if (mx) for (let i = 0; i < 12; i++) regs[r][i] += a[i] / mx; });
    }
    const chroma = new Float64Array(12);
    regs.forEach((a, r) => { for (let i = 0; i < 12; i++) { chroma[i] += a[i] * REGW[r]; chroma[(i + 5) % 12] += a[i] * REGW[r] * 0.2; } }); // 0.2: a note also hints at the fifth below
    const mx = Math.max(...chroma); if (!mx) return null; for (let i = 0; i < 12; i++) chroma[i] = Math.sqrt(chroma[i] / mx);
    const all = [];
    for (let t = 0; t < 12; t++) { all.push({ tonic: t, minor: false, s: corr(chroma, MAJ, t) }); all.push({ tonic: t, minor: true, s: corr(chroma, MIN, t) + LEAN }); }
    all.sort((a, b) => b.s - a.s);
    const [a, b] = all;
    return { tonic: a.tonic, minor: a.minor, alt: { tonic: b.tonic, minor: b.minor }, sure: Math.max(0, Math.min(1, (a.s - b.s) / 0.2)), cents: Math.round(tune * 100), chroma: Array.from(chroma), times, moments };
  }

  // ---------- Groove, sections and chords, all measured on the beat grid ----------
  const pct = a => { const m = Math.max(...a) || 1; return Array.from(a, v => Math.round(v / m * 99)); };
  function layout(o, k, bpm, beat, secs) {
    const T = 60 / bpm, beats = Math.max(1, Math.floor((secs - beat) / T)), frame = t => Math.min(o.env.length - 1, Math.max(0, Math.round(t * FPS)));
    // Which of the four beats starts the bar: where the low end and the loudness change most often
    const lvl = b => { let s = 0, l = 0; const a = frame(beat + b * T), z = frame(beat + (b + 1) * T); for (let i = a; i < z; i++) for (let g = 0; g < 6; g++) { const e = o.bands[g][i]; s += e; if (g < 2) l += e; } return [Math.log10(s / (z - a || 1) + 1e-7), Math.log10(l / (z - a || 1) + 1e-7)]; };
    const L = []; for (let b = 0; b < beats; b++) L.push(lvl(b));
    // chords usually change on the first beat of a bar, so that counts most
    const notes = L.map(() => new Float64Array(12)); if (k) k.times.forEach((t, i) => { const b = Math.floor((t - beat) / T); if (notes[b]) for (let n = 0; n < 12; n++) notes[b][n] += k.moments[i][n]; });
    for (const c of notes) { const z = Math.hypot(...c) || 1; for (let n = 0; n < 12; n++) c[n] /= z; }
    const vote = [0, 0, 0, 0]; for (let b = 1; b < beats; b++) { let same = 0; for (let n = 0; n < 12; n++) same += notes[b][n] * notes[b - 1][n]; vote[b % 4] += (1 - same) * 2 + Math.min(1.5, Math.abs(L[b][0] - L[b - 1][0]) + 0.5 * Math.abs(L[b][1] - L[b - 1][1])) ** 2; }
    const bar = vote.indexOf(Math.max(...vote));
    const groove = o.hits.map(h => { const g = new Float64Array(16); for (let b = bar; b < beats; b++) for (let q = 0; q < 4; q++) { const c = frame(beat + (b + q / 4) * T); let m = 0; for (let i = Math.max(0, c - 2); i <= c + 3; i++) m = Math.max(m, h[i] || 0); g[((b - bar) % 4) * 4 + q] += m; } return pct(g); });
    // Eight-beat parts: loudness, bass and the notes being played
    const parts = [], harm = [];
    for (let b = bar; b + 8 <= beats; b += 8) { let s = 0, l = 0; for (let i = b; i < b + 8; i++) { s += 10 ** L[i][0]; l += 10 ** L[i][1]; } parts.push([s, l]); const c = new Float64Array(12); if (k) k.times.forEach((t, i) => { if (t >= beat + b * T && t < beat + (b + 8) * T) for (let n = 0; n < 12; n++) c[n] += k.moments[i][n]; }); harm.push(pct(c)); }
    const top = Math.max(...parts.map(p => p[0]), 1e-9), topL = Math.max(...parts.map(p => p[1]), 1e-9), rel = (v, m) => Math.max(0, Math.round(100 + 25 * Math.log10(v / m + 1e-9)));
    const mean = o.bands.map(b => { let s = 0; for (const v of b) s += v; return Math.log10(s / b.length + 1e-9); }), hi = Math.max(...mean);
    return { bar, groove, parts: parts.map(p => [rel(p[0], top), rel(p[1], topL)]), harm, balance: mean.map(v => Math.max(0, Math.round(100 + (v - hi) * 25))) };
  }

  // ---------- Energy and waveform ----------
  function shape(x, n) {
    const out = [], step = x.length / n;
    for (let i = 0; i < n; i++) { let p = 0; for (let j = Math.floor(i * step), e = Math.floor((i + 1) * step); j < e; j += 3) { const v = Math.abs(x[j]); if (v > p) p = v; } out.push(p); }
    const m = Math.max(...out) || 1; return out.map(v => Math.round(v / m * 100));
  }
  function energy(x, env, bright) {
    let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * x[i];
    const db = 10 * Math.log10(s / x.length + 1e-9); let hit = 0; for (const v of env) hit += v; hit /= env.length;
    const c = v => Math.max(0, Math.min(1, v));
    // Loudness, how busy the hits are, and brightness. The scale is set so that 999 real club tracks spread over it.
    const on = (v, a, b) => c(Math.log(Math.max(v, 1e-6) / a) / Math.log(b / a));
    const e = 0.35 * c((db + 24) / 17) + 0.4 * on(hit, 0.008, 0.12) + 0.25 * on(bright, 0.002, 0.2);
    return Math.max(1, Math.min(10, Math.round(1 + (9 * e - 2) * 1.406)));
  }

  function analyze(x) {
    const o = onsets(x), t = tempo(o.env, o.low), k = key(x);
    const beat = t ? firstBeat(o.env, o.thump, t.bpm) : 0;
    return {
      v: 3, chroma: k && pct(k.chroma), ...(t ? layout(o, k, t.bpm, beat, x.length / SR) : {}), seconds: x.length / SR, bpm: t && Math.round(t.bpm * 100) / 100, bpmSure: t ? t.sure : 0, bpmAlt: t && t.alt, drift: t && t.range,
      beat,
      tonic: k ? k.tonic : null, minor: k ? k.minor : null, keySure: k ? k.sure : 0, keyAlt: k && k.alt, cents: k ? k.cents : 0,
      energy: energy(x, o.env, o.bright), wave: shape(x, 240)
    };
  }
  return { SR, NOTES, camelot, analyze, name: (t, m) => NOTES[t] + (m ? ' minor' : ' major') };
}
if (typeof module !== 'undefined') module.exports = SurfEngine;
