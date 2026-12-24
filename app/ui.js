import { Store } from './store.js';
import { transitions, mashups, rankNext, rankMash, adjust } from './plan.js';
import { Mixer } from './mixer.js';

const $ = (id) => document.getElementById(id);
const icon = (n) => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mmss = (t) => { t = Math.max(0, Math.round(t)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const barsWord = (n) => (n < 1 ? plural(Math.round(n * 4), 'beat') : plural(Math.round(n * 100) / 100, 'bar'));
const mobile = matchMedia('(max-width: 899px)');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const STEMS = [['vocals', 'Vocals'], ['drums', 'Drums'], ['bass', 'Bass'], ['music', 'Music']];
const LENGTHS = [1, 2, 4, 8, 16, 32];
const LEVEL = { Works: 'good', 'Worth trying': 'warn', 'Cut only': 'warn', Fights: 'bad' };
const HUE = {
  a: { low: '#ff4a18', mid: '#ff9468', high: '#ffe3d6', ghost: '#4d1c0c', line: '#ff8a66' },
  b: { low: '#2fa8ea', mid: '#8edcff', high: '#ecfaff', ghost: '#123a50', line: '#7fd6ff' },
};
const KIND = { intro: 'Intro', verse: 'Verse', build: 'Build', drop: 'Drop', break: 'Break', outro: 'Outro' };

const store = new Store();
const mixer = new Mixer();
const state = {
  kind: 'transition', aId: null, bId: null, plans: [], i: 0,
  bar: 0, zoom: false, loop: false, undo: [], pads: null,
  prepared: false, wantPlay: false, stage: null, tab: 'songs', touched: false, previewing: null,
};
window.__surf = { store, mixer, state };

const A = () => store.get(state.aId), B = () => store.get(state.bId);
const plan = () => state.previewing || state.plans[state.i];
const fullName = (s) => (s.artist ? `${s.artist} - ${s.title}` : s.title);

// ---------- where a mix bar falls inside each song
function trackBar(p, d, m) { return p[d + 'Bar'] + m * (p[d + 'Scale'] || 1); }
function timeAt(p, d, m) {
  const a = (d === 'a' ? A() : B()).a;
  if (p.free && d === 'b') return a.beat0 + p.bBar * 240 / a.bpm + m * 240 / p.tempo * p.b.speed;
  return a.beat0 + trackBar(p, d, m) * 240 / a.bpm;
}
function barAt(p, d, m) {
  const a = (d === 'a' ? A() : B()).a;
  return (timeAt(p, d, m) - a.beat0) * a.bpm / 240;
}
function phraseAt(a, bar) { return a.phrases.find((p) => bar >= p.bar - 0.01 && bar < p.bar + p.len - 0.01); }
function lane(pts, m, dflt, exp) {
  if (!pts || !pts.length) return dflt;
  if (m < pts[0][0]) return pts[0][1];
  for (let i = pts.length - 1; i >= 0; i--) {
    if (m >= pts[i][0]) {
      const n = pts[i + 1];
      if (!n) return pts[i][1];
      const f = (m - pts[i][0]) / (n[0] - pts[i][0]);
      return exp ? pts[i][1] * (n[1] / pts[i][1]) ** f : pts[i][1] + (n[1] - pts[i][1]) * f;
    }
  }
  return dflt;
}

// ---------- the stage
const geo = { ppb: 40, start: -8, end: 24, W: 0, H: 0, h: 0, ruler: 30, world: 0, dpr: 1 };
const view = $('view');
function layout() {
  const p = plan();
  if (!p) return;
  if (drag?.live) return;                       // keep the ground still while a hand is on it
  geo.W = view.clientWidth; geo.H = view.clientHeight;
  geo.start = -Math.max(p.lead, 1); geo.end = p.bars + Math.max(p.tail, 1);
  const n = geo.end - geo.start, fit = geo.W / n;
  geo.ppb = state.zoom ? Math.max(fit * 2, mobile.matches ? 90 : 170) : Math.max(fit, mobile.matches ? 24 : 18);
  geo.world = Math.round(geo.ppb * n);
  geo.dpr = Math.min(devicePixelRatio || 1, 16000 / geo.world, mobile.matches ? 2 : 3);
  geo.h = Math.floor((geo.H - geo.ruler) / 2);
  $('world').style.width = geo.world + 'px';
  $('world').style.height = geo.H + 'px';
  for (const [id, y, h] of [['wa', 0, geo.h], ['ru', geo.h, geo.H - 2 * geo.h], ['wb', geo.H - geo.h, geo.h]]) {
    const c = $(id);
    c.style.top = y + 'px'; c.style.width = geo.world + 'px'; c.style.height = h + 'px';
    c.width = Math.round(geo.world * geo.dpr); c.height = Math.round(h * geo.dpr);
  }
  draw(); place();
}
const X = (m) => (m - geo.start) * geo.ppb;
const M = (x) => geo.start + x / geo.ppb;

function draw(which = 'ab') {
  if (which.includes('a')) drawDeck('a');
  if (which.includes('b')) drawDeck('b');
  drawRuler();
  const p = plan(), o = $('over');
  o.classList.toggle('tiny', p.bars * geo.ppb < 40);
  o.style.left = X(0) + 'px'; o.style.width = p.bars * geo.ppb + 'px';
  for (const e of [$('edge-l'), $('edge-r')]) {
    e.setAttribute('aria-valuemin', 1); e.setAttribute('aria-valuemax', 32);
    e.setAttribute('aria-valuenow', p.bars); e.setAttribute('aria-valuetext', barsWord(p.bars) + ' overlap');
  }
}

// Songs are mastered at different levels; draw each one against its own loud parts.
const tops = new WeakMap();
function top(w) {
  if (tops.has(w)) return tops.get(w);
  const h = new Uint32Array(256), N = w.low.length;
  for (let i = 0; i < N; i++) h[Math.round(Math.max(w.low[i], w.mid[i] * .78, w.high[i] * .52))]++;
  let v = 255, left = N * .004;
  while (v > 40 && (left -= h[v]) > 0) v--;
  tops.set(w, v); return v;
}
function drawDeck(d) {
  const p = plan(), an = (d === 'a' ? A() : B()).a, c = $(d === 'a' ? 'wa' : 'wb'), g = c.getContext('2d');
  const k = geo.dpr, W = c.width, H = c.height, hue = HUE[d], up = d === 'a';
  const strip = Math.round(26 * k), room = H - strip - Math.round(4 * k);
  // y(v): 0 sits on the shared ruler, 1 is far away from it. A grows up, B grows down, so the two beats meet in the middle.
  const y = up ? (v) => H - v * room : (v) => v * room;
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  g.fillStyle = '#1d1d1d'; g.fillRect(X(0) * k, 0, p.bars * geo.ppb * k, H);

  const L = p.lanes[d] || {}, w = an.wave, lift = .94 / top(w), N = w.low.length;
  const off = state.kind === 'mashup' && state.pads?.[d], parts = p.stems?.[d] || (off && STEMS.some(([n]) => !off[n]));
  const st = p.stems?.[d], px = Math.max(1, Math.round(k)), cols = Math.ceil(W / px);
  const env = { low: new Float32Array(cols + 1), mid: new Float32Array(cols + 1), high: new Float32Array(cols + 1), ghost: new Float32Array(cols + 1) };
  const db = (v) => (v <= -25 ? 0 : 10 ** (v / 20));
  for (let i = 0; i <= cols; i++) {
    const m = M(i * px / k), t0 = timeAt(p, d, m) * w.rate, t1 = timeAt(p, d, M((i + 1) * px / k)) * w.rate;
    let i0 = Math.floor(t0), i1 = Math.max(i0 + 1, Math.floor(t1));
    if (i1 <= 0 || i0 >= N) continue;
    i0 = Math.max(0, i0); i1 = Math.min(N, i1);
    let lo = 0, mi = 0, hi = 0;
    for (let j = i0; j < i1; j++) { if (w.low[j] > lo) lo = w.low[j]; if (w.mid[j] > mi) mi = w.mid[j]; if (w.high[j] > hi) hi = w.high[j]; }
    lo = Math.min(1, lo * lift); mi = Math.min(1, mi * .78 * lift); hi = Math.min(1, hi * .52 * lift);
    const v = lane(L.vol, m, 1), hp = lane(L.hp, m, 10, true), lp = lane(L.lp, m, 20000, true);
    const cut = (f, on) => clamp(on, 0, 1) * f;
    const gl = db(lane(L.low, m, 0)) * clamp(1 - Math.log2(Math.max(hp, 60) / 60) / 2.5, 0, 1) * cut(1, Math.log2(lp / 60) / 2);
    const gm = db(lane(L.mid, m, 0)) * clamp(1 - Math.log2(Math.max(hp, 400) / 400) / 3, 0, 1) * cut(1, Math.log2(Math.max(lp, 200) / 200) / 3);
    const gh = db(lane(L.high, m, 0)) * clamp(Math.log2(Math.max(lp, 2000) / 2000) / 2.5, 0, 1);
    const s = (n) => (off && !off[n] ? 0 : lane(st?.[n], m, 1));
    env.ghost[i] = Math.max(lo, mi, hi);
    env.low[i] = lo * v * gl * (parts ? Math.max(s('drums') * .75, s('bass')) : 1);
    env.mid[i] = mi * v * gm * (parts ? Math.max(s('vocals'), s('music')) * .85 + s('drums') * .15 : 1);
    env.high[i] = hi * v * gh * (parts ? Math.max(s('drums'), s('vocals') * .6) : 1);
  }
  const fill = (arr, col) => {
    g.fillStyle = col; g.beginPath(); g.moveTo(0, y(0));
    for (let i = 0; i <= cols; i++) g.lineTo(i * px, y(arr[i]));
    g.lineTo(W, y(0)); g.fill();
  };
  fill(env.ghost, hue.ghost); fill(env.low, hue.low); fill(env.mid, hue.mid); fill(env.high, hue.high);

  // the shared grid
  const line = (m, a, w2 = 1) => { g.fillStyle = `rgba(255,255,255,${a})`; g.fillRect(Math.round(X(m) * k), up ? strip : 0, Math.max(1, Math.round(w2 * k)), H - strip); };
  if (p.free && !up) {
    const f = barAt(p, d, geo.start), l = barAt(p, d, geo.end), at = (b) => geo.start + (b - f) / (l - f) * (geo.end - geo.start);
    for (let b = Math.ceil(f); b <= l; b++) line(at(b), Math.abs((b - p.bBar) % 4) < .01 ? .34 : .13);
  } else for (let m = Math.ceil(geo.start); m <= geo.end; m++) {
    line(m, m % 4 === 0 ? .34 : .13);
    if (geo.ppb > 70) for (let q = 1; q < 4; q++) line(m + q / 4, .09);
  }

  // phrase blocks
  const sy = up ? 0 : H - strip;
  g.font = `600 ${13.5 * k}px "Martian Grotesk", sans-serif`; g.textBaseline = 'middle';
  const lastBar = barAt(p, d, geo.end), firstBar = barAt(p, d, geo.start), per = (lastBar - firstBar) / (geo.end - geo.start);
  for (const ph of an.phrases) {
    if (ph.bar >= lastBar || ph.bar + ph.len <= firstBar) continue;
    const x0 = X(geo.start + (ph.bar - firstBar) / per) * k, x1 = X(geo.start + (ph.bar + ph.len - firstBar) / per) * k;
    const hot = ph.kind === 'drop';
    g.fillStyle = hot ? hue.low : '#383838';
    const xa = Math.max(0, x0) + (x0 > 0 ? 2 * k : 0);
    g.fillRect(xa, sy, x1 - xa, strip - 3 * k);
    const label = KIND[ph.kind] || ph.kind;
    g.save(); g.beginPath(); g.rect(xa, sy, Math.max(0, x1 - xa - 4 * k), strip); g.clip();
    g.fillStyle = hot ? '#000' : '#eee';
    if (x1 - xa > g.measureText(label).width + 12 * k) g.fillText(label, xa + 8 * k, sy + (strip - 3 * k) / 2 + k);
    g.restore();
  }

  // the fader and the bass knob, drawn as they move
  const curve = (pts, to, col, wd, dash) => {
    if (!pts || pts.every((q) => q[1] === pts[0][1])) return;
    const path = () => { g.beginPath(); g.moveTo(0, y(to(lane(pts, geo.start, 1)))); for (const [m, v] of pts) g.lineTo(X(m) * k, y(to(v))); g.lineTo(W, y(to(pts[pts.length - 1][1]))); };
    g.lineJoin = 'round'; g.setLineDash(dash.map((q) => q * k));
    path(); g.strokeStyle = 'rgba(0,0,0,.85)'; g.lineWidth = (wd + 3) * k; g.stroke();
    path(); g.strokeStyle = col; g.lineWidth = wd * k; g.stroke(); g.setLineDash([]);
  };
  const vol = (v) => .03 + v * .9, bass = (v) => .03 + clamp((v + 26) / 26, 0, 1.1) * .8;
  curve(L.low, bass, hue.line, 3, [7, 5]);
  curve(L.vol, vol, '#fff', 2.5, []);
  const tag = (pts, to, text, col) => {
    if (!pts || pts.every((q) => q[1] === pts[0][1])) return null;
    let j = pts.findIndex((q, n) => n && q[1] !== pts[n - 1][1]);
    const m = pts[j][0], v = Math.max(pts[j][1], pts[j - 1][1]), tw = g.measureText(text).width;
    const tx = clamp(X(m) * k + 9 * k, 4 * k, W - tw - 14 * k), ty = clamp(y(to(v)) + (up ? 15 : -15) * k, 12 * k, H - 12 * k);
    return { tx, ty, tw, text, col };
  };
  const t1 = tag(L.vol, vol, 'Volume', '#fff'), t2 = tag(L.low, bass, 'Bass', hue.line);
  if (t1 && t2 && Math.abs(t1.ty - t2.ty) < 22 * k && t1.tx < t2.tx + t2.tw + 16 * k && t2.tx < t1.tx + t1.tw + 16 * k) t2.ty = t1.ty + (up ? 23 : -23) * k;
  for (const t of [t1, t2]) if (t) {
    g.fillStyle = 'rgba(0,0,0,.82)'; g.fillRect(t.tx - 5 * k, t.ty - 11 * k, t.tw + 10 * k, 21 * k);
    g.fillStyle = t.col; g.fillText(t.text, t.tx, t.ty + k);
  }
  const s = d === 'a' ? A() : B();
  c.setAttribute('aria-label', `Waveform of ${s.title}. Drag it sideways to line it up differently.`);
}

function drawRuler() {
  const p = plan(), c = $('ru'), g = c.getContext('2d'), k = geo.dpr, H = c.height;
  g.fillStyle = '#383838'; g.fillRect(0, 0, c.width, H);
  g.fillStyle = '#f4f4f2'; g.fillRect(X(0) * k, 0, p.bars * geo.ppb * k, H);
  g.font = `600 ${13.5 * k}px "Martian Grotesk", sans-serif`; g.textBaseline = 'middle';
  const step = geo.ppb > 44 ? 1 : geo.ppb > 22 ? 2 : 4;
  const title = `${barsWord(p.bars)} together`, tw = g.measureText(title).width, mid = X(p.bars / 2) * k;
  const showTitle = p.bars * geo.ppb * k > tw + 70 * k;
  for (let m = Math.ceil(geo.start); m < geo.end; m++) {
    const x = Math.round(X(m) * k), inside = m >= 0 && m < p.bars;
    g.fillStyle = inside ? '#8a8a8a' : '#777';
    g.fillRect(x, 0, Math.max(1, Math.round(k)), m % 4 === 0 ? H : H * .28);
    if (((m % step) + step) % step || m === 0) continue;
    const text = String(inside ? m + 1 : m < 0 ? m : m - p.bars + 1);
    if (!inside) continue;
    const w = g.measureText(text).width;
    if (showTitle && x + w + 12 * k > mid - tw / 2 - 4 * k && x < mid + tw / 2 + 8 * k) continue;
    g.fillStyle = '#333';
    if (x + w + 20 * k < X(p.bars) * k) g.fillText(text, x + 5 * k, H / 2 + k);
  }
  if (showTitle) { g.fillStyle = '#f4f4f2'; g.fillRect(mid - tw / 2 - 6 * k, 0, tw + 12 * k, H); g.fillStyle = '#000'; g.fillText(title, mid - tw / 2, H / 2 + k); }
}

let shift = 0;
function place() {
  const x = X(state.bar);
  if (!scrub) shift = clamp(geo.W * .42 - x, Math.min(0, geo.W - geo.world), 0);
  $('world').style.transform = `translate3d(${shift}px,0,0)`;
  $('needle').style.transform = `translate3d(${x}px,0,0)`;
}

// ---------- hands on the stage
let drag = null, scrub = false;
const near = (m) => LENGTHS.reduce((a, b) => (Math.abs(b - m) < Math.abs(a - m) ? b : a));
function tip(t) { $('tip').hidden = !t; if (t) $('tip').textContent = t; }

function grab(e, what) {
  if (!plan() || (e.button ?? 0) > 0) return;
  e.currentTarget.setPointerCapture(e.pointerId);
  drag = { what, x: e.clientX, y: e.clientY, base: state.plans[state.i], step: 0, live: false, el: e.currentTarget };
  if (what === 'ruler') { scrub = true; seekTo(e.clientX, true); }
}
function pull(e) {
  if (!drag) return;
  if (drag.what === 'ruler') { seekTo(e.clientX, true); return; }
  const dx = e.clientX - drag.x;
  if (!drag.live && Math.abs(dx) < 5) return;
  if (!drag.live) { drag.live = true; $('stage').classList.add('dragging'); }
  const p = drag.base;
  if (drag.what === 'left' || drag.what === 'right') {
    const bars = near(p.bars + (drag.what === 'right' ? dx : -dx) / geo.ppb);
    if (bars !== (drag.bars ?? p.bars)) { drag.bars = bars; preview(edgePatch(p, drag.what, bars)); }
    tip(`${barsWord(plan().bars)} together`);
    return;
  }
  const d = drag.what, unit = e.shiftKey ? .25 : 1, moved = Math.round(dx / geo.ppb / unit) * unit;
  if (moved !== drag.step) { drag.step = moved; preview(movePatch(p, d, moved)); }
  const s = d === 'a' ? A() : B(), q = plan(), ph = phraseAt(s.a, q[d + 'Bar']);
  const on = ph && Math.abs(ph.bar - q[d + 'Bar']) < .1;
  tip(`${d === 'a' ? 'Leave A at' : 'Start B at'} ${mmss(timeAt(q, d, 0))}${ph ? `, ${on ? 'start of the' : 'inside the'} ${ph.kind}` : ''}`);
}
function letGo(e) {
  if (!drag) return;
  const d = drag, p = state.previewing;
  drag = null; tip('');
  $('stage').classList.remove('dragging');
  if (d.what === 'ruler') { scrub = false; return; }
  state.previewing = null;
  if (e.type === 'pointercancel') { layout(); return; }
  if (!d.live) seekTo(e.clientX);
  else if (p && p !== d.base) commit(p);
  else layout();
}
function preview(patch) {
  let q = patch ? fit(drag.base, patch) : drag.base;
  if (drag.what === 'left' && patch && q.bars !== patch.bars) q = state.previewing || drag.base;   // this take can't be that long
  state.previewing = q;
  draw(drag.what === 'a' || drag.what === 'b' ? drag.what : 'ab');
  renderHear();
}
function movePatch(p, d, by) {
  if (!by) return null;
  const v = p[d + 'Bar'] - by * (p[d + 'Scale'] || 1), n = (d === 'a' ? A() : B()).a.nBars;
  return { [d + 'Bar']: clamp(v, d === 'a' ? 1 : 0, n - 1) };
}
function edgePatch(p, side, bars) {
  if (bars === p.bars) return null;
  if (side === 'right') return { bars, aBar: p.aBar, bBar: p.bBar };
  const by = p.bars - bars;
  return { bars, aBar: Math.max(0, p.aBar + by * (p.aScale || 1)), bBar: Math.max(0, p.bBar + by * (p.bScale || 1)) };
}
function seekTo(clientX, scrubbing) {
  const m = M(clientX - view.getBoundingClientRect().left - shift);
  seek(m, scrubbing);
}
function seek(m, scrubbing) {
  const p = plan();
  if (!p) return;
  state.bar = clamp(m, -p.lead, p.bars + p.tail - .05);
  if (mixer.playing) { clearTimeout(seek.t); seek.t = setTimeout(start, scrubbing ? 90 : 0); seek.hold = performance.now() + (scrubbing ? 340 : 220); }
  place(); renderNow();
}
for (const [id, what] of [['wa', 'a'], ['wb', 'b'], ['ru', 'ruler'], ['edge-l', 'left'], ['edge-r', 'right']]) {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => grab(e, what));
  el.addEventListener('pointermove', pull);
  el.addEventListener('pointerup', letGo);
  el.addEventListener('pointercancel', letGo);
}
for (const [id, side] of [['edge-l', 'left'], ['edge-r', 'right']]) $(id).addEventListener('keydown', (e) => {
  const dir = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!dir) return;
  e.preventDefault(); e.stopPropagation();
  const grow = side === 'right' ? dir : -dir, p = plan(), i = LENGTHS.indexOf(near(p.bars)) + grow;
  if (LENGTHS[i]) { change(edgePatch(p, side, LENGTHS[i])); $(id).focus(); }
});

// ---------- changing the mix
function fit(p, patch) {
  const q = adjust(p, A().a, B().a, patch);
  // parts you switched on by hand survive a move
  if (p.stems && (p.padded || !q.stems)) Object.assign(q, { stems: p.stems, needsStems: true, padded: p.padded });
  return q;
}
function change(patch) {
  if (!patch || !plan()) return;
  const p = plan(), q = fit(p, patch);
  if (patch.bars && q.bars !== patch.bars) toast(q.bars === p.bars ? `${p.name} stays at ${barsWord(p.bars)} here.` : `${p.name} goes to ${barsWord(q.bars)} at most here.`);
  if (q.aBar !== p.aBar || q.bBar !== p.bBar || q.bars !== p.bars || q.tempo !== p.tempo || q.b.semis !== p.b.semis) commit(q);
  else { renderTools(); if (!patch.bars) toast('That\u2019s as far as it goes.', 2200); }
}
function commit(p) {
  state.undo.push([state.i, state.plans[state.i]]);
  state.plans[state.i] = p; state.touched = true;
  layout(); renderAll(); cue();
}
function undo() {
  const u = state.undo.pop();
  if (!u) return;
  [state.i] = u; state.plans[u[0]] = u[1];
  resetPads(); layout(); renderAll(); cue();
}
// Hand the current plan to the mixer. Keeps the music going when it can.
let token = 0;
async function cue(opts = {}) {
  const me = ++token, p = plan();
  if (!p) return;
  const live = mixer.playing && !opts.restart;
  state.prepared = false; state.stage = null;
  renderPlay();
  try {
    const [ta, tb] = await Promise.all([store.track(state.aId), store.track(state.bId)]);
    if (me !== token) return;
    const onp = (x) => { if (me === token) { state.stage = x; renderPlay(); renderNow(); } };
    if (live && mixer.playing) await mixer.swap(p, onp, { tracks: [ta, tb] });
    else await mixer.prepare(p, ta, tb, onp, { from: state.bar });
    if (me !== token) return;
    state.prepared = true; state.stage = null;
    applyPads();
    if (state.wantPlay) { state.wantPlay = false; start(); }
  } catch (e) {
    if (me !== token || e?.name === 'AbortError') return;
    console.warn('SURF mix:', e);
    state.stage = null; state.wantPlay = false; state.failed = true;
    toast(p.needsStems || p.stems ? 'Splitting the songs into parts didn\u2019t work. Check your connection, or pick a take that plays the full songs.' : 'This mix didn\u2019t load. Press play to try again.');
  }
  renderPlay(); renderNow();
}

async function start() {
  try { await mixer.play(state.bar); }
  catch (e) { if (e?.name !== 'AbortError') { console.warn('SURF play:', e); toast('The sound didn\u2019t start. Press play to try again.'); } }
}

function loadPair(aId, bId, { play = false, saved = null, take = null, from = null } = {}) {
  if (aId === bId || !store.get(aId)?.a || !store.get(bId)?.a) return;
  if (mixer.playing) mixer.pause();
  const newA = aId !== state.aId;
  Object.assign(state, { aId, bId, undo: [], previewing: null, wantPlay: play, failed: false });
  const a = A().a, b = B().a;
  let list = [];
  try { list = state.kind === 'mashup' ? mashups(a, b) : transitions(a, b); } catch (e) { console.warn('SURF plan:', e); }
  let i = take ? list.findIndex((p) => p.id === take || p.name === take) : -1;
  // Start on something that plays right away; takes that split the songs are one tap further.
  if (i < 0 && state.kind === 'transition') i = list.findIndex((p) => !p.needsStems && p.score >= list[0].score - 12);
  i = Math.max(0, i);
  if (saved) { i = list.findIndex((p) => p.id === saved.id); if (i < 0) { list.unshift(saved); i = 0; } else list[i] = saved; }
  state.plans = list; state.i = i;
  const p = plan();
  if (!p) { layout(); renderAll(); toast('These two don\u2019t fit together at all. Try another song.'); return; }
  state.bar = from ?? -Math.min(p.lead, 4);   // the good part is seconds away
  resetPads(); setEmpty(false);
  layout(); renderAll();
  if (newA) renderCrate(); else markCrate();
  cue({ restart: true });
  if (!saved) store.setMeta('last', { kind: state.kind, aId, bId });
}
function pickTake(i) {
  if (!state.plans[i] || i === state.i) return;
  state.i = i; state.failed = false;
  const p = plan();
  if (!mixer.playing) state.bar = clamp(state.bar, -p.lead, p.bars + p.tail);
  if (!mixer.playing && state.bar < 0) state.bar = -Math.min(p.lead, Math.max(4, -state.bar));
  resetPads(); layout(); renderAll(); cue();
}
function setKind(kind) {
  if (kind === state.kind) return;
  state.kind = kind;
  if (state.aId && state.bId) loadPair(state.aId, state.bId, { play: mixer.playing });
  renderAll(); renderCrate();
}
function togglePlay() {
  if (!plan()) { if (!store.ready.length) $('file').click(); return; }
  mixer.unlock?.();
  if (mixer.playing) { mixer.pause(); state.wantPlay = false; }
  else if (state.wantPlay) state.wantPlay = false;
  else if (state.prepared) {
    const p = plan();
    if (state.bar >= p.bars + p.tail - .2) state.bar = -p.lead;
    start();
  } else { state.wantPlay = true; if (state.failed) { state.failed = false; cue(); } }
  renderPlay(); renderNow();
}

// ---------- pads
function resetPads() {
  const p = plan(), on = (d, n) => !p?.stems?.[d]?.[n] || p.stems[d][n].some((q) => q[1] > .05);
  state.pads = Object.fromEntries(['a', 'b'].map((d) => [d, Object.fromEntries(STEMS.map(([n]) => [n, on(d, n)]))]));
}
const planned = (p, d, n) => !p.stems?.[d]?.[n] || p.stems[d][n].some((q) => q[1] > .05);
function applyPads() {
  const p = plan();
  if (state.kind !== 'mashup' || !p) return;
  for (const d of ['a', 'b']) for (const [n] of STEMS) if (state.pads[d][n]) mixer.setStem(d, n, true); else if (planned(p, d, n)) offPad(d, n);
}
// The first pad you switch off on a full song means splitting it, which takes a moment. The music keeps going meanwhile.
async function offPad(d, n) {
  const me = token;
  try { await mixer.setStem(d, n, false, (x) => { if (me === token) { state.stage = x.p < 1 ? x : null; renderNow(); } }); }
  catch (e) {
    if (e?.name === 'AbortError' || me !== token) return;
    console.warn('SURF pads:', e);
    state.pads[d][n] = true; renderPads(); draw(d);
    toast('Splitting this song into parts didn\u2019t work. Check your connection and try again.');
  }
  if (me === token) { state.stage = null; renderNow(); }
}
function tapPad(d, n) {
  const p = plan(), on = state.pads[d][n] = !state.pads[d][n];
  if (on && !planned(p, d, n)) {
    // this take leaves that part out, so give it one
    const flat = [[0, 1]], all = (x) => ({ vocals: flat, drums: flat, bass: flat, music: flat, ...x });
    const stems = { a: all(p.stems.a), b: all(p.stems.b) };
    stems[d][n] = flat;
    state.undo.push([state.i, p]);
    state.plans[state.i] = { ...p, needsStems: true, stems, padded: true };
    cue();
  } else if (on) mixer.setStem(d, n, true);
  else offPad(d, n);
  renderPads(); renderTools(); draw(d);
}

// ---------- words
function renderAll() { renderDecks(); renderPads(); renderTakes(); renderHear(); renderTools(); renderPlay(); renderNow(); }

function speedWords(x) {
  const out = [], pct = (x.speed - 1) * 100;
  if (Math.abs(pct) >= .45) out.push(`${Math.abs(pct).toFixed(Math.abs(pct) < 1 ? 1 : 0)}% ${pct > 0 ? 'faster' : 'slower'}`);
  if (x.semis) out.push(`pitched ${x.semis > 0 ? 'up' : 'down'} ${Math.abs(x.semis)}`);
  return out.length ? ', ' + out.join(', ') : '';
}
function renderDecks() {
  const p = plan();
  for (const d of ['a', 'b']) {
    const s = d === 'a' ? A() : B(), el = $('deck-' + d);
    if (!s) { el.innerHTML = `<span class="name"><b>${d === 'a' ? 'First song' : 'Second song'}</b></span>`; continue; }
    const at = p ? timeAt(p, d, 0) : 0, ph = p && phraseAt(s.a, p[d + 'Bar']);
    const cueText = !p ? '' : state.kind === 'mashup' ? `From ${mmss(at)}` : d === 'a' ? `Mix out at ${mmss(at)}` : `Start at ${mmss(at)}`;
    el.innerHTML = `
      <button type="button" class="name" data-pick="${d}" title="Pick another song"><b>${esc(s.title)}</b><span>${esc(s.artist)}</span></button>
      <span class="facts">${cueText}${ph ? ` (${ph.kind})` : ''}, ${Math.round(s.a.bpm * 10) / 10} bpm${p ? speedWords(p[d]) : ''}, ${esc(s.a.camelot)}</span>
      <span class="acts">
        ${d === 'a' ? `<button type="button" data-swap aria-label="Swap decks" title="Swap decks">${icon('swap')}<span>Swap</span></button>` : ''}
        <button type="button" data-pick="${d}">Change</button>
        <button type="button" data-beat="${d}">Fix the beat</button>
        <span class="pair" role="group" aria-label="Nudge song ${d.toUpperCase()}">
          <button type="button" data-nudge="${d}" data-by="-1" aria-label="Move ${d.toUpperCase()} one bar left" title="One bar left (shift: one beat)">${icon('left')}</button>
          <button type="button" data-nudge="${d}" data-by="1" aria-label="Move ${d.toUpperCase()} one bar right" title="One bar right (shift: one beat)">${icon('right')}</button>
        </span>
      </span>`;
  }
}
function renderPads() {
  const show = state.kind === 'mashup' && !!plan();
  for (const d of ['a', 'b']) {
    const el = $('pads-' + d), was = el.hidden;
    el.hidden = !show;
    if (was === show) requestAnimationFrame(layout);
    if (show) el.innerHTML = STEMS.map(([n, w]) => `<button type="button" data-pad="${d}" data-stem="${n}" aria-pressed="${state.pads[d][n]}">${w}</button>`).join('');
  }
}
function renderTakes() {
  $('takes').innerHTML = state.plans.map((p, i) => `
    <button type="button" class="take" data-take="${i}" aria-pressed="${i === state.i}" title="Key ${i + 1}">
      <b>${esc(p.name)}</b><span class="v" title="${esc(p.verdict)}">${icon(LEVEL[p.verdict] || 'warn')}<span class="sr">${esc(p.verdict)}</span></span>
      <em>${esc(p.blurb)}</em>
    </button>`).join('');
  const on = $('takes').querySelector('[aria-pressed=true]');
  if (on && mobile.matches) $('takes').scrollTo({ left: on.offsetLeft - 12, behavior: calm.matches ? 'auto' : 'smooth' });
}
function renderHear() {
  const p = plan();
  $('verdict').innerHTML = p ? icon(LEVEL[p.verdict] || 'warn') + esc(p.verdict) : '';
  $('checks').innerHTML = !p ? '' : p.checks.slice().sort((x, y) => 'bad warn good'.indexOf(x.level) - 'bad warn good'.indexOf(y.level)).slice(0, 5).map((c) => `
    <li class="${c.level}">${icon(c.level)}<span>${esc(c.text)}</span>${c.fix ? `<button type="button" class="key small" data-fix="${esc(c.id)}">${esc(c.fix.label)}</button>` : ''}</li>`).join('');
  $('steps').innerHTML = !p ? '' : [...p.steps].sort((x, y) => x.bar - y.bar).map((s, i) => `<li data-bar="${s.bar}"><time>${s.bar < 0 ? (i ? '' : 'Before') : 'Bar ' + (Math.floor(s.bar) + 1)}</time><span>${esc(s.text)}</span></li>`).join('');
  lastStep = null;
}
function sameMix(k) {
  const p = plan(), q = k.plan;
  return p && k.aId === state.aId && k.bId === state.bId && k.kind === state.kind && q.id === p.id && q.aBar === p.aBar && q.bBar === p.bBar && q.bars === p.bars;
}
function renderTools() {
  const p = plan(), kept = store.kept.some(sameMix);
  $('keep').setAttribute('aria-pressed', kept); $('keep').disabled = !p;
  $('keep').querySelector('span').textContent = kept ? 'Kept' : 'Keep';
  $('undo').disabled = !state.undo.length;
  $('mp3').disabled = !p || !!state.saving;
  $('mp3').textContent = state.saving || 'Save as MP3';
  $('loop').disabled = $('zoom').disabled = !p;
  $('loop').setAttribute('aria-pressed', state.loop);
  $('zoom').setAttribute('aria-pressed', state.zoom);
  document.querySelectorAll('.length button').forEach((b) => { b.disabled = !p; b.setAttribute('aria-pressed', p?.bars === +b.dataset.bars); });
  document.querySelectorAll('[data-kind]').forEach((b) => b.tagName === 'BUTTON' && b.setAttribute('aria-pressed', b.dataset.kind === state.kind));
}
let playShown = '';
function renderPlay() {
  const on = mixer.playing || state.wantPlay, wait = (state.wantPlay && !state.prepared) || mixer.state === 'loading', key = `${on}${wait}`;
  if (key !== playShown) {
    playShown = key;
    $('play').querySelector('use').setAttribute('href', on ? '#i-pause' : '#i-play');
    $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
    $('play').classList.toggle('wait', wait);
  }
  const pr = state.prepared || !plan() ? 0 : state.stage ? clamp(state.stage.p || 0, .02, 1) : 0;
  $('play-p').style.transform = `scaleX(${pr})`;
}
const WAIT = { stretch: 'Matching the tempo', download: 'Getting the splitter, only this once', split: 'Splitting the songs into parts' };
function renderNow() {
  const p = plan();
  let main = '', sub = '';
  if (p && state.wantPlay && !state.prepared) {
    const s = state.stage;
    main = WAIT[s?.stage] || 'Loading the songs';
    sub = s ? `${Math.round((s.p || 0) * 100)}%. It plays as soon as it\u2019s ready.` : 'It plays as soon as it\u2019s ready.';
  } else if (p) {
    const m = state.bar;
    const next = [...p.steps].sort((x, y) => x.bar - y.bar).find((s) => s.bar > m + .02);
    if (!mixer.playing && m <= -Math.min(p.lead, 4) + .01) {
      main = state.kind === 'mashup' ? `${A().title} with ${B().title}` : `${A().title} into ${B().title}`;
      sub = `${p.name}. ${p.blurb}` + (state.stage && !state.prepared ? ` ${WAIT[state.stage.stage] || 'Loading'}, ${Math.round((state.stage.p || 0) * 100)}%` : '');
    } else {
      if (next) {
        const left = next.bar - m, beats = Math.max(1, Math.ceil(left * 4 - .05));
        main = next.text;
        sub = (left > 1 ? `In ${plural(Math.ceil(left - .01), 'bar')}` : `In ${plural(beats, 'beat')}`) + '. ';
      } else main = state.kind === 'mashup' ? 'Both songs are running' : m >= p.bars ? `${B().title} is on its own` : 'Nothing left to do, let it ride';
      sub += m < 0 ? `Overlap starts in ${plural(Math.ceil(-m), 'bar')}` : m < p.bars ? (p.bars > 1 ? `Bar ${Math.floor(m) + 1} of ${Math.ceil(p.bars)}` : 'Now') : 'Overlap is over';
    }
  } else if (!store.ready.length && store.songs.some((s) => s.status !== 'bad')) main = 'Listening to your songs';
  if (mixer.playing && state.stage && state.stage.p < 1) sub = `${WAIT[state.stage.stage] || 'Getting it ready'}, ${Math.round(state.stage.p * 100)}%`;
  if (renderNow.m !== main) $('now-main').textContent = renderNow.m = main;
  if (renderNow.s !== sub) $('now-sub').textContent = renderNow.s = sub;
}
let lastStep = null;
function markStep() {
  const lis = [...$('steps').children];
  let cur = null;
  for (const li of lis) if (+li.dataset.bar <= state.bar + .02) cur = li;
  if (cur === lastStep) return;
  lastStep = cur;
  lis.forEach((li) => li.classList.toggle('on', li === cur));
  if (cur && !mobile.matches) { const ol = $('steps'); ol.scrollTo({ top: cur.offsetTop - ol.offsetTop - ol.clientHeight / 3, behavior: calm.matches ? 'auto' : 'smooth' }); }
}
function setEmpty(on) {
  $('empty').hidden = !on;
  $('world').style.visibility = on ? 'hidden' : '';
  if (on) {
    const n = store.songs.filter((s) => s.status !== 'bad').length, busy = store.songs.some((s) => s.status === 'wait' || s.status === 'work');
    $('empty-text').textContent = busy ? (n > 1 ? 'Listening to your songs. The first two play as soon as they\u2019re ready.' : 'Listening to your song. Add one more to hear a mix.') : n === 1 ? 'One song in. Add one more to hear them together.' : 'Drop in two songs to hear one go into the other.';
  }
}

// ---------- your songs
let ranks = new Map();
function rank() {
  const a = A(), others = store.shown.filter((s) => s.id !== state.aId).map((s) => ({ id: s.id, a: s.a }));
  if (!a?.a || !others.length) return [];
  try { return (state.kind === 'mashup' ? rankMash : rankNext)(a.a, others); }
  catch (e) { console.warn('SURF rank:', e); return others.map((o) => ({ id: o.id, score: 0, label: '', why: '' })); }
}
let crateDue = 0;
function crateSoon() { if (!crateDue) crateDue = setTimeout(() => { crateDue = 0; renderCrate(); }, 30); }
function renderCrate() {
  const focusId = document.activeElement?.closest?.('.row')?.dataset.id;
  const kept = state.tab === 'kept', a = A();
  $('tab-songs').setAttribute('aria-pressed', !kept);
  $('tab-songs').textContent = a && !kept ? (state.kind === 'mashup' ? 'What fits with A' : 'What to play after A') : 'Songs';
  $('tab-kept').setAttribute('aria-pressed', kept);
  $('tab-kept').textContent = store.kept.length ? `Kept (${store.kept.length})` : 'Kept';
  $('carry').hidden = kept || !B() || store.shown.length < 3; $('carry').textContent = 'Carry on from B';
  $('cue').hidden = !kept || !store.kept.length;
  $('rows').innerHTML = kept ? keptRows() : songRows();
  if (focusId) $('rows').querySelector(`[data-id="${CSS.escape(focusId)}"] .go`)?.focus({ preventScroll: true });
}
function songRows() {
  const rs = rank();
  ranks = new Map(rs.map((r) => [r.id, r]));
  const row = (s, r) => `
    <li class="row${s.id === state.bId ? ' on' : ''}" data-id="${esc(s.id)}">
      <button type="button" class="go" data-play="${esc(s.id)}" aria-label="Hear ${esc(A()?.title)} ${state.kind === 'mashup' ? 'with' : 'into'} ${esc(s.title)}. ${r.verdict}. ${esc(r.why)}"></button>
      <span class="pl">${icon('play')}</span>
      <span class="t"><b>${esc(s.title)}</b><span>${esc(s.artist || (s.demo ? 'Demo song' : ''))}</span></span>
      <span class="w"><b>${icon(LEVEL[r.verdict])}${r.verdict}${LEVEL[r.label] ? '' : `: ${esc(r.label)}`}</b><span title="${esc(r.why)}">${esc(r.why)}</span></span>
      <span class="k">${Math.round(s.a.bpm)}, ${esc(s.a.camelot)}</span>
      <span class="acts"><button type="button" data-toa="${esc(s.id)}" aria-label="Put ${esc(s.title)} on deck A" title="Put on deck A">To A</button><button type="button" data-del="${esc(s.id)}" aria-label="Remove ${esc(s.title)}" title="Remove">${icon('x')}</button></span>
    </li>`;
  const pending = store.songs.filter((s) => s.status !== 'ready').map((s) => `
    <li class="row wait" data-id="${esc(s.id)}">
      <span></span><span class="t"><b>${esc(s.title)}</b><span>${esc(s.artist)}</span></span>
      <span class="w">${s.status === 'bad' ? `<b>${icon('bad')}Can\u2019t use this one</b><span title="${esc(s.note)}">${esc(s.note)}</span>` : `<span class="pt">${s.status === 'work' ? 'Listening' : 'Waiting its turn'}</span><div class="bar"><i style="transform:scaleX(${s.progress || 0})"></i></div>`}</span>
      <span class="acts"><button type="button" data-del="${esc(s.id)}" aria-label="Remove ${esc(s.title)}">${icon('x')}</button></span>
    </li>`).join('');
  const ready = rs.map((r) => row(store.get(r.id), r)).join('');
  let hint = '';
  if (!store.own.length) hint = '<li class="hint">These are demo songs. Drop your own anywhere on the page.</li>';
  else if (store.shown.some((s) => s.demo)) hint = '<li><button type="button" class="link" data-demos="off">Remove the demo songs</button></li>';
  else if (store.shown.length < 2) hint = '<li class="hint">Add one more song to hear a mix. <button type="button" class="link" data-demos="on">Bring back the demo songs</button></li>';
  return pending + ready + hint;
}
function keptRows() {
  if (!store.kept.length) return '<li class="hint">Nothing kept yet. When a mix sounds right, press Keep and it waits for you here.</li>';
  return store.kept.map((k, i) => {
    const gone = !store.get(k.aId) || !store.get(k.bId);
    return `<li class="row${sameMix(k) ? ' on' : ''}" data-id="${esc(k.id)}">
      <button type="button" class="go" data-open="${esc(k.id)}" ${gone ? 'disabled' : ''} aria-label="Play ${esc(k.a.title)} into ${esc(k.b.title)}"></button>
      <span class="pl">${icon('play')}</span>
      <span class="t"><b>${esc(k.a.title)}</b><span>${k.kind === 'mashup' ? 'with' : 'into'} ${esc(k.b.title)}</span></span>
      <span class="w"><b>${esc(k.plan.name)}, ${barsWord(k.plan.bars)}</b><span>${gone ? 'One of these songs was removed' : `Out at ${mmss(k.outAt)}, in at ${mmss(k.inAt)}`}</span></span>
      <span class="k">${Math.round(k.plan.tempo)}</span>
      <span class="acts"><button type="button" data-move="-1" data-k="${esc(k.id)}" aria-label="Move up" ${i ? '' : 'disabled'}>${icon('up')}</button><button type="button" data-move="1" data-k="${esc(k.id)}" aria-label="Move down" ${i < store.kept.length - 1 ? '' : 'disabled'}>${icon('down')}</button><button type="button" data-unkeep="${esc(k.id)}" aria-label="Remove from kept">${icon('x')}</button></span>
    </li>`;
  }).join('');
}
function markCrate() { for (const li of $('rows').querySelectorAll('.row')) li.classList.toggle('on', state.tab === 'songs' && li.dataset.id === state.bId); }

function renderBusy() {
  const todo = store.songs.filter((s) => s.status === 'work' || s.status === 'wait');
  $('busy').textContent = todo.length ? `Listening to ${plural(todo.length, 'song')}` : '';
}

// ---------- picker and beat fix
let pickFor = 'a';
function openPicker(d) {
  pickFor = d;
  $('picker-h').textContent = d === 'a' ? 'Pick a song for deck A' : 'Pick a song for deck B';
  $('picker-q').value = '';
  $('picker-q').hidden = store.shown.length < 8;
  fillPicker(); $('picker').showModal();
}
function fillPicker() {
  const q = $('picker-q').value.trim().toLowerCase();
  let list = store.shown.filter((s) => s.id !== state[pickFor === 'a' ? 'bId' : 'aId']);
  if (pickFor === 'b' && ranks.size) list.sort((x, y) => (ranks.get(y.id)?.score || 0) - (ranks.get(x.id)?.score || 0));
  else list.sort((x, y) => fullName(x).localeCompare(fullName(y)));
  if (q) list = list.filter((s) => fullName(s).toLowerCase().includes(q));
  $('picker-rows').innerHTML = list.map((s) => `
    <li class="row${s.id === state[pickFor + 'Id'] ? (pickFor === 'a' ? ' ona' : ' on') : ''}" data-id="${esc(s.id)}"><button type="button" class="go" data-choose="${esc(s.id)}" aria-label="${esc(fullName(s))}"></button>
    <span class="t"><b>${esc(s.title)}</b><span>${esc(s.artist)}</span></span>
    <span class="w"><span>${pickFor === 'b' ? (ranks.has(s.id) ? ranks.get(s.id).verdict : '') : ''}</span></span>
    <span class="k">${Math.round(s.a.bpm)}, ${esc(s.a.camelot)}</span></li>`).join('') || '<li class="hint">No song by that name.</li>';
}
$('picker-q').addEventListener('input', fillPicker);

let beatFor = 'a';
function openBeat(d, btn) {
  beatFor = d;
  const s = d === 'a' ? A() : B(), el = $('beat'), bpm = Math.round(s.a.bpm);
  el.innerHTML = `<p>Move beat 1 of ${esc(s.title)}</p><div><button type="button" data-shift="-1">One beat earlier</button><button type="button" data-shift="1">One beat later</button></div>
    <p>It counts ${bpm} bpm</p><div><button type="button" data-factor="0.5">Make it ${Math.round(bpm / 2)}</button><button type="button" data-factor="2">Make it ${bpm * 2}</button></div>`;
  el.showPopover();
  const r = btn.getBoundingClientRect();
  el.style.left = clamp(r.right - el.offsetWidth, 8, innerWidth - el.offsetWidth - 8) + 'px';
  el.style.top = (r.bottom + 8 + el.offsetHeight > innerHeight ? r.top - el.offsetHeight - 8 : r.bottom + 8) + 'px';
}
$('beat').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const id = state[beatFor + 'Id'], ch = b.dataset.shift ? { beatShift: +b.dataset.shift } : { bpmFactor: +b.dataset.factor };
  $('beat').querySelectorAll('button').forEach((x) => { x.disabled = true; });
  try {
    await store.fixGrid(id, ch);
    if (state.aId === id || state.bId === id) loadPair(state.aId, state.bId, { play: mixer.playing || state.wantPlay, take: plan()?.id, from: mixer.playing ? null : state.bar });
  } catch (err) { console.warn('SURF beat:', err); toast('The beat didn\u2019t change. Try again.'); }
  if ($('beat').matches(':popover-open')) {
    const btn = document.querySelector(`[data-beat="${beatFor}"]`);
    openBeatAgain(btn);
  }
});
function openBeatAgain(btn) { $('beat').hidePopover(); openBeat(beatFor, btn); }

// ---------- saving
function toast(t, ms = 5200) {
  const el = $('toast');
  el.textContent = t; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, ms);
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ');
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function saveMp3() {
  const p = plan();
  if (!p || state.saving) return;
  const name = `${A().title} ${p.kind === 'mashup' ? 'x' : 'into'} ${B().title} (${p.name}).mp3`;
  state.saving = 'Saving'; renderTools();
  try {
    const [ta, tb] = await Promise.all([store.track(state.aId), store.track(state.bId)]);
    const buf = await mixer.render(p, ta, tb, (x) => { state.saving = `${{ download: 'Getting splitter', split: 'Splitting', stretch: 'Matching' }[x.stage] || 'Mixing'} ${Math.round((x.p || 0) * 100)}%`; $('mp3').textContent = state.saving; });
    $('mp3').textContent = state.saving = 'Writing MP3';
    download(await mixer.toMp3(buf), name);
    toast('Saved to your downloads.');
  } catch (e) { console.warn('SURF save:', e); toast('The MP3 didn\u2019t save. Try again, or try a shorter overlap.'); }
  state.saving = null; renderTools();
}
async function toggleKeep() {
  const p = plan();
  if (!p) return;
  const old = store.kept.find(sameMix);
  const info = (s) => ({ title: s.title, artist: s.artist, bpm: s.a.bpm, camelot: s.a.camelot });
  const ok = old ? await store.unkeep(old.id) : await store.keep({
    aId: state.aId, bId: state.bId, kind: state.kind, plan: structuredClone(p), pads: structuredClone(state.pads),
    a: info(A()), b: info(B()), outAt: timeAt(p, 'a', 0), inAt: timeAt(p, 'b', 0) });
  toast(old ? 'Taken off your kept list.' : ok ? 'Kept. Find it next to your songs.' : 'Kept until you close this tab. The browser wouldn\u2019t save it.', 2600);
}
function saveCue() {
  const nm = (s) => (s.artist ? `${s.artist} - ${s.title}` : s.title);
  const out = ['SURF cue sheet', ''];
  store.kept.forEach((k, i) => {
    out.push(`${i + 1}. ${nm(k.a)}`, `   ${k.kind === 'mashup' ? 'with' : 'into'} ${nm(k.b)}`,
      `   ${k.plan.name}, ${barsWord(k.plan.bars)}, ${Math.round(k.plan.tempo * 10) / 10} bpm`,
      `   ${k.kind === 'mashup' ? 'A from' : 'Mix out of A at'} ${mmss(k.outAt)}. ${k.kind === 'mashup' ? 'B from' : 'Start B at'} ${mmss(k.inAt)}.`);
    for (const [d, w] of [['a', 'A'], ['b', 'B']]) { const t = speedWords(k.plan[d]); if (t) out.push(`   Play ${w}${t.replace(',', '')}.`); }
    for (const s of [...k.plan.steps].sort((x, y) => x.bar - y.bar)) out.push(`   ${s.bar < 0 ? 'Before' : 'Bar ' + (Math.floor(s.bar) + 1)}: ${s.text}`);
    out.push('');
  });
  download(new Blob([out.join('\r\n')], { type: 'text/plain' }), 'SURF cue sheet.txt');
}

// ---------- adding songs
let waitingForOwn = false;
async function addFiles(files) {
  files = [...files];
  if (!files.length) return;
  waitingForOwn = !store.ready.some((s) => !s.demo) || waitingForOwn;
  const r = await store.add(files), msg = [];
  if (r.bad.length) msg.push(`${r.bad.length === 1 ? r.bad[0] + ' isn\u2019t' : r.bad.length + ' files aren\u2019t'} audio SURF can read. MP3, WAV, FLAC and M4A work.`);
  if (r.unsaved.length) msg.push(`Your browser is out of storage. ${r.unsaved.length === 1 ? r.unsaved[0] + ' stays' : r.unsaved.length + ' songs stay'} only until you close this tab.`);
  if (r.skipped && !r.added.length) msg.push(r.skipped === 1 ? 'That song is already here.' : 'Those songs are already here.');
  if (msg.length) toast(msg.join(' '), 8000);
}
async function filesFrom(dt) {
  const entries = [...dt.items || []].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.some((e) => e.isDirectory)) return [...dt.files];
  const out = [];
  const walk = async (e) => {
    if (e.isFile) out.push(await new Promise((ok, no) => e.file(ok, no)));
    else { const r = e.createReader(); for (;;) { const l = await new Promise((ok, no) => r.readEntries(ok, no)); if (!l.length) break; for (const x of l) await walk(x); } }
  };
  for (const e of entries) await walk(e);
  return out.filter((f) => /\.(mp3|wav|flac|m4a|aac|ogg|opus|aiff?)$/i.test(f.name));
}
let over = 0;
const hasFiles = (e) => [...e.dataTransfer?.types || []].includes('Files');
addEventListener('dragenter', (e) => { if (hasFiles(e)) { e.preventDefault(); over++; $('drop').hidden = false; } });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('dragleave', (e) => { if (hasFiles(e) && --over <= 0) { over = 0; $('drop').hidden = true; } });
addEventListener('drop', async (e) => { if (!hasFiles(e)) return; e.preventDefault(); over = 0; $('drop').hidden = true; addFiles(await filesFrom(e.dataTransfer)); });
$('file').addEventListener('change', () => { addFiles($('file').files); $('file').value = ''; });
for (const id of ['add', 'empty-add']) $(id).addEventListener('click', () => $('file').click());

// Best of the first pair, in the order that works better.
function bestPair(list) {
  let best = null;
  const f = state.kind === 'mashup' ? rankMash : rankNext;
  for (const a of list) for (const r of f(a.a, list.filter((s) => s !== a).map((s) => ({ id: s.id, a: s.a })))) if (!best || r.score > best.score) best = { a: a.id, b: r.id, score: r.score };
  return best;
}
function firstPair() {
  const own = store.ready.filter((s) => !s.demo), last = store.meta.last;
  if (waitingForOwn && own.length >= 2) {
    waitingForOwn = false;
    const b = bestPair(own.slice(0, 6));
    loadPair(b.a, b.b, {});
    toast('Your first mix is ready. Press play.');
    return;
  }
  if (plan() && A() && B()) return;
  if (last && store.get(last.aId)?.a && store.get(last.bId)?.a) { state.kind = last.kind || 'transition'; renderTools(); loadPair(last.aId, last.bId); return; }
  const pool = own.length >= 2 ? own : store.shown;
  if (pool.length >= 2) { const demo = pool.every((s) => s.demo), b = demo ? { a: pool[0].id, b: pool[1].id } : bestPair(pool.slice(0, 6)); loadPair(b.a, b.b); }
  else { state.plans = []; state.aId = state.bId = null; setEmpty(true); renderAll(); }
}
// Demo songs step aside once you have two of your own.
function visibleRule() {
  if (store.ready.filter((s) => !s.demo).length >= 2 && !store.meta.demosOff) store.setDemos(false);
}
store.addEventListener('songs', () => {
  if (state.aId && (!A() || !B())) { if (mixer.playing) mixer.pause(); state.plans = []; state.aId = state.bId = null; }
  renderBusy(); firstPair(); crateSoon();
});
store.addEventListener('ready', (e) => { firstPair(); if (!e.detail.demo) visibleRule(); });
store.addEventListener('kept', () => { renderTools(); renderCrate(); });
store.addEventListener('progress', (e) => {
  const li = $('rows').querySelector(`[data-id="${CSS.escape(e.detail.id)}"]`);
  if (!li) return;
  const t = li.querySelector('.pt'), b = li.querySelector('.bar i');
  if (t) t.textContent = `Listening, ${Math.round(e.detail.progress * 100)}%`;
  if (b) b.style.transform = `scaleX(${e.detail.progress})`;
});
store.addEventListener('bad', (e) => toast(`${e.detail.title}: ${e.detail.note}`, 7000));

// ---------- taps
document.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  const d = t.dataset;
  if (d.kind) setKind(d.kind);
  else if (d.take) pickTake(+d.take);
  else if (d.bars) change({ bars: +d.bars });
  else if (d.fix) { const c = plan().checks.find((x) => x.id === d.fix); if (c?.fix) change(c.fix.patch); }
  else if (d.pad) tapPad(d.pad, d.stem);
  else if (d.pick) openPicker(d.pick);
  else if (d.beat) openBeat(d.beat, t);
  else if (d.nudge) { change(movePatch(plan(), d.nudge, +d.by * (e.shiftKey ? .25 : 1))); document.querySelector(`[data-nudge="${d.nudge}"][data-by="${d.by}"]`)?.focus({ preventScroll: true }); }
  else if ('swap' in d) loadPair(state.bId, state.aId, { play: mixer.playing });
  else if (d.play) { mixer.unlock?.(); if (d.play === state.bId && !state.undo.length) { state.bar = -Math.min(plan().lead, 4); if (state.prepared) start(); else { state.wantPlay = true; if (state.failed) { state.failed = false; cue(); } } renderPlay(); } else loadPair(state.aId, d.play, { play: true, take: ranks.get(d.play)?.label }); }
  else if (d.toa) { mixer.unlock?.(); toA(d.toa); }
  else if (d.del) removeSong(d.del);
  else if (d.choose) {
    $('picker').close();
    const play = mixer.playing;
    if (pickFor === 'a') loadPair(d.choose, state.bId === d.choose ? state.aId : state.bId, { play }); else loadPair(state.aId, d.choose, { play });
  }
  else if (d.open) openKept(d.open);
  else if (d.move) store.moveKept(d.k, +d.move);
  else if (d.unkeep) store.unkeep(d.unkeep);
  else if (d.demos) store.setDemos(d.demos === 'on');
});
function toA(id) {
  const others = store.shown.filter((s) => s.id !== id).map((s) => ({ id: s.id, a: s.a })), old = state.aId;
  if (!others.length) return;
  const r = (state.kind === 'mashup' ? rankMash : rankNext)(store.get(id).a, others);
  loadPair(id, (r.find((x) => x.id !== old) || r[0]).id, { play: mixer.playing });
}
let armed = null;
function removeSong(id) {
  if (armed !== id) { armed = id; clearTimeout(removeSong.t); removeSong.t = setTimeout(() => { armed = null; }, 4000); toast(`Press again to remove ${store.get(id).title} from SURF.`, 4000); return; }
  armed = null; $('toast').hidden = true; store.remove(id);
}
function openKept(id) {
  const k = store.kept.find((x) => x.id === id);
  mixer.unlock?.();
  state.kind = k.kind;
  loadPair(k.aId, k.bId, { play: true, saved: structuredClone(k.plan) });
  if (k.pads) { state.pads = structuredClone(k.pads); renderPads(); draw(); }
  renderCrate();
}
$('play').addEventListener('click', togglePlay);
$('keep').addEventListener('click', toggleKeep);
$('undo').addEventListener('click', undo);
$('mp3').addEventListener('click', saveMp3);
$('cue').addEventListener('click', saveCue);
$('loop').addEventListener('click', () => { state.loop = !state.loop; mixer.setLoop(state.loop); renderTools(); });
$('zoom').addEventListener('click', () => { state.zoom = !state.zoom; layout(); renderTools(); });
$('carry').addEventListener('click', () => { mixer.unlock?.(); toA(state.bId); });
$('tab-songs').addEventListener('click', () => { state.tab = 'songs'; renderCrate(); });
$('tab-kept').addEventListener('click', () => { state.tab = 'kept'; renderCrate(); });

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input') || $('picker').open || e.altKey) return;
  if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); undo(); return; }
  if (e.ctrlKey || e.metaKey) return;
  const row = e.target.closest?.('.row'), p = plan();
  if (e.key === ' ') { e.preventDefault(); if (!e.repeat) togglePlay(); }
  else if (/^[1-9]$/.test(e.key)) pickTake(+e.key - 1);
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const all = [...$('rows').querySelectorAll('.go')];
    if (!all.length) return;
    e.preventDefault();
    let i = row ? all.indexOf(row.querySelector('.go')) : all.findIndex((b) => b.closest('.row').classList.contains('on')) ;
    i = clamp(i + (e.key === 'ArrowDown' ? 1 : -1), 0, all.length - 1);
    all[i].focus();
  } else if (p && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); seek(state.bar + (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 1 : 4)); }
  else if (e.key === 'k') toggleKeep();
  else if (e.key === 'l') $('loop').click();
});
// Space on a focused button should only ever play or pause.
document.addEventListener('keyup', (e) => { if (e.key === ' ' && !e.target.matches('input')) e.preventDefault(); });

// ---------- the clock
mixer.onstate = () => { if (!mixer.playing && mixer.state === 'paused') state.bar = mixer.bar; renderPlay(); renderNow(); };
mixer.onend = () => { const p = plan(); if (p && !drag) state.bar = -Math.min(p.lead, 4); place(); renderPlay(); renderNow(); };
let tick = 0;
function frame() {
  if (mixer.playing && plan() && !scrub && performance.now() > (seek.hold || 0)) {
    state.bar = mixer.bar; place();
    if (++tick % 6 === 0) { renderNow(); markStep(); renderPlay(); }
  }
  requestAnimationFrame(frame);
}
let sizeDue = 0;
new ResizeObserver(() => { cancelAnimationFrame(sizeDue); sizeDue = requestAnimationFrame(layout); }).observe(view);
document.fonts?.ready.then(() => layout());

renderAll();
store.open().then(() => { if (state.loop) mixer.setLoop(true); renderAll(); requestAnimationFrame(frame); });
