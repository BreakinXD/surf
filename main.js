/* Navigation, shared buttons and first open. */
const VIEWS = { library: () => drawLibrary(), discover: () => drawDiscover(), mashup: () => drawLab(), sets: () => drawSets() };
const curView = () => VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'library';
let booted = false;
function drawAll() {
  if (!booted) return; if (!byId(S.cur)) S.cur = S.tracks[0]?.id ?? null; const v = curView();
  for (const k in VIEWS) { $('v-' + k).hidden = k !== v; const a = document.querySelector(`nav a[href="#${k}"]`); k === v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'); }
  for (const b of document.querySelectorAll('.undo')) b.disabled = !undoList.length; const f = document.activeElement, id = f?.id, at = id && /^(tagv|notev|q|bpm)$/.test(id) ? f.selectionStart : null;
  VIEWS[v](); if (id && document.activeElement !== $(id) && $(id)) { $(id).focus({ preventScroll: true }); if (at != null) try { $(id).setSelectionRange(at, at); } catch {} }
}
addEventListener('hashchange', () => { drawAll(); scrollTo(0, 0); });
const choose = t => { $('file').dataset.t = t || ''; $('file').value = ''; $('file').click(); };
$('add').onclick = () => choose(); $('listfile').onclick = () => { $('dlg').close(); choose(); };
$('file').onchange = e => { const t = byId(+e.target.dataset.t); addFiles(t ? [e.target.files[0]].filter(Boolean) : e.target.files, t); };
addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('drag'); }); addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drag'); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });
$('paste').onclick = () => $('dlg').showModal(); $('no').onclick = () => $('dlg').close();
$('ok').onclick = () => { const v = $('names').value, L = /^[^\n]*(track name|artist name)/i.test(v) ? fromCsv(v) || [] : fromLines(v), links = /open\.spotify\.com|spotify:/.test(v); $('dlg').close(); const n = L.length ? addNamed(L) : 0; if (n) $('names').value = ''; say((n ? `Added ${plural(n, 'song')}. Drop in the audio files and they match up by name.` : L.length ? 'Those songs are already in your library.' : '') + (links ? ' Spotify links can’t be read here. Export the playlist as CSV instead.' : ''), 12000); };
for (const b of document.querySelectorAll('.undo')) b.onclick = undo;
$('clear').onclick = () => { keep(); stop(); const gone = new Set(S.tracks.filter(t => t.sample).map(t => t.id)); S.tracks = S.tracks.filter(t => !gone.has(t.id)); for (const s of S.sets) s.ids = s.ids.filter(i => !gone.has(i)); changed(); };
$('stop').onclick = stop; const shift = d => { if (!live) return; if (live.kind === 'lab') labNudge(-d); else start(live.kind, live.a, live.b, (live.shift + d) % 4); }; $('half').onclick = () => shift(0.5); $('one').onclick = () => shift(1);
document.addEventListener('click', e => {
  const b = e.target.closest('[data-go],[data-play],[data-up],[data-down],[data-del],[data-out],[data-mix],[data-layer],[data-lab],[data-toset],[data-bridge],[data-x],[data-c],#play,#attach,#wave'); if (!b) return;
  const d = b.dataset, t = byId(S.cur), two = v => v.split(',').map(byId), s = curSet();
  if (d.go) { S.cur = +d.go; if (curView() === 'sets') location.hash = 'library'; changed(); if (curView() === 'library' && !b.closest('#deck')) $('deck').scrollIntoView({ block: 'nearest' }); }
  else if (d.play) { S.cur = +d.play; changed(); start('solo', byId(d.play)); }
  else if (d.up || d.down) { keep(); const i = s.ids.indexOf(+(d.up || d.down)); let j = i + (d.up ? -1 : 1); while (s.ids[j] && !byId(s.ids[j])) j += d.up ? -1 : 1; if (j >= 0 && j < s.ids.length) [s.ids[i], s.ids[j]] = [s.ids[j], s.ids[i]]; touch(s); save(); drawAll(); document.querySelector(`[data-${d.up ? 'up' : 'down'}="${d.up || d.down}"]`)?.focus(); }
  else if (d.out) { keep(); s.ids = s.ids.filter(i => i != d.out); touch(s); changed(); }
  else if (d.del) { keep(); if (live && (live.a?.id == d.del || live.b?.id == d.del)) stop(); S.tracks = S.tracks.filter(t => t.id != d.del); for (const x of S.sets) if (x.ids.includes(+d.del)) { x.ids = x.ids.filter(i => i != d.del); touch(x); } say('Removed. Undo brings it back.'); changed(); }
  else if (d.toset) { keep(); const add = d.toset.split(',').map(Number).filter(i => !s.ids.includes(i)); s.ids.push(...add); touch(s); say(add.length ? `Added to ${s.name}.` : `Already in ${s.name}.`, 4000); changed(); }
  else if (d.bridge) { keep(); const [x, z] = d.bridge.split(',').map(Number); s.ids.splice(s.ids.indexOf(z), 0, x); touch(s); changed(); }
  else if (d.mix) start('blend', ...two(d.mix)); else if (d.layer) start('layer', ...two(d.layer)); else if (d.lab) openLab(...two(d.lab));
  else if (d.x) { const v = t.bpm * d.x; if (v >= 40 && v <= 260) { keep(); t.bpm = v; if (d.x === '2') t.bar = (t.bar || 0) * 2; else t.bar = Math.floor((t.bar || 0) / 2); t.fixed = true; touch(t); changed(); } }
  else if (d.c) { const m = S.tracks.filter(x => code(x) === d.c), i = m.findIndex(x => x.id === S.cur); S.cur = m[(i + 1) % m.length].id; changed(); }
  else if (b.id === 'play') start('solo', t); else if (b.id === 'attach') choose(t.id);
  else if (b.id === 'wave' && !t.wait) { const r = b.getBoundingClientRect(); start('solo', t, null, 0, (e.clientX - r.left) / r.width * t.seconds); }
});

(async () => {
  const o = await kv('readonly', s => s.get('state'));
  if (o && Array.isArray(o.tracks)) {
    S.tracks = o.tracks; for (const t of S.tracks) if (!t.wait && t.bpm === undefined && !t.sample) t.wait = true;
    if (o.v === 2) { S.sets = o.sets; S.set = o.set; S.prefs = o.prefs || {}; S.lab = o.lab || {}; } S.cur = o.cur;
  } else { S.tracks = SURF_SAMPLES.map((x, i) => ({ id: i + 1, title: x.title, sample: i + 1, busy: true })); S.cur = 1; say('Listening to the sample loops so you can try SURF. Add your own songs any time.', 60000); }
  if (!S.sets?.length) S.sets = [{ id: ++nextId, name: 'My first set', ids: S.tracks.map(t => t.id), at: 0 }]; if (!S.sets.some(s => s.id === S.set)) S.set = S.sets[0].id;
  nextId = Math.max(nextId, ...S.tracks.map(t => t.id), ...S.sets.map(s => s.id)); labDefaults(); $('folder').value = S.prefs.folder || ''; booted = true; drawAll(); cloudStart();
  const keys = await kv('readonly', s => s.getAllKeys()); if (Array.isArray(keys)) for (const k of keys) { const m = String(k).match(/^(file|stem):(\d+)$/); if (m && !byId(m[2])) kv('readwrite', s => s.delete(k)); }
  // Samples, and songs saved by an older version of SURF, get the full analysis
  await Promise.all(S.tracks.filter(t => t.sample && t.v !== 3).map(async t => { t.busy = true; try { const { r } = await think({ do: 'sample', spec: SURF_SAMPLES[t.sample - 1] }); Object.assign(t, r); } catch { t.err = 'Could not analyze this sample.'; } t.busy = false; changed(); }));
  for (const t of S.tracks) if (!t.sample && !t.wait && t.v !== 3 && !t.busy) try { analyzeLater(t, await fileOf(t)); } catch {}
  if (/^Listening to the sample/.test($('say').textContent)) say('These sample loops were made by SURF and analyzed just now. Add your own songs any time.');
})();
