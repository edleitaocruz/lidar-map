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
      // [{ key, size }] for keys starting with prefix (size unknown on Blobs: null)
      list: async (prefix = '', opts) => { const { blobs } = await s.list({ prefix }); return blobs.map(b => ({ key: b.key, size: null })); },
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
    // Returns the bytes freed (0 if there was nothing).
    async del(k) { try { const { size } = await fs.stat(file(k)); await fs.unlink(file(k)); return size; } catch { return 0; } },
    // [{ key, size }] for keys starting with prefix; sizes read in parallel, or skipped with { sizes: false }.
    async list(prefix = '', { sizes = true } = {}) {
      let names = []; try { names = await fs.readdir(dir); } catch { return []; }
      const out = names.map(n => ({ n, key: decodeURIComponent(n), size: 0 })).filter(e => e.key.startsWith(prefix));
      if (sizes) for (let i = 0; i < out.length; i += 256) await Promise.all(out.slice(i, i + 256).map(async e => { try { e.size = (await fs.stat(path.join(dir, e.n))).size; } catch {} }));
      return out.map(({ key, size }) => ({ key, size }));
    },
  };
}
