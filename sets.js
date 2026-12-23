/* Sets view: several sets, ordering, the energy curve, repairs and export. */
{
const Z = SurfSets(M);
function curve(T) {
  const el = $('curve'), W = 1000, H = 150, n = T.length; el.setAttribute('viewBox', `0 0 ${el.clientWidth || W} ${H}`); const w = el.clientWidth || W; if (n < 2) { el.innerHTML = ''; el.style.display = 'none'; return; } el.style.display = '';
  const b = T.map(t => t.bpm).filter(Boolean), lo = Math.min(...b) - 3, hi = Math.max(...b) + 3, x = i => 14 + (w - 28) * (i + 0.5) / n, bw = (w - 28) / n, pts = T.map((t, i) => t.bpm ? `${x(i).toFixed(1)},${(118 - (t.bpm - lo) / (hi - lo) * 92).toFixed(1)}` : null).filter(Boolean), every = Math.ceil(n / Math.max(1, Math.floor(w / 46)));
  el.innerHTML = T.map((t, i) => { const h = (t.energy || 0) * 11; return `<rect x="${(x(i) - bw * 0.42).toFixed(1)}" y="${128 - h}" width="${(bw * 0.84).toFixed(1)}" height="${h}" fill="${code(t) ? hue(code(t)) : '#434743'}" opacity=".45"/>`; }).join('') + `<polyline points="${pts.join(' ')}" fill="none" stroke="#f0eee6" stroke-width="2.5"/>` + T.map((t, i) => t.bpm && i % every === 0 ? `<text x="${x(i).toFixed(1)}" y="144" text-anchor="middle" font-size="13" fill="#b3b5ab" font-family="Barlow,sans-serif">${Math.round(t.bpm)}</text>` : '').join('');
}
window.drawSets = () => {
  const s = curSet(), T = setTracks(s), used = new Set(s.ids); let hard = 0;
  $('setpick').innerHTML = S.sets.map(x => `<option value="${x.id}" ${x.id === s.id ? 'selected' : ''}>${esc(x.name)}, ${plural(x.ids.length, 'track')}</option>`).join(''); $('settitle').textContent = s.name; $('delset').disabled = S.sets.length < 2;
  $('addto').innerHTML = '<option value="">Choose from your library</option>' + S.tracks.filter(t => !used.has(t.id)).sort((a, b) => a.title.localeCompare(b.title)).map(t => `<option value="${t.id}">${esc(t.title)}</option>`).join('');
  $('setlist').innerHTML = T.map((t, i) => {
    const p = T[i - 1], m = p && M.transition(p, t); let j = '';
    if (m) { j = `<li class="j">${word(m)} ${m.why} ${p.wait || t.wait ? '' : `<button class="lk" style="text-decoration:underline" data-mix="${p.id},${t.id}">Hear it</button>`}</li>`; if (m.word !== 'Smooth') { const x = m.word === 'Risky' ? Z.bridge(p, t, S.tracks, used) : null; if (m.word === 'Risky') hard++; j += `<li class="hint">${M.advice(p, t)}${x ? ` <button data-bridge="${x.id},${t.id}">Put ${esc(x.title)} between them</button>` : ''}</li>`; } } else if (p) j = '<li class="j">Needs BPM and key to compare</li>';
    return `${j}<li class="t"><button class="ic" data-play="${t.id}" ${t.wait || t.busy ? 'disabled' : ''} aria-label="Play ${esc(t.title)}">▶</button><div><button class="lk" data-go="${t.id}">${i + 1}. ${esc(t.title)}</button><span class="sub">${trackInfo(t)}</span></div><b class="n">${fmt(t.bpm)}</b>${chip(t)}<div class="en" role="img" aria-label="Energy ${t.energy || 'unknown'}"><i style="width:${(t.energy || 0) * 10}%"></i></div><div class="acts"><button class="ic" data-up="${t.id}" ${i ? '' : 'disabled'} aria-label="Move up">↑</button><button class="ic" data-down="${t.id}" ${i < T.length - 1 ? '' : 'disabled'} aria-label="Move down">↓</button><button class="ic" data-out="${t.id}" aria-label="Take ${esc(t.title)} out of the set">✕</button></div></li>`;
  }).join('') || '<li class="empty">This set is empty. Add tracks above, or from your library.</li>';
  const long = Z.length(T); $('setsum').textContent = T.length ? `${plural(T.length, 'track')}, about ${long >= 3600 ? `${Math.floor(long / 3600)} h ${Math.round(long % 3600 / 60)} min` : `${Math.max(1, Math.round(long / 60))} min`} played in full. ${hard ? plural(hard, 'hard transition') + '.' : T.length > 1 ? 'No hard transitions.' : ''} Bars show energy, the line shows BPM.` : '';
  $('order').disabled = T.filter(ready).length < 3; $('rb').hidden = !window.saver; $('rb').disabled = !T.length; curve(T);
};
const ask = (h, v) => new Promise(ok => { $('askh').textContent = h; $('askv').value = v; const d = $('ask'); d.returnValue = ''; d.showModal(); $('askv').select(); d.onclose = () => ok(d.returnValue); $('asky').onclick = () => d.close($('askv').value.trim()); $('askn').onclick = () => d.close(''); $('askv').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); d.close($('askv').value.trim()); } }; });
$('setpick').onchange = e => { S.set = +e.target.value; changed(); };
$('newset').onclick = async () => { const n = await ask('Name the new set', ''); if (n) { keep(); const s = { id: ++nextId, name: n, ids: [], at: Date.now() }; S.sets.push(s); S.set = s.id; changed(); } };
$('renset').onclick = async () => { const n = await ask('Rename this set', curSet().name); if (n) { keep(); curSet().name = n; touch(curSet()); changed(); } };
$('copyset').onclick = () => { keep(); const s = curSet(), c = { id: ++nextId, name: s.name + ' copy', ids: [...s.ids], at: Date.now() }; S.sets.push(c); S.set = c.id; changed(); };
$('delset').onclick = () => { keep(); const s = curSet(); S.sets = S.sets.filter(x => x !== s); S.set = S.sets[0].id; say(`${s.name} deleted. Undo brings it back.`); changed(); };
$('order').onclick = () => { const s = curSet(); let T = setTracks(s); const mins = +$('mins').value, n = T.length; keep(); if (mins) T = Z.trim(T, mins); const o = Z.order(T, $('mode').value) || T; s.ids = o.map(t => t.id); touch(s); say(n > T.length ? `New order ready, and ${plural(n - T.length, 'track')} taken out to fit the time. Undo brings the old set back.` : 'New order ready. Undo brings the old one back.'); changed(); };
$('addto').onchange = e => { if (e.target.value) { keep(); curSet().ids.push(+e.target.value); touch(curSet()); changed(); } };
$('folder').onchange = e => { S.prefs.folder = e.target.value.trim(); save(); };
$('csv').onclick = async () => { try { await navigator.clipboard.writeText(csvOf(setTracks())); say('Copied. Paste it into any spreadsheet.'); } catch { say('This browser blocked copying.'); } };
$('rb').onclick = async () => { const s = curSet(), T = setTracks(s), n = s.name.replace(/[\\/:*?"<>|]/g, ' ').trim() || 'SURF set'; await saver(`${n}.zip`, surfZip([{ name: `${n} rekordbox.xml`, text: rekordbox(s.name, T) }, { name: `${n}.m3u8`, text: m3u(T) }, { name: `${n}.csv`, text: csvOf(T) }])); };
let rt; new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => { if (!$('v-sets').hidden) curve(setTracks()); }, 80); }).observe($('v-sets'));
}
