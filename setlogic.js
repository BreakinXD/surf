/* Ordering a set, fitting it to a length, and finding tracks that repair a hard transition. */
function SurfSets(M) {
  function order(list, mode, ms = 700) {
    const T = list.filter(M.ready), rest = list.filter(t => !M.ready(t)), n = T.length; if (n < 3) return null;
    const cost2 = (a, b) => { const m = M.transition(a, b); if (mode !== 'surprise') return 100 - m.score; const s = M.surprise(a, b); return m.off > 8 ? 90 : s ? 70 - s.score * 0.7 : 75 - m.score * 0.1; };
    const C = T.map(a => T.map(b => a === b ? 0 : cost2(a, b))), lift = T.map(t => (t.energy || 5) * 10 + t.bpm / 4), lo = Math.min(...lift), hi = Math.max(...lift);
    const want = p => mode === 'build' ? p : mode === 'high' ? 0.55 + 0.45 * Math.min(1, p * 4) : p < 0.7 ? 0.15 + p / 0.7 * 0.85 : 1 - (p - 0.7) / 0.3 * 0.7;
    const arc = (i, pos) => mode === 'smooth' || mode === 'surprise' ? 0 : 70 * Math.abs((lift[i] - lo) / (hi - lo || 1) - want(pos / (n - 1)));
    const cost = o => { let s = 0; for (let i = 0; i < n; i++) s += arc(o[i], i) + (i ? C[o[i - 1]][o[i]] : 0); return s; };
    let best = null, bc = 1e9; const now = () => performance.now(), end = now() + ms;
    for (let start = 0; start < n && (now() < end || !best); start++) {
      let o = [start]; const left = new Set(T.keys()); left.delete(start);
      while (left.size) { let p = -1, pc = 1e9; for (const j of left) { const c = C[o[o.length - 1]][j] + arc(j, o.length); if (c < pc) { pc = c; p = j; } } o.push(p); left.delete(p); }
      let c = cost(o), better = true;
      while (better && now() < end) {
        better = false;
        for (let i = 0; i < n && now() < end; i++) for (let j = 0; j < n; j++) { if (i === j) continue; const q = o.slice(); q.splice(j, 0, q.splice(i, 1)[0]); for (const z of i < j ? [q, [...o.slice(0, i), ...o.slice(i, j + 1).reverse(), ...o.slice(j + 1)]] : [q]) { const d = cost(z); if (d < c - 1e-6) { o = z; c = d; better = true; } } }
      }
      if (c < bc) { bc = c; best = o; }
    }
    return [...best.map(i => T[i]), ...rest];
  }
  const length = list => list.reduce((s, t) => s + (t.seconds || 210), 0);
  // Drop the tracks that fit worst until the set is about the wanted length
  function trim(list, minutes) {
    const o = list.slice(); const s = (a, b) => a && b ? M.transition(a, b)?.score ?? 30 : 70;
    while (o.length > 2 && length(o) > minutes * 60 + 90) { let w = 0, best = -1e9; o.forEach((t, i) => { const gain = s(o[i - 1], o[i + 1]) - s(o[i - 1], t) - s(t, o[i + 1]); if (gain > best) { best = gain; w = i; } }); o.splice(w, 1); }
    return o;
  }
  // A library track that turns one hard mix into two easier ones
  function bridge(a, b, library, used) {
    let best = null; for (const x of library) { if (x === a || x === b || used.has(x.id) || !M.ready(x)) continue; const p = M.transition(a, x), q = M.transition(x, b); if (!p || !q) continue; const s = Math.min(p.score, q.score); if (p.word !== 'Risky' && q.word !== 'Risky' && (!best || s > best.s)) best = { x, s }; }
    return best && best.x;
  }
  return { order, trim, bridge, length };
}
if (typeof module !== 'undefined') module.exports = SurfSets;
