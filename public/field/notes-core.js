// Notes about places, kept in a private GitHub repository of your own: one JSON file per note (notes/<id>.json) and its
// photos beside it (photos/<id>/<n>.jpg). Shared by the Mac app and the field viewer. Everything is kept on the device too
// (IndexedDB), and changes made without a connection wait in an outbox until the next sync.
//
// A note: { id, title, text, tags: [], lat, lon, photos: [{ f: 'photos/<id>/1.jpg', w, h }], created, updated, deleted? }

const DB = 'lidar-notes', VER = 1;
function idb() {
  return new Promise((ok, no) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => { const d = r.result; for (const s of ['notes', 'outbox', 'photos', 'meta']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s); };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await idb();
  return new Promise((ok, no) => { const t = d.transaction(store, mode), s = t.objectStore(store); const out = fn(s); t.oncomplete = () => ok(out instanceof IDBRequest ? out.result : out && 'result' in out ? out.result : out); t.onerror = () => no(t.error); });
}
const get = (st, k) => tx(st, 'readonly', s => s.get(k));
const put = (st, k, v) => tx(st, 'readwrite', s => s.put(v, k));
const del = (st, k) => tx(st, 'readwrite', s => s.delete(k));
const all = st => tx(st, 'readonly', s => { const out = []; const c = s.openCursor(); c.onsuccess = () => { const x = c.result; if (x) { out.push([x.key, x.value]); x.continue(); } }; return { get result() { return out; } }; });

const b64 = buf => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const utf8b64 = str => b64(new TextEncoder().encode(str));
export const newId = () => `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 8)}`;

/** Shrinks a photo (File/Blob) to at most `max` pixels on its longer side, as JPEG. */
export async function shrinkPhoto(file, max = 2000) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => createImageBitmap(file));
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
  return { blob, w, h };
}

/** Links in note text become clickable; everything else is escaped. */
export function linkify(text) {
  const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return esc(text || '').replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)"']/g, u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`).replace(/\n/g, '<br>');
}

/**
 * The notes store. key: { repo: 'owner/name', token } (null: notes stay on this device only, until a key is given).
 * api: the GitHub API address (a stand-in for tests).
 */
export function Notes({ key = null, api = 'https://api.github.com' } = {}) {
  let K = key, busy = null;
  const gh = async (path, opt = {}) => {
    const r = await fetch(`${api}/repos/${K.repo}/${path}`, { ...opt, headers: { Authorization: `Bearer ${K.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(opt.headers || {}) }, cache: 'no-store' });
    return r;
  };
  const ok = async r => { if (!r.ok) { const t = await r.text().catch(() => ''); const e = new Error(r.status === 401 ? 'The notes key was refused (expired or wrong).' : r.status === 404 ? 'The notes repository was not found (or the key cannot see it).' : `GitHub answered ${r.status}${t ? ': ' + t.slice(0, 120) : ''}`); e.status = r.status; throw e; } return r; };

  async function shaOf(path) { return (await get('meta', 'sha:' + path)) || null; }
  async function putFile(path, contentB64, message) {
    let sha = await shaOf(path);
    for (let tries = 0; tries < 2; tries++) {
      const r = await gh(`contents/${path}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, content: contentB64, ...(sha ? { sha } : {}) }) });
      if (r.status === 409 || r.status === 422) {   // the file changed elsewhere (or exists): take its current version and write over it
        const cur = await gh(`contents/${path}`); sha = cur.ok ? (await cur.json()).sha : null; continue;
      }
      await ok(r); const j = await r.json(); await put('meta', 'sha:' + path, j.content.sha); return;
    }
    throw new Error('Could not save to GitHub (it kept changing).');
  }

  /** Pushes what waits in the outbox, oldest first. */
  async function push() {
    const items = (await all('outbox')).sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
    for (const [k, it] of items) {
      if (it.kind === 'photo') { const blob = await get('photos', it.path); if (blob) await putFile(it.path, b64(await blob.arrayBuffer()), `Photo for note ${it.id}`); }
      else if (it.kind === 'note') { const n = await get('notes', it.id); if (n) await putFile(`notes/${it.id}.json`, utf8b64(JSON.stringify(n, null, 1)), `${n.deleted ? 'Remove' : 'Note'}: ${n.title || it.id}`); }
      await del('outbox', k);
    }
  }
  /** Fetches notes that are new or changed on GitHub. */
  async function pull() {
    const r = await gh('contents/notes'); if (r.status === 404) return; await ok(r);
    const list = (await r.json()).filter(f => f.name.endsWith('.json'));
    const waiting = new Set((await all('outbox')).filter(([, v]) => v.kind === 'note').map(([, v]) => v.id));
    for (const f of list) {
      const id = f.name.slice(0, -5); if (waiting.has(id)) continue;
      if ((await shaOf(`notes/${f.name}`)) === f.sha) continue;
      const g = await ok(await gh(`contents/notes/${f.name}`, { headers: { Accept: 'application/vnd.github.raw' } }));
      const n = await g.json(); await put('notes', id, n); await put('meta', `sha:notes/${f.name}`, f.sha);
    }
  }
  return {
    get connected() { return !!K; },
    setKey(k) { K = k; },
    /** All notes kept on this device (removed ones left out), newest first. */
    async list() { return (await all('notes')).map(([, n]) => n).filter(n => !n.deleted).sort((a, b) => (b.updated || '').localeCompare(a.updated || '')); },
    async listAll() { return (await all('notes')).map(([, n]) => n); },
    async waiting() { return (await all('outbox')).length; },
    /** Sends waiting changes and fetches new ones. Resolves to { ok, error? }; never throws. */
    sync() {
      if (!K) return Promise.resolve({ ok: false, error: 'not connected' });
      if (busy) return busy;
      busy = (async () => { try { await push(); await pull(); return { ok: true }; } catch (e) { return { ok: false, error: e.message, offline: e instanceof TypeError }; } finally { busy = null; } })();
      return busy;
    },
    /** Saves a note (new or changed) with any new photos ({ blob, w, h }); kept here at once, sent at the next sync. */
    async save(note, newPhotos = []) {
      const now = new Date().toISOString(), n = { tags: [], photos: [], ...note, id: note.id || newId(), created: note.created || now, updated: now };
      let i = n.photos.reduce((m, p) => Math.max(m, +(/(\d+)\.jpg$/.exec(p.f) || [0, 0])[1]), 0);
      for (const p of newPhotos) { const f = `photos/${n.id}/${++i}.jpg`; await put('photos', f, p.blob); n.photos.push({ f, w: p.w, h: p.h }); await put('outbox', 'p:' + f, { kind: 'photo', path: f, id: n.id, t: Date.now() }); }
      await put('notes', n.id, n); await put('outbox', 'n:' + n.id, { kind: 'note', id: n.id, t: Date.now() + 1 });
      return n;
    },
    async remove(id) { const n = await get('notes', id); if (n) await this.save({ ...n, deleted: true }); },
    /** A photo as an object URL: from this device, else fetched from GitHub (and kept). */
    async photoURL(f) {
      let blob = await get('photos', f);
      if (!blob && K) { const r = await gh(`contents/${f}`, { headers: { Accept: 'application/vnd.github.raw' } }); if (r.ok) { blob = await r.blob(); await put('photos', f, blob); } }
      return blob ? URL.createObjectURL(blob) : null;
    },
    async photoBlob(f) { return (await get('photos', f)) || null; },
  };
}
