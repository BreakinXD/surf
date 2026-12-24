/* Runs the analysis off the main thread. Send {id, mono}; add {analysis, regrid: {beatShift, bpmFactor}} to apply a user fix instead.
   Answers {id, progress 0..1} while busy, then {id, analysis} or {id, error}. */
import { analyze, regrid } from './analyze.js';
self.onmessage = e => {
  const { id, mono, analysis, regrid: fix } = e.data; let last = 0;
  try {
    if (!(mono instanceof Float32Array) || mono.length < 2205) throw new Error('This file has no usable audio');
    const out = fix ? regrid(analysis, fix, mono) : analyze(mono, p => { if (p - last > 0.02 || p === 1) { last = p; self.postMessage({ id, progress: p }); } });
    self.postMessage({ id, analysis: out }, [out.wave.low.buffer, out.wave.mid.buffer, out.wave.high.buffer]);
  } catch (err) { self.postMessage({ id, error: String((err && err.message) || err) }); }
};
