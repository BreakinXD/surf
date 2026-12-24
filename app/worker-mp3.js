importScripts('../ml/lame.min.js');
onmessage = e => {
  const { id, l, r, rate, kbps } = e.data;
  try {
    const enc = new lamejs.Mp3Encoder(2, rate, kbps), out = [], B = 1152, a = new Int16Array(B), b = new Int16Array(B);
    const to = (x, y) => { for (let i = 0; i < y.length; i++) y[i] = Math.round(Math.max(-1, Math.min(1, x[i])) * 32767); };
    for (let i = 0, k = 0; i < l.length; i += B, k++) {
      const n = Math.min(B, l.length - i), x = a.subarray(0, n), y = b.subarray(0, n); to(l.subarray(i, i + n), x); to(r.subarray(i, i + n), y);
      const m = enc.encodeBuffer(x, y); if (m.length) out.push(new Uint8Array(m));
      if (k % 200 === 0) postMessage({ id, p: i / l.length });
    }
    const m = enc.flush(); if (m.length) out.push(new Uint8Array(m));
    postMessage({ id, blob: new Blob(out, { type: 'audio/mpeg' }) });
  } catch (err) { postMessage({ id, error: String(err?.message || err) }); }
};
