/* Look-ahead brickwall limiter. Output is delayed by exactly LOOK samples and never exceeds the ceiling. */
const LOOK = 220;
class SurfLimiter extends AudioWorkletProcessor {
  constructor(o) {
    super();
    this.ceil = o.processorOptions?.ceiling ?? 0.89; this.rel = 1 - Math.exp(-1 / (0.09 * sampleRate));
    this.dl = new Float32Array(LOOK); this.dr = new Float32Array(LOOK);  // delayed audio
    this.qv = new Float64Array(LOOK); this.qt = new Float64Array(LOOK); this.head = 0; this.size = 0;  // sliding minimum of the wanted gain
    this.box = new Float64Array(LOOK).fill(1); this.sum = LOOK; this.g = 1; this.n = 0;
  }
  process(inputs, outputs) {
    const i0 = inputs[0], out = outputs[0], L = i0[0], R = i0[1] || L, OL = out[0], OR = out[1] || OL;
    for (let i = 0; i < OL.length; i++) {
      const l = L ? L[i] : 0, r = R ? R[i] : 0, n = this.n++, p = n % LOOK, pk = Math.max(Math.abs(l), Math.abs(r)), want = pk > this.ceil ? this.ceil / pk : 1;
      if (this.size && this.qt[this.head] <= n - LOOK) { this.head = (this.head + 1) % LOOK; this.size--; }
      while (this.size && this.qv[(this.head + this.size - 1) % LOOK] >= want) this.size--;
      const at = (this.head + this.size) % LOOK; this.qv[at] = want; this.qt[at] = n; this.size++;
      this.g = Math.min(this.qv[this.head], this.g + (1 - this.g) * this.rel);
      this.sum += this.g - this.box[p]; this.box[p] = this.g; if (!p) { let s = 0; for (const v of this.box) s += v; this.sum = s; }
      const q = (p + 1) % LOOK, xl = this.dl, xr = this.dr; xl[p] = l; xr[p] = r;
      const g = Math.min(1, this.sum / LOOK); OL[i] = xl[q] * g; OR[i] = xr[q] * g;
    }
    return true;
  }
}
registerProcessor('surf-limiter', SurfLimiter);
