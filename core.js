/* SURF state: library, sets, saving on this device, reading files, analysis and playback. */
const $ = id => document.getElementById(id), E = SurfEngine(), M = SurfMatch(E);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const S = { tracks: [], sets: [], set: null, cur: null, prefs: {}, lab: {} };
let undoList = [], nextId = Date.now();
const files = new Map(), pcm = new Map(), decoded = new Map();
let sayTimer; const say = (t, ms) => { $('say').textContent = t; $('say').hidden = !t; clearTimeout(sayTimer); if (t) sayTimer = setTimeout(() => { $('say').hidden = true; }, ms || 9000); };
const { code, ready } = M;
const byId = id => S.tracks.find(t => t.id == id), curSet = () => S.sets.find(s => s.id === S.set) || S.sets[0];
const setTracks = s => (s || curSet()).ids.map(byId).filter(Boolean);
const hue = c => `hsl(${(parseInt(c) * 30 + 130) % 360} 52% ${c.endsWith('A') ? 66 : 74}%)`;
const fmt = b => b == null || b === '' ? '–' : String(Math.round(b * 10) / 10);
const time = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const chip = t => `<span class="chip" ${code(t) ? `style="background:${hue(code(t))}"` : ''}>${code(t) || '?'}</span>`;
const word = m => `<b class="${m.word}">${m.word}</b>`;
const table = {}; for (let k = 0; k < 24; k++) table[E.camelot(k % 12, k > 11)] = { tonic: k % 12, minor: k > 11 };
const find = c => table[String(c).toUpperCase()];
const plain = s => String(s).toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '').replace(/^\d+[\s._-]+(?=\D)/, '').replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// ---------- Saving on this device ----------
const db = new Promise(res => { try { const r = indexedDB.open('surf', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = r.onblocked = () => res(null); } catch { res(null); } });
async function kv(mode, fn) { const d = await db; if (!d) return null; return new Promise(res => { try { const tx = d.transaction('kv', mode), r = fn(tx.objectStore('kv')); tx.oncomplete = () => res(r.result ?? true); tx.onerror = tx.onabort = () => res(null); } catch { res(null); } }); }
let saveTimer; const saved = [];
const pack = t => { const { busy, ...x } = t; return x; };
function save(now) {
  clearTimeout(saveTimer);
  const go = () => { kv('readwrite', o => o.put({ v: 2, tracks: S.tracks.map(pack), sets: S.sets, set: S.set, cur: S.cur, prefs: S.prefs, lab: S.lab }, 'state')); for (const f of saved) f(); };
  if (now === true) go(); else saveTimer = setTimeout(go, 300);
}
const keep = () => { undoList.push({ t: S.tracks.map(t => [t, pack(t)]), sets: structuredClone(S.sets), set: S.set }); if (undoList.length > 30) undoList.shift(); };
function undo() {
  const u = undoList.pop(); if (!u) return;
  S.tracks = u.t.map(([t, old]) => { if (!t.busy) { for (const k in t) if (!(k in old)) delete t[k]; Object.assign(t, old); } return t; });
  S.sets = u.sets; S.set = u.set; changed();
}
const touch = t => { t.at = Date.now(); };
let drawing; function changed() { save(); if (!drawing) { drawing = true; queueMicrotask(() => { drawing = false; drawAll(); }); } }

// ---------- Workers ----------
function maker(src) {
  let w = null, no = 0; const wait = new Map();
  return (msg, move = [], tell) => new Promise((ok, bad) => {
    if (!w) {
      w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      w.onmessage = e => { const q = wait.get(e.data.id); if (!q) return; if (e.data.tell) return q[2]?.(...e.data.tell); wait.delete(e.data.id); e.data.err ? q[1](new Error(e.data.err)) : q[0](e.data.r); };
      w.onerror = () => { for (const q of wait.values()) q[1](new Error('worker')); wait.clear(); w = null; };
    }
    wait.set(++no, [ok, bad, tell]); w.postMessage({ id: no, ...msg }, move);
  });
}
const base = JSON.stringify(document.baseURI);
const think = maker(`const E=(${SurfEngine})(),D=(${SurfDSP})();const surfSynth=${surfSynth};let lame;onmessage=e=>{const m=e.data,id=m.id;try{let r,move=[];
if(m.do==='analyze')r={r:E.analyze(m.x)};else if(m.do==='sample'){const x=surfSynth(m.spec,E.SR,28);r={r:E.analyze(x),x};move=[x.buffer]}
else if(m.do==='synth'){const x=surfSynth(m.spec,44100,28);r=[x,x.slice()];move=[x.buffer,r[1].buffer]}
else if(m.do==='fit'){r=D.fit(m.ch,m.speed,m.semis,m.len);move=r.map(c=>c.buffer)}
else if(m.do==='mp3'){if(!lame){importScripts(new URL('ml/lame.min.js',${base}));lame=1}r=D.mp3(m.ch,m.rate)}
postMessage({id,r},[...new Set(move)])}catch(q){postMessage({id,err:String(q&&q.message||q)})}}`);
const splitter = maker(`const X=(${SurfStems})(${base});let line=Promise.resolve();onmessage=e=>{const{id,L,R,kind}=e.data;line=line.then(async()=>{try{const r=await X(L,R,(...t)=>postMessage({id,tell:t}),kind);postMessage({id,r},r.map(c=>c.buffer))}catch(q){postMessage({id,err:String(q&&q.message||q)})}})}`);

// ---------- Reading audio ----------
async function fileOf(t) {
  let f = files.get(t.id); if (!f) { f = await kv('readonly', s => s.get('file:' + t.id)); if (f instanceof Blob) files.set(t.id, f); else throw new Error('nofile'); }
  return f;
}
async function readMono(file) {
  const b = await new OfflineAudioContext(1, 1, E.SR).decodeAudioData(await file.arrayBuffer()), x = new Float32Array(b.length), c = b.numberOfChannels;
  for (let k = 0; k < c; k++) { const d = b.getChannelData(k); for (let i = 0; i < x.length; i++) x[i] += d[i] / c; }
  return x;
}
async function stereo(t) { // [left, right] at 44100 Hz
  if (t.sample) return think({ do: 'synth', spec: SURF_SAMPLES[t.sample - 1] });
  const b = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(await (await fileOf(t)).arrayBuffer());
  return [b.getChannelData(0).slice(), b.getChannelData(b.numberOfChannels > 1 ? 1 : 0).slice()];
}
const NOFILE = 'The audio for that track is not on this device. Add its file to use it.';
let queue = Promise.resolve();
function analyzeLater(t, f) {
  t.busy = true; t.err = '';
  queue = queue.then(async () => {
    if (!byId(t.id)) return;
    try {
      const x = await readMono(f), sec = x.length / E.SR;
      if (sec > 1500) throw new Error('long'); if (sec < 5) throw new Error('short');
      const old = t.fixed && { bpm: t.bpm, tonic: t.tonic, minor: t.minor }, r = (await think({ do: 'analyze', x }, [x.buffer])).r;
      Object.assign(t, r, old || {}, { wait: false, web: null }); touch(t);
      if (!ready(t)) t.err = 'No clear beat or key found. Type them in.';
      if (byId(t.id) && !await kv('readwrite', s => s.put(f, 'file:' + t.id))) say('Results are saved, but this browser would not keep the audio itself. Add the file again next time to play it.');
    } catch (e) { t.err = e.message === 'long' ? 'Longer than 25 minutes. Add single tracks, not full mixes.' : e.message === 'short' ? 'Too short to analyze.' : 'This browser can’t read that file. Try an MP3 or WAV version.'; if (!t.v) t.wait = true; }
    t.busy = false; if (S.cur == null || byId(S.cur)?.sample) S.cur = t.id;
    const left = S.tracks.filter(t => t.busy).length; say(left ? `Listening to your tracks, ${left} left.` : 'All tracks analyzed.', left ? 60000 : 5000); changed();
  });
}
function addFiles(list, target, extra) {
  const all = [...list], lists = all.filter(f => /\.(csv|tsv|txt|xml|json)$/i.test(f.name)), good = all.filter(f => !lists.includes(f) && (/^audio\//.test(f.type) || /\.(mp3|wav|flac|aiff?|m4a|ogg)$/i.test(f.name)));
  for (const f of lists) importList(f);
  if (!good.length) { if (!lists.length) say('Those files are not audio. Add MP3 or WAV files.'); return []; }
  keep(); const out = [];
  for (const f of good) {
    const p = plain(f.name);
    let t = target || S.tracks.find(t => !t.busy && !t.sample && (t.wait || !files.has(t.id)) && p && (plain(t.title) === p || t.wait && plain(t.title).length > 5 && p.includes(plain(t.title)) || t.wait && t.song && p.includes(plain(t.song)) && p.includes(plain(t.artist || '').split(' ')[0])));
    if (!t) { t = { id: ++nextId, title: f.name.replace(/\.[a-z0-9]{2,4}$/i, ''), added: Date.now(), ...extra }; S.tracks.push(t); if (!extra) curSet().ids.push(t.id); }
    t.file = f.name; files.set(t.id, f); decoded.delete(t.id); kv('readwrite', s => s.delete('stem:' + t.id)); analyzeLater(t, f); out.push(t);
  }
  say(`Listening to your tracks, ${S.tracks.filter(t => t.busy).length} left.`, 60000); changed(); return out;
}

// ---------- Playback ----------
let ac, live = null, tick, playNo = 0, heads = [];
function wake() { ac = ac || new (window.AudioContext || window.webkitAudioContext)(); ac.resume().catch(() => {}); return ac; }
async function audio(t) {
  if (decoded.has(t.id)) return decoded.get(t.id);
  let b;
  if (t.sample) { const ch = await stereo(t); b = ac.createBuffer(1, ch[0].length, 44100); b.copyToChannel(ch[0], 0); } else b = await ac.decodeAudioData(await (await fileOf(t)).arrayBuffer());
  decoded.set(t.id, b); if (decoded.size > 3) decoded.delete(decoded.keys().next().value); return b;
}
function stop() { playNo++; if (live) for (const s of live.src) try { s.stop(); } catch {} live = null; cancelAnimationFrame(tick); $('player').hidden = true; for (const h of heads) h(null, 0); }
function run(info) { // info: {src, t0, total, loop, at(p)}
  live = info; $('player').hidden = false;
  const step = () => { if (live !== info) return; let p = (ac.currentTime - info.t0) / info.total; if (info.loop && p > 0) p %= 1; $('prog').value = Math.max(0, Math.min(1, p)); for (const h of heads) h(info, Math.max(0, p)); if (p >= 1) return stop(); tick = requestAnimationFrame(step); }; step();
}
const loading = t => { $('player').hidden = false; $('now').textContent = t; $('prog').value = 0; };
async function start(kind, a, b, shift = 0, from = 0) {
  stop(); const me = playNo; wake(); loading('Loading audio…'); $('half').hidden = $('one').hidden = kind === 'solo';
  let A, B; try { A = await audio(a); B = b && await audio(b); } catch { if (me === playNo) { stop(); say(NOFILE); } return; }
  if (me !== playNo) return;
  const t0 = ac.currentTime + 0.1, src = [], out = ac.createDynamicsCompressor(); out.threshold.value = -6; out.ratio.value = 8; out.connect(ac.destination);
  const deck = (buf, at, off, rate, len) => { const s = ac.createBufferSource(), low = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = buf; s.playbackRate.value = rate; low.type = 'lowshelf'; low.frequency.value = 180; s.connect(low).connect(g).connect(kind === 'solo' ? ac.destination : out); s.start(at, Math.max(0, off), len * rate); src.push(s); return { g: g.gain, low: low.gain }; };
  if (kind === 'solo') { const total = A.duration - from; deck(A, t0, from, 1, total).g.value = 0.9; $('now').textContent = `${a.title}: ${fmt(a.bpm)} BPM, ${code(a) || 'key unknown'}`; return run({ kind, a, src, t0, total, from, dur: A.duration }); }
  const m = M.transition(a, b), beat = 60 / a.bpm, own = 60 / b.bpm, unit = m.mult === 2 ? 0.5 : m.mult === 0.5 ? 2 : 1, layer = kind === 'layer', lead = layer ? 0 : 8, both = layer ? 32 : 16, tail = layer ? 0 : 12;
  const grid = (t, d, i, step) => (t.beat || 0) + ((t.bar || 0) + 8 * i) * step, P = t => t.parts?.length || 0;
  const iA = Math.max(0, Math.min(P(a) - 4, Math.floor(P(a) * 0.65))), loudB = (b.parts || []).findIndex(p => p[0] > 85), iB = Math.max(0, Math.min(P(b) - 4, loudB));
  const offA = grid(a, A.duration, iA & ~1, beat), offB = grid(b, B.duration, iB & ~1, own) + shift * own * unit, total = (lead + both + tail) * beat;
  const p = deck(A, t0, offA, 1, (lead + both) * beat), q = deck(B, t0 + lead * beat, offB, m.rate, (both + tail) * beat), s = t0 + lead * beat, mid = s + both / 2 * beat, e = s + both * beat;
  if (layer) p.g.value = q.g.value = 0.6;
  else { p.g.setValueAtTime(0.8, t0); p.g.setValueAtTime(0.8, mid); p.g.linearRampToValueAtTime(0, e); q.g.setValueAtTime(0, t0); q.g.setValueAtTime(0, s); q.g.linearRampToValueAtTime(0.8, mid); q.low.setValueAtTime(-24, t0); q.low.setValueAtTime(-24, mid - 0.05); q.low.linearRampToValueAtTime(0, mid); p.low.setValueAtTime(0, mid - 0.05); p.low.linearRampToValueAtTime(-24, mid); }
  $('now').textContent = `${layer ? 'Layering' : 'Blending'} ${a.title} ${layer ? 'with' : 'into'} ${b.title}`; run({ kind, a, b, shift, src, t0, total });
}

// ---------- Vocals ----------
const stems = new Map(), splitting = new Map();
const to16 = c => { const o = new Int16Array(c.length); for (let i = 0; i < c.length; i++) o[i] = Math.max(-1, Math.min(1, c[i])) * 32767; return o; };
// Loudness of the voice in every eight-beat part, and overall as a share of the song
function measureVoice(t, mix, voc) {
  const T = 60 / (t.bpm || 120) * 44100, from = ((t.beat || 0) * 44100 + (t.bar || 0) * T) | 0, out = []; let sv = 0, sm = 0;
  for (let a = from; a < mix[0].length; a += 8 * T) { let v = 0, m = 0; const z = Math.min(mix[0].length, a + 8 * T); for (let i = a | 0; i < z; i += 7) { v += voc[0][i] ** 2; m += mix[0][i] ** 2; } sv += v; sm += m; out.push([v, m]); }
  const top = Math.max(...out.map(o => o[0]), 1e-9); t.voice = out.map(o => o[1] && o[0] / o[1] > 0.01 ? Math.round(100 * Math.sqrt(o[0] / top)) : 0); t.vox = Math.round(100 * Math.sqrt(sv / (sm || 1)));
}
async function getStems(t, tell) { // {mix, voc}
  if (stems.has(t.id)) return stems.get(t.id);
  if (splitting.has(t.id)) return splitting.get(t.id);
  const job = (async () => {
    const mix = await stereo(t), old = await kv('readonly', s => s.get('stem:' + t.id)); let voc;
    if (old?.l?.length === mix[0].length) voc = [old.l, old.r].map(c => Float32Array.from(c, v => v / 32767));
    else { const L = mix[0].slice(), R = mix[1].slice(); voc = await splitter({ L, R }, [L.buffer, R.buffer], tell); await kv('readwrite', s => s.put({ l: to16(voc[0]), r: to16(voc[1]) }, 'stem:' + t.id)); measureVoice(t, mix, voc); touch(t); save(); }
    if (!t.voice) measureVoice(t, mix, voc);
    const r = { mix, voc }; stems.set(t.id, r); while (stems.size > 2) stems.delete(stems.keys().next().value); return r;
  })();
  splitting.set(t.id, job); try { return await job; } finally { splitting.delete(t.id); }
}
// Drums and bass of a short piece that has no vocals in it. Only the piece a mashup needs is split, so nothing is stored.
const bands = new Map();
async function getBand(name, ins, tell) { // {d, b, m}: drums, bass, and everything else, each [left, right]
  if (bands.has(name)) return bands.get(name);
  const L = ins[0].slice(), R = ins[1].slice(), o = await splitter({ L, R, kind: 'band' }, [L.buffer, R.buffer], tell), d = o.slice(0, 2), b = o.slice(2);
  const r = { d, b, m: ins.map((c, k) => c.map((v, i) => v - d[k][i] - b[k][i])) }; bands.set(name, r); while (bands.size > 2) bands.delete(bands.keys().next().value); return r;
}
// Two plain words from what was measured: how busy and loud, and how much treble. No word means in between.
const moodOf = t => t.balance?.length === 6 && t.energy ? [t.energy <= 4 ? 'calm' : t.energy >= 8 ? 'driving' : '', (t.balance[4] + t.balance[5]) / 2 < 55 ? 'dark' : (t.balance[4] + t.balance[5]) / 2 > 76 ? 'bright' : ''].filter(Boolean) : [];
const labelsOf = t => [...new Set([...(t.tags || []), ...(t.genre || []), ...moodOf(t)])];
// Quick check of two short pieces, to know whether a track has singing at all
async function quickVoice(t, tell) {
  const mix = await stereo(t), n = mix[0].length, W = Math.min(n, 44100 * 11), cut = f => { const a = Math.max(0, Math.min(n - W, Math.round(n * f))); return mix.map(c => c.slice(a, a + W)); }; let v = 0, m = 0;
  for (const f of n > W * 2 ? [0.3, 0.6] : [0]) { const c = cut(f), k = c.map(x => x.slice()), r = await splitter({ L: k[0], R: k[1] }, k.map(x => x.buffer), tell); for (let i = 0; i < W; i += 5) { v += r[0][i] ** 2; m += c[0][i] ** 2; } }
  t.vox = Math.round(100 * Math.sqrt(v / (m || 1))); touch(t);
}
