/* Splits a song on this device, inside a worker: vocals from the rest, or drums and bass from the rest.
   Models by Deezer (Spleeter, MIT licence): 2 stems as ONNX files from the sherpa-onnx project, and the drums and
   bass networks of 4 stems, converted for SURF with 8-bit weights. */
function SurfStems(base) {
  const N = 4096, HOP = 1024, BINS = 1024, T = 512;
  const KINDS = { voice: { nets: ['vocals', 'accompaniment'], size: 52500000 }, band: { nets: ['drums', 'bass'], size: 26300000 } }, ready = {}; let wasm;
  const cos = new Float32Array(N / 2), sin = new Float32Array(N / 2), rev = new Uint16Array(N), win = new Float32Array(N);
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
  async function load(kind, tell) {
    // The model weights travel as base64 text inside JSON, because pages here can only carry common file types
    const first = !wasm, names = [...KINDS[kind].nets.map(n => `ml/${n}.json`), ...(first ? ['ml/ort-wasm-simd-threaded.wasm'] : [])], got = [0, 0, 0], all = KINDS[kind].size + (first ? 11200000 : 0);
    const bufs = await Promise.all(names.map(async (n, i) => {
      const r = await fetch(new URL(n, base)); if (!r.ok) throw new Error('model');
      const rd = r.body.getReader(), parts = [];
      for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got[i] += value.length; tell('load', Math.min(1, (got[0] + got[1] + got[2]) / all)); }
      const blob = new Blob(parts); if (i === 2) return blob.arrayBuffer();
      const s = JSON.parse(await blob.text())[0].base64; if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s);
      const out = new Uint8Array(s.length / 4 * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0)); let at = 0;
      for (let k = 0; k < s.length; k += 1048576) { const c = atob(s.slice(k, k + 1048576)); for (let j = 0; j < c.length; j++) out[at++] = c.charCodeAt(j); } return out;
    }));
    if (first && !wasm) { importScripts(new URL('ml/ort.wasm.min.js', base)); wasm = bufs[2]; }
    ort.env.wasm.numThreads = 1; ort.env.wasm.wasmBinary = wasm; ort.env.wasm.wasmPaths = { mjs: String(new URL('ml/ort-wasm-simd-threaded.mjs', base)) };
    const opt = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
    return [await ort.InferenceSession.create(bufs[0], opt), await ort.InferenceSession.create(bufs[1], opt)];
  }
  // L and R at 44100 Hz. Returns the vocals as [left, right], or drums and bass as [left, right, left, right]
  return async function split(L, R, tell, kind = 'voice') {
    ready[kind] = ready[kind] || load(kind, tell); let nets; try { nets = await ready[kind]; } catch (e) { ready[kind] = null; throw e; }
    const band = kind === 'band', dims = band ? [1, 2, T, BINS] : [2, 1, T, BINS];
    const n = L.length, frames = Math.ceil(n / HOP) + 4, out = Array.from({ length: band ? 4 : 2 }, () => new Float32Array(n)), norm = new Float32Array(n);
    const at = f => (f - 3) * HOP, re = new Float32Array(N), im = new Float32Array(N);
    for (let f0 = 0; f0 < frames; f0 += T) {
      const cnt = Math.min(T, frames - f0), mag = new Float32Array(2 * T * BINS), keepR = new Float32Array(cnt * N), keepI = new Float32Array(cnt * N);
      for (let f = 0; f < cnt; f++) {
        const s = at(f0 + f);
        for (let i = 0; i < N; i++) { const p = s + i, ok = p >= 0 && p < n; re[i] = ok ? L[p] * win[i] : 0; im[i] = ok ? R[p] * win[i] : 0; }
        fft(re, im, false); keepR.set(re, f * N); keepI.set(im, f * N);
        for (let k = 0; k < BINS; k++) { const q = (N - k) % N, a = re[k], b = im[k], c = re[q], d = im[q]; mag[f * BINS + k] = 0.5 * Math.hypot(a + c, b - d); mag[(T + f) * BINS + k] = 0.5 * Math.hypot(b + d, c - a); }
      }
      const x = new ort.Tensor('float32', mag, dims);
      const v = (await nets[0].run({ x })).y.data, a = (await nets[1].run({ x })).y.data;
      for (let f = 0; f < cnt; f++) {
        const s = at(f0 + f), ZR = keepR.subarray(f * N, (f + 1) * N), ZI = keepI.subarray(f * N, (f + 1) * N); for (let part = 0; part < (band ? 2 : 1); part++) {
        let topL = 0, topR = 0; const outL = out[part * 2], outR = out[part * 2 + 1], own = part ? a : v, other = part ? v : a;
        // share of this part in every frequency; for drums and bass, what neither network claims counts as the rest
        const m = (o, k) => { const p = own[o + k] ** 2, q = other[o + k] ** 2, left = band ? Math.max(0, mag[o + k] - v[o + k] - a[o + k]) ** 2 : 0; return (p + (band ? 0 : 5e-11)) / (p + q + left + 1e-10); };
        const oL = f * BINS, oR = (T + f) * BINS; for (let k = BINS - 100; k < BINS; k++) { topL += m(oL, k) / 100; topR += m(oR, k) / 100; }
        for (let k = 0; k <= N / 2; k++) {
          const q = (N - k) % N, gl = k < BINS ? m(oL, k) : topL, gr = k < BINS ? m(oR, k) : topR;
          const lr = 0.5 * (ZR[k] + ZR[q]) * gl, li = 0.5 * (ZI[k] - ZI[q]) * gl, rr = 0.5 * (ZI[k] + ZI[q]) * gr, ri = 0.5 * (ZR[q] - ZR[k]) * gr;
          re[k] = lr - ri; im[k] = li + rr; if (q !== k) { re[q] = lr + ri; im[q] = -li + rr; }
        }
        fft(re, im, true);
        for (let i = 0; i < N; i++) { const p = s + i; if (p >= 0 && p < n) { outL[p] += re[i] * win[i] / N; outR[p] += im[i] * win[i] / N; if (!part) norm[p] += win[i] * win[i]; } }
        }
      }
      tell('split', Math.min(1, (f0 + T) / frames));
    }
    for (let i = 0; i < n; i++) { const g = norm[i] > 1e-6 ? 1 / norm[i] : 0; for (const o of out) o[i] *= g; }
    return out;
  };
}
if (typeof module !== 'undefined') module.exports = SurfStems;
