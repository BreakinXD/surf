/* Changes tempo and pitch separately, and writes MP3 and zip files. No page code in here. */
function SurfDSP() {
  // Tempo change by overlapping short slices at the point where they line up best (WSOLA)
  function stretch(ch, ratio) { // ratio 2 = twice as long
    const n = ch[0].length, W = 2048, H = 1024, S = 420, out = Math.max(1, Math.round(n * ratio)), res = ch.map(() => new Float32Array(out + W)), D = 6;
    const win = new Float32Array(W); for (let i = 0; i < W; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / W);
    const mono = new Float32Array(n); for (const c of ch) for (let i = 0; i < n; i++) mono[i] += c[i];
    let last = 0;
    for (let o = 0, k = 0; o < out; o += H, k++) {
      const want = Math.round(k * H / ratio); let pos = want;
      if (k) {
        const ref = last + H; let best = -Infinity;
        for (const [span, step, mid] of [[S, 12, want], [12, 2, null]]) {
          const c0 = mid ?? pos;
          for (let d = -span; d <= span; d += step) {
            const p = c0 + d; if (p < 0 || p + H >= n || ref + H >= n) continue;
            let s = 0, e = 1e-6; for (let i = 0; i < H; i += D) { const v = mono[p + i]; s += v * mono[ref + i]; e += v * v; }
            s /= Math.sqrt(e); if (s > best) { best = s; pos = p; }
          }
        }
      }
      for (let c = 0; c < ch.length; c++) { const x = ch[c], y = res[c]; for (let i = 0; i < W && o + i < y.length; i++) { const p = pos + i; if (p >= 0 && p < n) y[o + i] += x[p] * (k || i >= H ? win[i] : 1); } }
      last = pos;
    }
    return res.map(r => r.subarray(0, out));
  }
  function resample(ch, speed) {
    const m = Math.floor(ch[0].length / speed);
    return ch.map(x => { const y = new Float32Array(m), L = x.length - 1; for (let i = 0; i < m; i++) { const p = i * speed, j = p | 0, f = p - j, a = x[j ? j - 1 : 0], b = x[j], c = x[j < L ? j + 1 : L], d = x[j < L - 1 ? j + 2 : L]; y[i] = b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a))); } return y; });
  }
  // speed: tempo factor, semis: pitch shift in semitones, len: exact length wanted in samples
  function fit(ch, speed, semis, len) {
    const p = 2 ** (semis / 12); let y = ch;
    if (Math.abs(p / speed - 1) > 1e-4) y = stretch(y, p / speed);
    if (Math.abs(p - 1) > 1e-6) y = resample(y, p);
    return y.map(c => { const z = new Float32Array(len); z.set(c.subarray(0, len)); const f = Math.min(400, len >> 2); for (let i = 0; i < f; i++) { z[i] *= i / f; z[len - 1 - i] *= i / f; } return z; });
  }
  function mp3(ch, rate) { // needs lamejs loaded
    const enc = new lamejs.Mp3Encoder(2, rate, 192), out = [], B = 1152, i16 = c => { const o = new Int16Array(c.length); for (let i = 0; i < c.length; i++) o[i] = Math.max(-1, Math.min(1, c[i])) * 32767; return o; };
    const l = i16(ch[0]), r = i16(ch[1] || ch[0]);
    for (let i = 0; i < l.length; i += B) { const b = enc.encodeBuffer(l.subarray(i, i + B), r.subarray(i, i + B)); if (b.length) out.push(new Uint8Array(b)); }
    const e = enc.flush(); if (e.length) out.push(new Uint8Array(e)); return out;
  }
  return { stretch, fit, mp3 };
}
function surfZip(files) { // [{name, text}] -> Blob, stored without compression
  const te = new TextEncoder(), table = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
  const parts = [], dir = []; let at = 0;
  for (const f of files) {
    const name = te.encode(f.name), data = te.encode(f.text); let c = ~0; for (const b of data) c = table[(c ^ b) & 255] ^ (c >>> 8); c = ~c >>> 0;
    const head = (sig, extra) => { const h = new DataView(new ArrayBuffer(sig === 0x04034b50 ? 30 : 46)); let p = 0; const w2 = v => { h.setUint16(p, v, true); p += 2; }, w4 = v => { h.setUint32(p, v, true); p += 4; }; w4(sig); if (extra) w2(20); w2(20); w2(0x0800); w2(0); w2(0); w2(0x21); w4(c); w4(data.length); w4(data.length); w2(name.length); w2(0); if (extra) { w2(0); w2(0); w2(0); w4(0); w4(at); } return h.buffer; };
    dir.push(head(0x02014b50, true), name); const h = head(0x04034b50, false); parts.push(h, name, data); at += 30 + name.length + data.length;
  }
  const size = dir.reduce((s, d) => s + d.byteLength, 0), end = new DataView(new ArrayBuffer(22)); end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
  return new Blob([...parts, ...dir, end.buffer], { type: 'application/zip' });
}
if (typeof module !== 'undefined') module.exports = { SurfDSP, surfZip };
