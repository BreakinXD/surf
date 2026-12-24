// SURF planner: decides how two songs go together and says honestly how well it will work.
// Pure functions, no DOM, no audio. Analysis and Plan shapes are described where they are read.
//
// Vocabulary: mix bar 0 = both decks are lined up. `swap` = the mix bar where B takes over; it is the
// moment that has to sit on a phrase start in both songs, so every search below is anchored on it.

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const num = (x, d = 0) => (Number.isFinite(x) ? x : d);
const q = x => Math.round(x * 4) / 4;          // whole beats
const qDown = x => Math.floor(x * 4 + 1e-6) / 4;
const OFF = -26;

/* ------------------------------------------------------------------ track context (cached per analysis) */

const cache = new WeakMap();
// How rough two notes sound together, by distance in semitones
const ROUGH = [0, 1, 0.4, 0.08, 0.05, 0, 0.6, 0, 0.05, 0.08, 0.4, 1];

function ctx(a) {
  a = a || {};
  const sig = `${a.bpm}|${a.beat0}|${a.nBars}|${a.seconds}|${a.phrases?.length}`;
  const hit = cache.get(a);
  if (hit && hit.sig === sig && hit.phr === a.phrases && hit.chr === a.chroma) return hit;

  const bpm = a.bpm > 20 && a.bpm < 400 ? a.bpm : 120;
  const beat0 = Math.max(0, num(a.beat0));
  const barSec = 240 / bpm;
  const seconds = num(a.seconds, beat0 + num(a.nBars, 1) * barSec);
  const byTime = (seconds - beat0) / barSec;
  const max = Math.max(0.25, qDown(Math.min(a.nBars > 0 ? a.nBars : byTime, byTime > 0 ? byTime : Infinity)));
  const n = Math.max(1, Math.ceil(max));
  const arr = (x, d) => Array.from({ length: n }, (_, i) => clamp(num(x?.[i], d), 0, 1));
  const c = {
    memo: new Map(), sig, phr: a.phrases, chr: a.chroma, a, bpm, beat0, barSec, seconds, max, n,
    low: arr(a.low, 0.5), mid: arr(a.mid, 0.5), high: arr(a.high, 0.5), loud: arr(a.loud, 0.5),
    voice: arr(a.voice, 0), kick: arr(a.kick, 0.5),
    gridSure: clamp(num(a.gridSure, 0.3), 0, 1), oneSure: clamp(num(a.downbeatSure, 0.3), 0, 1), drift: !!a.drift,
  };

  // phrases: sorted, inside the track, never empty
  c.phrases = (Array.isArray(a.phrases) ? a.phrases : [])
    .filter(p => p && Number.isFinite(p.bar) && p.bar >= 0 && p.bar < max)
    .map(p => ({ bar: p.bar, kind: p.kind || 'verse' }))
    .sort((x, y) => x.bar - y.bar);
  // a phrase of a bar or two is the analysis correcting itself: the real line is the next one
  c.phrases = c.phrases.filter((p, i, l) => i === 0 || !l[i + 1] || l[i + 1].bar - p.bar >= 4);
  c.noPhrases = !c.phrases.length;
  if (c.noPhrases) for (let b = 0; b < max; b += 8) c.phrases.push({ bar: b, kind: 'verse' });
  c.phrases.forEach((p, i) => {
    p.end = c.phrases[i + 1]?.bar ?? max;
    p.fresh = c.phrases[i - 1]?.kind !== p.kind;     // a drop that carries on is not a second drop
  });

  // last bar with real sound in it: after this a DJ is mixing out of dead air
  c.alive = 1;
  for (let i = 0; i < n; i++) if (c.loud[i] > 0.25) c.alive = i + 1;
  c.alive = Math.min(c.alive, max);

  // chroma: keep only what sticks out of the noise floor, unit sum; `tonal` = is there a melody at all
  c.chroma = []; c.tonal = []; c.rough = []; c.self = [];
  for (let i = 0; i < n; i++) {
    const raw = a.chroma?.[i], v = new Float64Array(12);
    let mx = 0, sum = 0;
    for (let k = 0; k < 12; k++) { v[k] = Math.max(0, num(raw?.[k])); mx = Math.max(mx, v[k]); sum += v[k]; }
    c.tonal.push(mx > 0.02 ? clamp((1 - sum / 12 / mx - 0.2) / 0.3, 0, 1) : 0);
    const floor = sum / 12 * 0.8;
    let s = 0;
    for (let k = 0; k < 12; k++) { v[k] = Math.max(0, v[k] - floor); s += v[k]; }
    if (s > 0) for (let k = 0; k < 12; k++) v[k] /= s;
    const r = new Float64Array(12);
    for (let k = 0; k < 12; k++) for (let j = 0; j < 12; j++) r[k] += v[j] * ROUGH[(k - j + 12) % 12];
    let d = 0;
    for (let k = 0; k < 12; k++) d += r[k] * v[k];
    c.chroma.push(v); c.rough.push(r); c.self.push(d);
  }
  cacheSpots(c);
  if (a && typeof a === 'object') cache.set(a, c);
  return c;
}

const idx = (c, bar) => clamp(Math.floor(bar + 1e-6), 0, c.n - 1);
function mean(c, arr, from, to) {
  let s = 0, k = 0;
  for (let b = Math.max(0, Math.floor(from + 1e-6)); b < Math.min(c.n, to - 1e-6); b++) { s += arr[b]; k++; }
  return k ? s / k : 0;
}
function phraseAt(c, bar) {
  let p = c.phrases[0];
  for (const x of c.phrases) { if (x.bar <= bar + 1e-6) p = x; else break; }
  return p;
}
const lift = (c, bar) => mean(c, c.loud, bar, bar + 4) - (bar < 1 ? 0.35 : mean(c, c.loud, bar - 4, bar))
  + 0.5 * (mean(c, c.low, bar, bar + 4) - (bar < 1 ? 0.35 : mean(c, c.low, bar - 4, bar)));
const isDrop = (c, bar) => {
  const p = phraseAt(c, bar);
  return (p.kind === 'drop' && p.fresh && Math.abs(p.bar - bar) < 0.01) || lift(c, bar) > 0.35;
};

// 0 = phrase start ... the further from any phrase line, the bigger
function offPhrase(c, bar) {
  const p = phraseAt(c, bar), off = bar - p.bar;
  if (off < 0.01) return 0;
  if (Math.abs(off - Math.round(off)) > 0.01) return 22;
  const o = Math.round(off);
  return o % 16 === 0 ? 1 : o % 8 === 0 ? 2 : o % 4 === 0 ? 6 : 14;
}

// Candidate places to leave from / land on, scored once per song
function cacheSpots(c) {
  c.spots = [];
  const seen = new Set();
  for (const p of c.phrases) for (let b = p.bar; b < p.end; b += 4) if (!seen.has(b)) { seen.add(b); c.spots.push({ bar: b }); }
  if (!seen.has(0)) c.spots.push({ bar: 0 });
  if (!seen.has(c.max)) c.spots.push({ bar: c.max });
  c.dropStarts = [];
  for (const p of c.phrases) if (isDrop(c, p.bar)) c.dropStarts.push(p.bar);
  const drops = c.phrases.filter((p, i) => p.kind === 'drop' && c.phrases[i + 1]?.kind !== 'drop');   // where each drop ends
  for (const s of c.spots) {
    const bar = s.bar, p = phraseAt(c, bar), prev = bar > 0 ? phraseAt(c, bar - 0.5) : null, pos = bar / Math.max(1, c.alive);
    const line = bar >= c.max ? 3 : offPhrase(c, bar);
    // leaving A: after the second drop, while there is still music, never from the dead end
    const done = drops.filter(d => d.end <= bar + 0.01).length;
    let out = 1 - line / 8;
    out += pos < 0.3 ? -1.2 : pos < 0.5 ? -0.3 : pos <= 0.9 ? 0.6 : pos <= 1 ? 0.2 : -2;
    if (prev?.kind === 'drop' && p.kind !== 'drop') out += 0.6;
    if (done >= 2) out += 0.4; else if (done === 1) out += 0.2;
    if (mean(c, c.loud, bar - 4, bar) < 0.3) out -= 0.8;
    s.out = out;
    // landing on B: first drop is the prize, never the last minute of the song
    const kind = { drop: 1, verse: 0.6, build: 0.2, intro: 0.2, break: 0, outro: -1.5 }[p.kind] ?? 0.3;
    s.in = (line === 0 ? kind : kind * 0.3) - line / 8 + clamp(lift(c, bar), -0.5, 0.8) - Math.max(0, bar / c.max - 0.35) * 2.5;
  }
}

/* ------------------------------------------------------------------ lanes */

function laneAt(pts, m, d, exp) {
  if (!pts || !pts.length) return d;
  if (m < pts[0][0]) return pts[0][1];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    if (m >= p[0]) {
      const nx = pts[i + 1];
      if (!nx || nx[0] <= p[0]) return p[1];
      const t = (m - p[0]) / (nx[0] - p[0]);
      return exp ? p[1] * Math.pow(nx[1] / p[1], t) : p[1] + (nx[1] - p[1]) * t;
    }
  }
  return d;
}
const on = [[0, 1]], off = [[0, 0]];
const jump = (bar, from, to) => [[bar, from], [bar, to]];
// points in time order with rounding noise removed
const L = pts => pts.map(([b, v]) => [Math.round(b * 1000) / 1000, v]);

/* ------------------------------------------------------------------ words */

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const clock = (c, bar) => {
  const s = Math.max(0, Math.round(c.beat0 + bar * c.barSec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const barNo = bar => Math.floor(bar + 1e-6) + 1;
const bpmText = x => String(Math.round(x * 10) / 10);
// [mix positions] -> "bars 5 to 8"
function where(ms) {
  const bars = [...new Set(ms.map(m => Math.floor(m) + 1))].sort((x, y) => x - y);
  const runs = [];
  for (const b of bars) { const r = runs[runs.length - 1]; if (r && b <= r[1] + 2) r[1] = b; else runs.push([b, b]); }
  runs.sort((x, y) => (y[1] - y[0]) - (x[1] - x[0]));
  const top = runs.slice(0, 2).sort((x, y) => x[0] - y[0]);
  const one = top.length === 1 && top[0][0] === top[0][1];
  return (one ? 'bar ' : 'bars ') + top.map(r => (r[0] === r[1] ? r[0] : `${r[0]} to ${r[1]}`)).join(' and ');
}

/* ------------------------------------------------------------------ the moves
   Each: swap(n) = handover bar, lens = overlap lengths to try, lay(p,ca,cb) = lanes/steps,
   outFit/inFit(c, bar, n) = extra reasons to pick a spot, in the same units as spots.out/in. */

const half = n => (n >= 2 ? Math.round(n / 2) : n / 2);
const cue = (p, cb) => {
  const bits = [];
  if (p.free) bits.push(`Cue B at ${clock(cb, p.bBar)}, leave it at its own ${bpmText(cb.bpm)} BPM`);
  else {
    const pc = (p.b.speed - 1) * 100;
    bits.push(`Cue B at ${clock(cb, p.bBar)} (its bar ${barNo(p.bBar)}), pitch fader ${Math.abs(pc) < 0.05 ? 'at 0' : (pc > 0 ? '+' : '-') + Math.abs(pc).toFixed(1) + '%'}`);
    if (p.bScale === 0.5) bits.push('it runs half-time: one bar of B covers two of A');
    if (p.bScale === 2) bits.push('it runs double-time: two bars of B per bar of A');
  }
  if (p.b.semis) bits.push(`key shift ${p.b.semis > 0 ? '+' : ''}${p.b.semis}`);
  return bits.join(', ');
};
const landing = (p, cb) => (isDrop(cb, p.bBar + p.swap * p.bScale) ? "B's drop" : 'B');

const MOVES = {
  'bass-swap': {
    name: 'Bass swap', base: 94, min: 4, max: 64, swap: half, lens: [16, 8, 32], drop: true,
    lay(p, ca, cb) {
      const n = p.bars, S = p.swap;
      return {
        blurb: `B slides in under A with no bass, then the basslines trade places on one beat${isDrop(cb, p.bBar + S * p.bScale) ? " as B's drop lands" : ''}.`,
        a: { vol: [[0, 1], [S, 1], [S + (n - S) / 2, 0.7], [n, 0]], low: jump(S, 0, OFF), mid: [[0, 0], [S, -3], [n, -12]], high: [[0, 0], [S, -4], [n, -14]] },
        b: { vol: [[0, 0], [S / 4, 0.7], [S, 1]], low: jump(S, OFF, 0), mid: [[0, -10], [S, -3], [n, 0]], high: [[0, -8], [S, -2], [n, 0]] },
        steps: [[0, 'Press play on the 1 with B\'s bass killed, bring the fader up slowly, hats first'],
          [S, 'On the 1: kill the bass on A and open the bass on B in the same move'],
          [S + (n - S) / 2, 'Take the mids and highs off A, then the fader'], [n, 'A is out']],
      };
    },
    outFit: (c, b, n) => (phraseAt(c, b).kind === 'break' || phraseAt(c, b).kind === 'outro' ? 0.4 : 0),
  },
  'drop-swap': {
    name: 'Drop swap', base: 95, min: 2, max: 32, swap: n => n, lens: [8, 16, 4], drop: true, needDrop: true,
    lay(p, ca, cb) {
      const S = p.swap, up = Math.max(0, S - 4), out = Math.max(0, S - 1), fake = isDrop(ca, p.aBar + S * p.aScale);
      return {
        blurb: fake ? "A builds up, everyone expects A's drop, and B's drop hits instead." : "A rides to the end of its phrase, the bass gets pulled, and B's drop hits on the 1.",
        a: { vol: [[0, 1], [S, 0.9], [S, 0]], low: jump(out, 0, OFF), hp: [[up, 20], [S, 350]] },
        b: { vol: [[0, 0], [S / 2, 0.5], [S, 0.7], [S, 1]], low: jump(S, OFF, 0), mid: [[0, -12], [S, -5], [S, 0]] },
        steps: [[0, "Start B on the 1, bass killed, fader low, so its build runs under A's"],
          [up, 'Sweep the high-pass up on A'], [out, 'Kill the bass on A for the last bar'],
          [S, 'On the 1: slam A shut, B full with bass']],
      };
    },
    outFit: (c, b) => (b > 0 && phraseAt(c, b - 0.5).kind === 'build' ? 0.8 : 0) + (isDrop(c, b) ? 0.4 : 0),
    inFit: (c, b) => (isDrop(c, b) ? 1 : -2),
  },
  'filter-ride': {
    name: 'Filter ride', base: 87, min: 4, max: 64, swap: half, lens: [16, 8, 32],
    lay(p) {
      const n = p.bars, S = p.swap;
      return {
        blurb: 'A gets thinner and thinner while B opens up from muffled to full.',
        a: { vol: [[0, 1], [S + (n - S) / 2, 0.85], [n, 0]], hp: [[0, 20], [S, 280], [n, 2500]], low: jump(S, 0, OFF) },
        b: { vol: [[0, 0], [S / 4, 0.75], [S, 1]], lp: [[0, 350], [S, 5000], [n, 20000]], low: jump(S, OFF, 0) },
        steps: [[0, 'Start B on the 1 with the low-pass nearly closed and its bass killed'],
          [Math.min(1, S), 'Turn both filters together, slowly: high-pass up on A, low-pass open on B'],
          [S, "On the 1: B's bass in, A's is gone"], [n, "A is only air now, close its fader"]],
      };
    },
    outFit: (c, b) => 0.3 * (mean(c, c.mid, b - 4, b + 4) - 0.5),
  },
  'breakdown': {
    name: 'Breakdown handoff', base: 91, min: 4, max: 32, swap: n => n, lens: [16, 8], drop: true,
    lay(p, ca, cb) {
      const n = p.bars, m = n / 2;
      return {
        blurb: `A drops into its breakdown, B grows out of it, and ${landing(p, cb)} brings the drums back.`,
        a: { vol: [[0, 1], [m, 0.85], [n, 0]], low: [[0, 0], [m, OFF]], lp: [[m, 20000], [n, 1200]] },
        b: { vol: [[0, 0], [m, 0.7], [n, 1]], low: jump(n, OFF, 0), hp: [[0, 350], [Math.max(m, n - 1), 120], [n, 20]] },
        steps: [[0, "When A's drums stop, start B quietly with no bass"], [m, 'A should be bass-free, start closing its low-pass'],
          [n, `On the 1: B full with bass, A closed`]],
      };
    },
    need: (c, bar, n) => mean(c, c.kick, bar - n, bar) < 0.45,
    outFit: (c, b, n) => ['break', 'outro', 'build'].includes(phraseAt(c, Math.max(0, b - n)).kind) && offPhrase(c, Math.max(0, b - n)) === 0 ? 1 : -0.6,
    inFit: (c, b) => (isDrop(c, b) ? 0.6 : 0),
  },
  'double-drop': {
    name: 'Double drop', base: 90, min: 4, max: 32, swap: () => 0, lens: [16, 8], drop: true, needDrop: true,
    lay(p) {
      const n = p.bars, m = half(n);
      return {
        blurb: 'Both drops land on the same beat. A keeps the bass first, then B takes it.',
        a: { vol: [[0, 1], [m, 0.9], [n, 0]], low: jump(m, 0, OFF), mid: [[0, -2], [m, -4], [n, -12]] },
        b: { vol: [[0, 0], [0, 0.85], [m, 1]], low: jump(m, OFF, 0), mid: [[0, -3], [m, -1], [n, 0]] },
        steps: [[0, "Both drops on the same 1. B comes in full except for the bass"],
          [m, 'Halfway: swap the bass over to B'], [n, 'A is out']],
      };
    },
    need: (c, bar) => isDrop(c, bar),
    outFit: (c, b) => (b / Math.max(1, c.alive) < 0.75 ? 0.6 : 0),
    inFit: (c, b) => (isDrop(c, b) ? 1 : -2),
  },
  'quick-blend': {
    name: 'Quick blend', base: 86, min: 1, max: 8, swap: () => 0, lens: [4, 8, 2],
    lay(p) {
      const n = p.bars;
      return {
        blurb: `B's beat takes over on the 1 and the end of A rides on top for ${plural(n, 'bar')}.`,
        a: { vol: [[0, 1], [0, 0.9], [n / 2, 0.7], [n, 0]], low: jump(0, 0, OFF), mid: [[0, 0], [n, -8]] },
        b: { vol: [[0, 0], [0, 0.9], [n, 1]], mid: [[0, -4], [n / 2, 0]] },
        steps: [[0, 'On the 1: B in with its bass, kill the bass on A at the same moment'],
          [n / 2, "Fade A while the last words ride out"], [n, 'A is out']],
      };
    },
    outFit: (c, b) => 0.5 * mean(c, c.voice, b - 4, b),
    inFit: (c, b) => 0.6 * (1 - mean(c, c.voice, b, b + 4)) + 0.4 * mean(c, c.low, b, b + 4),
  },
  'vocals-out': {
    name: 'Vocals out over B', base: 92, min: 2, max: 32, swap: () => 0, lens: [8, 16, 4], stems: true, sings: 'a',
    lay(p, ca, cb) {
      const n = p.bars, cut = n - 0.25, bv = mean(cb, cb.voice, p.bBar, p.bBar + n * p.bScale) > 0.3;
      return {
        blurb: `A's beat vanishes but the vocal keeps going, now over B, then echoes away.`,
        a: { vol: jump(cut, 1, 0), hp: jump(0, 20, 130), echo: [[n - 1, 0], [cut, 0.8], [n, 0.8], [n, 0]] },
        b: { vol: jump(0, 0, 0.95) },
        stems: { a: { vocals: on, drums: jump(0, 1, 0), bass: jump(0, 1, 0), music: jump(0, 1, 0) },
          b: { vocals: bv ? jump(n, 0, 1) : on, drums: on, bass: on, music: on } },
        steps: [[0, `On the 1: stems on A to vocals only, B in full${bv ? ' with its own vocals off' : ''}`],
          [n - 1, 'Echo on for the last line'], [n, `A out on the 1${bv ? ", B's vocals back on" : ''}`]],
      };
    },
    outFit: (c, b, n) => 2.5 * (mean(c, c.voice, b, b + n) - 0.5),
    inFit: (c, b, n) => 0.8 * (0.5 - mean(c, c.voice, b, b + n)) + 0.4 * mean(c, c.kick, b, b + n),
  },
  'drums-first': {
    name: 'Drums first', base: 87, min: 4, max: 32, swap: half, lens: [16, 8], stems: true,
    lay(p) {
      const n = p.bars, S = p.swap, d = S / 2;
      return {
        blurb: "Only B's drums come in and push A's drums out, then the rest of B lands.",
        a: { vol: [[S, 1], [n, 0]] },
        b: { vol: [[0, 0], [d, 0.85], [S, 1]], low: jump(d, OFF, 0) },
        stems: { a: { vocals: [[S, 1], [n, 0]], drums: jump(d, 1, 0), bass: jump(S, 1, 0), music: [[S, 1], [S, 0.7], [n, 0]] },
          b: { vocals: jump(S, 0, 1), drums: on, bass: jump(S, 0, 1), music: jump(S, 0, 1) } },
        steps: [[0, 'Start B with stems on drums only, bass EQ killed'], [d, "Mute A's drums, open B's bass EQ: B's kick is driving now"],
          [S, "On the 1: B's bass and melody on, A's bass off"], [n, 'Fade what is left of A']],
      };
    },
    outFit: (c, b) => 0.4 * mean(c, c.mid, b - 4, b),
    inFit: (c, b, n) => 0.6 * mean(c, c.kick, b - n / 2, b),
  },
  'echo-out': {
    name: 'Echo out', base: 84, min: 1, max: 4, swap: () => 0, lens: [2, 1], hard: true, drop: true,
    lay(p, ca, cb) {
      return {
        blurb: `A's last beat is thrown into an echo, one beat of space, then ${landing(p, cb)} hits on the 1.`,
        a: { vol: jump(-0.25, 1, 0), low: jump(-1, 0, OFF), echo: [[-2, 0], [-1, 0.35], [-0.25, 0.9], [0, 0.9], [0, 0]] },
        b: { vol: jump(0, 0, 1) },
        steps: [[-2, 'Bring the echo in on A, 1/2 or 3/4 beat'], [-1, 'Kill the bass on A'], [-0.25, 'Cut the fader on the last beat, let the echo ring'], [0, 'Hit play on B, full, on the 1']],
      };
    },
    outFit: (c, b) => 0.7 * (mean(c, c.voice, b - 2, b) - mean(c, c.voice, b, b + 2)),
  },
  'cut': {
    name: 'Slam cut', base: 79, min: 0.25, max: 1, swap: () => 0, lens: [1, 0.25], hard: true, drop: true,
    lay(p, ca, cb) {
      return {
        blurb: `No blend. A stops dead and ${landing(p, cb)} hits on the 1.`,
        a: { vol: jump(0, 1, 0) }, b: { vol: jump(0, 0, 1) },
        steps: [[-1, 'Finger on play, count the last bar of A'], [0, 'On the 1: B in, A shut, one move']],
      };
    },
    outFit: (c, b) => 0.5 * mean(c, c.loud, b - 4, b),
    inFit: (c, b) => 0.8 * mean(c, c.loud, b, b + 2),
  },
  'filter-drop': {
    name: 'Filter up, drop', base: 76, min: 0.25, max: 1, swap: () => 0, lens: [1, 0.25], hard: true, drop: true, freeOnly: true,
    lay(p, ca, cb) {
      return {
        blurb: `A is filtered away to a thin hiss, then ${landing(p, cb)} comes in with all the bass.`,
        a: { vol: jump(0, 1, 0), hp: [[-8, 20], [-4, 250], [-0.5, 2200]] }, b: { vol: jump(0, 0, 1) },
        steps: [[-8, 'Sweep the high-pass up on A over 8 bars, take your time'], [0, 'On the 1: A shut, B full']],
      };
    },
    outFit: (c, b) => 0.4 * mean(c, c.mid, b - 8, b),
  },
  'fade-restart': {
    name: 'Fade and restart', base: 72, min: 1, max: 4, swap: () => 0, lens: [2, 1], hard: true, freeOnly: true, soft: true,
    lay() {
      return {
        blurb: 'A sinks away under its own echo and B starts fresh from a quieter part.',
        a: { vol: [[-4, 1], [-0.5, 0.35], [0, 0]], low: [[-4, 0], [-2, OFF]], lp: [[-4, 20000], [0, 700]], echo: [[-4, 0], [-1, 0.7], [0, 0.7], [0, 0]] },
        b: { vol: jump(0, 0, 1) },
        steps: [[-4, 'Bass off A, close the low-pass, echo on, pull the fader slowly'], [0, 'Start B, no beatmatch needed']],
      };
    },
    outFit: (c, b) => (['break', 'outro'].includes(phraseAt(c, Math.max(0, b - 0.5)).kind) ? 0.8 : 0),
    inFit: (c, b) => (b === 0 ? 2.5 : 0) + (['intro', 'break'].includes(phraseAt(c, b).kind) ? 1 : 0) - lift(c, b),
  },

  /* ---- mashups ---- */
  'a-over-b': {
    mash: true, name: "A's vocals over B", base: 94, min: 2, max: 64, swap: () => 0, lens: [16, 8, 4], stems: true, sings: 'a', beat: 'b', lay: vocalOver('a', 'b') },
  'b-over-a': {
    mash: true, name: "B's vocals over A", base: 94, min: 2, max: 64, swap: () => 0, lens: [16, 8, 4], stems: true, sings: 'b', beat: 'a', lay: vocalOver('b', 'a') },
  'drum-swap': {
    mash: true, name: "A on B's drums", base: 89, min: 2, max: 64, swap: () => 0, lens: [16, 8, 4], stems: true, drumsOnly: true, beat: 'b', tune: 'a', lay: drumSwap('a', 'b') },
  'drum-swap-b': {
    mash: true, name: "B on A's drums", base: 88, min: 2, max: 64, swap: () => 0, lens: [16, 8, 4], stems: true, drumsOnly: true, beat: 'a', tune: 'b', lay: drumSwap('b', 'a') },
  'melody-over': {
    mash: true, name: "A's melody over B's drums and bass", base: 86, min: 2, max: 64, swap: () => 0, lens: [16, 8, 4], stems: true, noVocals: true, beat: 'b', tune: 'a', lay: melodyOver('a', 'b') },
  'melody-over-b': {
    mash: true, name: "B's melody over A's drums and bass", base: 85, min: 2, max: 64, swap: () => 0, lens: [16, 8, 4], stems: true, noVocals: true, beat: 'a', tune: 'b', lay: melodyOver('b', 'a') },
  'trade': {
    mash: true, name: 'Trade bars', base: 89, min: 4, max: 64, swap: () => 0, lens: [16, 8], stems: true, sings: 'ab', beat: 'b',
    lay(p) {
      const n = p.bars, k = n / 4;
      return {
        blurb: `Both vocalists on B's beat, swapping every ${k === 1 ? 'bar' : plural(k, 'bar')}.`,
        a: { vol: [[0, 0], [0, 1], [k, 1], [k, 0], [2 * k, 0], [2 * k, 1], [3 * k, 1], [3 * k, 0]], hp: [[0, 120]] },
        b: { vol: [[0, 0.95]] },
        stems: { a: { vocals: on, drums: off, bass: off, music: off },
          b: { vocals: [[0, 0], [k, 0], [k, 1], [2 * k, 1], [2 * k, 0], [3 * k, 0], [3 * k, 1]], drums: on, bass: on, music: on } },
        steps: [[0, "A on vocals only, B's vocals off"], [k, "Swap: B's vocals on, A down"], [2 * k, 'Swap back'], [3 * k, 'B finishes it']],
      };
    },
  },
  'layer': {
    mash: true, name: 'Straight layer', base: 80, min: 2, max: 64, swap: () => 0, lens: [16, 8, 4], beat: 'b', tune: 'a',
    lay(p) {
      return {
        blurb: "Both whole songs at once, no stem splitting: B holds the bass, A sits on top.",
        a: { vol: [[0, 0], [0, 0.9], [p.bars, 0.9], [p.bars, 0]], low: [[0, OFF]], hp: [[0, 220]], high: [[0, -2]] },
        b: { vol: [[0, 0.9]], mid: [[0, 0], [0, -4]], high: [[0, 0], [0, -2]] },
        steps: [[0, 'Bring A in on the 1 with its bass killed, dip the mids on B'], ['n', 'Pull A out on a phrase end']],
      };
    },
  },
};

function vocalOver(v, d) {
  const V = v.toUpperCase(), D = d.toUpperCase();
  return p => {
    const n = p.bars;
    return {
      blurb: `${D}'s beat with ${V}'s vocals on top, nothing else from ${V}.`,
      [v]: { vol: [[0, 0], [0, 1], [n, 1], [n, 0]], hp: [[0, 120]], echo: [[n - 0.5, 0], [n, 0.6], [n, 0]] },
      [d]: { vol: [[0, 0.92]] },
      stems: { [v]: { vocals: on, drums: off, bass: off, music: off }, [d]: { vocals: off, drums: on, bass: on, music: on } },
      steps: [[0, `${V} on vocals only, start it on the 1 over ${D} with ${D}'s vocals off`], [n, `Echo ${V} out, ${D}'s beat rolls on`]],
    };
  };
}
function drumSwap(t, d) {
  const T = t.toUpperCase(), D = d.toUpperCase();
  return p => ({
    blurb: `${T} plays normally, then on the 1 its drums are replaced by ${D}'s.`,
    [t]: { vol: [[0, 1]] }, [d]: { vol: jump(0, 0, 0.95) },
    stems: { [t]: { vocals: on, drums: jump(0, 1, 0), bass: on, music: on }, [d]: { vocals: off, drums: on, bass: off, music: off } },
    steps: [[0, `On the 1: mute ${T}'s drums and open ${D} on drums only`], [p.bars, `Bring ${T}'s drums back or let ${D} take over`]],
  });
}
function melodyOver(t, d) {
  const T = t.toUpperCase(), D = d.toUpperCase();
  return p => ({
    blurb: `Only the melody from ${T}, over ${D}'s drums and bass. No vocals.`,
    [t]: { vol: [[0, 0], [0, 0.95], [p.bars, 0.95], [p.bars, 0]], hp: [[0, 150]] }, [d]: { vol: [[0, 0.95]] },
    stems: { [t]: { vocals: off, drums: off, bass: off, music: on }, [d]: { vocals: off, drums: on, bass: on, music: off } },
    steps: [[0, `${T} on melody only, in on the 1. ${D} on drums and bass`], [p.bars, `Drop ${T} out, ${D} keeps rolling`]],
  });
}

/* ------------------------------------------------------------------ building a plan */

const LANES = ['vol', 'low', 'mid', 'high', 'hp', 'lp', 'echo'];

// nearest of 1x, half, double: how many bars of `other` fit one bar at `bpm`
function scaleFor(bpm, other) {
  let best = 1, d = Infinity;
  for (const s of [1, 0.5, 2]) { const e = Math.abs(Math.log(bpm * s / other)); if (e < d - 1e-9) { d = e; best = s; } }
  return { scale: best, stretch: Math.exp(d) - 1 };
}

function tempoFor(move, ca, cb) {
  const { scale, stretch } = scaleFor(ca.bpm, cb.bpm);
  if (!move.mash) {
    // no overlap = no reason to stretch anything
    if (move.hard && stretch > 0.03) return { free: true, tempo: ca.bpm, aScale: 1, bScale: cb.bpm / ca.bpm, stretch };
    let tempo = ca.bpm;
    if (stretch > 0.06) tempo = Math.sqrt(ca.bpm * cb.bpm / scale);    // meet in the middle
    return { tempo, aScale: 1, bScale: scale, stretch };
  }
  // mashup: the deck with the drums sets the pace, the other one bends
  const beatIsA = move.beat === 'a', cBeat = beatIsA ? ca : cb, cTop = beatIsA ? cb : ca;
  const s = scaleFor(cBeat.bpm, cTop.bpm);
  let tempo = cBeat.bpm;
  if (s.stretch > 0.08) tempo *= Math.pow(cTop.bpm / s.scale / cBeat.bpm, 0.4);
  return { tempo, aScale: beatIsA ? 1 : s.scale, bScale: beatIsA ? s.scale : 1, stretch: s.stretch };
}

function setSpeeds(p, ca, cb) {
  p.a.speed = p.tempo * p.aScale / ca.bpm;
  if (p.free) p.bScale = p.b.speed * cb.bpm / p.tempo;
  else p.b.speed = p.tempo * p.bScale / cb.bpm;
}

function audible(pts, from, to) {
  if (laneAt(pts, from, 1) > 0.01 || laneAt(pts, to, 1) > 0.01) return true;
  return !!pts && pts.some(([b, v]) => b > from && b < to && v > 0.01);
}
const roomy = x => Math.max(0, x >= 1 ? Math.floor(x + 1e-6) : qDown(x));

// lanes, lead and tail from the plan's points. Lead/tail only limited by a deck you can hear then.
function lay(p, ca, cb) {
  const mv = MOVES[p.id];
  if (mv) {
    p.swap = mv.swap(p.bars);
    const r = mv.lay(p, ca, cb);
    p.blurb = r.blurb;
    p.lanes = { a: {}, b: {} };
    for (const d of ['a', 'b']) for (const k of LANES) if (r[d]?.[k]) p.lanes[d][k] = L(r[d][k]);
    if (r.stems) {
      p.needsStems = true;
      p.stems = { a: {}, b: {} };
      for (const d of ['a', 'b']) for (const k of ['vocals', 'drums', 'bass', 'music']) p.stems[d][k] = L(r.stems[d][k]);
    }
    p._steps = r.steps;
  }
  const mash = p.kind === 'mashup';
  let lead = mash ? 4 : 8, tail = mash ? 4 : 12;
  if (audible(p.lanes.a.vol, -8, -0.001)) lead = Math.min(lead, p.aBar / p.aScale);
  if (audible(p.lanes.b.vol, -8, -0.001)) lead = Math.min(lead, p.bBar / p.bScale);
  if (audible(p.lanes.a.vol, p.bars, p.bars + 16)) tail = Math.min(tail, (ca.max - p.aBar) / p.aScale - p.bars);
  if (audible(p.lanes.b.vol, p.bars, p.bars + 16)) tail = Math.min(tail, (cb.max - p.bBar) / p.bScale - p.bars);
  p.lead = roomy(lead); p.tail = roomy(tail);
  return p;
}

function finishSteps(p, cb) {
  if (!p._steps) return p;
  const s = [{ bar: -p.lead, text: cue(p, cb) }];
  for (const [b, text] of p._steps) s.push({ bar: b === 'n' ? p.bars : Math.max(-p.lead, b), text });
  if (p.kind === 'transition' && !p.free && Math.abs(p.b.speed - 1) > 0.03)
    s.push({ bar: p.bars + Math.min(4, p.tail), text: "Ease B's pitch fader back to 0 over the next minute" });
  p.steps = s.sort((x, y) => x.bar - y.bar);
  delete p._steps;
  return p;
}

function make(id, t, aBar, bBar, bars, semis, ca, cb) {
  const mv = MOVES[id];
  const p = { id, kind: mv.mash ? 'mashup' : 'transition', name: mv.name, blurb: '', tempo: t.tempo,
    a: { speed: 1, semis: 0 }, b: { speed: 1, semis }, aBar, bBar, aScale: t.aScale, bScale: t.bScale, bars, swap: 0 };
  if (t.free) { p.free = true; p.bTempo = cb.bpm; }
  setSpeeds(p, ca, cb);
  return lay(p, ca, cb);
}

/* ------------------------------------------------------------------ judging */

const lowPass = (hp, f) => 1 / Math.sqrt(1 + (hp / f) ** 4);      // what a high-pass at hp leaves at f
const highPass = (lp, f) => 1 / Math.sqrt(1 + (f / lp) ** 4);     // what a low-pass at lp leaves at f
const dB = x => (x <= OFF ? 0 : Math.pow(10, x / 20));

// what a deck really puts out at mix bar m, per role
function hear(o, p, d, c, m) {
  const ln = p.lanes?.[d] || {}, st = p.stems?.[d];
  const vol = laneAt(ln.vol, m, 1);
  const at = (d === 'a' ? p.aBar + m * p.aScale : p.bBar + m * p.bScale);
  o.bar = idx(c, at);
  if (vol < 0.01 || at < -1e-6 || at >= c.max - 1e-6) {
    o.bass = o.kick = o.voice = o.tune = o.energy = 0; o.ran = vol >= 0.05; return o;
  }
  o.ran = false;
  const hp = laneAt(ln.hp, m, 20, true), lp = laneAt(ln.lp, m, 20000, true);
  const gl = vol * dB(laneAt(ln.low, m, 0)) * lowPass(hp, 80);
  const gm = vol * dB(laneAt(ln.mid, m, 0)) * lowPass(hp, 700) * highPass(lp, 900);
  const gh = vol * dB(laneAt(ln.high, m, 0)) * lowPass(hp, 6000) * highPass(lp, 6000);
  const sv = st ? laneAt(st.vocals, m, 1) : 1, sd = st ? laneAt(st.drums, m, 1) : 1;
  const sb = st ? laneAt(st.bass, m, 1) : 1, sm = st ? laneAt(st.music, m, 1) : 1;
  const b = o.bar;
  o.bass = c.low[b] * gl * sb;
  o.kick = c.kick[b] * (0.6 * gl + 0.4 * gh) * sd;
  o.voice = c.voice[b] * gm * sv;
  o.tune = c.tonal[b] * gm * Math.max(sm * c.mid[b], sv * c.voice[b] * 0.7);
  if (gl > 0.1) o.tune = Math.max(o.tune, c.tonal[b] * gl * sb * c.low[b] * 0.4);   // a bassline has notes too
  const lo = c.low[b], mi = c.mid[b], hi = c.high[b], w = 0.45 * lo + 0.35 * mi + 0.2 * hi + 1e-6;
  o.energy = c.loud[b] * (0.45 * lo * gl * (0.55 * sb + 0.45 * sd) + 0.35 * mi * gm * (0.35 * sv + 0.5 * sm + 0.15 * sd)
    + 0.2 * hi * gh * (0.6 * sd + 0.2 * sv + 0.2 * sm)) / w;
  return o;
}

// extra roughness of bar i of A against bar j of B, over what each song already has on its own
function rub(ca, i, cb, j, semis) {
  const r = ca.rough[i], v = cb.chroma[j];
  let d = 0;
  for (let k = 0; k < 12; k++) d += r[(k + semis + 24) % 12] * v[k];
  return Math.max(0, d - 0.5 * (ca.self[i] + cb.self[j]));
}

function grooveMatch(p, ca, cb) {
  const line = (c, bar, scale) => {
    const k = c.a.groove?.kick, s = c.a.groove?.snare, v = [];
    if (!k) return null;
    for (let i = 0; i < 32; i++) {
      const x = (bar * 16 + i * scale), whole = Math.abs(x - Math.round(x)) < 0.01, at = ((Math.round(x) % 16) + 16) % 16;
      v.push(whole ? num(k[at]) : 0, whole ? 0.6 * num(s?.[at]) : 0);
    }
    return v;
  };
  const x = line(ca, p.aBar, p.aScale), y = line(cb, p.bBar, p.bScale);
  if (!x || !y) return null;
  let xy = 0, xx = 0, yy = 0;
  for (let i = 0; i < x.length; i++) { xy += x[i] * y[i]; xx += x[i] * x[i]; yy += y[i] * y[i]; }
  return xx > 0.01 && yy > 0.01 ? xy / Math.sqrt(xx * yy) : null;
}

const RUB = 0.13;             // rub * how loud both tunes are; same-key songs measure ~0.03, a semitone apart ~0.25
const oa = {}, ob = {};

// raw score + findings. words=false skips text (used while searching)
function assess(p, ca, cb, words = true) {
  const mv = MOVES[p.id] || { base: 85, swap: () => 0 };
  const mash = p.kind === 'mashup', S = p.swap ?? mv.swap(p.bars);
  let score = mv.base;
  const checks = [];
  let broken = false;
  const say = (id, level, pen, text) => { score -= pen; if (level === 'bad') broken = true; if (words && text) checks.push({ id, level, text: text() }); };

  const bass = [], key = [], voices = [], kicks = [], energy = [], ran = [];
  let rubSum = 0, rubRaw = 0, tuneBars = 0, voiceSum = 0, singA = 0, singB = 0, driveA = 0, driveB = 0, tuneTop = 0, inside = 0, bassSum = 0;
  const from = -Math.min(4, p.lead), to = p.bars + Math.min(4, p.tail);
  const step = p.bars < 1 ? 0.25 : 0.5;
  for (let m = from + step / 2; m < to; m += step) {
    const A = hear(oa, p, 'a', ca, m), B = hear(ob, p, 'b', cb, m), mixed = m > 0 && m < p.bars;
    energy.push([m, Math.sqrt(A.energy * A.energy + B.energy * B.energy)]);
    if (A.ran || B.ran) ran.push([m, A.ran ? 'A' : 'B']);
    if (A.bass > 0.3 && B.bass > 0.3) { bass.push(m); bassSum += step * Math.min(1, Math.min(A.bass, B.bass) * 1.6); }
    if (A.kick > 0.25 && B.kick > 0.25) kicks.push(m);
    const v = Math.min(A.voice, B.voice);
    if (v > 0.27) { voices.push(m); voiceSum += step * Math.min(1, v * 1.8); }
    const t = Math.min(A.tune, B.tune);
    if (t > 0.08) {
      tuneBars += step;
      const near = rub(ca, A.bar, cb, B.bar, p.b.semis - p.a.semis), x = near * Math.min(1, t * 2);
      rubRaw += step * near;
      if (x > RUB) { key.push(m); rubSum += step * Math.min(2.5, x / RUB); }
    }
    if (mixed) { inside += step; singA += step * A.voice; singB += step * B.voice; driveA += step * A.kick; driveB += step * B.kick; tuneTop += step * (mv.tune === 'b' ? B.tune : A.tune); }
  }
  inside = inside || 1;

  /* tempo */
  const dev = Math.max(Math.abs(p.a.speed - 1), Math.abs(p.b.speed - 1));
  if (p.free) {
    const j = scaleFor(ca.bpm, cb.bpm).stretch;
    const pen = Math.min(12, j * 60) * (mv.soft || p.id === 'echo-out' ? 0.4 : 1);
    if (j > 0.05) say('tempo', j > 0.12 && pen > 5 ? 'warn' : 'good', pen, () => `Tempo changes from ${bpmText(ca.bpm * p.a.speed)} to ${bpmText(cb.bpm * p.b.speed)} at the switch. ${mv.soft || p.id === 'echo-out' ? 'The echo hides it, no beatmatching needed.' : 'No overlap, so no beatmatching, but the floor will feel the change.'}`);
  } else if (dev > 0.125) say('tempo', 'bad', Math.min(65, 26 + (dev - 0.12) * 170), () => `One song has to be stretched ${Math.round(dev * 100)}%. It will sound warped.`);
  else if (dev > 0.062) say('tempo', 'warn', 4 + (dev - 0.06) * 200, () => `Needs a ${Math.round(dev * 100)}% tempo change. You will hear it${mv.sings && mash ? ', mostly on the vocals' : ''}.`);
  else if (words && Math.abs(p.aScale - p.bScale) > 0.01) say('tempo', 'good', 0, () => `${p.bScale < p.aScale ? 'B' : 'A'} runs at half-time against the other one, and the bars line up.`);

  /* grid trust */
  const unsure = [['A', ca], ['B', cb]].filter(([, c]) => Math.min(c.gridSure, c.oneSure + 0.1) < 0.45);
  if (unsure.length) say('grid', 'warn', 5 * unsure.length, () => {
    const beatBad = unsure.some(([, c]) => c.gridSure < 0.45), who = unsure.map(x => x[0]).join(' and ');
    return beatBad ? `The beat in ${who} is hard to pin down. Trust your ears here, not the grid.` : `Not sure which beat is the 1 in ${who}. If it sounds off, move B by a beat.`;
  });
  const loose = [['A', ca], ['B', cb]].filter(([, c]) => c.drift);
  if (loose.length && kicks.length * step > 3) say('drift', 'warn', Math.min(14, kicks.length * step), () => `${loose.map(x => x[0]).join(' and ')} drifts in tempo, so ${plural(p.bars, 'bar')} of both drums will slide apart. Keep it short or ride the jog wheel.`);

  /* beats */
  const kb = kicks.length * step;
  if (p.free && kb > 0) say('beats', 'bad', 30, () => `Both beats run at different speeds in ${where(kicks)}. That is a train wreck.`);
  else if (kb >= 1.5) {
    const g = grooveMatch(p, ca, cb);
    if (g !== null && g < 0.5) say('beats', 'warn', Math.min(14, 4 + kb * 0.7), () => `The two drum patterns hit in different places in ${where(kicks)}. Pull the lows and highs on one of them.`);
    else if (g !== null && g > 0.72) say('beats', 'good', 0, () => 'The kicks land together.');
    else score -= 3;
  }

  /* bass */
  const bb = bass.length * step;
  if (bb > 0) say('bass', bb > 2 ? 'bad' : 'warn', Math.min(34, 3 + 6 * bassSum), () => `Two basslines at once in ${where(bass)}. ${bb > 2 ? 'It turns to mud, kill one.' : 'Keep it that short.'}`);
  else if (!mash && p.bars >= 4 && !mv.hard) say('bass', 'good', 0, () => (S > 0 && S < p.bars ? `Only one bassline at a time, it changes hands at bar ${barNo(S)}.` : 'Only one bassline at a time.'));

  /* key, only where two tunes really overlap */
  const deaf = [['A', ca], ['B', cb]].filter(([, c]) => !Array.isArray(c.a.chroma) || !c.a.chroma.length);
  const flat = c => !c.tonal.some(x => x > 0.05);
  if (p.b.semis) score -= 1.2 * Math.abs(p.b.semis);
  if (mv.drumsOnly) say('key', 'good', 0, () => `Only drums come from ${mv.beat.toUpperCase()}, so keys cannot clash.`);
  else if (deaf.length && !mv.hard) say('key', 'warn', 4, () => `Could not read the notes in ${deaf.map(x => x[0]).join(' and ')}. Listen for a clash yourself.`);
  else if (tuneBars < 1) {
    if (!mv.hard) say('key', 'good', 0, () => (flat(ca) || flat(cb) ? 'No clear melody in one of these, so keys are not a worry.' : 'The melodies barely overlap, so the keys do not matter here.'));
  } else {
    const kbars = key.length * step, share = kbars / tuneBars;
    if (kbars >= 1 && share > 0.2) {
      const pen = Math.min(32, (mash ? 34 : 32) * Math.min(1, rubSum / (mash ? tuneBars : Math.max(4, Math.min(8, tuneBars)))) + 2);
      say('key', pen > 17 ? 'bad' : 'warn', pen, () => `The notes ${pen > 17 ? 'clash' : 'rub'} in ${where(key)}.${pen > 17 ? '' : ' Fine if you like it dirty.'}`);
    } else if (rubRaw / tuneBars > RUB) say('key', 'good', 2, () => 'These two are not friends in key, but the melodies only meet quietly or for a moment.');
    else say('key', 'good', -1, () => (p.b.semis ? `With B shifted ${p.b.semis > 0 ? 'up' : 'down'} ${Math.abs(p.b.semis)}, the notes sit together.` : 'The notes sit together.'));
  }
  if (Math.abs(p.b.semis) > 3) say('pitch', 'warn', 6, () => `B is shifted ${Math.abs(p.b.semis)} semitones. ${mv.sings === 'b' ? 'The voice will sound like someone else.' : 'It will sound processed.'}`);

  /* two voices */
  const vb = voices.length * step;
  if (vb >= 0.5) say('vocals', voiceSum > 2 ? 'bad' : 'warn', Math.min(28, 2 + 6.5 * voiceSum), () => `Two people on the mic at once in ${where(voices)}.`);
  else if (!mash && p.bars >= 4 && singA + singB > 1) say('vocals', 'good', 0, () => 'The vocals never step on each other.');

  /* phrase */
  const aAt = p.aBar + S * p.aScale, bAt = p.bBar + S * p.bScale;
  const offA = aAt >= ca.max ? 3 : offPhrase(ca, aAt), offB = offPhrase(cb, bAt), worst = Math.max(offA, offB);
  // the bars themselves out of step: only checkable when a bar means the same on both decks
  const slip = p.free ? bAt - Math.floor(bAt) : ((bAt / p.bScale - aAt / p.aScale) % 1 + 1) % 1;
  const beats = Math.round(slip * 4) % 4, cost = o => (o >= 14 ? 24 : o >= 6 ? 6 : o * 0.7);
  if (beats && !p.free) say('phrase', 'bad', beats === 2 && Math.max(p.aScale, p.bScale, 1 / p.aScale, 1 / p.bScale) > 1.5 ? 24 : 55, () => `The 1s do not line up, B is ${beats === 2 ? '2 beats off' : beats === 1 ? '1 beat early' : '1 beat late'}. Claps and changes land in the wrong place.`);
  else if (worst >= 22) say('phrase', 'warn', 8, () => `The switch is not on the 1 of the grid in ${offA >= offB ? 'A' : 'B'}. Right only if the grid is wrong.`);
  else if (worst >= 14) say('phrase', 'bad', Math.min(34, cost(offA) + cost(offB)), () => `The switch at bar ${barNo(S)} is in the middle of a phrase in ${offA >= offB ? 'A' : 'B'}. It will feel early or late.`);
  else if (worst >= 6) say('phrase', 'warn', cost(offA) + cost(offB), () => `The switch at bar ${barNo(S)} is halfway through a phrase in ${offA >= offB ? 'A' : 'B'}.`);
  else say('phrase', 'good', cost(offA) + cost(offB), () => (mash ? 'Both songs start a phrase together.' : `A ends a phrase exactly where B starts one, at bar ${barNo(S)}.`));

  if (!mash) {
    /* where we leave A, where we land in B */
    if (mean(ca, ca.loud, aAt - 4, aAt) < 0.2) say('exit', 'bad', 18, () => "A has already died out here. Mix out earlier, while there is still energy.");
    else if (ca.seconds > 75 && aAt / ca.alive < 0.3) say('exit', 'warn', 6, () => `You leave A at ${clock(ca, aAt)}, before it has really got going.`);
    if (mv.drop) {
      const l = lift(cb, bAt);
      if (isDrop(cb, bAt)) say('drop', 'good', -2, () => `B's drop lands ${S === 0 && p.id !== 'double-drop' ? 'on the switch' : `at bar ${barNo(S)}`}${p.id === 'double-drop' ? ' together with A\'s' : S === p.bars || S === 0 ? ', right as A leaves' : ', right when the bass swaps'}.`);
      else if (l < 0.05) say('drop', 'warn', mv.hard ? 7 : 4, () => 'B does not lift when it takes over, so do not expect a big moment.');
    }
    const left = (cb.max - p.bBar) / p.bScale - p.bars;
    if (left < 8) say('end', left < 3 ? 'bad' : 'warn', left < 3 ? 16 : 7, () => `Only ${left < 1 ? 'a moment' : plural(Math.floor(left), 'bar')} of B left after the mix.`);
    else if (cb.seconds > 75 && bAt / cb.max > 0.6) score -= 5;

    /* energy through the handover */
    let pre = 0, pn = 0, post = 0, qn = 0;
    for (const [m, e] of energy) { if (m < 0) { pre += e; pn++; } else if (m > p.bars) { post += e; qn++; } }
    pre = pn ? pre / pn : null; post = qn ? post / qn : null;
    if (pre !== null && post !== null) {
      const base = Math.min(pre, post), holes = energy.filter(([m, e]) => m > 0 && m < p.bars && e < base * 0.5).map(x => x[0]);
      const len = holes.length * step;
      if (len >= 2 && base > 0.15) say('energy', p.id === 'breakdown' ? 'good' : 'warn', p.id === 'breakdown' ? 0 : Math.min(14, 3 + len), () => (p.id === 'breakdown' ? `The energy dips in ${where(holes)}, which sets up the drop.` : `The mix goes hollow in ${where(holes)}.`));
      else if (post < pre * 0.6 && !mv.soft) say('energy', 'warn', 9, () => 'Energy drops when B takes over. Good for a breather, bad mid-peak.');
      else if (post > pre * 1.5) say('energy', 'good', -1, () => 'B comes in harder than A leaves, so it feels like a lift.');
      else if (p.bars >= 4) say('energy', 'good', 0, () => 'The energy holds the whole way through.');
    }
    if (mv.sings) {
      const v = singA / inside;
      if (v < 0.4) say('sing', v < 0.2 ? 'bad' : 'warn', (0.4 - v) * 90, () => `A hardly has vocals here, so there is not much to carry over.`);
      else say('sing', 'good', -2, () => `A has a strong vocal running through these ${plural(p.bars, 'bar')}.`);
      const bleed = mean(cb, cb.voice, p.bBar, p.bBar + p.bars * p.bScale);
      if (bleed > 0.6) score -= 5;
    }
    if (p.id === 'breakdown' && driveA / inside > 0.3) say('beats', 'warn', 10, () => "A's drums are still going, so this is not much of a breakdown.");
    if (p.id === 'quick-blend') score += 5 * mean(ca, ca.voice, aAt - 4, aAt) - 2;
    if (p.id === 'drums-first' && driveB / inside < 0.3) say('drums', 'warn', 12, () => "B's drums are thin here, so there is little to bring in first.");
    // breaks and jumpy drums do not like long blends
    if (p.bars > 8 && kb > 4) score -= 4 * (1 - Math.min(mean(ca, ca.kick, p.aBar, aAt + 8), mean(cb, cb.kick, p.bBar, bAt + 8)));
    if (p.bars >= 32) score -= 2;
  } else {
    const beatC = mv.beat === 'a' ? ca : cb, bBar = mv.beat === 'a' ? p.aBar : p.bBar, bS = mv.beat === 'a' ? p.aScale : p.bScale;
    const drive = mv.beat === 'a' ? driveA / inside : driveB / inside, D = mv.beat === 'a' ? 'A' : 'B';
    if (drive < 0.35) say('drums', drive < 0.18 ? 'bad' : 'warn', (0.35 - drive) * 60, () => `${D}'s beat is weak in this part, so there is not much to ride on.`);
    else say('drums', 'good', 0, () => `${D}'s beat is solid through the whole part.`);
    const bleed = mean(beatC, beatC.voice, bBar, bBar + p.bars * bS);
    if (mv.stems && mv.sings !== 'ab' && bleed > 0.5) say('bleed', 'warn', 9 * bleed, () => `${D} has its own vocals here. Some of them will leak through after the split.`);
    for (const d of mv.sings || '') {
      const half = mv.sings.length > 1 ? 2 : 1, v = half * (d === 'a' ? singA : singB) / inside, U = d.toUpperCase();
      if (v < 0.45) say('sing', v < 0.2 ? 'bad' : 'warn', Math.min(56, (0.45 - v) * 85 + (v < 0.2 ? 24 : 0)), () => `${U} hardly has vocals in this part.`);
      else say('sing', 'good', 0, () => `${U}'s vocal is there almost the whole time.`);
    }
    if (mv.tune && tuneTop / inside < 0.25) say('tune', 'warn', (0.25 - tuneTop / inside) * 70, () => `${mv.tune.toUpperCase()} has little melody in this part.`);
    if (p.bars < 8) score -= 6;
  }
  if (ran.length) say('end', 'bad', 40, () => `${ran[0][1]} has no music left at bar ${barNo(Math.max(0, ran[0][0]))}.`);
  if (p.aBar < 0 || p.bBar < 0 || p.aBar + p.bars * p.aScale > ca.max + 0.01 || p.bBar + p.bars * p.bScale > cb.max + 0.01) if (!ran.length) score -= 20;

  // never claim a sure thing when the beat itself is a guess, or 'Works' next to something that is plainly wrong
  return { raw: clamp(num(score), 5, broken ? 65 : unsure.length ? 80 : 95), checks };
}

const rounded = raw => Math.round(raw / 5) * 5;
// 'Works' is only for a mix with nothing real to fix. Songs too far apart in tempo to blend are 'Cut only', however clean the cut.
const ORDER = ['Works', 'Worth trying', 'Cut only', 'Fights'];
const MINOR = new Set(['drop', 'exit', 'energy']);
function verdictOf(p, score, checks, ca, cb) {
  const bad = checks.some(c => c.level === 'bad'), warn = checks.some(c => c.level === 'warn' && !MINOR.has(c.id));
  if (score < (bad ? 60 : 45)) return 'Fights';
  if (p.kind === 'transition' && (p.free || scaleFor(ca.bpm, cb.bpm).stretch > 0.08)) return 'Cut only';
  return bad || warn || score < 75 ? 'Worth trying' : 'Works';
}
const LEVEL = { bad: 0, warn: 1, good: 2 };

// things worth trying for a finding, as adjust() patches
function* ideas(p, id, ca, cb) {
  const S = p.swap, aAt = p.aBar + S * p.aScale, bAt = p.bBar + S * p.bScale;
  const near = (c, at) => c.spots.map(s => s.bar).filter(b => Math.abs(b - at) > 0.1 && Math.abs(b - at) <= 32).sort((x, y) => Math.abs(x - at) - Math.abs(y - at)).slice(0, 8);
  const moveA = function* () { for (const b of near(ca, aAt)) yield [{ aBar: b - S * p.aScale }, `Leave A at ${clock(ca, b)}`]; };
  const moveB = function* () { for (const b of near(cb, bAt)) yield [{ bBar: b - S * p.bScale }, `Land B at ${clock(cb, b)}`]; };
  const shorter = function* () { for (const n of [16, 8, 4]) if (n < p.bars) yield [{ bars: n }, `Make it ${n} bars`]; };
  if (id === 'phrase' || id === 'sing' || id === 'vocals' || id === 'energy' || id === 'end' || id === 'key' || id === 'drums' || id === 'tune' || id === 'bleed') { yield* moveA(); yield* moveB(); }
  if (id === 'exit') yield* moveA();
  if (id === 'drop') yield* moveB();
  if (id === 'key') for (const s of [1, -1, 2, -2, 3, -3, 0]) if (s !== p.b.semis) yield [{ semisB: s }, s ? `Shift B ${s > 0 ? 'up' : 'down'} ${s === 1 || s === -1 ? '1 semitone' : Math.abs(s) + ' semitones'}` : "Put B back in its own key"];
  if (id === 'pitch') yield [{ semisB: 0 }, 'Put B back in its own key'];
  if (['vocals', 'drift', 'beats', 'key', 'energy'].includes(id)) yield* shorter();
  if (id === 'tempo' && !p.free) {
    const mid = Math.sqrt(ca.bpm / p.aScale * cb.bpm / p.bScale);
    yield [{ tempo: Math.round(mid * 100) / 100 }, `Meet in the middle at ${bpmText(mid)} BPM`];
  }
  if (id === 'bass') yield [{}, 'Kill one bassline'];
}

export function judge(plan, A, B) {
  const ca = ctx(A), cb = ctx(B);
  const p = plan.swap === undefined ? { ...plan, swap: MOVES[plan.id]?.swap(plan.bars) ?? 0 } : plan;
  const r = assess(p, ca, cb);
  const score = rounded(r.raw), used = new Set();
  r.checks.sort((x, y) => LEVEL[x.level] - LEVEL[y.level]);
  if (MOVES[p.id]) for (const c of r.checks) {
    if (c.level === 'good') continue;
    let best = null;
    for (const [patch, label] of ideas(p, c.id, ca, cb)) {
      const np = change(p, ca, cb, patch), nr = assess(np, ca, cb);
      if (nr.raw < r.raw + 5 || rounded(nr.raw) <= score) continue;
      // the button must cure the thing it sits next to, not something else
      const after = nr.checks.find(x => x.id === c.id && x.level !== 'good');
      if (after && LEVEL[after.level] <= LEVEL[c.level]) continue;
      if (!best || nr.raw > best.raw + 0.5) best = { raw: nr.raw, label, patch };
    }
    const key = best && JSON.stringify(best.patch);
    if (best && !used.has(key)) { used.add(key); c.fix = { label: best.label, patch: best.patch }; }
  }
  return { score, verdict: verdictOf(p, score, r.checks, ca, cb), checks: r.checks };
}

const judged = (p, A, B, ca, cb) => Object.assign(finishSteps(p, cb), judge(p, A, B));

/* ------------------------------------------------------------------ user edits */

function change(plan, ca, cb, patch = {}) {
  const mv = MOVES[plan.id];
  const p = { ...plan, a: { ...plan.a }, b: { ...plan.b }, lanes: { a: { ...plan.lanes?.a }, b: { ...plan.lanes?.b } } };
  delete p.checks; delete p._steps;
  if (Number.isFinite(patch.tempo)) p.tempo = clamp(patch.tempo, 40, 260);
  setSpeeds(p, ca, cb);
  if (Number.isFinite(patch.semisB)) p.b.semis = clamp(Math.round(patch.semisB), -12, 12);

  const swapAt = n => (mv ? mv.swap(n) : plan.swap ?? 0);
  const roomA = ca.max / p.aScale, roomB = cb.max / p.bScale;
  const cap = Math.max(0.25, qDown(Math.min(roomA, roomB)));
  let n = clamp(num(patch.bars, plan.bars), mv?.min ?? 0.25, mv?.max ?? 64);
  n = Math.min(q(Math.max(0.25, n)), cap);
  const oldS = plan.swap ?? swapAt(plan.bars);
  // changing the length keeps the handover where it is musically
  const spot = k => {
    const d = oldS - swapAt(k);
    return [num(patch.aBar, plan.aBar + d * p.aScale), num(patch.bBar, plan.bBar + d * p.bScale)];
  };
  const fits = (a, b, k) => a > -0.01 && b > -0.01 && a + k * p.aScale <= ca.max + 0.01 && b + k * p.bScale <= cb.max + 0.01;
  if (Number.isFinite(patch.bars)) {
    for (let k = n; k >= Math.max(1, mv?.min ?? 1); k = k > 1 ? Math.ceil(k) - 1 : 0) if (fits(...spot(k), k)) { n = k; break; }
  }
  const [a, b] = spot(n);
  p.bars = n;
  p.aBar = clamp(q(a), 0, Math.max(0, qDown(ca.max - n * p.aScale)));
  p.bBar = clamp(q(b), 0, Math.max(0, qDown(cb.max - n * p.bScale)));
  return lay(p, ca, cb);
}

export function adjust(plan, A, B, patch = {}) {
  const ca = ctx(A), cb = ctx(B);
  return judged(change(plan, ca, cb, patch || {}), A, B, ca, cb);
}

/* ------------------------------------------------------------------ searching for the best spots */

function topK(list, k) { return list.sort((x, y) => y.w - x.w).slice(0, k); }

// the K best places to line this song up for a move; remembered, because one song meets many others
function spotsFor(id, d, c, scale, n, K) {
  const key = `${id}|${d}|${scale}|${n}|${K}`, hit = c.memo.get(key);
  if (hit) return hit;
  const mv = MOVES[id], S = mv.swap(n) * scale, len = n * scale, list = [];
  for (const s of c.spots) {
    const x = q(s.bar - S);
    if (x < 0 || x + len > c.max + 1e-6) continue;
    let w;
    if (mv.mash) w = partFit(mv, d, c, s.bar, len);
    else if (d === 'a') {
      if (mv.need && !mv.need(c, s.bar, len)) continue;
      w = s.out + (mv.outFit?.(c, s.bar, len) ?? 0);
    } else {
      if (mv.needDrop && !isDrop(c, s.bar)) continue;
      w = s.in + (mv.inFit?.(c, s.bar, len) ?? 0) - ((c.max - x) / scale - n < 8 ? 1.5 : 0);
    }
    list.push({ x, w });
  }
  const top = topK(list, K);
  if (c.memo.size > 400) c.memo.clear();
  c.memo.set(key, top);
  return top;
}

// best plan of one move for this pair, or null. K = how many spots per song to really listen to
function search(id, ca, cb, K, maxLens, opts = {}) {
  const mv = MOVES[id], t = tempoFor(mv, ca, cb);
  if (opts.tempo > 0) { t.tempo = clamp(opts.tempo, 40, 260); if (t.free) t.bScale = cb.bpm / t.tempo; }
  if (!mv.mash && !mv.hard && t.stretch > 0.12) return null;
  if (mv.freeOnly && !t.free) return null;
  if (mv.needDrop && !cb.dropStarts.length) return null;
  const roomA = ca.max / t.aScale, roomB = cb.max / t.bScale;
  // an overlap should not eat a short song whole
  let lens = mv.lens.filter(n => n <= roomA * 0.55 && n <= roomB * 0.55).slice(0, maxLens);
  if (!lens.length) {
    const room = Math.min(roomA, roomB);
    lens = [[8, 4, 2, 1, 0.5].find(n => n >= mv.min && n <= room * 0.55 && n <= mv.max) ?? Math.max(0.25, qDown(Math.min(room, mv.min)))];
  }
  let best = null;
  for (const [li, n] of lens.entries()) {
    const S = mv.swap(n), ta = spotsFor(id, 'a', ca, t.aScale, n, K), tb = spotsFor(id, 'b', cb, t.bScale, n, K);
    for (const x of ta) for (const y of tb) {
      const semis = Number.isFinite(opts.semisB) ? clamp(Math.round(opts.semisB), -12, 12) : mv.mash && !mv.drumsOnly ? bestShift(ca, x.x, t.aScale, cb, y.x, t.bScale, n) : 0;
      const p = make(id, t, x.x, y.x, n, semis, ca, cb), r = assess(p, ca, cb, false).raw;
      const rank = r - 2.5 * li + 4 * (x.w - ta[0].w) + 4 * (y.w - tb[0].w) - (opts.taken?.has(`${x.x + S * t.aScale}|${y.x + S * t.bScale}`) ? 2 : 0);
      if (!best || rank > best.rank) best = { rank, raw: r, p, spot: `${x.x + S * t.aScale}|${y.x + S * t.bScale}` };
    }
  }
  return best;
}

// how well a stretch of a song does its job in a mashup
function partFit(mv, d, c, bar, len) {
  let w = -offPhrase(c, Math.min(bar, c.max - 0.25)) / 6 + 0.4 * mean(c, c.loud, bar, bar + len);
  const v = mean(c, c.voice, bar, bar + len);
  if (mv.sings?.includes(d)) w += 2.5 * v;
  if (mv.beat === d) w += (bar >= 4 ? 0.3 : 0) + mean(c, c.kick, bar, bar + len) + 0.6 * mean(c, c.low, bar, bar + len) - (mv.sings === 'ab' ? 0 : v);
  if (mv.tune === d) w += 1.2 * mean(c, c.mid, bar, bar + len) + 0.8 * mean(c, c.tonal, bar, bar + len);
  return w;
}

// pitch shift for B that makes the two actual sections agree. Zero unless a shift clearly helps.
function bestShift(ca, aBar, aS, cb, bBar, bS, n) {
  let best = 0, bv = Infinity;
  for (const s of [0, 1, -1, 2, -2, 3, -3]) {
    let v = 0, k = 0;
    for (let m = 0.5; m < n; m++) {
      const i = idx(ca, aBar + m * aS), j = idx(cb, bBar + m * bS), w = Math.min(ca.tonal[i], cb.tonal[j]);
      v += w * rub(ca, i, cb, j, s); k++;
    }
    v = v / Math.max(1, k) + 0.012 * Math.abs(s) + (s ? 0.015 : 0);
    if (v < bv - 1e-9) { bv = v; best = s; }
  }
  return best;
}

function collect(ids, A, B, opts, least, most) {
  const ca = ctx(A), cb = ctx(B), o = { ...opts, taken: new Set() };
  const found = [];
  for (const id of ids) {
    const r = search(id, ca, cb, 5, 3, o);
    if (r) { o.taken.add(r.spot); found.push(r); }
  }
  found.sort((x, y) => y.raw - x.raw);
  // mirror-image mashups: keep the better direction unless both are good
  const twin = { 'drum-swap': 'drum-swap-b', 'melody-over': 'melody-over-b' };
  const picked = [], seen = new Set();
  for (const f of found) {
    const base = f.p.id.replace(/-b$/, '');
    if ((twin[base] || base !== f.p.id) && base !== 'a-over' && base !== 'b-over' && seen.has(base)) continue;
    seen.add(base);
    if (picked.length < most && (picked.length < least || f.raw >= 43)) picked.push(f);
  }
  return picked.map(f => judged(f.p, A, B, ca, cb)).sort((x, y) => ORDER.indexOf(x.verdict) - ORDER.indexOf(y.verdict));
}

export function transitions(A, B, opts = {}) {
  return collect(Object.keys(MOVES).filter(k => !MOVES[k].mash), A, B, opts, 4, 7);
}
export function mashups(A, B, opts = {}) {
  return collect(Object.keys(MOVES).filter(k => MOVES[k].mash), A, B, opts, 3, 6);
}

/* ------------------------------------------------------------------ what goes with this song */

function rank(A, others, ids, whyOf) {
  const ca = ctx(A), out = [];
  for (const o of others || []) {
    if (!o?.a) continue;
    const cb = ctx(o.a);
    let best = null;
    for (const id of ids) { const r = search(id, ca, cb, 2, 1); if (r && (!best || r.raw > best.raw)) best = r; }
    if (!best) { out.push({ id: o.id, score: 0, verdict: 'Fights', label: 'Too short', why: 'There is not enough music here to mix.' }); continue; }
    const p = best.p, r = assess(p, ca, cb), raw = Math.max(5, best.raw - (p.free ? 12 : 0)), score = rounded(raw);   // a pair you can only cut is worth less
    const bad = r.checks.find(c => c.level === 'bad') || r.checks.find(c => c.level === 'warn' && c.id !== 'grid');
    out.push({ id: o.id, score, verdict: verdictOf(p, score, r.checks, ca, cb), label: p.name, why: `${whyOf(p, ca, cb)} ${bad ? `Watch out: ${bad.text}` : ''}`.trim(), raw });
  }
  out.sort((x, y) => ORDER.indexOf(x.verdict) - ORDER.indexOf(y.verdict) || (y.raw ?? 0) - (x.raw ?? 0));
  for (const x of out) delete x.raw;
  return out;
}
export function rankNext(A, others) {
  return rank(A, others, ['bass-swap', 'drop-swap', 'quick-blend', 'echo-out'], (p, ca, cb) => {
    const at = clock(cb, p.bBar + p.swap * p.bScale), out = clock(ca, p.aBar + p.swap * p.aScale);
    return `Leave at ${out}, ${landing(p, cb)} lands at ${at}.${p.free ? ' Tempos are far apart, so no blend.' : ''}`;
  });
}
export function rankMash(A, others) {
  return rank(A, others, ['a-over-b', 'b-over-a', 'melody-over'], (p, ca, cb) => {
    const a = clock(ca, p.aBar), b = clock(cb, p.bBar);
    return `A from ${a} with B from ${b}${p.b.semis ? `, B shifted ${p.b.semis > 0 ? '+' : ''}${p.b.semis}` : ''}.`;
  });
}
