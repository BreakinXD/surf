/* Splits a song into vocals, drums, bass and the rest, on this device. One call handles one window of 512 frames (11.9 s).
   Models by Deezer (Spleeter, MIT licence). */
const N = 4096, HOP = 1024, BINS = 1024, T = 512, CTX = 12, CORE = 480, FADE = 4096, OUT = CORE * HOP + FADE, ML = new URL('../ml/', self.location.href);
const cos = new Float32Array(N / 2), sin = new Float32Array(N / 2), rev = new Uint16Array(N), win = new Float32Array(N), nets = {}; let booted;
for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / N); sin[i] = Math.sin(2 * Math.PI * i / N); }
for (let i = 0; i < N; i++) { let r = 0; for (let b = 0; b < 12; b++) r |= ((i >> b) & 1) << (11 - b); rev[i] = r; win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); }
function fft(re, im, inverse) {
  for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  const sg = inverse ? -1 : 1;
  for (let size = 2; size <= N; size *= 2) {
    const half = size / 2, step = N / size;
    for (let i = 0; i < N; i += size) for (let j = 0, k = 0; j < half; j++, k += step) {
      const a = i + j, b = a + half, c = cos[k], s = sg * sin[k], tr = re[b] * c + im[b] * s, ti = im[b] * c - re[b] * s;
      re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
    }
  }
}
async function fetchModel(name, tell) { // weights travel as base64 text inside JSON; returns raw bytes
  const r = await fetch(new URL(name, ML)); if (!r.ok) throw new Error(`Could not load ${name} (${r.status})`);
  const rd = r.body.getReader(), parts = []; let got = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; tell(got); }
  const blob = new Blob(parts); if (!name.endsWith('.json')) return blob.arrayBuffer();
  const s = JSON.parse(await blob.text())[0].base64; if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s).buffer;
  const out = new Uint8Array(s.length / 4 * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0)); let at = 0;
  for (let k = 0; k < s.length; k += 1048576) { const c = atob(s.slice(k, k + 1048576)); for (let j = 0; j < c.length; j++) out[at++] = c.charCodeAt(j); }
  return out.buffer;
}
async function setup({ wasm, models, threads }) {
  if (!booted) { importScripts(new URL('ort.wasm.min.js', ML)); ort.env.wasm.numThreads = threads || 1; ort.env.wasm.wasmBinary = wasm; ort.env.wasm.wasmPaths = { mjs: String(new URL('ort-wasm-simd-threaded.mjs', ML)) }; booted = true; }
  for (const [k, b] of Object.entries(models)) if (!nets[k]) nets[k] = await ort.InferenceSession.create(new Uint8Array(b), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
}
async function split({ L, R, voice, band }) { // L, R start CTX frames before the wanted part; returns stems of OUT samples
  const mag = new Float32Array(2 * T * BINS), SR_ = new Float32Array(T * N), SI = new Float32Array(T * N), re = new Float32Array(N), im = new Float32Array(N), n = L.length;
  for (let f = 0; f < T; f++) {
    const s = f * HOP; for (let i = 0; i < N; i++) { const p = s + i; re[i] = p < n ? L[p] * win[i] : 0; im[i] = p < n ? R[p] * win[i] : 0; }
    fft(re, im, false); SR_.set(re, f * N); SI.set(im, f * N);
    for (let k = 0; k < BINS; k++) { const q = (N - k) % N, a = re[k], b = im[k], c = re[q], d = im[q]; mag[f * BINS + k] = 0.5 * Math.hypot(a + c, b - d); mag[(T + f) * BINS + k] = 0.5 * Math.hypot(b + d, c - a); }
  }
  const net = async (k, x, dims) => (await nets[k].run({ x: new ort.Tensor('float32', x, dims) })).y.data, masks = {}, Z = 2 * T * BINS;
  if (voice) {
    const v = await net('vocals', mag, [2, 1, T, BINS]), a = await net('accompaniment', mag, [2, 1, T, BINS]), m = masks.vocals = new Float32Array(Z);
    for (let i = 0; i < Z; i++) { const p = v[i] * v[i], q = a[i] * a[i]; m[i] = p / (p + q + 1e-10); }
  }
  if (band) { // drums and bass are taken from what the vocals leave over, so nothing is counted twice
    const v = masks.vocals, x = v ? mag.map((y, i) => y * (1 - v[i])) : mag, d = await net('drums', x, [1, 2, T, BINS]), b = await net('bass', x, [1, 2, T, BINS]);
    const md = masks.drums = new Float32Array(Z), mb = masks.bass = new Float32Array(Z);
    for (let i = 0; i < Z; i++) { const p = d[i] * d[i], q = b[i] * b[i], left = Math.max(0, x[i] - d[i] - b[i]) ** 2, s = (v ? 1 - v[i] : 1) / (p + q + left + 1e-10); md[i] = p * s; mb[i] = q * s; }
  }
  const out = {};
  for (const [name, m] of Object.entries(masks)) {
    const l = new Float32Array(OUT), r = new Float32Array(OUT);
    for (let f = CTX - 3; f < T; f++) {
      const s = (f - CTX) * HOP; if (s >= OUT) break;
      const ZR = SR_.subarray(f * N, (f + 1) * N), ZI = SI.subarray(f * N, (f + 1) * N), oL = f * BINS, oR = (T + f) * BINS; let topL = 0, topR = 0;
      for (let k = BINS - 100; k < BINS; k++) { topL += m[oL + k] / 100; topR += m[oR + k] / 100; }
      for (let k = 0; k <= N / 2; k++) {
        const q = (N - k) % N, gl = k < BINS ? m[oL + k] : topL, gr = k < BINS ? m[oR + k] : topR;
        const lr = 0.5 * (ZR[k] + ZR[q]) * gl, li = 0.5 * (ZI[k] - ZI[q]) * gl, rr = 0.5 * (ZI[k] + ZI[q]) * gr, ri = 0.5 * (ZR[q] - ZR[k]) * gr;
        re[k] = lr - ri; im[k] = li + rr; if (q !== k) { re[q] = lr + ri; im[q] = -li + rr; }
      }
      fft(re, im, true);
      for (let i = Math.max(0, -s); i < N && s + i < OUT; i++) { const g = win[i] / N / 1.5; l[s + i] += re[i] * g; r[s + i] += im[i] * g; }
    }
    out[name] = [l, r];
  }
  return out;
}
const act = {
  fetch: async d => { const buf = await fetchModel(d.name, got => postMessage({ id: d.id, got })); return [buf, [buf]]; },
  setup: async d => { await setup(d); return [true, []]; },
  split: async d => { const out = await split(d); return [out, Object.values(out).flat().map(x => x.buffer)]; }
};
let chain = Promise.resolve();
onmessage = e => {
  const d = e.data, go = async () => { try { const [done, move] = await act[d.op](d); postMessage({ id: d.id, done }, move); } catch (err) { postMessage({ id: d.id, error: String(err?.message || err) }); } };
  if (d.op === 'fetch') go(); else chain = chain.then(go); // downloads run side by side, everything else in order
};
