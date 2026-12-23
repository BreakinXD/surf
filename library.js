/* Library view: wheel, the selected track, search, tags and notes. */
{
function drawWheel() {
  const t = byId(S.cur), pt = (r, a) => `${(r * Math.sin(a)).toFixed(1)} ${(-r * Math.cos(a)).toFixed(1)}`, step = Math.PI / 6; let h = '', top = '';
  for (const [L, r0, r1] of [['B', 208, 292], ['A', 122, 208]]) for (let n = 1; n <= 12; n++) {
    const c = n + L, a0 = (n - 0.5) * step, a1 = a0 + step, mine = S.tracks.filter(x => code(x) === c), mid = n * step;
    const on = t && code(t) === c, lit = !t || !ready(t) || M.keyFit(t, find(c))[0] >= 0.9;
    let g = `<g class="${mine.length ? 'has' : ''}" ${mine.length ? `data-c="${c}" tabindex="0" role="button" aria-label="${c}, ${plural(mine.length, 'track')}"` : ''}><path d="M${pt(r0, a0)}A${r0} ${r0} 0 0 1 ${pt(r0, a1)}L${pt(r1, a1)}A${r1} ${r1} 0 0 0 ${pt(r1, a0)}Z" fill="${lit ? hue(c) : '#343835'}" ${on ? 'style="stroke:#fff;stroke-width:5"' : ''}/>`;
    const [x, y] = pt((r0 + r1) / 2 + (mine.length ? 12 : 0), mid).split(' '); g += `<text x="${x}" y="${y}" font-size="27" fill="${lit ? '#161716' : hue(c)}">${c}</text>`;
    mine.slice(0, 5).forEach((_, i, m) => { const [dx, dy] = pt(r0 + 20, mid + (i - (m.length - 1) / 2) * (L === 'A' ? 0.09 : 0.06)).split(' '); g += `<circle cx="${dx}" cy="${dy}" r="5.5" fill="${lit ? '#161716' : '#f0eee6'}"/>`; });
    g += '</g>'; if (on) top = g; else h += g;
  }
  $('wheel').innerHTML = h + top + `<text y="-22" font-size="92" fill="#f0eee6">${t && code(t) || '–'}</text><text y="46" font-size="34" fill="#b3b5ab">${t && t.bpm ? fmt(t.bpm) + ' BPM' : 'BPM –'}</text>`;
}
const shaky = t => !t.fixed && !t.wait && ready(t) && (t.keySure < 0.5 || t.bpmSure < 0.5 || t.drift);
window.shaky = shaky;
window.trackInfo = t => t.busy ? 'Listening…' : t.err ? esc(t.err) : t.wait && !ready(t) ? 'Needs audio' : [t.sample && 'Sample', t.mash && 'Mashup', t.seconds && time(t.seconds), t.wait && (t.web ? 'Found online' : 'Typed in'), t.fixed && !t.wait && 'Corrected by you', shaky(t) && 'Worth checking', t.vox > 25 && 'Strong vocals'].filter(Boolean).join(', ');
function drawDeck() {
  const t = byId(S.cur);
  if (!t) { $('deck').innerHTML = '<h2>Add your first track</h2><p>Drop MP3 or WAV files anywhere on this page, or import a playlist.</p>'; return; }
  const next = ready(t) ? S.tracks.filter(x => x !== t && ready(x)).map(x => ({ x, m: M.transition(t, x) })).sort((a, b) => b.m.score - a.m.score).slice(0, 4) : [], notes = [];
  if (t.err) notes.push(esc(t.err)); else if (t.wait && !ready(t)) notes.push('No audio yet. Attach the file, or type the BPM and key.');
  if (t.web) notes.push(`Found online, so check it by ear. ${t.web.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(new URL(u).hostname)}</a>`).join(', ')}`);
  if (!t.fixed && !t.wait && ready(t)) {
    if (t.drift) notes.push(`The tempo moves between about ${fmt(t.drift[0])} and ${fmt(t.drift[1])} BPM.`); else if (t.bpmSure < 0.5 && t.bpmAlt) notes.push(`The BPM could also be ${fmt(t.bpmAlt)}.`);
    if (t.keySure < 0.5 && t.keyAlt) notes.push(`The key is a close call. It could also be ${E.camelot(t.keyAlt.tonic, t.keyAlt.minor)}, ${E.name(t.keyAlt.tonic, t.keyAlt.minor)}.`);
  }
  $('deck').innerHTML = `<h2>${esc(t.title)}</h2>
<div class="nums"><div>${fmt(t.bpm)}<small>BPM</small></div><div>${code(t) || '–'}<small>Camelot</small></div><div>${t.tonic == null ? '–' : E.name(t.tonic, t.minor).replace(' minor', 'm').replace(' major', '')}<small>${t.tonic == null ? 'Key' : t.minor ? 'Minor key' : 'Major key'}</small></div><div>${t.energy || '–'}<small>Energy of 10</small></div></div>
${t.wave ? `<svg id="wave" viewBox="0 0 240 72" preserveAspectRatio="none" role="img" aria-label="Waveform, click to play from there"><g fill="${code(t) ? hue(code(t)) : '#b3b5ab'}">${bars(t, 72)}</g><rect id="head" y="0" width="1" height="72" fill="#fff" visibility="hidden"/></svg>` : ''}
${notes.map(n => `<p class="note">${n}</p>`).join('')}
<div class="row">${t.wait ? '<button id="attach" class="main">Attach audio</button>' : `<button id="play">Play</button><button data-lab="${t.id}">Use in a mashup</button>`}<label for="bpm">BPM</label><input id="bpm" type="number" min="40" max="260" step="0.1" value="${t.bpm ? Math.round(t.bpm * 100) / 100 : ''}"><button data-x="0.5" ${t.bpm ? '' : 'disabled'} aria-label="Halve the BPM">½</button><button data-x="2" ${t.bpm ? '' : 'disabled'} aria-label="Double the BPM">×2</button>
<label for="key">Key</label><select id="key"><option value="">Unknown</option>${Object.keys(table).sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b)).map(c => `<option value="${c}" ${c === code(t) ? 'selected' : ''}>${c}, ${E.name(table[c].tonic, table[c].minor)}</option>`).join('')}</select></div>
<div class="row"><input id="tagv" class="grow" value="${esc((t.tags || []).join(', '))}" placeholder="Tags, such as warm-up, breakcore" aria-label="Tags, separated by commas"><input id="notev" class="grow" value="${esc(t.note)}" placeholder="Notes" aria-label="Notes"></div>
${next.length ? `<h3>${next[0].m.word === 'Risky' ? 'Nothing mixes easily, closest tracks' : 'Best to mix next'}</h3><ul class="next">${next.map(({ x, m }) => `<li>${chip(x)}<div><button class="lk" data-go="${x.id}">${esc(x.title)}</button><br><span>${word(m)} ${m.score}, ${m.why}</span></div>${t.wait || x.wait ? '<span></span>' : `<div class="row"><button data-mix="${t.id},${x.id}">Blend</button><button data-layer="${t.id},${x.id}">Layer</button></div>`}</li>`).join('')}</ul>` : ''}`;
}
window.bars = (t, h) => t.wave.map((v, i) => `<rect x="${i}" y="${(h / 2 - v * h * 0.0046).toFixed(1)}" width=".7" height="${(v * h * 0.0092 + 1).toFixed(1)}"/>`).join('');
let tag = '';
function drawList() {
  const all = [...new Set(S.tracks.flatMap(labelsOf))].sort((a, b) => a.localeCompare(b)); if (tag && !all.includes(tag)) tag = '';
  $('tags').innerHTML = all.length ? ['', ...all].map(g => `<button class="tag" data-tag="${esc(g)}" aria-pressed="${g === tag}">${g ? esc(g) : 'All tracks'}</button>`).join('') + (tag ? `<button class="tag" id="tagset">Make a set from "${esc(tag)}"</button>` : '') : '';
  const q = $('q').value.trim().toLowerCase(), sort = $('sort').value, inSet = new Set(curSet().ids);
  const by = { added: (a, b) => (b.added || 0) - (a.added || 0), title: (a, b) => a.title.localeCompare(b.title), bpm: (a, b) => (a.bpm || 999) - (b.bpm || 999), key: (a, b) => (parseInt(code(a)) || 99) - (parseInt(code(b)) || 99) || String(code(a)).localeCompare(String(code(b))), energy: (a, b) => (b.energy || 0) - (a.energy || 0) }[sort];
  const show = S.tracks.filter(t => (!tag || labelsOf(t).includes(tag)) && (!q || (code(t) || '').toLowerCase() === q || [t.title, t.note, ...labelsOf(t)].some(s => s && s.toLowerCase().includes(q)))).sort(by);
  $('count').textContent = S.tracks.length ? `Your library: ${plural(S.tracks.length, 'track')}` : 'Your library is empty';
  $('list').innerHTML = show.slice(0, 400).map(t => `<li class="t ${t.id === S.cur ? 'on' : ''}"><button class="ic" data-play="${t.id}" ${t.wait || t.busy ? 'disabled' : ''} aria-label="Play ${esc(t.title)}">▶</button><div><button class="lk" data-go="${t.id}">${esc(t.title)}</button><span class="sub">${trackInfo(t)}${labelsOf(t).length ? `${trackInfo(t) ? ', ' : ''}${esc(labelsOf(t).join(', '))}` : ''}</span></div><b class="n">${fmt(t.bpm)}</b>${chip(t)}<div class="en" role="img" aria-label="Energy ${t.energy || 'unknown'}"><i style="width:${(t.energy || 0) * 10}%"></i></div><div class="acts">${inSet.has(t.id) ? '<span class="sub" style="align-self:center">In this set</span>' : `<button class="ic" style="width:auto;padding:0 10px;font-size:15px" data-toset="${t.id}">Add to set</button>`}<button class="ic" data-del="${t.id}" aria-label="Remove ${esc(t.title)}">✕</button></div></li>`).join('') || `<li class="empty">${S.tracks.length ? 'Nothing matches that search.' : ''}</li>`;
  if (show.length > 400) $('list').insertAdjacentHTML('beforeend', `<li class="empty">Showing 400 of ${show.length}. Search to narrow it down.</li>`);
  $('clear').hidden = !S.tracks.some(t => t.sample); $('look').hidden = !(window.lookup && S.tracks.some(lookable));
}
window.drawLibrary = () => { drawWheel(); drawDeck(); drawList(); };
heads.push((i, p) => { const h = $('head'); if (!h) return; const on = i && i.kind === 'solo' && i.a.id === S.cur; h.setAttribute('visibility', on ? 'visible' : 'hidden'); if (on) h.setAttribute('x', (i.from + p * i.total) / i.dur * 240); });
$('q').oninput = $('sort').onchange = drawList;
$('tags').onclick = e => { const b = e.target.closest('button'); if (!b) return; if (b.id === 'tagset') { keep(); const s = { id: ++nextId, name: tag, ids: S.tracks.filter(t => labelsOf(t).includes(tag)).map(t => t.id) }; S.sets.push(s); S.set = s.id; changed(); location.hash = 'sets'; return; } tag = b.dataset.tag; drawList(); };
$('deck').addEventListener('change', e => {
  const t = byId(S.cur), v = e.target.value; if (!t) return; keep(); touch(t);
  if (e.target.id === 'bpm' && +v >= 40 && +v <= 260) { t.bpm = +v; t.fixed = true; t.err = ''; }
  if (e.target.id === 'key') { if (v) Object.assign(t, find(v)); else t.tonic = t.minor = null; t.fixed = true; t.err = ''; }
  if (e.target.id === 'tagv') t.tags = [...new Set(v.split(',').map(s => s.trim()).filter(Boolean))]; if (e.target.id === 'notev') t.note = v.trim(); changed();
});
$('wheel').addEventListener('keydown', e => { const g = e.target.closest('[data-c]'); if ((e.key === 'Enter' || e.key === ' ') && g) { e.preventDefault(); g.dispatchEvent(new MouseEvent('click', { bubbles: true })); } });
}
