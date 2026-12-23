/* Seven short dance loops written in code, so SURF has something real to analyze and play on first open. */
const SURF_SAMPLES = [
  { title: 'Night Swim', bpm: 128, tonic: 11, minor: true, prog: [0, 5, 0, 6], beat: 'techno', pad: 'stab', hot: 0.9 },
  { title: 'Low Tide', bpm: 122, tonic: 9, minor: true, prog: [0, 5, 3, 4], beat: 'house', pad: 'soft', hot: 0.5 },
  { title: 'Salt Lung', bpm: 142, tonic: 5, minor: true, prog: [0, 0, 5, 4], beat: 'trap', pad: 'soft', hot: 0.7 },
  { title: 'Glass Reef', bpm: 126, tonic: 7, minor: false, prog: [0, 4, 5, 3], beat: 'house', pad: 'soft', hot: 0.75 },
  { title: 'Riptide 99', bpm: 135, tonic: 6, minor: true, prog: [0, 3, 5, 4], beat: 'techno', pad: 'stab', hot: 1 },
  { title: 'Undertow', bpm: 124, tonic: 4, minor: true, prog: [0, 0, 5, 6], beat: 'house', pad: 'stab', hot: 0.65 },
  { title: 'Siren Call (robot voice)', bpm: 120, tonic: 9, minor: true, prog: [0, 5, 3, 4], beat: 'house', pad: 'soft', hot: 0.4, voice: true }
];
function surfSynth(spec, sr, bars) {
  const beat = 60 / spec.bpm, bar = beat * 4, n = Math.floor(bar * bars * sr), out = new Float32Array(n), TAU = Math.PI * 2;
  let seed = Math.round(spec.bpm * 31 + spec.tonic * 7 + 1);
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 * 2 - 1;
  const scale = spec.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const hz = m => 440 * 2 ** ((m - 69) / 12), deg = d => scale[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
  function add(t, len, fn) { const a = Math.round(t * sr), m = Math.min(n - a, Math.round(len * sr)); for (let i = 0; i < m; i++) out[a + i] += fn(i / sr); }
  const kick = (t, v) => { add(t, 0.32, s => v * Math.sin(TAU * (48 * s + 5.5 * (1 - Math.exp(-s * 32)))) * Math.exp(-s * 9)); add(t, 0.01, s => rnd() * v * 0.3 * (1 - s * 100)); };
  const clap = (t, v) => { let p = 0; add(t, 0.2, s => { const r = rnd(), h = r - p; p = r; return v * h * Math.exp(-s * 22); }); };
  const hat = (t, v, d) => { let p = 0, q = 0; add(t, 0.12, s => { const r = rnd(), h = r - 2 * p + q; q = p; p = r; return v * 0.4 * h * Math.exp(-s * d); }); };
  function saw(t, len, f, v, cut, att, rel) { // band-limited saw, brighter at the start
    const H = Math.min(18, Math.floor(sr * 0.4 / f));
    add(t, len + rel, s => { let y = 0; const c = cut * (0.45 + 0.55 * Math.exp(-s * 5)); for (let h = 1; h <= H; h++) { const g = 1 / (1 + (h * f / c) ** 4); if (g < 0.01) break; y += Math.sin(TAU * h * f * s) / h * g; } return v * y * Math.min(1, s / att) * (s > len ? Math.max(0, 1 - (s - len) / rel) : 1); });
  }
  const root = 36 + spec.tonic - (spec.tonic > 7 ? 12 : 0);
  for (let b = 0; b < bars; b++) {
    const t = b * bar, d = spec.prog[b % 4], drums = b >= 2 && b !== bars / 2 + 1, full = b >= 4;
    if (spec.beat === 'trap') {
      kick(t, 0.8); if (drums) { kick(t + 2.5 * beat, 0.7); clap(t + 2 * beat, 0.5); for (let i = 0; i < 8; i++) hat(t + i * beat / 2, 0.3, 45); if (b % 2) for (let i = 0; i < 4; i++) hat(t + 3 * beat + i * beat / 4, 0.22, 60); }
    } else for (let i = 0; i < 4; i++) {
      kick(t + i * beat, 0.8); if (drums && i % 2) clap(t + i * beat, 0.4 * spec.hot + 0.1);
      if (drums) hat(t + (i + 0.5) * beat, 0.32, 28); if (full && spec.hot > 0.7) for (const q of [0.25, 0.75]) hat(t + (i + q) * beat, 0.16, 60);
    }
    const bass = root + deg(d), hits = spec.beat === 'trap' ? [[0, 1.6], [2.5, 1.2]] : spec.beat === 'techno' ? [0.5, 0.75, 1.5, 1.75, 2.5, 2.75, 3.5, 3.75].map(x => [x, 0.2]) : [[0.5, 0.4], [1.5, 0.4], [2.5, 0.4], [3.5, 0.4]];
    for (const [o, l] of hits) saw(t + o * beat, l * beat, hz(bass), 0.3, 380, 0.006, 0.05);
    const chord = [0, 2, 4].map(k => root + 24 + deg(d + k)); if (full) chord.push(root + 36 + deg(d));
    if (spec.pad === 'soft') for (const m of chord) saw(t, bar * 0.94, hz(m), 0.09, 1500, 0.06, 0.12);
    else for (const o of [0, 1.5, 3]) for (const m of chord) saw(t + o * beat, beat * 0.4, hz(m), 0.11, 2200, 0.005, 0.15);
    if (spec.voice && b >= 2) { // a sung line built from vowel resonances
      const V = [[730, 1090, 2440], [570, 840, 2410], [300, 870, 2240], [530, 1840, 2480], [270, 2290, 3010]], line = [[0, 1.4, 4], [1.5, 0.9, 2], [2.5, 1.3, 0]], w = b % 4;
      for (const [o, len, k] of line) {
        const f0 = hz(root + 24 + deg(d + k)), L = len * beat, F = V[(w + k + Math.round(o)) % 5], H = Math.floor(5000 / f0), g = []; let ph = 0;
        for (let h = 1; h <= H; h++) { let a = 0; F.forEach((c, i) => { a += [1, 0.6, 0.35][i] / (1 + ((h * f0 - c) / (70 + 30 * i)) ** 2); }); g.push((a + 0.02) / h ** 0.3); }
        add(t + o * beat, 0.07, s => rnd() * 0.12 * Math.exp(-s * 40));
        add(t + o * beat + 0.04, L, s => { ph += TAU * f0 * (1 + 0.012 * Math.sin(TAU * 5.6 * s) * Math.min(1, s * 4) - 0.05 * Math.exp(-s * 30)) / sr; let y = 0; for (let h = 0; h < H; h++) y += g[h] * Math.sin(ph * (h + 1)); return 0.34 * y * Math.min(1, s / 0.03) * Math.min(1, (L - s) / 0.08); });
      }
    }
    if (full && !spec.voice) [0, 2, 4, 2, 7, 4, 2, 4].forEach((k, i) => (i + b) % 3 && saw(t + i * beat / 2, beat * 0.3, hz(root + 36 + deg(d + k)), 0.05 * spec.hot + 0.02, 3000, 0.004, 0.2));
  }
  let m = 0; for (const v of out) m = Math.max(m, Math.abs(v)); const g = 0.6 + 0.35 * spec.hot;
  for (let i = 0; i < n; i++) out[i] = Math.tanh(out[i] / m * (1 + spec.hot)) * g;
  return out;
}
if (typeof module !== 'undefined') module.exports = { SURF_SAMPLES, surfSynth };
