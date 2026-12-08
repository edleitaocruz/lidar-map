// Storage for downloaded sheets, indexes and rendered tiles.
// On Netlify this is Netlify Blobs; for local testing (LOCAL_STORE=dir) it is a folder on disk.
import fs from 'node:fs/promises';
import path from 'node:path';

const cache = new Map();

export async function getStoreFor(name) {
  if (cache.has(name)) return cache.get(name);
  let store;
  if (process.env.LOCAL_STORE) store = folderStore(path.join(process.env.LOCAL_STORE, name));
  else {
    const { getStore } = await import('@netlify/blobs');
    const s = getStore({ name, consistency: 'strong' });
    store = {
      getBytes: async k => { const v = await s.get(k, { type: 'arrayBuffer' }); return v ? new Uint8Array(v) : null; },
      getJSON: k => s.get(k, { type: 'json' }),
      setBytes: (k, v) => s.set(k, v),
      setJSON: (k, v) => s.setJSON(k, v),
      del: k => s.delete(k),
    };
  }
  cache.set(name, store);
  return store;
}

function folderStore(dir) {
  const file = k => path.join(dir, encodeURIComponent(k));
  return {
    async getBytes(k) { try { return new Uint8Array(await fs.readFile(file(k))); } catch { return null; } },
    async getJSON(k) { try { return JSON.parse(await fs.readFile(file(k), 'utf8')); } catch { return null; } },
    async setBytes(k, v) { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(file(k), Buffer.from(v)); },
    async setJSON(k, v) { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(file(k), JSON.stringify(v)); },
    async del(k) { try { await fs.unlink(file(k)); } catch {} },
  };
}
