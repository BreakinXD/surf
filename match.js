/* How well two tracks go together: as a transition, as a mashup, or as a surprise. */
function SurfMatch(E) {
  const code = t => t.tonic == null ? null : E.camelot(t.tonic, t.minor), ready = t => !!t.bpm && t.tonic != null;
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  function keyFit(a, b) {
    const x = code(a), y = code(b), n = (parseInt(y) - parseInt(x) + 12) % 12, same = x.slice(-1) === y.slice(-1);
    if (!n) return same ? [1, 'same key'] : [0.92, 'relative key'];
    if (same && (n === 1 || n === 11)) return [0.9, 'neighbour keys'];
    if (same && n === 2) return [0.65, 'energy lift, two steps up'];
    if (!same && (n === 1 || n === 11)) return [0.6, 'diagonal keys'];
    if (same && n === 10) return [0.45, 'two steps down'];
    return [0.1, 'keys clash'];
  }
  function tempo(a, b) { // b is brought to a
    let pct = 1e9, mult = 1; for (const m of [1, 2, 0.5]) { const p = (a.bpm / (b.bpm * m) - 1) * 100; if (Math.abs(p) < Math.abs(pct)) { pct = p; mult = m; } }
    const off = Math.abs(pct), s = off <= 2 ? 1 : off <= 4 ? 0.88 : off <= 6 ? 0.7 : off <= 8 ? 0.5 : Math.max(0, 0.4 - (off - 8) * 0.04);
    return { pct, off, mult, s, text: `${off < 0.05 ? 'same tempo' : `${pct > 0 ? 'speed it up' : 'slow it down'} ${off.toFixed(1)}%`}${mult === 1 ? '' : mult === 2 ? ', half-time' : ', double-time'}` };
  }
  function transition(a, b) {
    if (!ready(a) || !ready(b)) return null;
    const t = tempo(a, b), [k, why] = keyFit(a, b), jump = Math.abs((a.energy || 5) - (b.energy || 5));
    const score = Math.round(100 * (0.5 * t.s + 0.4 * k + 0.1 * Math.max(0, 1 - jump / 6)) * (t.mult === 1 ? 1 : 0.93));
    const word = t.off > 8 || score < 55 ? 'Risky' : score >= 80 && k >= 0.6 && t.off <= 6 ? 'Smooth' : 'Workable';
    return { score, word, pct: t.pct, mult: t.mult, rate: a.bpm / (b.bpm * t.mult), key: k, off: t.off, why: `${why}, ${t.text}` };
  }
  // What to actually do on the decks
  function advice(a, b) {
    const m = transition(a, b); if (!m) return '';
    const up = (b.energy || 5) - (a.energy || 5);
    if (m.off > 8) return 'Don’t beatmatch this one. Cut on the first beat, or let an echo or a breakdown carry the change.';
    if (m.mult !== 1) return 'Mix at half-time: every second beat lines up. Keep the drums of only one track in.';
    if (m.key < 0.5) return 'Keep it short, 8 to 16 beats, and blend over drums only so the melodies don’t meet.';
    if (m.word === 'Smooth') return up >= 3 ? 'Blend for 16 beats and swap the bass right before the lift.' : 'Take your time: blend for 32 beats and swap the bass halfway.';
    return 'Blend for 16 beats, then move the tempo back slowly once the first track is out.';
  }
  function corr(a, b, shift) { let ma = 0, mb = 0; for (let i = 0; i < 12; i++) { ma += a[i] / 12; mb += b[i] / 12; } let s = 0, x = 0, y = 0; for (let i = 0; i < 12; i++) { const u = a[(i - shift + 24) % 12] - ma, v = b[i] - mb; s += u * v; x += u * u; y += v * v; } return x && y ? s / Math.sqrt(x * y) : 0; }
  const cos = (a, b) => { let s = 0, x = 0, y = 0; for (let i = 0; i < a.length; i++) { s += a[i] * b[i]; x += a[i] ** 2; y += b[i] ** 2; } return x && y ? s / Math.sqrt(x * y) : 0; };
  const groove = (a, b) => a.groove && b.groove ? (cos(a.groove[0], b.groove[0]) + cos(a.groove[1], b.groove[1]) + 0.5 * cos(a.groove[2], b.groove[2])) / 2.5 : 0.6;
  // Best pitch move for a so its notes sit in b. Small moves cost little, because they sound natural.
  function pitch(a, b) {
    if (!a.chroma || !b.chroma) return { shift: 0, fit: ready(a) && ready(b) ? keyFit(a, b)[0] : 0 };
    let best = null; for (let s = -3; s <= 3; s++) { const c = corr(a.chroma, b.chroma, s), v = c - 0.07 * Math.abs(s); if (!best || v > best.v) best = { v, shift: s, fit: clamp((c + 0.1) / 0.95) }; }
    return best;
  }
  // a gives the vocals, b the beat
  function mashup(a, b) {
    if (!ready(a) || !ready(b)) return null;
    const t = tempo(b, a), p = pitch(a, b), g = groove(a, b), off = t.off, tp = off <= 4 ? 1 : off <= 8 ? 0.85 : off <= 14 ? 0.6 : Math.max(0, 0.5 - (off - 14) * 0.03);
    const vox = a.vox == null ? 0.6 : clamp((a.vox - 6) / 28), quiet = b.vox == null ? 0.8 : 1 - 0.35 * clamp(b.vox / 50);
    const score = Math.round(100 * (0.34 * tp + 0.34 * p.fit + 0.12 * g + 0.2 * vox) * quiet ** 0.5 * (a.vox != null && a.vox < 10 ? 0.55 : 1));
    const word = score >= 76 ? 'Strong' : score >= 56 ? 'Experimental' : 'Difficult', why = [t.text];
    why.push(p.fit > 0.75 ? 'notes fit together' : p.fit > 0.5 ? 'notes partly fit' : 'melodies may clash'); if (p.shift) why.push(`vocals ${p.shift > 0 ? 'up' : 'down'} ${Math.abs(p.shift)} semitone${Math.abs(p.shift) > 1 ? 's' : ''}`);
    if (a.vox != null) why.push(a.vox < 10 ? 'little or no singing found' : a.vox > 25 ? 'strong vocals' : 'some vocals'); if (g > 0.85) why.push('similar groove');
    return { score, word, shift: p.shift, off, mult: t.mult, fit: p.fit, groove: g, why: why.join(', ') };
  }
  // Pairs that can work technically but come from different worlds
  function surprise(a, b) {
    if (!ready(a) || !ready(b)) return null;
    const t = tempo(a, b), k = pitch(b, a), jump = Math.abs((a.energy || 5) - (b.energy || 5)), g = groove(a, b), tone = a.balance && b.balance ? a.balance.reduce((s, v, i) => s + Math.abs(v - b.balance[i]), 0) / 6 : 0;
    const base = clamp(1 - Math.max(0, t.off - 3) / 14) * 0.6 + clamp(k.fit) * 0.4, diff = clamp(jump / 5) * 0.35 + (t.mult !== 1 ? 0.3 : 0) + clamp((1 - g) * 1.6) * 0.25 + clamp(tone / 14) * 0.2 + (a.minor !== b.minor ? 0.1 : 0), reasons = [];
    if (t.mult !== 1) reasons.push(`${a.bpm < b.bpm ? 'slow against fast' : 'fast against slow'}, but the beats lock at half-time`); if (jump >= 3) reasons.push((b.energy || 5) > (a.energy || 5) ? 'a calm track into an aggressive one' : 'an aggressive track into a calm one');
    if (g < 0.7) reasons.push('very different rhythms'); if (tone > 8) reasons.push('one is dark, the other bright'); if (a.minor !== b.minor) reasons.push('minor against major');
    if (!reasons.length || base < 0.5 || diff < 0.25) return null;
    if (k.fit > 0.65) reasons.push('and the notes still fit');
    return { score: Math.round(100 * clamp(base * 0.5 + diff * 0.6)), word: 'Unexpected', why: reasons.join(', '), mult: t.mult };
  }
  return { code, ready, keyFit, tempo, transition, advice, mashup, surprise, pitch, corr, groove };
}
if (typeof module !== 'undefined') module.exports = SurfMatch;
