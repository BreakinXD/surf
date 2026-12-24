/* Changes tempo and pitch independently, faster than real time, streaming the result back in chunks.
   Two copies of Signalsmith Stretch run side by side: a long window for lows and mids (clean notes) and a short one for highs
   (sharp drum attacks). Both are latency-compensated, so output sample o is exactly input sample o*speed.
   All channels of a deck, including its stems, share one phase track, so stems still add up after stretching. */
import SignalsmithWasm from './vendor/signalsmith-stretch-wasm.mjs';
const SR = 44100, STEP = 1024, CROSS = 1600, TAPS = 127, MID = 63;
const fir = new Float64Array(MID + 1);
{ let s = 0; for (let i = 0; i <= MID; i++) { const w = 0.42 + 0.5 * Math.cos(Math.PI * i / (MID + 1)) + 0.08 * Math.cos(2 * Math.PI * i / (MID + 1)); fir[i] = (i ? Math.sin(2 * Math.PI * CROSS / SR * i) / (Math.PI * i) : 2 * CROSS / SR) * w; s += fir[i] * (i ? 2 : 1); } for (let i = 0; i <= MID; i++) fir[i] /= s; }

const pool = [];
class Band {
  constructor(M, job, high) {
    const ms = high ? 32 : job.semis ? 115 : 72;
    Object.assign(this, { M, job, high }); M._configure(job.ch, Math.round(ms * 44.1), Math.round(ms * 44.1 / 4), false); M._reset();
    this.iL = M._inputLatency(); this.oL = M._outputLatency(); this.pre = this.iL + this.oL; this.cap = Math.max(this.pre, STEP * 3) + 64;
    this.ptr = M._setBuffers(job.ch, this.cap); M._setTransposeSemitones(job.semis, 8000 / SR); M._setFormantSemitones(0, false);
    this.base = job.o0 * job.speed; this.done = -this.oL; // counts output samples; negative ones are the engine's own delay
    this.pos = Math.round(this.base) + this.iL; this.at0 = this.pos; this.fed = 0;
    this.feed(this.pos - this.pre, this.pre); M._seek(this.pre, job.speed);
  }
  mem(c) { return new Float32Array(this.M.HEAP8.buffer, this.ptr + c * this.cap * 4, this.cap); }
  feed(from, n) {
    for (let c = 0; c < this.job.ch; c++) {
      const x = this.job.x[c], y = this.mem(c), b = from - this.job.inBase, N = x.length;
      for (let i = 0; i < n; i++) {
        const p = b + i; if (p < MID || p >= N - MID) { y[i] = 0; continue; }
        let v = fir[0] * x[p]; for (let k = 1; k <= MID; k++) v += fir[k] * (x[p - k] + x[p + k]);
        y[i] = this.high ? x[p] - v : v;
      }
    }
  }
  need(o) { return this.at0 + Math.round((o - this.job.o0 + this.oL + STEP) * this.job.speed) + MID + 1; } // input needed before output o exists
  add(out, from, n) { // adds output samples [from, from+n), counted from the start of the job, into out
    if (this.left) { this.left = this.put(this.left.k, out, from, n); }
    while (this.done < from + n) {
      this.fed += STEP; const q = this.at0 + Math.round(this.fed * this.job.speed); this.feed(this.pos, q - this.pos); this.M._process(q - this.pos, STEP); this.pos = q;
      const k = this.done; this.done += STEP; this.left = this.put(k, out, from, n);
    }
  }
  put(k, out, from, n) {
    for (let c = 0; c < this.job.ch; c++) { const y = this.mem(c + this.job.ch), z = out[c]; for (let i = Math.max(0, from - k); i < STEP && k + i < from + n; i++) z[k + i - from] += y[i]; }
    return k + STEP > from + n ? { k } : null;
  }
}
function sinc(job, out, from, n) { // tiny tempo corrections: plain resampling, 32 points
  for (let c = 0; c < job.ch; c++) { const x = job.x[c], z = out[c];
    for (let i = 0; i < n; i++) { const p = (job.o0 + from + i) * job.speed - job.inBase, j = Math.floor(p), f = p - j; if (f < 1e-6) { z[i] = x[j] || 0; continue; }
      let v = 0; const s = Math.sin(Math.PI * f) / Math.PI; for (let k = -15; k <= 16; k++) { const d = f - k; v += (x[j + k] || 0) * (k & 1 ? -s : s) / d * (0.5 + 0.5 * Math.cos(Math.PI * d / 16.5)); } z[i] = v; } }
}
const jobs = new Map(), tick = () => new Promise(r => setTimeout(r, 0));
async function run(job) {
  const len = job.o1 - job.o0, same = !job.semis && Math.abs(job.speed - 1) < 0.001; let bands = null;
  const ready = need => new Promise(r => { const go = () => job.dead || job.got >= Math.min(job.x[0].length, need - job.inBase) ? r() : (job.wake = go); go(); });
  try {
    for (let o = 0, k = 0; o < len && !job.dead; k++) {
      const n = Math.min(job.chunk, len - o), out = Array.from({ length: job.ch }, () => new Float32Array(n));
      if (!same && !bands) {
        const Ms = [pool.pop() || await SignalsmithWasm({}), pool.pop() || await SignalsmithWasm({})];
        await ready(Math.round(job.o0 * job.speed) + 8192); if (job.dead) { pool.push(...Ms); break; }
        bands = Ms.map((M, i) => new Band(M, job, i));
      }
      await ready(same ? Math.ceil((job.o0 + o + n) * job.speed) + 32 : Math.max(...bands.map(b => b.need(job.o0 + o + n)))); if (job.dead) break;
      if (same) sinc(job, out, o, n); else for (const b of bands) b.add(out, o, n);
      o += n; postMessage({ id: job.id, k, out, last: o >= len }, out.map(c => c.buffer)); await tick();
    }
  } catch (e) { postMessage({ id: job.id, error: String(e?.message || e) }); }
  if (bands) for (const b of bands) if (pool.length < 4) pool.push(b.M);
  jobs.delete(job.id);
}
onmessage = e => {
  const d = e.data;
  if (d.op === 'open') { const job = { ...d, x: Array.from({ length: d.ch }, () => new Float32Array(d.inLen)), got: 0 }; jobs.set(d.id, job); run(job); }
  const job = jobs.get(d.id); if (!job) return;
  if (d.op === 'data') { d.parts.forEach((p, c) => job.x[c].set(p, job.got)); job.got += d.parts[0].length; job.wake?.(); }
  if (d.op === 'cancel') { job.dead = true; job.wake?.(); }
};
