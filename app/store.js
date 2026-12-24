// Songs, their audio, their analysis, and the transitions you keep. Everything lives in IndexedDB on this device.
const DB = 'surf-takes', VER = 1, ANALYSIS_VERSION = 1;
const RATE = 44100, MONO = 22050;

let dbp;
function db() {
  return dbp ||= new Promise((ok, no) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('songs', { keyPath: 'id' });    // title, artist, name, analysis
      d.createObjectStore('audio');                        // id -> original file blob
      d.createObjectStore('kept', { keyPath: 'id' });
      d.createObjectStore('meta');
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
    r.onblocked = () => no(new Error('blocked'));
  });
}
async function tx(stores, mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(stores, mode);
    let out;
    const r = fn(t);
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => ok(out);
    t.onerror = t.onabort = () => no(t.error || new Error('storage'));
  });
}

// ---- names and tags
export function parseName(file) {
  let s = file.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^(?:\d{1,3}[.)]\s*|\d{2}\s+-\s*|\d{2}\s+(?=\S+.* - ))/, '');
  s = s.replace(/\s*[([](?:official (?:music )?(?:video|audio)|lyrics?|visuali[sz]er|hq|free download|free dl)[)\]]/gi, '').trim();
  const m = s.match(/^(.+?)\s+[-\u2013\u2014]\s+(.+)$/);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: '', title: s || file };
}
export async function readTags(blob) {
  const out = {};
  try {
    const h = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
    if (h[0] === 73 && h[1] === 68 && h[2] === 51) {
      const v = h[3], ss = (b, i) => (b[i] & 127) << 21 | (b[i + 1] & 127) << 14 | (b[i + 2] & 127) << 7 | b[i + 3] & 127;
      const size = ss(h, 6);
      const b = new Uint8Array(await blob.slice(10, 10 + Math.min(size, 1 << 20)).arrayBuffer());
      let p = 0;
      if (v > 2 && h[5] & 64) p = v === 4 ? ss(b, 0) : 4 + ((b[0] << 24 | b[1] << 16 | b[2] << 8 | b[3]) >>> 0);
      const idl = v === 2 ? 3 : 4, hl = v === 2 ? 6 : 10;
      while (p + hl < b.length && b[p]) {
        const id = String.fromCharCode(...b.subarray(p, p + idl));
        const n = v === 2 ? b[p + 3] << 16 | b[p + 4] << 8 | b[p + 5]
          : v === 4 ? ss(b, p + 4) : (b[p + 4] << 24 | b[p + 5] << 16 | b[p + 6] << 8 | b[p + 7]) >>> 0;
        if (!/^[A-Z0-9]+$/.test(id) || n < 1) break;
        const key = { TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist' }[id];
        if (key && p + hl + n <= b.length) {
          const d = b.subarray(p + hl, p + hl + n);
          const enc = ['windows-1252', 'utf-16', 'utf-16be', 'utf-8'][d[0]] || 'windows-1252';
          const s = new TextDecoder(enc).decode(d.subarray(1)).replace(/\0+$/, '').replace(/\0/g, ', ').trim();
          if (s) out[key] = s;
        }
        p += hl + n;
      }
    }
    if (!out.title && blob.size > 128) {
      const t = new Uint8Array(await blob.slice(-128).arrayBuffer());
      if (t[0] === 84 && t[1] === 65 && t[2] === 71) {
        const s = (i) => new TextDecoder('windows-1252').decode(t.subarray(i, i + 30)).split('\0')[0].trim();
        if (s(3)) { out.title = s(3); if (s(33)) out.artist = s(33); }
      }
    }
  } catch { /* tags are a bonus; the file name is enough */ }
  return out;
}

// ---- decoding
const decodeAt = async (blob, rate, ch) =>
  new OfflineAudioContext(ch, 1, rate).decodeAudioData(await blob.arrayBuffer());
function toMono(buf) {
  const a = buf.getChannelData(0);
  if (buf.numberOfChannels < 2) return new Float32Array(a);
  const b = buf.getChannelData(1), m = new Float32Array(a.length);
  for (let i = 0; i < m.length; i++) m[i] = (a[i] + b[i]) / 2;
  return m;
}
function bytes(x) {
  if (x instanceof Uint8Array) return x;
  if (typeof x === 'string') return Uint8Array.from(atob(x), (c) => c.charCodeAt(0));
  return Uint8Array.from(Array.isArray(x) ? x : Object.values(x));
}
function revive(a) {
  if (a?.wave) for (const k of ['low', 'mid', 'high']) a.wave[k] = bytes(a.wave[k]);
  return a;
}
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

export class Store extends EventTarget {
  songs = [];           // {id,title,artist,name,size,demo,a,status:'wait'|'work'|'ready'|'bad',progress,note}
  kept = [];
  meta = {};
  #buf = new Map();     // decoded stereo audio, only a few at a time (a five minute song is about 100 MB)
  #mem = new Map();     // blobs that could not be saved
  #queue = [];
  #busy = 0;
  #workers = [];
  #lanes = Math.min(2, Math.max(1, (navigator.hardwareConcurrency || 2) >> 1));
  persistent = true;

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  get(id) { return this.songs.find((s) => s.id === id); }
  get ready() { return this.songs.filter((s) => s.status === 'ready'); }
  get shown() { return this.ready.filter((s) => !s.demo || !this.meta.demosOff); }
  get own() { return this.songs.filter((s) => !s.demo); }

  async open() {
    try {
      const [songs, kept, keys, vals] = await Promise.all([
        tx(['songs'], 'readonly', (t) => t.objectStore('songs').getAll()),
        tx(['kept'], 'readonly', (t) => t.objectStore('kept').getAll()),
        tx(['meta'], 'readonly', (t) => t.objectStore('meta').getAllKeys()),
        tx(['meta'], 'readonly', (t) => t.objectStore('meta').getAll()),
      ]);
      keys.forEach((k, i) => { this.meta[k] = vals[i]; });
      this.kept = kept.sort((a, b) => a.order - b.order);
      for (const r of songs.sort((a, b) => a.added - b.added)) {
        const { analysis, v, ...s } = r;
        const fresh = analysis && v === ANALYSIS_VERSION;
        this.songs.push({ ...s, a: fresh ? analysis : null, status: fresh ? 'ready' : 'wait', progress: 0 });
        if (!fresh) this.#queue.push(r.id);
      }
    } catch { this.persistent = false; }
    if (!this.meta.demosOff || this.kept.some((k) => this.#uses(k))) await this.#loadDemos();
    this.emit('songs');
    this.#pump();
  }

  // A demo song that is part of a kept mix stays around, out of sight.
  #uses(k, id = 'demo-') { return k.aId.startsWith(id) || k.bId.startsWith(id); }
  async #loadDemos() {
    try {
      const base = new URL('demo/', import.meta.url);
      const r = await fetch(new URL('demo.json', base));
      if (!r.ok) return;
      const j = await r.json();
      this.license = j.license;
      for (const d of j.songs) {
        const id = 'demo-' + d.id;
        if (this.get(id) || (this.meta.demosOff && !this.kept.some((k) => this.#uses(k, id)))) continue;
        const saved = this.meta['fix:' + id];
        const good = saved && saved.v === ANALYSIS_VERSION && saved.file === d.file;
        const a = good ? saved.a : d.analysis ? revive(d.analysis) : null;
        this.songs.push({ id, title: d.title, artist: d.artist, name: d.file, url: new URL(d.file, base).href, file: d.file,
          demo: true, truth: truthOf(d.truth), a, status: a ? 'ready' : 'wait', progress: 0 });
        if (!a) this.#queue.push(id);
      }
    } catch { /* no demo songs: the page asks for yours instead */ }
  }

  async setMeta(k, v) {
    this.meta[k] = v;
    try { await tx(['meta'], 'readwrite', (t) => { t.objectStore('meta').put(v, k); }); } catch { /* not vital */ }
  }

  // Returns {added, skipped, bad:[names], unsaved:[names]}
  async add(files) {
    const out = { added: [], skipped: 0, bad: [], unsaved: [] };
    for (const f of files) {
      const audio = /^audio\//.test(f.type) || /\.(mp3|wav|flac|m4a|aac|ogg|opus|aiff?|webm|mp4)$/i.test(f.name);
      if (!audio) { if (!/^\./.test(f.name)) out.bad.push(f.name); continue; }
      if (this.songs.some((s) => s.name === f.name && s.size === f.size)) { out.skipped++; continue; }
      const id = newId(), tag = await readTags(f), nm = parseName(f.name);
      const s = { id, title: tag.title || nm.title, artist: tag.artist || nm.artist, name: f.name, size: f.size, added: Date.now() + out.added.length };
      // Copy the bytes: a File handle goes stale if the original is moved or edited.
      let blob;
      try { blob = new Blob([await f.arrayBuffer()], { type: f.type }); } catch { out.bad.push(f.name); continue; }
      try {
        await tx(['songs', 'audio'], 'readwrite', (t) => { t.objectStore('songs').put(s); t.objectStore('audio').put(blob, id); });
      } catch { this.#mem.set(id, blob); s.unsaved = true; out.unsaved.push(s.title); }
      this.songs.push({ ...s, a: null, status: 'wait', progress: 0 });
      this.#queue.push(id);
      out.added.push(id);
      this.emit('songs');
      this.#pump();
    }
    if (out.added.length) navigator.storage?.persist?.().catch(() => {});
    return out;
  }

  async #blob(s) {
    if (this.#mem.has(s.id)) return this.#mem.get(s.id);
    if (s.url) {
      const r = await fetch(s.url);
      if (!r.ok) throw new Error('missing');
      const b = await r.blob();
      this.#mem.set(s.id, b);
      return b;
    }
    const b = await tx(['audio'], 'readonly', (t) => t.objectStore('audio').get(s.id));
    if (!b) throw new Error('missing');
    return b;
  }

  #pump() {
    while (this.#busy < this.#lanes && this.#queue.length) {
      // your own songs go before the demo songs
      let i = this.#queue.findIndex((id) => this.get(id) && !this.get(id).demo);
      if (i < 0) i = 0;
      const s = this.get(this.#queue.splice(i, 1)[0]);
      if (!s) continue;
      this.#busy++;
      this.#analyse(s).finally(() => { this.#busy--; this.#pump(); });
    }
  }
  async #analyse(s) {
    s.status = 'work'; s.progress = 0;
    this.emit('songs');
    let mono;
    try { mono = toMono(await decodeAt(await this.#blob(s), MONO, 2)); }
    catch (e) {
      s.status = 'bad';
      s.note = e?.message === 'missing' ? 'The audio for this song is gone. Add the file again.' : 'This browser can\u2019t read this file. Try an MP3 or WAV.';
      this.emit('songs'); this.emit('bad', s);
      return;
    }
    if (mono.length < MONO * 20) { s.status = 'bad'; s.note = 'Too short. SURF needs at least 20 seconds.'; this.emit('songs'); this.emit('bad', s); return; }
    try {
      const a = await this.#work(s, mono);
      if (s.truth) Object.assign(a, s.truth);   // the artist states key and tempo of the demo songs
      s.a = a; s.status = 'ready';
      await this.#saveAnalysis(s);
      this.emit('songs'); this.emit('ready', s);
    } catch (e) {
      console.warn('SURF analysis:', e);
      s.status = 'bad'; s.note = e.message === 'worker' ? 'The listener didn\u2019t start. Reload the page and try again.' : 'SURF couldn\u2019t find a steady beat in this one.';
      this.emit('songs'); this.emit('bad', s);
    }
  }
  #work(s, mono) {
    const w = this.#workers.pop() || new Worker(new URL('worker-analyze.js', import.meta.url), { type: 'module' });
    return new Promise((ok, no) => {
      const done = (fn, v, reuse) => { w.onmessage = w.onerror = null; if (reuse) this.#workers.push(w); else w.terminate(); fn(v); };
      w.onmessage = ({ data }) => {
        if (data.id !== s.id) return;
        if (data.analysis) done(ok, data.analysis, true);
        else if (data.error) done(no, new Error(data.error), true);
        else if (data.progress != null) { s.progress = data.progress; this.emit('progress', s); }
      };
      w.onerror = (e) => { e.preventDefault?.(); done(no, new Error(e.message || 'worker'), false); };
      w.postMessage({ id: s.id, mono }, [mono.buffer]);
    });
  }
  async #saveAnalysis(s) {
    if (s.demo) return this.setMeta('fix:' + s.id, { v: ANALYSIS_VERSION, file: s.file, a: s.a });
    if (s.unsaved || this.get(s.id) !== s) return;
    const { a, status, progress, note, ...rec } = s;
    try { await tx(['songs'], 'readwrite', (t) => { t.objectStore('songs').put({ ...rec, analysis: a, v: ANALYSIS_VERSION }); }); } catch { /* re-analysed next visit */ }
  }

  // A Track for the mixer. Keeps the last few decoded songs only.
  #loading = new Map();
  async track(id) {
    const s = this.get(id);
    let buffer = this.#buf.get(id);
    if (!buffer) {
      if (!this.#loading.has(id)) this.#loading.set(id, this.#blob(s).then((b) => decodeAt(b, RATE, 2)).finally(() => this.#loading.delete(id)));
      buffer = await this.#loading.get(id);
    }
    this.#buf.delete(id); this.#buf.set(id, buffer);
    while (this.#buf.size > 4) this.#buf.delete(this.#buf.keys().next().value);
    return { id, title: s.title, artist: s.artist, buffer, a: s.a, demo: !!s.demo };
  }

  async fixGrid(id, change) {
    const s = this.get(id);
    const [{ regrid }, buf] = await Promise.all([import('./analyze.js'), this.#blob(s).then((b) => decodeAt(b, MONO, 2))]);
    s.a = regrid(s.a, change, toMono(buf));
    await this.#saveAnalysis(s);
    this.emit('songs');
  }

  async remove(id) {
    const s = this.get(id);
    this.songs = this.songs.filter((x) => x.id !== id);
    this.#queue = this.#queue.filter((x) => x !== id);
    this.#buf.delete(id); this.#mem.delete(id);
    if (!s.demo) try { await tx(['songs', 'audio'], 'readwrite', (t) => { t.objectStore('songs').delete(id); t.objectStore('audio').delete(id); }); } catch { /* gone from view anyway */ }
    this.emit('songs');
  }
  async setDemos(on) {
    await this.setMeta('demosOff', !on);
    if (on) { await this.#loadDemos(); this.#pump(); }
    else {
      const out = this.songs.filter((s) => s.demo && !this.kept.some((k) => this.#uses(k, s.id)));
      for (const s of out) { this.#buf.delete(s.id); this.#mem.delete(s.id); }
      this.songs = this.songs.filter((s) => !out.includes(s));
      this.#queue = this.#queue.filter((id) => this.get(id));
    }
    this.emit('songs');
  }

  // ---- kept transitions, in set order
  async #saveKept() {
    this.kept.forEach((k, i) => { k.order = i; });
    this.emit('kept');
    try {
      await tx(['kept'], 'readwrite', (t) => { const o = t.objectStore('kept'); o.clear(); this.kept.forEach((k) => { o.put(k); }); });
      return true;
    } catch { return false; }
  }
  keep(item) { this.kept.push({ id: newId(), at: Date.now(), ...item }); return this.#saveKept(); }
  unkeep(id) { this.kept = this.kept.filter((k) => k.id !== id); return this.#saveKept(); }
  moveKept(id, by) {
    const i = this.kept.findIndex((k) => k.id === id), j = i + by;
    if (i < 0 || j < 0 || j >= this.kept.length) return;
    [this.kept[i], this.kept[j]] = [this.kept[j], this.kept[i]];
    return this.#saveKept();
  }
}

function truthOf(t) {
  if (!t?.camelot) return null;
  const n = parseInt(t.camelot, 10), minor = t.camelot.endsWith('A'), major = ((n - 8) * 7 % 12 + 12) % 12;
  return { camelot: t.camelot, minor, tonic: minor ? (major + 9) % 12 : major, keySure: 1, gridSure: 1, downbeatSure: 1 };
}
