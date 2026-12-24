/* SURF mixer: plays, and renders, one Plan for two tracks. See CONTRACT.md for the Plan format.
   Timeline used here: "mix seconds" s = bar * 240 / plan.tempo, zero at mix bar 0. Every deck also has a sample grid of its stretched audio,
   where output sample o is exactly track sample o * speed. Chunks of that audio are started on whole samples, so they join without a seam. */
const SR = 44100, CHUNK = 65536, JOIN = 441, PAD = 8192, LOOK = 219, CEIL = 0.89, TARGET = -14;
const SEG = 480 * 1024, FADE = 4096, SEGCTX = 12 * 1024, SEGIN = 512 * 1024 + 3072, STEMS = ['vocals', 'drums', 'bass', 'music'];
const here = f => new URL(f, import.meta.url), cores = globalThis.navigator?.hardwareConcurrency || 2;
const small = (globalThis.navigator?.deviceMemory || 8) < 4 || /Mobi|Android|iPhone|iPad/.test(globalThis.navigator?.userAgent || '');
const LIMIT = small ? 170e6 : 420e6;
const aborted = () => { const e = new Error('Replaced by a newer request'); e.name = 'AbortError'; return e; };
const clamp = (x, a, b) => Math.max(a, Math.min(b, x)), sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- lanes ---------- */
// value of a lane at a bar; side 1 = just after a jump, -1 = just before it
function at(pts, bar, side = 1, log = false) {
  let i = 0; while (i < pts.length && (side > 0 ? pts[i][0] <= bar : pts[i][0] < bar)) i++;
  if (!i) return pts[0][1]; if (i === pts.length) return pts[i - 1][1];
  const [b0, v0] = pts[i - 1], [b1, v1] = pts[i], t = (bar - b0) / (b1 - b0);
  return log ? v0 * (v1 / v0) ** t : v0 + (v1 - v0) * t;
}
const lane = (pts, def) => pts?.length ? [...pts].sort((a, b) => a[0] - b[0]) : [[0, def]];
function combine(lanes, fn, extra = []) { // one point list from several lanes
  const bars = [...new Set([...lanes.flatMap(l => l.map(p => p[0])), ...extra])].sort((a, b) => a - b), out = [];
  for (const b of bars) { const l = fn(...lanes.map(x => at(x, b, -1))), r = fn(...lanes.map(x => at(x, b, 1))); out.push([b, l]); if (Math.abs(r - l) > 1e-9) out.push([b, r]); }
  return out;
}
const crossings = (pts, y) => pts.slice(1).flatMap(([b1, v1], i) => { const [b0, v0] = pts[i]; return b1 > b0 && (v0 - y) * (v1 - y) < 0 ? [b0 + (b1 - b0) * (y - v0) / (v1 - v0)] : []; });
const deep = g => g >= -10 ? g : -10 + (Math.max(g, -26) + 10) * 2.5; // -26 on the lane is a real kill, -50 dB
// schedules a lane on an AudioParam. tOf: bar -> context time. Jumps become a ramp of `jump` seconds that ends on the bar.
function schedule(param, pts, tOf, bar0, t0, { log = false, jump = 0.004, end = Infinity } = {}) {
  const ramp = (v, t) => log ? param.exponentialRampToValueAtTime(v, t) : param.linearRampToValueAtTime(v, t); let last = t0, v = at(pts, bar0, 1, log);
  param.value = v; param.setValueAtTime(v, t0);
  for (let i = 0; i < pts.length; i++) {
    const [b, x] = pts[i]; if (b <= bar0) continue; if (b > end) { ramp(at(pts, end, -1, log), tOf(end)); break; }
    const t = tOf(b), hop = i && pts[i - 1][0] === b, before = !hop && pts[i + 1]?.[0] === b;
    if (before) { const u = Math.max(last + 1e-4, t - jump); ramp(x, u); last = u; } else { const u = Math.max(t, last + 1e-4); ramp(x, u); last = u; }
  }
}

/* ---------- loudness ---------- */
const loudness = new WeakMap();
async function loudOf(buf) { // integrated loudness (BS.1770 weighting) of the loud parts, from 60 windows across the song
  if (loudness.has(buf)) return loudness.get(buf);
  const n = 17640, W = 60, chans = [0, 1].slice(0, buf.numberOfChannels).map(c => buf.getChannelData(c)), pw = [];
  for (let w = 0; w < W; w++) {
    const s = Math.floor(w * Math.max(0, buf.length - n) / (W - 1)); let p = 0;
    for (const x of chans) { let a1 = 0, a2 = 0, b1 = 0, b2 = 0, sum = 0; for (let i = s, e = Math.min(x.length, s + n); i < e; i++) { const u = x[i] + 1.66365511 * a1 - 0.71259543 * a2, y = 1.53084123 * u - 2.65098 * a1 + 1.16907908 * a2; a2 = a1; a1 = u; const q = y + 1.98916967 * b1 - 0.98919904 * b2; const z = q - 2 * b1 + b2; b2 = b1; b1 = q; if (i > s + 2000) sum += z * z; } p += sum / (n - 2000) * (chans.length === 1 ? 2 : 1); }
    pw.push(p); if (w % 12 === 11) await sleep(0);
  }
  const top = Math.max(...pw), loud = pw.filter(p => p > top / 10), v = top > 1e-9 ? -0.691 + 10 * Math.log10(loud.reduce((a, b) => a + b, 0) / loud.length) : TARGET;
  loudness.set(buf, v); return v;
}

/* ---------- workers ---------- */
let nextId = 1;
const ids = new WeakMap(), uid = b => { if (!ids.has(b)) ids.set(b, nextId++); return ids.get(b); };
class Stretchers {
  constructor() { this.jobs = new Map(); this.w = []; }
  open(msg, on) {
    if (!this.w.length) for (let i = 0; i < Math.min(2, Math.max(1, cores - 1)); i++) { const w = new Worker(here('worker-stretch.js'), { type: 'module' }); w.load = 0; w.onmessage = e => this.got(e.data); w.onerror = e => { for (const [id, j] of this.jobs) if (j.w === w) this.got({ id, error: e.message || 'The audio worker could not start' }); }; this.w.push(w); }
    const w = this.w.reduce((a, b) => b.load < a.load ? b : a), id = nextId++; w.load++; this.jobs.set(id, { w, on }); w.postMessage({ op: 'open', id, ...msg });
    return { data: parts => this.jobs.has(id) && w.postMessage({ op: 'data', id, parts }, parts.map(p => p.buffer)), cancel: () => { if (this.jobs.delete(id)) { w.load--; w.postMessage({ op: 'cancel', id }); } } };
  }
  got(m) { const j = this.jobs.get(m.id); if (!j) return; if (m.last || m.error) { this.jobs.delete(m.id); j.w.load--; } j.on(m); }
}
class Splitter {
  constructor() { this.queue = []; this.cache = new Map(); this.w = []; this.calls = new Map(); this.has = { voice: null, band: null }; this.rate = 0; this.down = { got: {}, size: 0 }; this.ondown = null; }
  call(w, msg, move = [], tell) { const id = nextId++; return new Promise((ok, no) => { this.calls.set(id, { ok, no, tell }); w.postMessage({ id, ...msg }, move); }); }
  boot() {
    if (this.w.length) return; const iso = globalThis.crossOriginIsolated, n = iso || cores < 4 || small ? 1 : 2; this.threads = iso ? Math.min(4, cores) : 1;
    for (let i = 0; i < n; i++) { const w = new Worker(here('worker-stems.js')); w.busy = false; w.onmessage = e => { const m = e.data, c = this.calls.get(m.id); if (!c) return; if ('got' in m) return c.tell?.(m.got); this.calls.delete(m.id); m.error ? c.no(new Error(m.error)) : c.ok(m.done); }; w.onerror = e => { for (const [id, c] of this.calls) { this.calls.delete(id); c.no(new Error(e.message || 'The stem worker could not start')); } }; this.w.push(w); }
  }
  load(kind) {
    if (this.has[kind]) return this.has[kind]; this.boot();
    const names = kind === 'voice' ? ['vocals', 'accompaniment'] : ['drums', 'bass'], size = { vocals: 26241475, accompaniment: 26241494, drums: 13144965, bass: 13144964, wasm: 11210254 };
    const get = (key, file) => { this.down.size += size[key]; return this.call(this.w[0], { op: 'fetch', name: file }, [], got => { this.down.got[key] = got; this.ondown?.(); }); };
    const wasm = this.wasm ||= get('wasm', 'ort-wasm-simd-threaded.wasm');
    const p = (async () => { const [bin, ...m] = await Promise.all([wasm, ...names.map(n => get(n, n + '.json'))]); await Promise.all(this.w.map(w => this.call(w, { op: 'setup', wasm: bin, models: Object.fromEntries(names.map((n, i) => [n, m[i]])), threads: this.threads }))); this.down = { got: {}, size: 0 }; })();
    p.catch(() => { this.has[kind] = null; this.wasm = null; this.down = { got: {}, size: 0 }; }); return this.has[kind] = p;
  }
  get downloading() { const d = this.down; return d.size ? Math.min(1, Object.values(d.got).reduce((a, b) => a + b, 0) / d.size) : 1; }
  // one window of a track, cached. need: 'v', 'b' or 'vb'
  get(buf, k, need, prio) {
    const base = `${uid(buf)}:${k}:`, hit = this.cache.get(base + need) || (need === 'v' && this.cache.get(base + 'vb')); if (hit) { hit.used = performance.now(); if (!hit.done) hit.prio = Math.min(hit.prio, prio); return hit; }
    const j = { key: base + need, buf, k, need, prio, used: performance.now(), done: false }; j.promise = new Promise((ok, no) => { j.ok = ok; j.no = no; }); j.promise.catch(() => {});
    this.cache.set(j.key, j); this.queue.push(j);
    Promise.all([/v/.test(need) && this.load('voice'), /b/.test(need) && this.load('band')]).then(() => { j.loaded = true; this.pump(); }, e => { this.drop(j, e); });
    return j;
  }
  drop(j, e) { this.queue = this.queue.filter(x => x !== j); this.cache.delete(j.key); j.no(e); }
  pump() {
    for (const w of this.w) {
      if (w.busy) continue; const j = this.queue.filter(x => x.loaded).sort((a, b) => a.prio - b.prio)[0]; if (!j) return;
      this.queue.splice(this.queue.indexOf(j), 1); w.busy = true; const t = performance.now(), from = j.k * SEG - SEGCTX, get = c => cut(j.buf, c, from, SEGIN), L = get(0), R = get(1);
      this.call(w, { op: 'split', L, R, voice: /v/.test(j.need), band: /b/.test(j.need) }, [L.buffer, R.buffer]).then(out => { j.done = true; j.out = out; const r = SEG / SR / ((performance.now() - t) / 1000) * this.w.length; this.rate = this.rate ? Math.min(r, this.rate * 0.5 + r * 0.5) : r; j.ok(out); }, e => this.drop(j, e)).finally(() => { w.busy = false; this.pump(); });
    }
  }
  bytes(j) { return j.out ? Object.keys(j.out).length * 2 * 4 * (SEG + FADE) : 0; }
}
const cut = (buf, c, from, n) => { const x = buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)), y = new Float32Array(n), a = Math.max(0, from), b = Math.min(x.length, from + n); if (b > a) y.set(x.subarray(a, b), a - from); return y; };
const stretchers = new Stretchers(), splitter = new Splitter();

/* ---------- stretched audio, cached and streamed ---------- */
class Clip { // one track at one speed, pitch and stem layout
  constructor(key, buf, speed, semis, layout) {
    Object.assign(this, { key, buf, speed, semis, layout, pieces: [], used: 0 }); this.len = Math.floor(buf.length / speed);
    this.voices = [...(layout?.v.size ? ['vocals'] : []), ...(layout?.b.size ? ['drums', 'bass'] : []), 'rest'];
    if (!layout && !semis && Math.abs(speed - 1) < 1e-8) this.pieces.push({ clip: this, o0: 0, o1: this.len, got: this.len, done: true, direct: buf, chunks: [], on: new Set() });
  }
  get bytes() { return this.pieces.reduce((s, p) => s + (p.direct ? 0 : p.got * 8 * this.voices.length), 0); }
  need(o0, o1, from) { // makes sure [o0, o1) exists or is on its way, starting near `from`
    this.used = performance.now(); let gaps = [[o0, o1]];
    for (const p of this.pieces) gaps = gaps.flatMap(([a, b]) => p.o1 <= a || p.o0 >= b ? [[a, b]] : [[a, p.o0], [p.o1, b]].filter(([x, y]) => y > x));
    gaps = gaps.flatMap(([a, b]) => from - a > SR * 4 && b - from > SR * 4 ? [[from, b], [a, from]] : [[a, b]]).sort((x, y) => (x[0] < from - 1) - (y[0] < from - 1) || x[0] - y[0]);
    for (const [a, b] of gaps) this.make(Math.max(0, a - (a > o0 || this.pieces.some(p => p.o1 === a) ? JOIN : 0)), Math.min(this.len, b + (b < o1 || this.pieces.some(p => p.o0 === b) ? JOIN : 0)), from);
  }
  make(o0, o1, from) {
    if (o1 - o0 < 1) return; const p = { clip: this, o0, o1, got: 0, done: false, chunks: [], on: new Set() }, inBase = Math.floor(o0 * this.speed) - PAD, inLen = Math.ceil(o1 * this.speed) + PAD - inBase, ch = this.voices.length * 2;
    this.pieces.push(p);
    p.job = stretchers.open({ ch, speed: this.speed, semis: this.semis, o0, o1, inBase, inLen, chunk: CHUNK }, m => {
      if (m.error) { p.error = new Error(m.error); this.pieces = this.pieces.filter(x => x !== p); changed(); return; }
      const n = m.out[0].length, bufs = this.voices.map((_, v) => { const b = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: SR }); b.copyToChannel(m.out[v * 2], 0); b.copyToChannel(m.out[v * 2 + 1], 1); return b; });
      const c = { o: o0 + p.got, n, bufs }; p.chunks.push(c); p.got += n; p.done = !!m.last; for (const f of p.on) f(c); changed();
    });
    this.feed(p, inBase, inLen, from).catch(e => { if (p.done || p.dead) return; p.error = e; p.job.cancel(); this.pieces = this.pieces.filter(x => x !== p); changed(); });
  }
  async feed(p, inBase, inLen, from) {
    const end = inBase + inLen, mid = from * this.speed;
    if (!this.layout) { for (let s = inBase; s < end && !p.dead; s += 1 << 20) { const n = Math.min(1 << 20, end - s); p.job.data([cut(this.buf, 0, s, n), cut(this.buf, 1, s, n)]); await sleep(0); } return; }
    const { v, b } = this.layout, kind = k => (v.has(k) ? 'v' : '') + (b.has(k) ? 'b' : ''), k0 = Math.floor(inBase / SEG), k1 = Math.floor((end - 1) / SEG), jobs = new Map(); p.splits = [];
    for (let k = k0 - 1; k <= k1; k++) if (kind(k)) { const d = (k * SEG + SEG / 2 - mid) / SEG, j = splitter.get(this.buf, k, kind(k), d < -0.6 ? 100 - d : d); jobs.set(k, j); p.splits.push(j); }
    changed();
    for (let k = k0; k <= k1 && !p.dead; k++) {
      const cur = await jobs.get(k)?.promise, prev = await jobs.get(k - 1)?.promise; if (p.dead) return; changed();
      const s0 = Math.max(inBase, k * SEG), s1 = Math.min(end, (k + 1) * SEG), n = s1 - s0, d = s0 - k * SEG, full = [cut(this.buf, 0, s0, n), cut(this.buf, 1, s0, n)], parts = [];
      for (const name of this.voices.slice(0, -1)) for (let c = 0; c < 2; c++) {
        const y = new Float32Array(n), a = cur?.[name]?.[c], z = prev?.[name]?.[c], f = full[c];
        if (a) y.set(a.subarray(d, d + n)); for (let i = d; i < FADE && i - d < n; i++) { const t = (i + 0.5) / FADE; y[i - d] = y[i - d] * t + (z ? z[SEG + i] * (1 - t) : 0); }
        for (let i = 0; i < n; i++) f[i] -= y[i]; parts.push(y);
      }
      p.job.data([...parts, ...full]); await sleep(0);
    }
  }
  cancel(p) { // keeps what is finished
    if (p.done || p.dead) return; p.dead = true; p.job.cancel(); if (p.got > SR) { p.o1 = p.o0 + p.got; p.done = true; } else this.pieces = this.pieces.filter(x => x !== p);
  }
  path(o0, o1) { // which piece plays when: [{p, a, b, fin, fout}]
    const out = []; let cur = o0, prev = null;
    for (let guard = 0; cur < o1 && guard < 200; guard++) {
      const a = prev ? cur - JOIN : cur, p = this.pieces.filter(x => x !== prev && x.o0 <= Math.max(a, 0) && x.o1 > cur).sort((x, y) => y.o1 - x.o1)[0]; if (!p) break;
      if (prev) out.at(-1).fout = true; out.push({ p, a, b: Math.min(o1, p.o1), fin: !!prev, fout: false }); cur = p.o1; prev = p;
    }
    return out;
  }
}
const clips = new Map(), waiting = new Set(); let queued = false;
function changed() { if (queued) return; queued = true; queueMicrotask(() => { queued = false; for (const f of [...waiting]) f(); }); }
splitter.ondown = changed;
const until = test => new Promise((ok, no) => { const f = () => { try { if (test()) { waiting.delete(f); ok(); } } catch (e) { waiting.delete(f); no(e); } }; waiting.add(f); f(); });

/* ---------- plan -> decks ---------- */
const fixed = new WeakMap();
async function at44(buf) { // everything here runs at 44.1 kHz
  if (buf.sampleRate === SR) return buf; if (!fixed.has(buf)) { const c = new OfflineAudioContext(2, Math.ceil(buf.duration * SR), SR), s = c.createBufferSource(); s.buffer = buf; s.connect(c.destination); s.start(); fixed.set(buf, c.startRendering()); } return fixed.get(buf);
}
function deckOf(plan, d, track, buf, force, loud) {
  const lanes = plan.lanes?.[d] || {}, spb = 240 / plan.tempo, first = -plan.lead, last = plan.bars + plan.tail, vol = lane(lanes.vol, 1), given = plan[d].speed || 1;
  const exact = plan.tempo * (plan[d + 'Scale'] || 1) / track.a.bpm, speed = Math.abs(exact / given - 1) < 0.004 ? exact : given; // undo rounding in the plan, it would add up to drift
  const marks = [...new Set([first, last, ...vol.map(p => p[0]).filter(b => b > first && b < last)])].sort((a, b) => a - b), on = marks.slice(1).map((b, i) => [marks[i], b]).filter(([a, b]) => at(vol, a, 1) > 1e-4 || at(vol, b, -1) > 1e-4);
  if (!on.length) return null; const bar0 = on[0][0], bar1 = on.at(-1)[1];
  const anchor = track.a.beat0 + plan[d + 'Bar'] * 240 / track.a.bpm, origin = anchor / speed * SR, len = Math.floor(buf.length / speed);
  const o0 = clamp(Math.floor(origin + bar0 * spb * SR) - 1024, 0, len), o1 = clamp(Math.ceil(origin + bar1 * spb * SR) + 512, 0, len);
  const st = plan.stems?.[d], stems = Object.fromEntries(STEMS.map(s => [s, lane(st?.[s], 1)])); let layout = null;
  const segs = names => { // windows where these stems must be split off
    const set = new Set(); if (o1 <= o0) return set; const add = (a, b) => { for (let k = Math.floor((Math.max(o0, a) * speed - FADE) / SEG); k <= Math.floor(Math.min(o1, b) * speed / SEG); k++) set.add(k); };
    if (names.some(n => force?.has(n))) add(o0, o1); if (!st) return set;
    const m = stems.music, bars = [...new Set([bar0, bar1, ...names.flatMap(n => stems[n].map(p => p[0])), ...m.map(p => p[0])])].filter(b => b >= bar0 && b <= bar1).sort((a, b) => a - b);
    for (let i = 1; i < bars.length; i++) if (names.some(n => Math.abs(at(stems[n], bars[i - 1], 1) - at(m, bars[i - 1], 1)) > 1e-3 || Math.abs(at(stems[n], bars[i], -1) - at(m, bars[i], -1)) > 1e-3)) add(origin + bars[i - 1] * spb * SR, origin + bars[i] * spb * SR);
    return set;
  };
  const v = segs(['vocals']), b = segs(['drums', 'bass']); if (force?.has('music')) for (const s of [v, b]) for (let k = Math.floor((o0 * speed - FADE) / SEG); k <= Math.floor(o1 * speed / SEG); k++) s.add(k);
  if (v.size || b.size) layout = { v, b };
  const semis = plan[d].semis || 0, key = [uid(buf), speed.toFixed(9), semis, layout ? [...v].join() + '/' + [...b].join() : ''].join('|');
  if (!clips.has(key)) clips.set(key, new Clip(key, buf, speed, semis, layout));
  return { d, clip: clips.get(key), origin, o0, o1, bar0, bar1, stems, lanes, vol, gain: 10 ** (clamp(TARGET - loud, -14, 12) / 20) };
}
const covers = (clip, stem) => clip.voices.includes(stem) ? stem : stem === 'music' && clip.voices.length === 4 ? 'rest' : null;
class Prep {
  constructor(plan, A, B, bufs, force, loud) { Object.assign(this, { plan, A, B, spb: 240 / plan.tempo, first: -plan.lead, last: plan.bars + plan.tail }); this.decks = ['a', 'b'].map((d, i) => deckOf(plan, d, i ? B : A, bufs[i], force[d], loud[i])).filter(Boolean); }
  o(k, bar) { return clamp(Math.floor(k.origin + bar * this.spb * SR), k.o0, k.o1); }
  request(bar) { for (const k of this.decks) if (k.o1 > k.o0) k.clip.need(k.o0, k.o1, this.o(k, bar)); this.pieces = new Set(this.decks.flatMap(k => k.clip.path(k.o0, k.o1).map(s => s.p))); }
  check() { for (const p of this.pieces) if (p.error) throw p.error; }
  ahead(bar) { // seconds of finished audio from this bar on, and seconds still to make
    let have = (this.last - bar) * this.spb, todo = 0; this.check();
    for (const k of this.decks) { const o = this.o(k, bar); let end = o; for (const s of k.clip.path(o, k.o1)) { const e = Math.min(s.b, s.p.o0 + s.p.got); end = Math.max(end, e); if (e < s.b) break; } if (end < k.o1) { have = Math.min(have, (end - k.origin) / SR - bar * this.spb); todo += (k.o1 - end) / SR * (k.clip.layout ? 1 : 0); } }
    return { have, todo };
  }
  ready(bar) { const { have, todo } = this.ahead(bar), left = (this.last - bar) * this.spb; return have >= left - 0.01 || have >= Math.max(3, todo ? 1.25 * todo / (splitter.rate || 0.5) : 0); }
  progress() {
    if (splitter.downloading < 1 && this.decks.some(k => k.clip.layout)) return { stage: 'download', p: splitter.downloading };
    const js = new Set([...this.pieces].flatMap(p => p.splits || [])); if ([...js].some(j => !j.done)) return { stage: 'split', p: [...js].filter(j => j.done).length / js.size };
    let n = 0, all = 0; for (const p of this.pieces) { all += p.o1 - p.o0; n += p.got; } return { stage: 'stretch', p: all ? Math.min(1, n / all) : 1 };
  }
}

/* ---------- audio graph, the same for playback and render ---------- */
async function makeBus(ctx) { // master: look-ahead limiter, then out
  const input = new GainNode(ctx, { channelCount: 2, channelCountMode: 'explicit' }); let lim, delay = LOOK / ctx.sampleRate;
  try { await ctx.audioWorklet.addModule(here('worker-limiter.js')); lim = new AudioWorkletNode(ctx, 'surf-limiter', { outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', processorOptions: { ceiling: CEIL } }); }
  catch { lim = new DynamicsCompressorNode(ctx, { threshold: -3, knee: 0, ratio: 20, attack: 0.002, release: 0.1 }); delay = 0.006; }
  input.connect(lim).connect(ctx.destination); return { input, delay };
}
class Run { // one pass over a prepared plan, from bar `from` at context time `t`
  constructor(ctx, bus, prep, { from, t, fadeIn = 0.002, trims, mutes }) {
    Object.assign(this, { ctx, bus, prep, from, t, fadeIn, z: t - from * prep.spb, srcs: new Set(), subs: [], voices: {}, trims: {} }); this.end = this.z + prep.last * prep.spb;
    this.out = new GainNode(ctx, { gain: 0 }); this.out.gain.setValueAtTime(0, t); this.out.gain.linearRampToValueAtTime(1, t + fadeIn); this.out.connect(bus.input);
    this.out.gain.setValueAtTime(1, Math.max(t + fadeIn, this.end - 0.008)); this.out.gain.linearRampToValueAtTime(0, Math.max(t + fadeIn + 0.001, this.end));
    this.echo = null; for (const k of prep.decks) if (k.o1 > k.o0) this.deck(k, trims, mutes);
  }
  time(bar) { return this.z + bar * this.prep.spb; }
  bar(time) { return (time - this.z) / this.prep.spb; }
  sender() { // echo on a 3/4 beat, repeats lose lows and a little top
    if (this.echo) return this.echo; const c = this.ctx, beat = this.prep.spb / 4, inp = new BiquadFilterNode(c, { type: 'highpass', frequency: 260, Q: -3 }), d = new DelayNode(c, { maxDelayTime: 4, delayTime: beat * 0.75 }), fb = new GainNode(c, { gain: 0.58 }), lp = new BiquadFilterNode(c, { type: 'lowpass', frequency: 6500, Q: -3 }), hp = new BiquadFilterNode(c, { type: 'highpass', frequency: 260, Q: -3 }), wet = new GainNode(c, { gain: 0.8 });
    inp.connect(d); d.connect(lp).connect(hp).connect(fb).connect(d); d.connect(wet).connect(this.out); return this.echo = inp;
  }
  deck(k, trims, mutes) {
    const c = this.ctx, L = k.lanes, tOf = b => this.time(b), opt = { end: this.prep.last }, set = (p, pts, o) => schedule(p, pts, tOf, this.from, this.t, { ...opt, ...o });
    const sum = new GainNode(c, { gain: k.gain }), trim = this.trims[k.d] = new GainNode(c, { gain: trims[k.d] }); let node = sum.connect(trim);
    const heads = k.clip.voices.map(name => {
      const g = new GainNode(c), m = new GainNode(c, { gain: mutes[k.d].has(name === 'rest' ? 'music' : name) && covers(k.clip, name === 'rest' ? 'music' : name) ? 0 : 1 });
      const own = k.stems[name === 'rest' ? 'music' : name]; if (own.some(p => p[1] !== 1)) set(g.gain, own); g.connect(m).connect(sum); this.voices[k.d + name] = m; return g;
    });
    // EQ: overall gain follows mid, two steep shelves add the difference for low and high. Everything at 0 dB is an exact pass-through.
    const eq = [L.low, L.mid, L.high].map(x => lane(x, 0)), bend = eq.flatMap(x => crossings(x, -10)), moves = eq.map(x => x.some(p => p[1] !== 0));
    if (moves.some(Boolean)) {
      if (moves[1]) { const g = new GainNode(c); set(g.gain, combine([eq[1]], m => 10 ** (deep(m) / 20), bend), { log: true, jump: 0.008 }); node = node.connect(g); }
      for (const [type, i, f] of [['lowshelf', 0, 180], ['highshelf', 2, 3200]]) if (moves[1] || moves[i]) for (let n = 0; n < 2; n++) { const q = new BiquadFilterNode(c, { type, frequency: f }); set(q.gain, combine([eq[i], eq[1]], (x, m) => (deep(x) - deep(m)) / 2, bend), { jump: 0.008 }); node = node.connect(q); }
    }
    for (const [type, pts, idle, lo, hi] of [['highpass', L.hp, f => f <= 21, 10, 18000], ['lowpass', L.lp, f => f >= 19500, 40, 21000]]) {
      if (!pts?.length || pts.every(p => idle(p[1]))) continue; const safe = lane(pts, lo).map(([b, f]) => [b, idle(f) ? (type === 'highpass' ? lo : hi) : clamp(f, lo, hi)]);
      for (const Q of [-5.33, 2.32]) { const q = new BiquadFilterNode(c, { type, Q }); set(q.frequency, safe, { log: true, jump: 0.012 }); node = node.connect(q); } // 24 dB per octave
    }
    const vol = new GainNode(c); set(vol.gain, k.vol); node.connect(vol).connect(this.out);
    if (L.echo?.some(p => p[1] > 0)) { const send = new GainNode(c); set(send.gain, lane(L.echo, 0)); vol.connect(send).connect(this.sender()); }
    const base = Math.round(this.z * SR) - Math.round(k.origin); // context sample where output sample 0 of this deck would play
    for (const s of k.clip.path(this.prep.o(k, this.from), k.o1)) {
      const { p, a, b } = s, ins = heads.map(h => { if (!s.fin && !s.fout) return h; const g = new GainNode(c), T = o => Math.max(this.t, (base + o) / SR); if (s.fin) { g.gain.setValueAtTime(0, T(a)); g.gain.linearRampToValueAtTime(1, T(a + JOIN) + 1e-6); } if (s.fout) { g.gain.setValueAtTime(1, Math.max(T(b - JOIN), s.fin ? T(a + JOIN) + 2e-6 : 0)); g.gain.linearRampToValueAtTime(0, T(b) + 3e-6); } g.connect(h); return g; });
      const play = (bufs, o, n) => { // starts one chunk on its exact sample; joins late if it arrives late
        const x0 = Math.max(a, o), x1 = Math.min(b, o + n); if (x1 <= x0) return; let when = (base + x0) / SR, off = x0 - o; const soon = Math.max(this.t - 1e-4, c.currentTime + (c instanceof OfflineAudioContext ? 0 : 0.004));
        if (when < soon) { const miss = Math.ceil((soon - when) * SR); when += miss / SR; off += miss; } if (off >= x1 - o) return;
        bufs.forEach((buf, i) => { const q = new AudioBufferSourceNode(c, { buffer: buf }); q.connect(ins[i]); q.start(when, off / SR, (x1 - o - off) / SR); this.srcs.add(q); q.onended = () => { this.srcs.delete(q); q.disconnect(); }; });
      };
      if (p.direct) play([p.direct], 0, p.o1); else { for (const x of p.chunks) play(x.bufs, x.o, x.n); if (!p.done) { const f = x => play(x.bufs, x.o, x.n); p.on.add(f); this.subs.push(() => p.on.delete(f)); } }
    }
  }
  kill(t, fade) { // fades out and frees everything
    if (this.dead) return; this.dead = true; this.stopAt = t; const g = this.out.gain, now = this.ctx.currentTime;
    if (t <= this.t) this.out.disconnect(); else { const v = clamp((t - this.t) / this.fadeIn, 0, 1); g.cancelScheduledValues(t); if (v < 1) g.linearRampToValueAtTime(v, t); g.setValueAtTime(v, t); g.linearRampToValueAtTime(0, t + fade); }
    for (const f of this.subs) f(); for (const s of this.srcs) try { s.stop(t + fade); } catch {} setTimeout(() => { this.out.disconnect(); this.srcs.clear(); }, (t + fade - now) * 1000 + 200);
  }
}

/* ---------- public ---------- */
export class Mixer {
  constructor(ctx) { this._ctx = ctx || null; this._gen = 0; this._pgen = 0; this._runs = []; this._trim = { a: 1, b: 1 }; this._mute = { a: new Set(), b: new Set() }; this._force = { a: new Set(), b: new Set() }; this._state = 'idle'; this._at = null; this.prep = null; this.onend = null; this.onstate = null; this.loop = false; }
  get context() { return this._ctx ||= new AudioContext({ sampleRate: SR, latencyHint: 'interactive' }); }
  /** Call inside a click or key handler if the first play() may come later than that. */
  unlock() { const c = this.context; if (c.state !== 'running') c.resume().catch(() => {}); this._bus ||= makeBus(c); return this._bus; }
  _set(s) { if (s !== this._state) { this._state = s; this.onstate?.(s); } }
  get state() { return this._state; }
  get playing() { return this._state === 'playing' || this._state === 'loading'; }
  get plan() { return this.prep?.plan || null; }
  get _run() { return this._runs.at(-1); }
  _heard() { // context time that is leaving the speakers now
    const c = this._ctx; let t = c.currentTime - (c.outputLatency || c.baseLatency || 0);
    try { const s = c.getOutputTimestamp(), g = s.contextTime + (performance.now() - s.performanceTime) / 1000; if (s.performanceTime > 0 && g <= c.currentTime && g > c.currentTime - 0.6) t = g; } catch {}
    return t - (this._delay || 0);
  }
  get bar() {
    if (this._state !== 'playing' || !this._runs.length) return this._at ?? (this.prep ? this.prep.first : 0);
    const t = this._heard(); let r = this._runs.find(x => x.t <= t + 0.002 && (!x.dead || t < x.stopAt)) || this._runs[0]; for (const x of this._runs) if (x.t <= t + 0.002) r = x;
    return clamp(r.bar(t), r.from, r.prep.last);
  }
  async _make(plan, A, B, from, onProgress, gen, full) {
    const live = gen !== null, dead = () => live && gen !== this._gen, bufs = await Promise.all([at44(A.buffer), at44(B.buffer)]); if (dead()) throw aborted();
    const loud = [await loudOf(bufs[0]), await loudOf(bufs[1])]; if (dead()) throw aborted();
    const bar = from ?? -plan.lead, prep = new Prep(plan, A, B, bufs, this._force, loud); prep.request(clamp(bar, prep.first, prep.last)); if (live) this._next = prep; else (this._extra ||= new Set()).add(prep); this._tidy(); let shown = 0;
    const tell = () => { const n = performance.now(); if (onProgress && n - shown > 60) { shown = n; onProgress(prep.progress()); } };
    const watch = setInterval(changed, 250);
    try { await until(() => { if (dead()) throw aborted(); tell(); const { have } = prep.ahead(prep.first); return full ? have >= (prep.last - prep.first) * prep.spb - 0.01 : prep.ready(clamp(bar, prep.first, prep.last)); }); } finally { clearInterval(watch); }
    onProgress?.({ stage: 'stretch', p: 1 }); return prep;
  }
  _tidy() { // stops work nobody waits for any more and keeps memory bounded
    const keep = [this.prep, this._next, ...(this._extra || []), ...this._runs.map(r => r.prep)].filter(Boolean), pieces = new Set(keep.flatMap(p => [...p.pieces])), used = new Set(keep.flatMap(p => p.decks.map(k => k.clip))), splits = new Set([...pieces].flatMap(p => p.splits || []));
    for (const c of clips.values()) for (const p of [...c.pieces]) if (!p.done && !pieces.has(p)) c.cancel(p);
    for (const j of [...splitter.queue]) if (!splits.has(j)) splitter.drop(j, aborted());
    const free = (items, bytes, busy, drop, max) => { let sum = items.reduce((s, x) => s + bytes(x), 0); for (const x of items.filter(x => !busy(x)).sort((a, b) => a.used - b.used)) { if (sum <= max) break; sum -= bytes(x); drop(x); } };
    free([...clips.values()], c => c.bytes, c => used.has(c), c => clips.delete(c.key), LIMIT * 0.6); free([...splitter.cache.values()].filter(j => j.done), j => splitter.bytes(j), j => splits.has(j), j => splitter.cache.delete(j.key), LIMIT * 0.4);
  }
  _reset(plan, A, B) { const p = this._want; if (!p || p.id !== plan.id || p.A !== A.buffer || p.B !== B.buffer) for (const d of ['a', 'b']) { this._mute[d].clear(); this._force[d].clear(); } this._want = { id: plan.id, A: A.buffer, B: B.buffer }; }
  /** Gets a plan ready to play. Resolves as soon as playback can start safely; the rest keeps coming while it plays. opts.from: bar to be ready at first. */
  async prepare(plan, A, B, onProgress, opts = {}) {
    if (this._ctx || globalThis.navigator?.userActivation?.isActive) this.unlock(); this._reset(plan, A, B); const gen = ++this._gen; if (this._run && this._runs.every(r => r.dead)) this._runs = [];
    try { const p = await this._make(plan, A, B, opts.from ?? this._at ?? undefined, onProgress, gen); this.prep = p; this._next = null; this._tidy(); return plan; }
    catch (e) { if (gen === this._gen) this._next = null; throw e; }
  }
  async _start(prep, bar, fade, preroll = 0) {
    const c = this.context; if (c.state !== 'running') c.resume().catch(() => {}); const me = ++this._pgen, bus = await this.unlock(); this._delay = bus.delay; if (me !== this._pgen) return false;
    const target = () => typeof bar === 'function' ? bar() : bar;
    if (!prep.ready(target())) { if (!this._run || this._run.dead) { this._at = target(); this._set('loading'); } prep.request(target()); await until(() => { if (me !== this._pgen) return true; return prep.ready(target()); }); if (me !== this._pgen) return false; }
    const old = this._runs.filter(r => !r.dead), t = Math.ceil((c.currentTime + 0.05) * SR) / SR; let b = typeof bar === 'function' ? bar(t) : bar; b = clamp(b, prep.first, prep.last - 0.05);
    const r = new Run(c, bus, prep, { from: b, t, fadeIn: fade, trims: this._trim, mutes: this._mute }); for (const o of old) o.kill(t, fade); this._runs = [...this._runs.slice(-2), r]; this._at = null; this._set('playing');
    clearInterval(this._timer); this._timer = setInterval(() => this._tick(), 40); return true;
  }
  /** Starts, or jumps while playing. Without a bar: resumes after pause(), otherwise from the start of the preview. */
  async play(fromBar) { if (!this.prep) throw new Error('Nothing is prepared yet'); const p = this.prep; return this._start(p, clamp(fromBar ?? this._at ?? p.first, p.first, p.last), this._run && !this._run.dead ? 0.02 : 0.002); }
  _tick() {
    const r = this._run; if (!r || r.dead) return; const c = this._ctx, now = c.currentTime;
    if (this.loop && r.end - now < 1.3 && r.prep.ready(r.prep.first)) { const n = new Run(c, { input: r.bus.input }, r.prep, { from: r.prep.first, t: Math.max(r.end, now + 0.01), fadeIn: 0.004, trims: this._trim, mutes: this._mute }); this._runs = [...this._runs.slice(-2), n]; }
    else if (this._heard() >= r.end) { this._finish(); this._set('stopped'); this.onend?.(); }
  }
  _finish() { clearInterval(this._timer); this._pgen++; for (const r of this._runs) r.kill(Math.max(this._ctx?.currentTime || 0, 0) + 0.003, 0.015); this._runs = []; this._at = null; }
  pause() { if (!this.playing) return; const b = this.bar; this._finish(); this._at = b; this._set('paused'); }
  stop() { this._finish(); this._set('stopped'); }
  /** Changes to another take. While playing: keeps the bar, crossfades in 20 ms once it is ready. opts.tracks: [A, B] if they change too. */
  async swap(plan, onProgress, opts = {}) {
    const [A, B] = opts.tracks || [this._next?.A || this.prep?.A, this._next?.B || this.prep?.B]; if (!A) throw new Error('Nothing is prepared yet');
    this._reset(plan, A, B); return this._swap(plan, A, B, onProgress);
  }
  async _swap(plan, A, B, onProgress) {
    const gen = ++this._gen, live = this._state === 'playing', from = live ? clamp(this.bar + 0.1, -plan.lead, plan.bars + plan.tail) : this._at ?? undefined; let p;
    try { p = await this._make(plan, A, B, from, onProgress, gen); } catch (e) { if (gen === this._gen) this._next = null; throw e; }
    this.prep = p; this._next = null; const wasLoading = this._state === 'loading';
    if (this._state === 'playing') { // what the listener would hear at the moment of the change, on the same bar
      const last = this.bar; await this._start(p, t => { const r = this._runs.filter(x => !x.dead)[0]; const b = r ? (t ? r.bar(t) : this.bar) : last; return b >= p.last - 0.5 ? Math.max(p.first, p.last - 1) : b; }, 0.02);
    } else if (wasLoading) await this.play(this._at ?? undefined); else if (this._at !== null) this._at = clamp(this._at, p.first, p.last);
    this._tidy(); return plan;
  }
  setTrim(d, gain) { this._trim[d] = gain; for (const r of this._runs) r.trims[d]?.gain.setTargetAtTime(gain, this._ctx.currentTime, 0.012); }
  /** Turns one stem on or off. If this stem was not split for this plan yet, it is split now and the promise resolves when it is heard. */
  async setStem(d, stem, on, onProgress) {
    if (!STEMS.includes(stem)) throw new Error('Unknown stem ' + stem); on ? this._mute[d].delete(stem) : this._mute[d].add(stem);
    const known = r => { const k = r.prep.decks.find(x => x.d === d); return !k || covers(k.clip, stem); }, apply = () => { for (const r of this._runs) for (const s of STEMS) { const k = r.prep.decks.find(x => x.d === d), v = k && covers(k.clip, s), g = v && r.voices[d + v]; if (g) g.gain.setTargetAtTime(this._mute[d].has(s) ? 0 : 1, this._ctx.currentTime, 0.006); } };
    if (this.prep && !on && !known({ prep: this.prep })) { this._force[d].add(stem); try { await this._swap(this.prep.plan, this.prep.A, this.prep.B, onProgress); } catch (e) { if (e.name !== 'AbortError') { this._mute[d].delete(stem); this._force[d].delete(stem); } throw e; } }
    apply();
  }
  setLoop(on) { this.loop = !!on; const r = this._run; if (!on && r && this._ctx && r.t > this._ctx.currentTime) { r.kill(this._ctx.currentTime, 0); this._runs.pop(); } }
  /** The whole preview as an AudioBuffer, through the same graph as playback, with the current trims and stem mutes. */
  async render(plan, A, B, onProgress) {
    const prep = await this._make(plan, A, B, undefined, onProgress, null, true);
    try {
      const n = Math.round((prep.last - prep.first) * prep.spb * SR), c = new OfflineAudioContext(2, n + LOOK, SR), bus = await makeBus(c); new Run(c, bus, prep, { from: prep.first, t: 0, trims: this._trim, mutes: this._mute });
      const poll = setInterval(() => onProgress?.({ stage: 'render', p: Math.min(1, c.currentTime * SR / n) }), 100); let r; try { r = await c.startRendering(); } finally { clearInterval(poll); }
      const out = new AudioBuffer({ length: n, numberOfChannels: 2, sampleRate: SR }), skip = Math.round(bus.delay * SR); for (let i = 0; i < 2; i++) out.copyToChannel(r.getChannelData(i).subarray(skip, skip + n), i); return out;
    } finally { this._extra.delete(prep); this._tidy(); }
  }
  toMp3(buffer, onProgress, kbps = 256) {
    return new Promise((ok, no) => {
      const w = new Worker(here('worker-mp3.js')), l = buffer.getChannelData(0).slice(), r = buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1)).slice(), end = f => x => { w.terminate(); f(x); };
      w.onmessage = e => e.data.blob ? end(ok)(e.data.blob) : e.data.error ? end(no)(new Error(e.data.error)) : onProgress?.({ stage: 'mp3', p: e.data.p }); w.onerror = e => end(no)(new Error(e.message || 'MP3 worker failed')); w.postMessage({ id: 1, l, r, rate: buffer.sampleRate, kbps }, [l.buffer, r.buffer]);
    });
  }
}
export const _test = { schedule, combine, deep, clips, splitter, Run, makeBus, lane, loudOf };
