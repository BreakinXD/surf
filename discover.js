/* Discover view: ranks every pair in the library and draws the map. */
{
let kind = 'mashup', shown = 12, stamp = '', cache = {}, pos = new Map();
const NAMES = { mashup: 'Mashups', transition: 'Transitions', surprise: 'Unexpected' };
function compute() {
  const T = S.tracks.filter(t => ready(t) && !t.busy).slice(0, 300), key = T.map(t => [t.id, t.bpm, code(t), t.energy, t.vox, t.v].join()).join('|'); if (key === stamp) return cache; stamp = key;
  const mash = [], tr = [], su = [];
  for (const a of T) for (const b of T) {
    if (a === b) continue; const m = M.transition(a, b); if (m.word !== 'Risky') tr.push({ a, b, m });
    if (!a.wait && !b.wait && !a.mash && !b.mash) { const x = M.mashup(a, b); if (x.word !== 'Difficult') mash.push({ a, b, m: x }); }
    if (a.id < b.id) { const z = M.surprise(a, b); if (z) su.push({ a, b, m: z }); }
  }
  const once = l => { const seen = new Set(), n = new Map(); return l.sort((x, y) => y.m.score - x.m.score).filter(p => { const k = [p.a.id, p.b.id].sort().join(); if (seen.has(k)) return false; seen.add(k); return true; }).map((p, i) => { const c = (n.get(p.a.id) || 0) + (n.get(p.b.id) || 0); n.set(p.a.id, (n.get(p.a.id) || 0) + 1); n.set(p.b.id, (n.get(p.b.id) || 0) + 1); return { ...p, r: p.m.score - c * 1.5 }; }).sort((x, y) => y.r - x.r); };
  return cache = { mashup: once(mash), transition: once(tr), surprise: once(su), T };
}
function drawPairs(c) {
  $('kind').innerHTML = Object.keys(NAMES).map(k => `<button data-kind="${k}" aria-pressed="${k === kind}">${NAMES[k]} ${c[k].length > 200 ? '200+' : c[k].length}</button>`).join('');
  const L = c[kind].slice(0, 200), v = S.tracks.filter(t => ready(t) && !t.wait && !t.busy && t.vox == null).length; $('vox').hidden = !v; if (!$('vox').disabled) $('vox').textContent = `Find the vocals in ${plural(v, 'track')}`;
  $('pairs').innerHTML = (kind === 'mashup' && v && L.length ? '<li><small>SURF doesn’t know yet which songs have singing. Use the button above to find out, and these picks get better.</small></li>' : '') + L.slice(0, shown).map(({ a, b, m }) => `<li><div class="two">${chip(a)}<span><button class="lk" data-go="${a.id}">${esc(a.title)}</button> ${kind === 'mashup' ? '<small>vocals</small>' : ''}</span>${chip(b)}<span><button class="lk" data-go="${b.id}">${esc(b.title)}</button> ${kind === 'mashup' ? '<small>beat</small>' : ''}</span></div><small>${word(m)} ${m.score}, ${m.why}</small><div class="row">${a.wait || b.wait ? '' : `${kind === 'transition' ? `<button data-mix="${a.id},${b.id}">Hear the blend</button>` : `<button data-lab="${a.id},${b.id}">Open in mashup lab</button><button data-layer="${b.id},${a.id}">Quick listen</button>`}`}<button data-toset="${a.id},${b.id}">Add both to set</button></div></li>`).join('') || `<li class="empty">${c.T.length < 2 ? 'Add at least two songs to compare.' : kind === 'surprise' ? 'Nothing unusual yet. Add songs with different speeds and moods.' : 'No good pairs yet. More songs give more chances.'}</li>`;
  $('morepairs').hidden = L.length <= shown;
}
function drawMap(c) {
  const T = c.T.slice(0, 120), W = 600, idx = new Map(T.map((t, i) => [t.id, i])), links = [];
  for (const [k, per] of [['transition', 3], ['mashup', 2], ['surprise', 1]]) { const n = new Map(); for (const p of c[k]) { if (!idx.has(p.a.id) || !idx.has(p.b.id)) continue; if ((n.get(p.a.id) || 0) >= per && (n.get(p.b.id) || 0) >= per) continue; n.set(p.a.id, (n.get(p.a.id) || 0) + 1); n.set(p.b.id, (n.get(p.b.id) || 0) + 1); links.push([idx.get(p.a.id), idx.get(p.b.id), k]); } }
  const P = T.map((t, i) => pos.get(t.id) || [300 + 190 * Math.sin(parseInt(code(t)) * Math.PI / 6) + (i * 37 % 40) - 20, 300 - 190 * Math.cos(parseInt(code(t)) * Math.PI / 6) + (i * 53 % 40) - 20]), far = Math.min(170, 620 / Math.sqrt(T.length || 1));
  for (let it = 0; it < 220; it++) {
    const h = 0.12 * (1 - it / 220), F = P.map(p => [(300 - p[0]) * 0.03, (300 - p[1]) * 0.03]);
    for (let i = 0; i < P.length; i++) for (let j = 0; j < i; j++) { let dx = P[i][0] - P[j][0], dy = P[i][1] - P[j][1], d = Math.hypot(dx, dy) || 1; if (d < far * 1.6) { const f = (far * 1.6 - d) / d; F[i][0] += dx * f; F[i][1] += dy * f; F[j][0] -= dx * f; F[j][1] -= dy * f; } }
    for (const [i, j] of links) { const dx = P[j][0] - P[i][0], dy = P[j][1] - P[i][1], d = Math.hypot(dx, dy) || 1, f = (d - far) / d * 0.35; F[i][0] += dx * f; F[i][1] += dy * f; F[j][0] -= dx * f; F[j][1] -= dy * f; }
    P.forEach((p, i) => { p[0] = Math.max(40, Math.min(W - 40, p[0] + F[i][0] * h * 2)); p[1] = Math.max(24, Math.min(W - 34, p[1] + F[i][1] * h * 2)); });
  }
  T.forEach((t, i) => pos.set(t.id, P[i]));
  const me = idx.get(S.cur), near = new Set(links.filter(l => l[0] === me || l[1] === me).flatMap(l => [l[0], l[1]])), r = T.length > 60 ? 8 : 12;
  $('map').setAttribute('viewBox', `0 0 ${W} ${W}`);
  $('map').innerHTML = links.map(([i, j, k]) => { const on = i === me || j === me; return `<line x1="${P[i][0].toFixed(1)}" y1="${P[i][1].toFixed(1)}" x2="${P[j][0].toFixed(1)}" y2="${P[j][1].toFixed(1)}" stroke="${on ? '#f0eee6' : '#4a4e4a'}" stroke-width="${on ? 2.5 : 1.2}" ${k === 'surprise' ? 'stroke-dasharray="3 6"' : k === 'mashup' ? 'stroke-dasharray="12 5"' : ''}/>`; }).join('') + T.map((t, i) => { const show = T.length <= 24 || i === me, n = t.title.length > 22 ? t.title.slice(0, 21) + '…' : t.title; return `<g data-go="${t.id}" tabindex="0" role="button" aria-label="${esc(t.title)}"><circle cx="${P[i][0].toFixed(1)}" cy="${P[i][1].toFixed(1)}" r="22" fill="transparent"/><circle cx="${P[i][0].toFixed(1)}" cy="${P[i][1].toFixed(1)}" r="${i === me ? r + 4 : r}" fill="${hue(code(t))}" ${i === me ? 'stroke="#fff" stroke-width="3"' : ''}/>${show ? `<text x="${Math.max(70, Math.min(W - 70, P[i][0])).toFixed(1)}" y="${(P[i][1] + r + 18).toFixed(1)}" text-anchor="middle">${esc(n)}</text>` : ''}</g>`; }).join('');
  $('maptext').textContent = T.length > 1 ? 'Solid lines are good transitions, long dashes are mashups, dots are unexpected pairs. Click a song to see what it connects to.' + (T.length > 24 && near.size ? ` ${T[me].title} goes with ${[...near].filter(i => i !== me).map(i => T[i].title).join(', ')}.` : '') : '';
}
window.drawDiscover = () => { const c = compute(); drawPairs(c); drawMap(c); };
$('kind').onclick = e => { const b = e.target.closest('[data-kind]'); if (b) { kind = b.dataset.kind; shown = 12; drawPairs(compute()); } };
$('morepairs').onclick = () => { shown += 20; drawPairs(compute()); };
$('map').addEventListener('keydown', e => { const g = e.target.closest('[data-go]'); if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); g.dispatchEvent(new MouseEvent('click', { bubbles: true })); } });
let halt = false;
$('vox').onclick = async () => {
  if ($('vox').disabled) return; const L = S.tracks.filter(t => ready(t) && !t.wait && !t.busy && t.vox == null), bar = $('voxbar'); $('vox').disabled = true; bar.hidden = false; let miss = 0;
  for (let i = 0; i < L.length; i++) {
    if (!byId(L[i].id)) continue; $('vox').textContent = `Listening for vocals, ${i + 1} of ${L.length}`; bar.firstChild.style.width = (i / L.length * 100) + '%';
    try { await quickVoice(L[i], (k, p) => { if (k === 'load' && p < 1) $('vox').textContent = `Loading the vocal splitter, ${Math.round(p * 100)}%`; }); changed(); } catch (e) { if (e.message === 'nofile' || e.name === 'EncodingError') { miss++; continue; } say('The vocal splitter could not start in this browser.'); break; }
  }
  $('vox').disabled = false; bar.hidden = true; if (miss) say(`${plural(miss, 'track')} skipped, because the audio is not on this device.`); drawDiscover();
};
}
