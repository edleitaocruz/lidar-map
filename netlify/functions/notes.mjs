// /api/notes — the Mac side of notes (the notes themselves live in your private GitHub repository; see public/field/notes-core.js):
//   GET                          { key: { repo, token } | null, folder, folderOk }   (key only to this computer's own page)
//   POST {key: {repo, token}}    remembers the key (.notes-key, readable by your user only); {key: null} forgets it
//   POST {mirror: note}          writes the note into the notes folder as text (note.md); answers which photos are missing
//   PUT  ?f=photos/<id>/<n>.jpg  body: the photo, written beside its note in the folder
//   POST {reveal: true}          opens the folder in Finder
// The folder: NOTES_FOLDER, else "LiDAR notes" in iCloud Drive when iCloud Drive is on this Mac, else data/notes-folder.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { json } from '../../lib/http.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), KEYF = path.join(ROOT, '.notes-key');
async function folder() {
  if (process.env.NOTES_FOLDER) return process.env.NOTES_FOLDER;
  const icloud = path.join(os.homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
  try { await fs.access(icloud); return path.join(icloud, 'LiDAR notes'); } catch {}
  return path.resolve(process.env.LOCAL_STORE || 'data', '..', 'notes-folder');
}
const safe = s => String(s || '').normalize('NFC').replace(/[\/\\:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
const idOk = id => /^[0-9a-z-]{6,40}$/.test(id || '');

/** The note's folder: found by its id (titles change), named "<date> <title>". */
async function noteDir(base, n, create) {
  const want = `${(n.created || '').slice(0, 10)} ${safe(n.title) || 'Note'}`.trim();
  await fs.mkdir(base, { recursive: true });
  let found = null;
  for (const d of await fs.readdir(base, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith('_')) continue;
    const md = await fs.readFile(path.join(base, d.name, 'note.md'), 'utf8').catch(() => '');
    if (md.includes(`\nid: ${n.id}\n`)) { found = d.name; break; }
  }
  if (!found) { if (!create) return null; await fs.mkdir(path.join(base, want), { recursive: true }); return path.join(base, want); }
  if (found !== want) { try { await fs.rename(path.join(base, found), path.join(base, want)); return path.join(base, want); } catch {} }
  return path.join(base, found);
}
function markdown(n) {
  const coords = `${(+n.lat).toFixed(6)}, ${(+n.lon).toFixed(6)}`;
  return `---\nid: ${n.id}\ntitle: ${JSON.stringify(n.title || '')}\ncreated: ${n.created}\nupdated: ${n.updated}\ntags: [${(n.tags || []).map(t => JSON.stringify(t)).join(', ')}]\n${n.must ? 'must_visit: true\n' : ''}` +
    `position: ${coords}\nmap: https://www.openstreetmap.org/?mlat=${(+n.lat).toFixed(6)}&mlon=${(+n.lon).toFixed(6)}#map=16/${(+n.lat).toFixed(5)}/${(+n.lon).toFixed(5)}\n---\n\n` +
    `# ${n.title || 'Note'}\n\n${n.text || ''}\n\n${(n.photos || []).map(p => `![](${path.basename(p.f)})`).join('\n')}\n`;
}

export default async req => {
  if (!process.env.LOCAL_STORE) return json({ error: 'Notes are set up from the app on your own computer.' }, 400);
  const base = await folder(), url = new URL(req.url);
  if (req.method === 'GET') {
    let key = null; try { key = JSON.parse(await fs.readFile(KEYF, 'utf8')); } catch {}
    let folderOk = true; try { await fs.mkdir(base, { recursive: true }); } catch { folderOk = false; }
    return json({ key, folder: base, folderOk, icloud: base.includes('com~apple~CloudDocs') });
  }
  if (req.method === 'PUT') {
    const f = url.searchParams.get('f') || '', m = /^photos\/([0-9a-z-]{6,40})\/(\d{1,4})\.jpg$/.exec(f); if (!m) return json({ error: 'bad photo' }, 400);
    const n = JSON.parse(url.searchParams.get('note') || '{}'); if (n.id !== m[1]) return json({ error: 'photo of another note' }, 400);
    const dir = await noteDir(base, n, true); await fs.writeFile(path.join(dir, `${m[2]}.jpg`), Buffer.from(await req.arrayBuffer()));
    return json({ ok: true });
  }
  const body = await req.json().catch(() => ({}));
  if ('key' in body) {
    if (body.key === null) { await fs.rm(KEYF, { force: true }); return json({ ok: true }); }
    const repo = String(body.key.repo || '').trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, ''), token = String(body.key.token || '').trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return json({ error: 'The repository should look like owner/name.' }, 400);
    if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(token)) return json({ error: 'That does not look like a GitHub access token (it starts with github_pat_).' }, 400);
    await fs.writeFile(KEYF, JSON.stringify({ repo, token }), { mode: 0o600 });
    return json({ ok: true, key: { repo, token } });
  }
  if (body.mirror) {
    const n = body.mirror; if (!idOk(n.id)) return json({ error: 'bad note' }, 400);
    if (n.deleted) {
      const dir = await noteDir(base, n, false);
      if (dir) { await fs.mkdir(path.join(base, '_removed'), { recursive: true }); await fs.rename(dir, path.join(base, '_removed', path.basename(dir))).catch(() => {}); }
      return json({ ok: true, missing: [] });
    }
    const dir = await noteDir(base, n, true);
    await fs.writeFile(path.join(dir, 'note.md'), markdown(n));
    const missing = [];
    for (const p of n.photos || []) { try { await fs.access(path.join(dir, path.basename(p.f))); } catch { missing.push(p.f); } }
    return json({ ok: true, missing });
  }
  if (body.reveal) {
    await fs.mkdir(base, { recursive: true });
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
    execFile(cmd, [base], () => {}); return json({ ok: true });
  }
  return json({ error: 'unknown request' }, 400);
};
export const config = { path: '/api/notes' };
