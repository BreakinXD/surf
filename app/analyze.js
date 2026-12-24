/* EARS: everything SURF knows about a song, from raw audio. Mono Float32Array at 22050 Hz in, plain data out.
   No libraries. Runs in a browser worker and in Node. */
export const SR = 22050;
const HOP = 256, FPS = SR / HOP, FINE = 64, FFPS = SR / FINE; // coarse frames for tempo, fine ones (2.9 ms) for the grid
const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const mean = a => { let s = 0; for (const v of a) s += v; return a.length ? s / a.length : 0; };
const quant = (a, f) => { const s = Float64Array.from(a).sort(); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * f))] : 0; };
const r3 = v => Math.round(v * 1000) / 1000;

// Camelot number for a tonic 0..11 (C = 0). C major is 8B and A minor is 8A; a fifth up adds one.
export function camelot(tonic, minor) {
  const major = minor ? (tonic + 3) % 12 : tonic;
  return ((major * 7 + 7) % 12 + 1) + (minor ? 'A' : 'B');
}

// Magnitude spectra of two frames at once (a real signal only needs half a complex transform)
function makeFFT(n) {
  const h = n / 2, cos = new Float64Array(h), sin = new Float64Array(h), rev = new Uint32Array(n), bits = Math.log2(n);
  for (let i = 0; i < h; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  const re = new Float64Array(n), im = new Float64Array(n), win = new Float64Array(n), A = new Float64Array(h + 1), B = new Float64Array(h + 1);
  for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n);
  return function (x, p, q) {
    const L = x.length;
    for (let i = 0; i < n; i++) { const s = p + i, t = q + i, j = rev[i]; re[j] = s >= 0 && s < L ? x[s] * win[i] : 0; im[j] = t >= 0 && t < L ? x[t] * win[i] : 0; }
    for (let i = 0; i < n; i += 2) { const a = re[i], b = re[i + 1], c = im[i], d = im[i + 1]; re[i] = a + b; re[i + 1] = a - b; im[i] = c + d; im[i + 1] = c - d; }
    for (let size = 4; size <= n; size *= 2) {
      const half = size / 2, step = n / size;
      for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half, tr = re[b] * cos[k] + im[b] * sin[k], ti = im[b] * cos[k] - re[b] * sin[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
    const g = 2 / n;
    for (let k = 0; k <= h; k++) {
      const m = (n - k) % n, a = re[k] + re[m], b = im[k] - im[m], c = im[k] + im[m], d = re[m] - re[k];
      A[k] = Math.sqrt(a * a + b * b) * g; B[k] = Math.sqrt(c * c + d * d) * g;
    }
    return [A, B];
  };
}

// ---------- Onsets for tempo: how much louder each frequency band gets, frame by frame ----------
function onsets(x, tick) {
  const N = 1024, fft = makeFFT(N), frames = Math.max(1, Math.floor(x.length / HOP)), B = 36;
  const edge = [], mel = f => 2595 * Math.log10(1 + f / 700), inv = m => 700 * (10 ** (m / 2595) - 1);
  for (let i = 0; i <= B; i++) edge.push(Math.round(inv(mel(30) + (mel(10500) - mel(30)) * i / B) * N / SR));
  for (let i = 1; i <= B; i++) if (edge[i] <= edge[i - 1]) edge[i] = edge[i - 1] + 1;
  const env = new Float32Array(frames), low = new Float32Array(frames), prev = new Float64Array(B), prev2 = new Float64Array(B);
  for (let t = 0; t < frames; t += 2) {
    const pair = fft(x, t * HOP - N / 2, (t + 1) * HOP - N / 2);
    for (let u = 0; u < 2 && t + u < frames; u++) {
      const m = pair[u]; let sum = 0, bass = 0;
      for (let b = 0; b < B; b++) {
        let e = 0; for (let k = edge[b]; k < edge[b + 1]; k++) e += m[k] * m[k];
        const v = Math.log(1 + 1000 * Math.sqrt(e)), d = Math.max(0, v - Math.max(prev[b], prev2[b]));
        if (t + u > 1) { sum += d; if (b < 4) bass += d; }
        prev2[b] = prev[b]; prev[b] = v;
      }
      env[t + u] = sum / B; low[t + u] = bass / 4;
    }
    if (tick && !(t & 2047)) tick(t / frames);
  }
  return { env: flatten(env), low: flatten(low) };
}
function flatten(e) { // subtract the local average so only real hits stay
  const n = e.length, w = Math.round(FPS * 0.4), out = new Float32Array(n);
  let s = 0; const c = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) c[i + 1] = s += e[i];
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - w), b = Math.min(n, i + w + 1); out[i] = Math.max(0, e[i] - (c[b] - c[a]) / (b - a)); }
  return out;
}

// ---------- Tempo (measured: 89% of 199 Beatport previews within 4%) ----------
const LO = 60, HI = 200;
function acf(e, a, len, maxLag) {
  let m = 0; for (let i = 0; i < len; i++) m += e[a + i]; m /= len;
  const r = new Float64Array(maxLag + 2), z = new Float64Array(len); for (let i = 0; i < len; i++) z[i] = e[a + i] - m;
  for (let l = 0; l <= maxLag + 1; l++) { let s = 0; for (let i = 0; i + l < len; i++) s += z[i] * z[i + l]; r[l] = s / (len - l); }
  const q = r[0] || 1; for (let l = 0; l < r.length; l++) r[l] /= q;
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
function pulse(e, bpm, n) {
  let total = 0, tot = 0; for (let i = 0; i < n; i++) tot += e[i];
  for (const [h, w] of [[1, 1], [2, 0.7], [4, 0.5]]) {
    const w0 = 2 * Math.PI * bpm * h / 60 / FPS, c = Math.cos(w0), s = Math.sin(w0);
    let pr = 1, pi = 0, re = 0, im = 0;
    for (let i = 0; i < n; i++) { const v = e[i]; re += v * pr; im += v * pi; const q = pr * c - pi * s; pi = pr * s + pi * c; pr = q; }
    total += w * Math.hypot(re, im);
  }
  return tot ? total / tot / 2.2 : 0;
}
function refine(e, bpm, n, span) {
  let best = bpm, top = -1; const step = Math.max(0.004, 3.6 / (n / FPS));
  for (let b = bpm * (1 - span); b <= bpm * (1 + span); b += step) { const s = pulse(e, b, n); if (s > top) { top = s; best = b; } }
  for (let d = step / 2; d > 0.004; d /= 2) for (const b of [best - d, best + d]) { const s = pulse(e, b, n); if (s > top) { top = s; best = b; } }
  return best;
}
function tempo(env, low) {
  const n = env.length, win = Math.min(n, Math.round(FPS * 12)), hop = Math.round(FPS * 6);
  const maxLag = Math.min(win - 2, Math.ceil(FPS * 60 / LO * 4) + 2), sum = new Float64Array(Math.max(2, maxLag + 2)), parts = [];
  if (maxLag < 20) return null;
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
  const drift = local.length > 3 && (q(0.85) - q(0.15)) / g.bpm > 0.02;
  const bpm = drift ? q(0.5) : refine(env, g.bpm, n, 0.015);
  let alt = null, altS = 0;
  for (const m of [0.5, 2, 2 / 3, 1.5, 0.75, 4 / 3]) { const b = bpm * m; if (b < 55 || b > 210) continue; const s = Math.max(0, combScore(sum, b)) * prior(b); if (s > altS) { altS = s; alt = b; } }
  return { bpm, drift, sure: clamp((g.s - altS) / g.s * 1.6 + (g.s > 0.25 ? 0.25 : 0)), alt, comb: b => combScore(sum, b) };
}

// ---------- Fine band levels and attacks (2.9 ms steps) ----------
function biquad(type, f, q = Math.SQRT1_2) {
  const w = 2 * Math.PI * f / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
  const b1 = type === 'lp' ? 1 - c : -(1 + c), b0 = type === 'lp' ? b1 / 2 : (1 + c) / 2;
  return [b0 / a0, b1 / a0, b0 / a0, -2 * c / a0, (1 - al) / a0];
}
function split(x) {
  const n = Math.max(1, Math.floor(x.length / FINE)), E = [0, 1, 2].map(() => new Float32Array(n)); // energy per step
  const pts = Math.max(1, Math.ceil(x.length / SR * 100)), W = [0, 1, 2].map(() => new Float32Array(pts)), step = SR / 100;
  const [a0, a1, a2, a3, a4] = biquad('lp', 150), [m0, m1, m2, m3, m4] = biquad('hp', 200), [h0, h1, h2, h3, h4] = biquad('hp', 2500);
  let l1 = 0, l2 = 0, k1 = 0, k2 = 0, p1 = 0, p2 = 0, q1 = 0, q2 = 0;
  for (let i = 0, len = x.length; i < len; i++) {
    const v = x[i] + 1e-12;
    const l = a0 * v + l1; l1 = a1 * v - a3 * l + l2; l2 = a2 * v - a4 * l;
    const k = a0 * l + k1; k1 = a1 * l - a3 * k + k2; k2 = a2 * l - a4 * k;
    const p = m0 * v + p1; p1 = m1 * v - m3 * p + p2; p2 = m2 * v - m4 * p;
    const h = h0 * v + q1; q1 = h1 * v - h3 * h + q2; q2 = h2 * v - h4 * h;
    const m = p - h, t = i >> 6;
    if (t < n) { E[0][t] += k * k; E[1][t] += m * m; E[2][t] += h * h; }
    const w = (i / step) | 0, ak = k < 0 ? -k : k, am = m < 0 ? -m : m, ah = h < 0 ? -h : h;
    if (ak > W[0][w]) W[0][w] = ak; if (am > W[1][w]) W[1][w] = am; if (ah > W[2][w]) W[2][w] = ah;
  }
  for (const e of E) for (let i = 0; i < n; i++) e[i] /= FINE;
  // one common scale keeps the balance between bass, mids and highs honest; highs get a lift so hats stay visible
  const top = Math.max(1e-6, quant(W[0], .995), quant(W[1], .995), quant(W[2], .995) * 1.5), lift = [1, 1, 1.5];
  const wave = W.map((w, b) => Uint8Array.from(w, v => Math.round(255 * clamp(v * lift[b] / top))));
  // attack = level just after minus level just before; peaks where a hit starts
  const back = [10, 6, 5], fwd = [4, 3, 2], F = E.map((e, b) => {
    const c = new Float64Array(n + 1), f = new Float32Array(n); for (let i = 0; i < n; i++) c[i + 1] = c[i] + e[i];
    for (let i = 1; i < n; i++) { const a = Math.max(0, i - back[b]), z = Math.min(n, i + fwd[b]); f[i] = Math.max(0, Math.sqrt((c[z] - c[i]) / (z - i)) - Math.sqrt(Math.max(0, c[i] - c[a]) / (i - a)) * 1.1); }
    const pk = []; for (let i = 0; i < n; i += 170) { let m = 0; for (let j = i; j < Math.min(n, i + 170); j++) if (f[j] > m) m = f[j]; pk.push(m); }
    const ref = Math.max(1e-5, quant(pk, 0.8)); for (let i = 0; i < n; i++) f[i] = Math.min(1.25, f[i] / ref);
    return f;
  });
  return { n, E, F, wave: { rate: 100, low: wave[0], mid: wave[1], high: wave[2] } };
}

// ---------- The grid: exact tempo and exact beat position ----------
// Folds the attacks of each 16-beat stretch onto one beat, lines the stretches up with each other, and fits a straight
// line through their offsets. The slope corrects the tempo, so the last beat is as right as the first.
function fitTempo(s, bpm) {
  const { n, F } = s, G = new Float32Array(n);
  for (let i = 0; i < n; i++) G[i] = F[0][i] + 0.7 * F[1][i] + 0.5 * F[2][i];
  let T = FFPS * 60 / bpm, info = null;
  for (let round = 0; round < 4; round++) {
    const B = Math.round(T), span = 16 * T, ns = Math.max(1, Math.floor(n / span)), P = [];
    for (let g = 0; g < ns; g++) {
      const p = new Float64Array(B), a = Math.floor(g * span), z = Math.min(n, Math.floor((g + 1) * span)); let e = 0;
      for (let i = a; i < z; i++) { const v = G[i]; if (v) { p[Math.floor((i / T % 1) * B) % B] += v; e += v; } }
      const q = new Float64Array(B); let m = 0; for (let b = 0; b < B; b++) { q[b] = 0.25 * p[(b + B - 1) % B] + 0.5 * p[b] + 0.25 * p[(b + 1) % B]; m += q[b]; }
      m /= B; let z2 = 0; for (let b = 0; b < B; b++) { q[b] -= m; z2 += q[b] * q[b]; } z2 = Math.sqrt(z2);
      if (z2 > 0) for (let b = 0; b < B; b++) q[b] /= z2;
      P.push({ q, w: z2, t: (g + 0.5) * span });
    }
    const ref = new Float64Array(B), order = [];
    let g0 = 0; P.forEach((p, i) => { if (p.w > P[g0].w) g0 = i; });
    const reach = round ? Math.round(0.03 * FFPS) : Math.round(Math.min(T / 7, 0.06 * FFPS));
    const match = (q, near) => { let best = 0, top = -2; const c = d => { let v = 0; for (let b = 0; b < B; b++) v += q[(b + d + 2 * B) % B] * ref[b]; return v; };
      for (let d = Math.round(near) - reach; d <= Math.round(near) + reach; d++) { const v = c(d); if (v > top) { top = v; best = d; } }
      const l = c(best - 1), r = c(best + 1), den = l - 2 * top + r; return [best + (den < 0 ? clamp(0.5 * (l - r) / den, -0.5, 0.5) : 0), top]; };
    const add = (q, d) => { const k = Math.round(d); for (let b = 0; b < B; b++) ref[b] += q[(b + k + 2 * B) % B]; };
    const visit = (g, near) => { const p = P[g]; let z = 0; for (let b = 0; b < B; b++) z += ref[b] * ref[b]; z = Math.sqrt(z) || 1; const [d, c] = match(p.q, near); p.d = d; p.c = Math.max(0, c / z); if (p.c > 0.5) add(p.q, d); return p.c > 0.5 ? d : near; };
    add(P[g0].q, 0); P[g0].d = 0; P[g0].c = 1;
    for (let g = g0 + 1, d = 0; g < ns; g++) d = visit(g, d);
    for (let g = g0 - 1, d = 0; g >= 0; g--) d = visit(g, d);
    for (const p of P) { const [d, c] = match(p.q, p.d); let z = 0; for (let b = 0; b < B; b++) z += ref[b] * ref[b]; p.d = d; p.c = Math.max(0, c / (Math.sqrt(z) || 1)); order.push(p); }
    // robust line through (time, offset)
    const top = Math.max(...P.map(p => p.w), 1e-9), wt = P.map(p => p.c ** 3 * Math.min(1, 2 * p.w / top)), all = wt.reduce((a, b) => a + b, 0) || 1;
    const middle = (v, w) => { const o = v.map((x, i) => [x, w[i]]).sort((a, b) => a[0] - b[0]); let t = 0; const h = o.reduce((a, q) => a + q[1], 0) / 2; for (const q of o) if ((t += q[1]) >= h) return q[0]; return 0; };
    // Three guesses (as is, the usual step between neighbours, plain regression), each polished; the one most stretches agree with wins
    const steps = [], sw8 = []; for (let i = 1; i < ns; i++) { steps.push((P[i].d - P[i - 1].d) / span); sw8.push(Math.min(wt[i], wt[i - 1])); }
    let line = null;
    for (const s0 of ns < 3 ? [0] : [0, middle(steps, sw8), null]) {
      let slope = s0 || 0, icpt = middle(P.map(p => p.d - slope * p.t), wt);
      if (ns > 2) for (let it = 0; it < 10; it++) {
        let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
        P.forEach((p, i) => { const r = p.d - icpt - slope * p.t, w = wt[i] * (it || s0 !== null ? 1 / (1 + (r / 2) ** 2) ** 1.5 : 1); sw += w; sx += w * p.t; sy += w * p.d; sxx += w * p.t * p.t; sxy += w * p.t * p.d; });
        const den = sw * sxx - sx * sx; if (den > 0) { slope = (sw * sxy - sx * sy) / den; icpt = (sy - slope * sx) / sw; }
      }
      let ok = 0, near = 0; P.forEach((p, i) => { const r = Math.abs(p.d - icpt - slope * p.t) / FFPS; if (r < 0.01) ok += wt[i]; near += wt[i] / (1 + (r / 0.005) ** 2); });
      if (!line || near > line.near * 1.02) line = { slope, near, steady: ok / all };
    }
    const slope = line.slope; info = { P, steady: line.steady, match: mean(P.map(p => p.c)) };
    T *= 1 + slope; if (Math.abs(slope) * n < 0.3) break;
  }
  bpm = FFPS * 60 / T;
  // whole-number tempos are the norm; take one when it moves the ends of the song by under 7 ms
  for (const near of [Math.round(bpm), Math.round(bpm * 2) / 2]) if (Math.abs(bpm - near) / bpm * (n / FFPS) / 2 < 0.007) { bpm = near; break; }
  return { bpm, ...info };
}
// How many of the attacks sit on the 16th notes of this tempo: about 0 for a wrong tempo, 0.4 to 1 for a right one
function lattice(s, bpm) {
  const T = FFPS * 15 / bpm, B = 24, p = new Float64Array(B), [, m, h] = s.F; let tot = 0, top = 0;
  for (let i = 0; i < s.n; i++) { const v = Math.min(1, m[i]) + 0.7 * Math.min(1, h[i]); if (v > 0.15) { p[Math.floor((i / T % 1) * B) % B] += v; tot += v; } }
  for (let b = 0; b < B; b++) { let v = 0; for (let d = 0; d < 6; d++) v += p[(b + d) % B]; top = Math.max(top, v); }
  return tot ? (top / tot - 0.25) / 0.75 : 0;
}
// Tempo with a second opinion: if the hits do not sit on its 16ths (syncopated breakcore fools the first guess), try others
function settle(s, t) {
  let best = { ...fitTempo(s, t.bpm), drift: t.drift }; best.fit = lattice(s, best.bpm);
  if (best.fit < 0.35) {
    const c = [], v = []; for (let b = LO; b < 210; b *= 1.004) v.push([b, t.comb(b)]);
    for (let i = 1; i < v.length - 1; i++) if (v[i][1] > v[i - 1][1] && v[i][1] >= v[i + 1][1]) c.push(v[i]);
    c.sort((a, b) => b[1] - a[1]); const list = c.slice(0, 10).map(p => p[0]); for (const m of [1.5, 2 / 3, 0.75, 4 / 3]) if (t.bpm * m > 60 && t.bpm * m < 210) list.push(t.bpm * m);
    let win = null; for (const b of list) { const f = fitTempo(s, b); f.fit = lattice(s, f.bpm); if (f.steady > 0.7 && t.comb(b) > 0.65 * t.comb(t.bpm) && f.fit > best.fit + 0.2 && f.fit > 0.4) { f.v = f.fit * (0.5 + 0.5 * prior(f.bpm)); if (!win || f.v > win.v) win = f; } }
    if (win) best = { ...win, drift: false, moved: true };
  }
  if (best.drift && best.steady > 0.9 && best.fit > 0.3) best.drift = false;
  else if (!best.drift && (best.steady < 0.6 && (best.match > 0.6 || (best.fit < 0.25 && t.comb(t.bpm) > 0.25)))) best.drift = true;
  return best;
}
// How strong the attacks are on every 16th, for a grid that starts at t0 seconds
function sixteenths(s, bpm, t0) {
  const T = FFPS * 15 / bpm, first = -Math.floor(t0 * FFPS / T + 1e-6), n = Math.max(0, Math.floor((s.n - t0 * FFPS) / T)), w = Math.max(3, Math.round(Math.min(0.022 * FFPS, T * 0.3)));
  const tail = Math.max(w, Math.round(Math.min(0.062 * FFPS, T * 0.6)));
  const get = (b, z = w) => { const out = new Float32Array(n), f = s.F[b]; for (let i = 0; i < n; i++) { const c = Math.round(t0 * FFPS + i * T); let m = 0; for (let j = Math.max(0, c - w); j <= c + z && j < s.n; j++) if (f[j] > m) m = f[j]; out[i] = m; } return out; };
  const kick = get(0, tail), body = get(1), hat = get(2), snare = new Float32Array(n);
  for (let i = 0; i < n; i++) snare[i] = Math.max(0, Math.sqrt(body[i] * hat[i]) - 0.45 * kick[i]);
  return { n, first, kick, body, hat, snare };
}
function fold(s, bpm, band) { // attacks of the whole song folded onto one beat
  const T = FFPS * 60 / bpm, B = Math.round(T), p = new Float64Array(B), f = s.F[band];
  for (let i = 0; i < s.n; i++) if (f[i]) p[Math.floor((i / T % 1) * B) % B] += f[i];
  const q = new Float64Array(B); let t = 0; for (let b = 0; b < B; b++) { q[b] = 0.25 * p[(b + B - 1) % B] + 0.5 * p[b] + 0.25 * p[(b + 1) % B]; t += q[b]; }
  if (t) for (let b = 0; b < B; b++) q[b] /= t; return q;
}
function findBeat(s, bpm, k) {
  const L = fold(s, bpm, 0), m = fold(s, bpm, 1), h = fold(s, bpm, 2), B = L.length, w = Math.round(0.012 * FFPS), T = 60 / bpm, late = Math.round(Math.min(0.064, T * 0.16) * FFPS);
  const near = (p, c, z) => { let v = 0; for (let d = -w; d <= z; d++) v += p[(c + d + B) % B]; return v; };
  // The click of a kick can come up to 60 ms before its bass swells, so the bass may be a little late
  const S = new Float64Array(B); for (let c = 0; c < B; c++) S[c] = 1.6 * near(L, c, late) + near(m, c, w) + 0.35 * near(h, c, w);
  const cand = [], gap = (a, b) => Math.min(Math.abs(a - b), B - Math.abs(a - b)) / B;
  for (const c of [...S.keys()].sort((a, b) => S[b] - S[a])) if (cand.length < 4 && S[c] > 0.45 * Math.max(...S) && cand.every(o => gap(o, c) > 0.15)) cand.push(c);
  const mix = c => m[(c + B) % B] + 0.6 * h[(c + B) % B], low = c => L[(c + B) % B], avg = 1.6 / B;
  const place = c => { // exact position: where the hit starts, not where it is loudest
    let top = 0, lp = c, lt = -1; for (let d = -w; d <= late; d++) if (low(c + d) > lt) { lt = low(c + d); lp = c + d; }
    const from = Math.min(c - w, lp - late), to = Math.max(Math.min(lp, c + late) + 3, c + w); for (let i = from; i <= to; i++) top = Math.max(top, mix(i));
    let pos = lp - 1, at = low, solid = top > 3 * avg;
    if (solid) for (let i = from; i <= to; i++) if (mix(i) >= 0.45 * top && mix(i) >= mix(i - 1) && mix(i) >= mix(i + 1)) { pos = i; at = mix; break; }
    const l = at(pos - 1), v = at(pos), r = at(pos + 1), den = l - 2 * v + r; if (den < 0) pos += clamp(0.5 * (l - r) / den, -0.5, 0.5);
    return ((pos + 0.5) / B * T - 0.0008 + T) % T;
  };
  const all = cand.map(c => { const phase = place(c), bar = findBar(s, bpm, phase, k); return { phase, bar, s: S[c] / S[cand[0]], v: 2 * S[c] / S[cand[0]] + PULSEW * Math.min(6, bar.top || 0) }; }).sort((a, b) => b.v - a.v);
  const one = all[0]; one.clear = clamp(all[1] ? (one.v - all[1].v) / 0.8 : 1); one.all = all;
  return one;
}
const PULSEW = 0.3;
// Which beat is beat 1. Returns votes for the four possibilities.
function findBar(s, bpm, phase, k) {
  const T = 60 / bpm, q = sixteenths(s, bpm, phase), nb = Math.floor(q.n / 4), f = t => clamp(Math.round(t * FFPS), 0, s.n);
  if (nb < 8) return { bar: 0, sure: 0, top: 0 };
  const lv = s.E.map(e => { const c = new Float64Array(s.n + 1); for (let i = 0; i < s.n; i++) c[i + 1] = c[i] + e[i]; return Float64Array.from({ length: nb }, (_, b) => { const a = f(phase + b * T), z = f(phase + (b + 1) * T); return (c[z] - c[a]) / Math.max(1, z - a); }); });
  const floor = lv.map(l => quant(l, 0.9) * 1e-3 + 1e-10);
  const notes = Array.from({ length: nb }, () => new Float64Array(12)), bass = Array.from({ length: nb }, () => new Float64Array(12));
  if (k) k.times.forEach((t, i) => { const b = Math.floor((t - phase) / T); if (notes[b]) for (let n = 0; n < 12; n++) { notes[b][n] += k.moments[i][n]; bass[b][n] += k.bass[i][n]; } });
  for (const set of [notes, bass]) for (const c of set) { const z = Math.hypot(...c); if (z) for (let n = 0; n < 12; n++) c[n] /= z; }
  const votes = [0, 1, 2, 3].map(() => ({ pat: 0, half: 0, kick: 0, chord: 0, bass: 0, jump: 0, crash: 0, wheel: 0 })), sum = (a, b, z) => { let v = 0; for (let i = Math.max(0, b); i < Math.min(nb, z); i++) v += a[i]; return v / Math.max(1, Math.min(nb, z) - Math.max(0, b)); };
  const K = new Float64Array(16), S = new Float64Array(16); for (let i = 0; i < nb * 4; i++) { K[i % 16] += q.kick[i]; S[i % 16] += q.snare[i]; }
  const kt = mean(K) || 1, st = mean(S) || 1;
  const dot = (a, b) => { let v = 0; for (let i = 0; i < 12; i++) v += a[i] * b[i]; return v; };
  for (let o = 0; o < 4; o++) {
    const p = i => (i + o * 4) % 16, sn = i => S[p(i)] / st, ki = i => K[p(i)] / kt;
    votes[o].pat = (sn(4) + sn(12) - sn(0) - sn(8)) / 4;             // snare on 2 and 4
    votes[o].half = (sn(8) - Math.max(sn(0), sn(4), sn(12))) / 4;     // or one big snare on 3
    votes[o].kick = (ki(0) - ki(8)) / 2 + (ki(10) + ki(7) + ki(6) - ki(2) - ki(15) - ki(14)) / 6 + (ki(0) - (ki(4) + ki(12)) / 2) / 3;
  }
  const J = new Float64Array(nb), wheel = new Float64Array(16), tot = { chord: 0, bass: 0, jump: 0, crash: 0 };
  for (let b = 2; b < nb - 2; b++) {
    const o = b % 4, seen = notes[b].some(Boolean) && notes[b - 1].some(Boolean);
    const c = seen ? (1 - dot(notes[b], notes[b - 1])) + 0.5 * (1 - dot(notes[Math.min(nb - 1, b + 1)], notes[b - 1])) : 0;
    votes[o].chord += c; tot.chord += c;
    const d = bass[b].some(Boolean) && bass[b - 1].some(Boolean) ? 1 - dot(bass[b], bass[b - 1]) : 0; votes[o].bass += d; tot.bass += d;
    for (let g = 0; g < 3; g++) { // a lasting change in level that happens exactly here
      const near = Math.log((lv[g][b] + lv[g][b + 1] + floor[g]) / (lv[g][b - 1] + lv[g][b - 2] + floor[g])), far = Math.log((sum(lv[g], b, b + 8) + floor[g]) / (sum(lv[g], b - 8, b) + floor[g]));
      if (near * far > 0) J[b] += Math.min(Math.abs(near), Math.abs(far), 3);
    }
  }
  for (let b = 2; b < nb - 2; b++) if (J[b] > 0.5 && J[b] >= J[b - 1] && J[b] >= J[b + 1]) { const v = Math.min(3, J[b] - 0.4) ** 1.5; votes[b % 4].jump += v; tot.jump += v; wheel[b % 16] += v; }
  // big changes come 8 or 16 beats apart, so they should share a place in the 16-beat wheel
  if (tot.jump) for (let o = 0; o < 4; o++) { let m = 0; for (let i = o; i < 16; i += 4) m = Math.max(m, wheel[i] + 0.5 * wheel[(i + 8) % 16]); votes[o].wheel = m / tot.jump * 2 * Math.min(1, tot.jump / 4); }
  const H = new Float64Array(nb); for (let b = 1; b < nb; b++) H[b] = Math.max(0, Math.log((lv[2][b] + floor[2]) / (sum(lv[2], b - 4, b) + floor[2])));
  const hq = quant(H, 0.93); for (let b = 1; b < nb; b++) if (H[b] >= hq && H[b] > 0.1) { votes[b % 4].crash += H[b]; tot.crash += H[b]; }
  for (const v of votes) for (const e of ['chord', 'bass', 'jump', 'crash']) v[e] = tot[e] ? v[e] / tot[e] * 4 - 1 : 0; // 0 = as often as chance
  // an abrupt start from silence is nearly always a beat 1
  const score = votes.map(v => BARW.pat * v.pat + BARW.half * Math.max(0, v.half) + BARW.kick * v.kick + BARW.chord * v.chord + BARW.bass * v.bass + BARW.jump * v.jump * Math.min(1, tot.jump / 4) + BARW.crash * v.crash + BARW.wheel * v.wheel);
  const total = lv[0].map((v, i) => v + lv[1][i] + lv[2][i]), loud = quant(total, 0.8); let first = -1;
  for (let b = 0; b < nb; b++) if (total[b] > loud * 0.01) { first = b; break; }
  if (first > 0 && first < nb / 2 && sum(total, 0, first) < loud * 1e-4) score[first % 4] += BARW.start;
  const rank = [...score].sort((a, b) => b - a), bar = score.indexOf(rank[0]);
  return { bar, sure: clamp((rank[0] - rank[1]) / 1.6), top: rank[0], votes };
}
const BARW = { pat: 1, half: 1.2, kick: 0.6, chord: 0.9, bass: 0.6, jump: 0.9, crash: 0.4, wheel: 0.6, start: 0.8 };

// ---------- Key (measured: 64% exact on 200 Beatport previews) ----------
// Pitch profiles learned from electronic music (Faraldo et al., "edma", as published in Essentia).
const MAJ = [1, .29, .5, .4, .6, .56, .32, .8, .31, .45, .42, .39], MIN = [1, .31, .44, .58, .33, .49, .29, .78, .43, .29, .53, .32];
const REG = [45, 52, 60, 72, 84, 200], REGW = [1.2, 1.1, .7, 1.2, 1, .7], LEAN = 0.15;
function corr(a, b, shift) {
  const ma = mean(a), mb = mean(b); let s = 0, sa = 0, sb = 0;
  for (let i = 0; i < 12; i++) { const u = a[(i + shift) % 12] - ma, v = b[i] - mb; s += u * v; sa += u * u; sb += v * v; }
  return sa ? s / Math.sqrt(sa * sb) : 0;
}
function key(x) {
  const times = [], N = 8192, fft = makeFFT(N), hop = Math.max(4096, Math.floor(x.length / 1000)), peaks = [], run = new Float64Array(N / 2 + 2);
  const k0 = Math.ceil(40 * N / SR), k1 = Math.floor(3500 * N / SR);
  let cs = 0, sn = 0;
  for (let a = 0; a + N <= x.length || a === 0; a += 2 * hop) {
    const pair = fft(x, a, a + hop);
    for (let u = 0; u < 2; u++) {
      const from = a + u * hop, m = pair[u], list = []; if (u && from + N > x.length) break;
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
      if (list.length) { peaks.push(list); times.push((from + N / 2) / SR); }
    }
  }
  if (!peaks.length) return null;
  const tune = Math.atan2(sn, cs) / (2 * Math.PI), regs = REG.map(() => new Float64Array(12)), moments = [], bass = [];
  for (const list of peaks) {
    const now = new Float32Array(12), deep = new Float32Array(12); moments.push(now); bass.push(deep);
    const c = REG.map(() => new Float64Array(12));
    for (const [p0, v] of list) {
      const p = p0 - tune, near = Math.round(p), w = v * Math.cos(Math.PI * (p - near)) ** 2;
      c[REG.findIndex(e => p < e)][near % 12] += w; now[near % 12] += w; if (p < 52) deep[near % 12] += w;
    }
    // each register votes equally in every frame, so one loud moment cannot decide the key
    c.forEach((a, r) => { const mx = Math.max(...a); if (mx) for (let i = 0; i < 12; i++) regs[r][i] += a[i] / mx; });
  }
  const chroma = new Float64Array(12);
  regs.forEach((a, r) => { for (let i = 0; i < 12; i++) { chroma[i] += a[i] * REGW[r]; chroma[(i + 5) % 12] += a[i] * REGW[r] * 0.2; } }); // a note also hints at the fifth below
  const mx = Math.max(...chroma); if (!mx) return null; for (let i = 0; i < 12; i++) chroma[i] = Math.sqrt(chroma[i] / mx);
  const all = [];
  for (let t = 0; t < 12; t++) { all.push({ tonic: t, minor: false, s: corr(chroma, MAJ, t) }); all.push({ tonic: t, minor: true, s: corr(chroma, MIN, t) + LEAN }); }
  all.sort((a, b) => b.s - a.s);
  return { tonic: all[0].tonic, minor: all[0].minor, sure: clamp((all[0].s - all[1].s) / 0.2), times, moments, bass };
}
// ---------- Voice: singing and rapping glide in pitch, change their timbre all the time and never repeat a bar exactly ----------
const VN = 2048, VH = 512, VB = 18, SEMI = 5, V0 = 200, VL = 260;
function voiceFrames(x, tick) {
  const fft = makeFFT(VN), n = Math.max(1, Math.floor(x.length / VH)), mel = new Float32Array(n * VB), shift = [0, 1, 2].map(() => new Float32Array(n)), peaky = [0, 1, 2].map(() => new Float32Array(n)), tot = new Float32Array(n);
  const mf = f => 2595 * Math.log10(1 + f / 700), inv = m => 700 * (10 ** (m / 2595) - 1), edge = Array.from({ length: VB + 1 }, (_, i) => Math.round(inv(mf(180) + (mf(8000) - mf(180)) * i / VB) * VN / SR));
  const pos = new Int32Array(VL), frac = new Float32Array(VL); for (let i = 0; i < VL; i++) { const b = V0 * 2 ** (i / SEMI / 12) * VN / SR; pos[i] = b | 0; frac[i] = b - pos[i]; }
  const part = [[8, 88], [88, 170], [170, 252]]; let prev = new Float64Array(VL), now = new Float64Array(VL);
  for (let t = 0; t < n; t += 2) {
    const pair = fft(x, t * VH - VN / 2, (t + 1) * VH - VN / 2);
    for (let u = 0; u < 2 && t + u < n; u++) {
      const m = pair[u], T = t + u; let all = 0;
      for (let k = 2; k < 180 * VN / SR; k++) all += m[k] * m[k];
      for (let b = 0; b < VB; b++) { let e = 0; for (let k = edge[b]; k < edge[b + 1]; k++) e += m[k] * m[k]; mel[T * VB + b] = Math.sqrt(e / (edge[b + 1] - edge[b])); all += e; }
      tot[T] = Math.sqrt(all);
      for (let i = 0; i < VL; i++) now[i] = Math.log(1e-5 + m[pos[i]] * (1 - frac[i]) + m[pos[i] + 1] * frac[i]);
      part.forEach(([a, z], g) => {
        let av = 0, ae = 0; for (let i = a; i < z; i++) { av += now[i]; ae += Math.exp(2 * now[i]); } av /= z - a; let sd = 0; for (let i = a; i < z; i++) sd += (now[i] - av) ** 2;
        peaky[g][T] = Math.log(ae / (z - a) + 1e-10) / 2 - av;
        if (!T || sd < 1) return;
        let best = 0, top = -1; for (let d = -5; d <= 5; d++) { let pv = 0, c = 0, pp = 0; for (let i = a; i < z; i++) pv += prev[i + d]; pv /= z - a; for (let i = a; i < z; i++) { const q = prev[i + d] - pv; c += (now[i] - av) * q; pp += q * q; } c /= Math.sqrt(sd * pp) + 1e-9; if (c > top) { top = c; best = d; } }
        shift[g][T] = top > 0.55 ? Math.abs(best) : -1;
      });
      const w = prev; prev = now; now = w;
    }
    if (tick && !(t & 1023)) tick(t / n);
  }
  return { n, mel, shift, peaky, tot };
}
const VF = 16;
function voiceBars(v, beat0, bar, nBars) { // one row of plain measurements per bar
  const fr = t => t * SR / VH, rows = [], L = Math.max(4, Math.round(bar * SR / VH)), M = [];
  for (let b = 0; b < nBars; b++) { const a = fr(beat0 + b * bar), g = new Float32Array(L * VB); for (let i = 0; i < L; i++) { const t = Math.min(v.n - 1, Math.max(0, Math.round(a + i))); for (let k = 0; k < VB; k++) g[i * VB + k] = v.mel[t * VB + k]; } M.push(g); }
  const kA = 1, kZ = 14, top = quant(M.map(g => { let s = 0; for (let i = 0; i < L; i++) for (let k = kA; k < kZ; k++) s += g[i * VB + k]; return s; }), 0.9) || 1e-9;
  for (let b = 0; b < nBars; b++) {
    const g = M[b], row = new Array(VF).fill(0); let e = 0; for (let i = 0; i < L; i++) for (let k = kA; k < kZ; k++) e += g[i * VB + k];
    row[0] = Math.log(e / top + 0.02);
    // how much of the middle of the sound has no twin in the bars around it
    const lag = []; for (const d of [-8, -4, -2, -1, 1, 2, 4, 8]) { const o = M[b + d]; if (!o) continue; let r = 0; for (let i = 0; i < L; i++) for (let k = kA; k < kZ; k++) { const q = g[i * VB + k]; let w = o[i * VB + k]; if (i) w = Math.max(w, o[(i - 1) * VB + k]); if (i < L - 1) w = Math.max(w, o[(i + 1) * VB + k]); if (q > w) r += q - w; } lag.push(e > 0 ? r / e : 0); }
    lag.sort((p, q) => p - q); row[1] = lag[0] || 0; row[2] = lag[lag.length >> 1] || 0;
    const a = Math.max(1, Math.round(fr(beat0 + b * bar))), z = Math.min(v.n, Math.max(a + 2, Math.round(fr(beat0 + (b + 1) * bar))));
    for (let h = 0; h < 3; h++) { let s = 0, c = 0, p = 0; for (let t = a; t < z; t++) { p += v.peaky[h][t]; if (v.shift[h][t] >= 0) { s += Math.min(3, v.shift[h][t]); c++; } } row[3 + h] = s / Math.max(1, z - a); row[6 + h] = p / Math.max(1, z - a); row[9] += c / Math.max(1, z - a) / 3; }
    // timbre: how far and how fast the shape of the spectrum moves (first cosine terms of the log spectrum)
    const cep = []; for (let t = a; t < z; t++) { const c = [0, 0, 0, 0, 0]; for (let k = 0; k < VB; k++) { const l = Math.log(v.mel[t * VB + k] + 1e-4); for (let j = 0; j < 5; j++) c[j] += l * Math.cos(Math.PI * (j + 1) * (k + 0.5) / VB); } cep.push(c); }
    for (let j = 0; j < 5; j++) { const m = mean(cep.map(c => c[j])); row[10 + j] = Math.sqrt(mean(cep.map(c => (c[j] - m) ** 2))) / 4; }
    let mv = 0, sum = 0; for (let k = 3; k < 12; k++) { let p = 0, q = 0; for (let i = 0; i < L; i++) { p += g[i * VB + k]; sum += g[i * VB + k]; if (i > 5) q += Math.abs(g[i * VB + k] - g[(i - 6) * VB + k]); } mv += q; } row[15] = sum ? mv / sum : 0;
    rows.push(row);
  }
  return rows;
}
// Weights of a plain logistic regression, fitted on bars of real songs with known vocal tracks plus separated previews
const VOICE = {
  mu: [-.468, .078, .203, .423, .102, .048, .659, .740, .647, .819, .839, .545, .413, .334, .293, .654, -.468, .078, .203, .423, .102, .048, .659, .740, .647, .819, .839, .545, .413, .334, .293, .654, -.107, .020, .020, .016, .030, .018, .022, .001, .045, -.002, .022, .009, .014, .009, .004, .018],
  sd: [.598, .083, .139, .248, .135, .079, .286, .306, .300, .135, .436, .239, .195, .146, .113, .291, .560, .072, .117, .227, .121, .070, .265, .284, .279, .129, .410, .221, .181, .135, .103, .278, .530, .064, .100, .159, .092, .056, .206, .216, .230, .087, .268, .150, .126, .081, .071, .172],
  w: [.187, .146, .077, .165, .161, -.015, -.008, .064, -.039, .154, -.102, -.108, .111, .110, .019, -.243, .205, .134, .046, .158, .264, .058, .055, .114, -.036, .191, -.207, -.150, .070, .131, -.037, -.383, .018, -.008, -.056, .111, .162, .062, -.133, .082, -.150, .181, .090, .089, .156, .071, .100, -.079, -.225]
};
function voiceOf(rows) {
  const n = rows.length; if (!n) return [];
  const med = rows[0].map((_, j) => quant(rows.map(r => r[j]), 0.5));
  return rows.map((r, b) => {
    const p = rows[Math.max(0, b - 1)], q = rows[Math.min(n - 1, b + 1)], near = r.map((v, j) => (v + 0.5 * p[j] + 0.5 * q[j]) / 2);
    let z = VOICE.w[VF * 3]; [...r, ...near, ...near.map((v, j) => v - med[j])].forEach((v, j) => { z += VOICE.w[j] * clamp((v - VOICE.mu[j]) / VOICE.sd[j], -4, 4); });
    return r[0] < -3 ? 0 : r3(1 / (1 + Math.exp(-1.5 * z)));
  });
}

// ---------- Everything per bar, once the grid is known ----------
function measure(f, bpm, beat0, seconds) {
  const { s, k } = f, bar = 240 / bpm, nBars = Math.max(1, Math.round((seconds - beat0) / bar - 0.15)), q = sixteenths(s, bpm, beat0);
  const lvl = s.E.map(e => { const c = new Float64Array(s.n + 1); for (let i = 0; i < s.n; i++) c[i + 1] = c[i] + e[i]; return (a, z) => { a = clamp(Math.round(a * FFPS), 0, s.n); z = clamp(Math.round(z * FFPS), 0, s.n); return z > a ? (c[z] - c[a]) / (z - a) : 0; }; });
  const raw = [[], [], [], []], scale = a => { const ref = Math.max(1e-5, quant(a, 0.95)); return a.map(v => r3(clamp(v / ref))); };
  for (let b = 0; b < nBars; b++) { const e = lvl.map(l => l(beat0 + b * bar, beat0 + (b + 1) * bar)); e.forEach((v, i) => raw[i].push(Math.sqrt(v))); raw[3].push(Math.sqrt(0.6 * e[0] + e[1] + 1.6 * e[2])); }
  // the average bar, and how much of its kick pattern each bar really has
  const full = Math.max(1, Math.min(nBars, Math.floor(q.n / 16))), K = new Float64Array(16), S = new Float64Array(16), H = new Float64Array(16), busy = quant(raw[3], 0.6) * 0.7;
  for (let b = 0; b < full; b++) if (raw[3][b] >= busy) for (let i = 0; i < 16; i++) { K[i] += q.kick[b * 16 + i] || 0; S[i] += q.snare[b * 16 + i] || 0; H[i] += q.hat[b * 16 + i] || 0; }
  const unit = (a, base) => { const m = Math.max(...a, 1e-9), lo = base * Math.min(...a); return Array.from(a, v => r3(clamp((v - lo) / (m - lo || 1)))); };
  const groove = { kick: unit(K, 0.8), snare: unit(S, 0.8), hat: unit(H, 0.5) };
  const kick = [], beatAt = b => { // strength: hits as hard as the song's usual kick, and evenly spread over the bar
    const v = []; for (let j = 0; j < 4; j++) { let m = 0; for (let i = 0; i < 4; i++) m = Math.max(m, (q.kick[b * 16 + j * 4 + i] || 0) * (i ? 0.75 : 1)); v.push(Math.min(1, m)); } v.sort((a, z) => z - a);
    const punch = [0, 1, 2, 3].reduce((a, j) => a + v[j] * [0.4, 0.3, 0.2, 0.1][j], 0); let sn = 0; for (let i = 0; i < 16; i++) sn = Math.max(sn, q.snare[b * 16 + i] || 0);
    return 0.85 * punch + 0.15 * Math.min(1, sn);
  };
  for (let b = 0; b < nBars; b++) kick.push(b < Math.ceil(q.n / 16) ? beatAt(b) : 0);
  const kref = Math.max(0.35, quant(kick, 0.85));
  const kickN = kick.map(v => r3(clamp((v / kref - 0.18) / 0.78)));
  const chroma = Array.from({ length: nBars }, () => new Array(12).fill(0));
  if (k) { k.times.forEach((t, i) => { const c = chroma[Math.floor((t - beat0) / bar)]; if (c) for (let n = 0; n < 12; n++) c[n] += k.moments[i][n]; });
    for (const c of chroma) { const m = Math.max(...c); for (let n = 0; n < 12; n++) c[n] = m ? r3(c[n] / m) : 0; } }
  const low = scale(raw[0]), mid = scale(raw[1]), high = scale(raw[2]), loud = scale(raw[3]), rows = voiceBars(f.v, beat0, bar, nBars), voice = voiceOf(rows);
  return { nBars, low, mid, high, loud, voice, kick: kickN, chroma, groove, phrases: phrasing({ nBars, low, mid, high, loud, voice, kick: kickN, chroma }) };
}

// ---------- Phrases ----------
// Finds the bars where the song really changes, then picks the set of cuts that explains those changes with lengths
// people actually write (8 and 16 first, 4 and 12 next, odd ones only when the change is strong).
function phrasing(m) {
  const n = m.nBars, row = b => [m.low[b] * 1.2, m.kick[b] * 1.2, m.high[b], m.mid[b], m.loud[b], m.voice[b] * 0.5];
  const X = Array.from({ length: n }, (_, b) => row(b)), D = X[0].length, avg = (a, z) => { const o = new Array(D).fill(0); a = Math.max(0, a); z = Math.min(n, z); for (let b = a; b < z; b++) for (let d = 0; d < D; d++) o[d] += X[b][d] / (z - a); return o; };
  const dist = (u, v) => { let s = 0; for (let d = 0; d < D; d++) s += Math.abs(u[d] - v[d]); return s; };
  const N = new Array(n + 1).fill(0);
  for (let b = 1; b < n; b++) { // a change that is both sudden and lasting
    const wide = dist(avg(b - 4, b), avg(b, b + 4)), tight = dist(avg(b - 1, b), avg(b, b + 1)), mid2 = dist(avg(b - 2, b), avg(b, b + 2));
    let c = 0, x = 0, y = 0; for (let i = 0; i < 12; i++) { let p = 0, q = 0; for (let j = 1; j <= 4; j++) { p += m.chroma[b - j]?.[i] || 0; q += m.chroma[b + j - 1]?.[i] || 0; } c += p * q; x += p * p; y += q * q; }
    N[b] = Math.min(wide, 1.3 * mid2) * 0.7 + Math.min(tight, wide) * 0.3 + (x && y ? 0.5 * (1 - c / Math.sqrt(x * y)) : 0);
  }
  const peak = N.map((v, b) => v - 0.35 * Math.max(N[b - 1] || 0, N[b + 1] || 0));
  const cost = (len, edge) => len === 8 ? 0.0 : len === 16 ? 0.02 : len === 4 ? 0.36 : len === 12 ? 0.22 : len > 20 ? 9 : len < 4 ? (edge === 1 ? 0.3 : edge ? 0.6 : 2.2) : len > 16 ? 0.7 : edge === 1 ? 0.35 : len % 2 ? 0.75 : 0.5;
  // the main counting: bars 0, 8, 16... from the strongest change points get a small pull
  const pull = new Array(8).fill(0); for (let b = 1; b < n; b++) if (N[b] > 0.35) pull[b % 8] += Math.min(1.5, N[b]); const pm = Math.max(...pull, 1e-9);
  const best = new Array(n + 1).fill(-1e9), from = new Array(n + 1).fill(0); best[0] = 0;
  for (let e = 1; e <= n; e++) for (let a = Math.max(0, e - 20); a < e; a++) {
    let inner = 0; for (let b = a + 1; b < e; b++) if (N[b] > 0.6) inner = Math.max(inner, N[b]);
    const v = best[a] - cost(e - a, a === 0 ? 1 : e === n ? 2 : 0) + (e < n ? 1.1 * Math.min(1.6, Math.max(0, peak[e])) - 0.16 + 0.12 * pull[e % 8] / pm : 0) - (inner ? 0.25 * inner : 0);
    if (v > best[e]) { best[e] = v; from[e] = a; }
  }
  const cuts = []; for (let e = n; e > 0; e = from[e]) cuts.unshift(from[e]);
  const out = cuts.map((bar, i) => ({ bar, len: (cuts[i + 1] ?? n) - bar }));
  const val = (p, key, a = 0, z = 1) => mean(m[key].slice(p.bar + Math.floor(p.len * a), Math.max(p.bar + Math.floor(p.len * a) + 1, p.bar + Math.ceil(p.len * z))));
  for (const p of out) { p.l = val(p, 'low'); p.k = val(p, 'kick'); p.e = val(p, 'loud'); p.h = val(p, 'high'); p.v = val(p, 'voice'); p.p = 0.35 * p.e + 0.3 * p.l + 0.25 * p.k + 0.1 * p.h; p.up = val(p, 'loud', 0.6) - val(p, 'loud', 0, 0.4) + 0.7 * (val(p, 'high', 0.6) - val(p, 'high', 0, 0.4)); }
  const top = Math.max(...out.map(p => p.p)), lowest = Math.min(...out.map(p => p.p)), wide = top - lowest > 0.18;
  out.forEach((p, i) => {
    const rel = p.p / (top || 1), prev = out[i - 1], next = out[i + 1], bare = p.l < 0.45 || p.k < 0.35;
    p.kind = rel > 0.88 && !bare ? 'drop' : bare && rel < 0.78 ? 'break' : 'verse';
    if (!wide && p.kind === 'drop') p.kind = 'verse'; // a song on one level has no drop to point at
    if (next && next.p > p.p + 0.12 && p.up > 0.12 && p.kind !== 'drop') p.kind = 'build';
  });
  // the quiet run at the start and at the end
  for (let i = 0, bars = 0; i < out.length - 1 && bars < Math.min(40, n * 0.3) && out[i].p < 0.86 * top && (i === 0 || out[i].kind !== 'drop'); i++) { if (i && out[i].p < out[i - 1].p - 0.1) break; if (i && out[i].v > 0.6) break; bars += out[i].len; if (out[i].kind !== 'build' || !i) out[i].kind = 'intro'; }
  for (let i = out.length - 1, bars = 0; i > 0 && bars < Math.min(40, n * 0.3) && out[i].p < 0.8 * top && out[i].kind !== 'intro'; i--) { if (i < out.length - 1 && out[i].p < out[i + 1].p - 0.05) break; bars += out[i].len; out[i].kind = 'outro'; }
  return out.map(({ bar, len, kind }) => ({ bar, len, kind }));
}

// ---------- Putting it together ----------
const memo = new WeakMap(); // the slow part, kept so that a user fix is quick
function listen(x, tell) {
  if (memo.has(x)) return memo.get(x);
  const o = onsets(x, p => tell(0.02 + 0.2 * p)); tell(0.22);
  const t = tempo(o.env, o.low); tell(0.35);
  const s = split(x); tell(0.45); const k = key(x); tell(0.6);
  const v = voiceFrames(x, p => tell(0.6 + 0.3 * p)); tell(0.9);
  const f = { t, s, k, v }; memo.set(x, f); return f;
}
const firstBar = (at, bar) => { at = (at % bar + bar) % bar; return bar - at < 0.008 ? 0 : at; }; // a song cut right on beat 1 starts at 0, not one bar in
export function analyze(mono, onProgress) {
  const tell = p => onProgress && onProgress(p), seconds = mono.length / SR, f = listen(mono, tell), { t, s, k } = f;
  let bpm = 120, beat0 = 0, gridSure = 0, downbeatSure = 0, drift = false, alt = 60;
  if (t && s.n > 200) {
    const g = settle(s, t); let b = findBeat(s, g.bpm, k);
    // over 155 with one snare per bar on beat 3 is really a rap or half-time tune at half that tempo
    if (g.bpm > 155 && b.bar.votes && b.bar.votes[b.bar.bar].half > 0.4) { g.bpm /= 2; g.moved = true; b = findBeat(s, g.bpm, k); }
    bpm = g.bpm; drift = g.drift;
    beat0 = firstBar(b.phase + (b.bar.bar * 60) / bpm, 240 / bpm);
    const hold = clamp(g.fit / 0.45) * clamp((g.steady - 0.3) / 0.6);
    gridSure = clamp(hold * (0.4 + 0.6 * b.clear)); downbeatSure = clamp(b.bar.sure * (0.3 + 0.7 * hold) * (0.5 + 0.5 * b.clear));
    alt = bpm < 105 ? bpm * 2 : bpm / 2;
  }
  tell(0.93);
  const a = {
    seconds, bpm: Math.round(bpm * 1e4) / 1e4, bpmAlt: Math.round(alt * 1e4) / 1e4, drift, beat0: Math.round(beat0 * 1e5) / 1e5, gridSure: r3(gridSure), downbeatSure: r3(downbeatSure),
    tonic: k ? k.tonic : 0, minor: k ? k.minor : true, camelot: k ? camelot(k.tonic, k.minor) : camelot(0, true), keySure: k ? r3(k.sure) : 0,
    ...measure(f, bpm, beat0, seconds), wave: s.wave
  };
  tell(1); return a;
}
// User fixes: move beat 1 by some beats (may be a fraction), or halve/double the tempo
export function regrid(a, { beatShift = 0, bpmFactor = 1 } = {}, mono) {
  const bpm = Math.round(a.bpm * bpmFactor * 1e4) / 1e4, beat0 = firstBar(a.beat0 + beatShift * 60 / bpm, 240 / bpm), f = listen(mono, () => {});
  return { ...a, bpm, bpmAlt: bpmFactor === 1 ? a.bpmAlt : a.bpm, beat0: Math.round(beat0 * 1e5) / 1e5, downbeatSure: beatShift ? 1 : a.downbeatSure, ...measure(f, bpm, beat0, a.seconds) };
}
export const _parts = { onsets, tempo, split, fitTempo, settle, lattice, findBeat, findBar, sixteenths, key, voiceFrames, voiceBars, phrasing };
