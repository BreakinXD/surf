/* Mashup lab: splits two songs, lines them up, plays, saves. */
{
const D = { a: null, b: null, sa: 0, sb: 0, len: 32, bpm: 0, shift: 0, nudge: 0, vol: { av: 1, ai: 0, bv: 0, bi: 0.9, ad: 0, ab: 0, am: 0, bd: 0.9, bb: 0.9, bm: 0.9 }, spot: 0, fine: false };
let L = S.lab, made = null, making = 0, spots = [], timer;
const MODES = { 'Vocals over beat': [1, 0, 0, 0.9], 'Both songs, full': [0.7, 0.7, 0.7, 0.7], 'Two beats, no vocals': [0, 0.75, 0, 0.75], 'Only vocals': [1, 0, 0.9, 0] };
const KEYS = ['av', 'ai', 'bv', 'bi'], FINE = ['av', 'ad', 'ab', 'am', 'bv', 'bd', 'bb', 'bm'], keys = () => L.fine ? FINE : KEYS;
const FMODES = { 'Vocals over beat': [1, 0, 0, 0, 0, 0.9, 0.9, 0.9], 'Vocals and melody over drums and bass': [1, 0, 0, 0.85, 0, 0.9, 0.9, 0], 'Vocals over drums and bass': [1, 0, 0, 0, 0, 0.9, 0.9, 0], 'Swap only the drums': [1, 0, 0.9, 0.9, 0, 0.9, 0, 0], 'Both drums, one bass': [0, 0.7, 0, 0, 0, 0.7, 0.9, 0.7] }, modes = () => L.fine ? FMODES : MODES;
const NAMES = { v: 'Vocals', i: 'Beat', d: 'Drums', b: 'Bass', m: 'Melody' };
const mult = (t, target) => [1, 2, 0.5].reduce((m, k) => Math.abs(Math.log(target / (t.bpm * k))) < Math.abs(Math.log(target / (t.bpm * m))) ? k : m, 1);
const beatsOf = t => Math.max(0, Math.floor((t.seconds - (t.beat || 0)) * t.bpm / 60) - (t.bar || 0));
const need = t => L.len / mult(t, L.bpm); // beats of the song that fill the mashup
function pick(a, b, fresh) {
  stop(); const p = M.mashup(a, b); L.a = a.id; L.b = b.id; made = null; spots = []; L.spot = 0;
  L.bpm = Math.round(b.bpm * 10) / 10; L.shift = p ? p.shift : 0; L.nudge = 0; if (fresh || !L.vol) L.vol = { ...D.vol }; L.len = L.len || 32; L.sa = L.sb = 0;
}
// Places where the voice is busy in one song and the beat is strong, with fitting notes, in the other
function findSpots(a, b) {
  const na = Math.max(1, Math.round(need(a) / 8)), nb = Math.max(1, Math.round(need(b) / 8)), mean = (l, i, n) => { let s = 0, c = 0; for (let k = i; k < i + n && k < l.length; k++) { s += l[k]; c++; } return c ? s / n : 0; };
  const sum = (h, i, n) => { const o = Array(12).fill(0); for (let k = i; k < i + n && k < h.length; k++) for (let j = 0; j < 12; j++) o[j] += h[k][j]; return o; };
  const va = a.voice || [], pb = (b.parts || []).map((p, i) => p[0] * 0.5 + p[1] * 0.5 - (b.voice?.[i] || 0) * 0.15), A = [], B = [];
  for (let i = 0; i === 0 || i + na <= (a.parts || []).length; i += 2) A.push([mean(va, i, na), i]); for (let i = 0; i === 0 || i + nb <= pb.length; i += 2) B.push([mean(pb, i, nb), i]);
  A.sort((x, y) => y[0] - x[0]); B.sort((x, y) => y[0] - x[0]); const out = [];
  for (const [v, i] of A.slice(0, 5)) for (const [w, j] of B.slice(0, 6)) out.push({ sa: i * 8, sb: j * 8, s: v * 0.5 + w * 0.4 + 45 * (a.harm?.length && b.harm?.length ? M.corr(sum(a.harm, i, na), sum(b.harm, j, nb), L.shift) : 0) });
  out.sort((x, y) => y.s - x.s); const seen = []; return out.filter(o => { const k = o.sa; const n = seen.filter(q => q === k).length; seen.push(k); return n < 2; }).slice(0, 8);
}
const bar = p => { $('labbar').hidden = p == null; if (p != null) $('labbar').firstChild.style.width = Math.round(p * 100) + '%'; };
const tellLab = t => { $('labsay').textContent = t; };
async function make(play) {
  const a = byId(L.a), b = byId(L.b), me = ++making; if (!a || !b || a === b) return;
  const wasOn = live?.kind === 'lab'; if (wasOn) stop(); if (play) wake();
  try {
    const get = async (t, i) => { tellLab(`Splitting ${t.title} into vocals and beat…`); const s = await getStems(t, (k, p) => { if (me !== making) return; if (k === 'load') tellLab(`Loading the vocal splitter, ${Math.round(p * 100)}%`); else { tellLab(`Splitting ${t.title} into vocals and beat, ${Math.round(p * 100)}%`); bar((i + p) / 2); } }); return s; };
    bar(0); const A = await get(a, 0); if (me !== making) return; const B = await get(b, 1); if (me !== making) return;
    if (!spots.length) { spots = findSpots(a, b); if (!L.placed) { L.sa = spots[0].sa; L.sb = spots[0].sb; L.placed = true; } }
    tellLab('Matching tempo and key…'); const n = Math.round(L.len * 60 / L.bpm * 44100), ch = {};
    for (const [t, s, k, from, semis] of [[a, A, 'a', L.sa, L.shift], [b, B, 'b', L.sb, 0]]) {
      const m = mult(t, L.bpm), speed = L.bpm / (t.bpm * m), T = 60 / t.bpm, at = Math.round(((t.beat || 0) + ((t.bar || 0) + from + (k === 'a' ? L.nudge / m : 0)) * T) * 44100), take = Math.ceil(n * speed) + 6000;
      const cut = c => { const o = new Float32Array(take), i = Math.max(0, at); if (i < c.length) o.set(c.subarray(i, Math.min(c.length, at + take)), i - at); return o; };
      const voc = s.voc.map(cut), ins = s.mix.map(cut); for (let c = 0; c < 2; c++) for (let i = 0; i < take; i++) ins[c][i] -= voc[c][i];
      const parts = { v: voc };
      if (L.fine) { Object.assign(parts, await getBand([t.id, t.at, at, take].join(), ins, (s, p) => { if (me !== making) return; tellLab(s === 'load' ? `Loading the drum and bass splitter, ${Math.round(p * 100)}%` : `Separating drums and bass in ${t.title}, ${Math.round(p * 100)}%`); bar(p); })); if (me !== making) return; } else parts.i = ins;
      for (const p in parts) { ch[k + p] = await think({ do: 'fit', ch: parts[p], speed, semis: p === 'd' ? 0 : semis, len: n }); if (me !== making) return; }
    }
    made = { ch, n, a, b }; bar(null); tellLab(a.vox < 10 ? `${a.title} seems to have little or no singing, so try swapping the songs.` : 'Ready. Move the sliders while it plays.'); save(); drawLab(); if (play || wasOn) listen();
  } catch (e) { if (me !== making) return; bar(null); tellLab(e.message === 'nofile' || e.name === 'EncodingError' ? NOFILE : 'Something went wrong while splitting. Try again, or use a shorter song.'); }
}
function graph(ctx, src0) {
  const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -5; lim.ratio.value = 12; lim.attack.value = 0.002; const out = ctx.createGain(); out.gain.value = 0.9; lim.connect(out).connect(ctx.destination);
  const g = {}, src = []; for (const k of Object.keys(made.ch)) { const b = ctx.createBuffer(2, made.n, 44100); made.ch[k].forEach((c, i) => b.copyToChannel(c, i)); const s = ctx.createBufferSource(), v = ctx.createGain(); s.buffer = b; s.loop = !!src0; v.gain.value = L.vol[k]; s.connect(v).connect(lim); g[k] = v.gain; src.push(s); } return { g, src };
}
function listen() { if (!made) return make(true); stop(); wake(); const { g, src } = graph(ac, true), t0 = ac.currentTime + 0.08; for (const s of src) s.start(t0); $('half').hidden = $('one').hidden = false; $('now').textContent = `${made.a.title} × ${made.b.title}`; run({ kind: 'lab', src, g, t0, total: made.n / 44100, loop: true }); }
async function bounce() { const o = new OfflineAudioContext(2, made.n, 44100), { src } = graph(o, false); for (const s of src) s.start(0); const r = await o.startRendering(); return new Blob(await think({ do: 'mp3', ch: [r.getChannelData(0).slice(), r.getChannelData(1).slice()], rate: 44100 }), { type: 'audio/mpeg' }); }
const title = () => `${made.a.title} x ${made.b.title}`.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 120);

function song(k) {
  const id = L[k], t = byId(id), opts = S.tracks.filter(t => !t.wait && !t.busy && ready(t)), role = k === 'a' ? 'Vocals from' : 'Beat from';
  const w = t && t.wave && L.bpm ? (() => { const T = 60 / t.bpm, x = v => ((t.beat || 0) + ((t.bar || 0) + v) * T) / t.seconds * 240, s = L['s' + k]; return `<svg class="lane" data-lane="${k}" viewBox="0 0 240 84" preserveAspectRatio="none" role="img" aria-label="Click to choose where ${esc(t.title)} starts"><rect x="${x(s).toFixed(1)}" y="0" width="${Math.max(2, need(t) * T / t.seconds * 240).toFixed(1)}" height="84" fill="#4d524e"/><g fill="${hue(code(t))}">${bars(t, 64)}</g>${t.voice ? t.voice.map((v, i) => v > 20 ? `<rect x="${x(i * 8).toFixed(1)}" y="72" width="${Math.max(0.5, 8 * T / t.seconds * 240 - 0.6).toFixed(1)}" height="8" fill="#f0eee6" opacity="${(v / 100).toFixed(2)}"/>` : '').join('') : ''}<rect class="lh" y="0" width="1" height="84" fill="#fff" visibility="hidden"/></svg>`; })() : '';
  const end = t ? Math.max(0, Math.floor((beatsOf(t) - 4) / 4) * 4) : 0;
  $('s' + k).innerHTML = `<label for="pick${k}">${role}</label><select id="pick${k}"><option value="">Choose a song</option>${opts.map(o => `<option value="${o.id}" ${o.id === id ? 'selected' : ''}>${esc(o.title)} (${fmt(o.bpm)}, ${code(o)})</option>`).join('')}</select>${t ? `<div class="row">${chip(t)}<span class="big">${fmt(t.bpm)} BPM</span></div>${w}<div class="row"><button data-move="${k},-4" ${L['s' + k] <= 0 ? 'disabled' : ''}>One bar earlier</button><button data-move="${k},4" ${L['s' + k] >= end ? 'disabled' : ''}>One bar later</button></div>${t.voice ? `<span class="sub">${t.voice.some(v => v > 20) && t.vox >= 10 ? 'White marks show where the vocals are.' : 'No clear vocals found.'}</span>` : ''}` : ''}`;
}
window.drawLab = () => {
  L = S.lab; if (!byId(L.a)) L.a = null; if (!byId(L.b)) L.b = null; song('a'); song('b');
  const a = byId(L.a), b = byId(L.b), ok = a && b && a !== b, m = ok && M.mashup(a, b);
  if (!ok) { $('labctl').innerHTML = `<p class="empty">${a && a === b ? 'Pick two different songs.' : 'Choose a song on each side, or start from a pair in <a href="#discover">Discover</a>.'}</p>`; return; }
  const off = t => Math.abs(L.bpm / (t.bpm * mult(t, L.bpm)) - 1) * 100;
  $('labctl').innerHTML = `<div class="ctl"><button id="labgo" class="main" style="min-width:150px">${made ? 'Play mashup' : 'Make the mashup'}</button><button id="labspot" ${spots.length > 1 ? '' : 'disabled'}>Try another spot</button><button id="labswap">Swap songs</button><button id="labsave" ${made ? '' : 'disabled'}>Save to library</button><button id="labmp3" ${made ? '' : 'disabled'} ${window.saver ? '' : 'hidden'}>Download MP3</button></div>
<p>${word(m)} ${m.score}, ${m.why}</p>
<div class="tags" style="margin-bottom:14px">${Object.keys(modes()).map(k => `<button class="tag" data-mode="${k}" aria-pressed="${modes()[k].every((v, i) => v === L.vol[keys()[i]])}">${k}</button>`).join('')}</div>
<p><label class="row"><input type="checkbox" id="labfine" ${L.fine ? 'checked' : ''} style="min-height:0;width:20px;height:20px;accent-color:var(--bone)"> Separate drums and bass too</label></p>
<div class="labs">${[['a', a], ['b', b]].map(([k, t]) => `<div><h3 style="margin-bottom:4px">${esc(t.title)}</h3>${keys().filter(q => q[0] === k).map(q => [q[1], NAMES[q[1]]]).map(([s, n]) => `<div class="mix"><label for="vol${k + s}">${n}</label><input type="range" id="vol${k + s}" data-vol="${k + s}" min="0" max="1.2" step="0.05" value="${L.vol[k + s]}" aria-label="${n} volume, ${esc(t.title)}"><span>${Math.round(L.vol[k + s] * 100)}%</span></div>`).join('')}</div>`).join('')}</div>
<div class="ctl"><label for="labbpm">Tempo, BPM<input type="number" id="labbpm" min="50" max="220" step="0.1" value="${L.bpm}"></label><label for="labshift">Vocal song pitch<select id="labshift">${[-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6].map(s => `<option value="${s}" ${s === L.shift ? 'selected' : ''}>${s ? (s > 0 ? '+' : '−') + Math.abs(s) + ' semitone' + (Math.abs(s) > 1 ? 's' : '') : 'As recorded'}</option>`).join('')}</select></label><label for="lablen">Length<select id="lablen">${[16, 32, 64, 128, 256].map(n => `<option value="${n}" ${n === L.len ? 'selected' : ''}>${n} beats, ${time(n * 60 / L.bpm)}</option>`).join('')}</select></label><div class="f">Nudge the vocals<div class="row"><button data-nudge="-0.25">Earlier</button><button data-nudge="0.25">Later</button><span>${L.nudge ? `${Math.abs(L.nudge)} beat ${L.nudge < 0 ? 'late' : 'early'}` : 'on the beat'}</span></div></div></div>
${Math.max(off(a), off(b)) > 12 ? '<p class="note">That tempo is a big stretch for one of the songs, so it may sound rough.</p>' : ''}`;
};
const redo = () => { made = null; save(); drawLab(); clearTimeout(timer); const on = live?.kind === 'lab'; if (stems.has(L.a) && stems.has(L.b)) timer = setTimeout(() => make(on), 250); };
window.openLab = (a, b) => { L = S.lab; if (a && b) { pick(a, b, true); L.placed = false; } else if (a) { const best = S.tracks.filter(x => x !== a && ready(x) && !x.wait && !x.busy).map(x => ({ x, m: M.mashup(a, x) })).sort((p, q) => q.m.score - p.m.score)[0]; if (best) { pick(a, best.x, true); L.placed = false; } else L.a = a.id; } location.hash = 'mashup'; save(); drawLab(); };
heads.push((i, p) => { for (const h of document.querySelectorAll('.lh')) { const k = h.parentNode.dataset.lane, t = byId(L[k]), on = i?.kind === 'lab' && t; h.setAttribute('visibility', on ? 'visible' : 'hidden'); if (on) h.setAttribute('x', ((t.beat || 0) + ((t.bar || 0) + L['s' + k] + p * need(t)) * 60 / t.bpm) / t.seconds * 240); } });
window.labNudge = d => { L.nudge = Math.max(-4, Math.min(4, L.nudge - d)); redo(); };
const view = $('v-mashup');
view.addEventListener('change', e => {
  const i = e.target.id, v = e.target.value;
  if (i === 'picka' || i === 'pickb') { L[i.slice(4)] = +v || null; const a = byId(L.a), b = byId(L.b); making++; bar(null); if (a && b && a !== b) { pick(a, b); L.placed = false; } save(); drawLab(); }
  if (i === 'labbpm' && +v >= 50 && +v <= 220) { L.bpm = +v; redo(); } if (i === 'labshift') { L.shift = +v; redo(); } if (i === 'labfine') { L.fine = e.target.checked; for (const s of 'ab') { if (L.fine) for (const p of 'dbm') L.vol[s + p] = L.vol[s + 'i']; else L.vol[s + 'i'] = Math.max(L.vol[s + 'd'], L.vol[s + 'b'], L.vol[s + 'm']); } making++; bar(null); tellLab(L.fine ? 'The first time, this loads another 26 MB.' : 'Back to vocals and beat.'); redo(); }
  if (i === 'lablen') { L.len = +v; spots = []; redo(); }
});
view.addEventListener('input', e => { const k = e.target.dataset.vol; if (!k) return; L.vol[k] = +e.target.value; e.target.nextElementSibling.textContent = Math.round(L.vol[k] * 100) + '%'; if (live?.kind === 'lab') live.g[k]?.setTargetAtTime(L.vol[k], ac.currentTime, 0.02); save(); });
view.addEventListener('click', async e => {
  const lane = e.target.closest('.lane'), b = e.target.closest('button');
  if (lane) { const k = lane.dataset.lane, t = byId(L[k]), r = lane.getBoundingClientRect(), s = (e.clientX - r.left) / r.width * t.seconds; L['s' + k] = Math.max(0, Math.min(Math.floor(Math.max(0, beatsOf(t) - 4) / 4) * 4, Math.round(((s - (t.beat || 0)) * t.bpm / 60 - (t.bar || 0)) / 4) * 4)); L.placed = true; return redo(); }
  if (!b) return; const d = b.dataset;
  if (b.id === 'labgo') made ? listen() : make(true);
  else if (b.id === 'labspot') { L.spot = (L.spot + 1) % spots.length; L.sa = spots[L.spot].sa; L.sb = spots[L.spot].sb; L.placed = true; made = null; make(true); }
  else if (b.id === 'labswap') { pick(byId(L.b), byId(L.a)); L.placed = false; save(); drawLab(); }
  else if (d.mode) { modes()[d.mode].forEach((v, i) => { const q = keys()[i]; L.vol[q] = v; if (live?.kind === 'lab') live.g[q]?.setTargetAtTime(v, ac.currentTime, 0.02); }); save(); drawLab(); }
  else if (d.move) { const [k, n] = d.move.split(','); L['s' + k] = Math.max(0, L['s' + k] + +n); L.placed = true; redo(); }
  else if (d.nudge) { L.nudge = Math.round(Math.max(-4, Math.min(4, L.nudge - d.nudge)) * 4) / 4; redo(); }
  else if (b.id === 'labsave' || b.id === 'labmp3') {
    const name = title() + '.mp3', a = made.a, z = made.b; b.disabled = true; say('Writing the MP3…');
    try { const blob = await bounce(); if (b.id === 'labmp3') await saver(name, blob); else { addFiles([new File([blob], name, { type: 'audio/mpeg' })], null, { mash: [a.id, z.id], tags: ['mashup'] }); say('Saved to your library. You can add it to a set like any other track.'); } } catch { say('The MP3 could not be written.'); } b.disabled = false;
  }
});
if (!L.vol) Object.assign(L, structuredClone(D));
window.labDefaults = () => { S.lab = Object.assign(structuredClone(D), S.lab); L = S.lab; if (![...KEYS, ...FINE].every(k => Number.isFinite(L.vol?.[k]))) L.vol = { ...D.vol, ...(L.vol || {}) }; };
}
