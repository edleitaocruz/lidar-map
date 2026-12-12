// A stand-in for the GitHub contents API (only what notes use), kept in memory: GET a folder or a file
// (JSON with base64, or raw), PUT a file (with sha checks as GitHub does). Token "test-token"; repo "me/lidar-notes".
import crypto from 'node:crypto';
const files = new Map();   // path -> { buf, sha }
export const stats = { puts: 0 };
const sha = buf => crypto.createHash('sha1').update(buf).digest('hex');
export async function handle(req, res, url) {
  const m = /^\/fake\/gh\/repos\/([^/]+\/[^/]+)\/contents\/?(.*)$/.exec(url.pathname); if (!m) return false;
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Accept, Content-Type, X-GitHub-Api-Version', 'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return true; }
  const send = (code, body, type = 'application/json') => { res.writeHead(code, { ...cors, 'Content-Type': type }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); return true; };
  if (req.headers.authorization !== 'Bearer github_pat_test_token_123456789012345') return send(401, { message: 'Bad credentials' });
  if (m[1] !== 'me/lidar-notes') return send(404, { message: 'Not Found' });
  const p = decodeURIComponent(m[2]);
  if (process.env.FAKE_GH_LOG) console.log('GH', req.method, p, req.headers.accept || '');
  if (req.method === 'GET') {
    const f = files.get(p);
    if (f) return (req.headers.accept || '').includes('raw') ? send(200, f.buf, 'application/octet-stream') : send(200, { name: p.split('/').pop(), path: p, sha: f.sha, content: f.buf.toString('base64') });
    const kids = [...files.entries()].filter(([k]) => k.startsWith(p + '/') && !k.slice(p.length + 1).includes('/'));
    if (kids.length) return send(200, kids.map(([k, v]) => ({ name: k.split('/').pop(), path: k, sha: v.sha, type: 'file' })));
    return send(404, { message: 'Not Found' });
  }
  if (req.method === 'PUT') {
    let b = ''; for await (const c of req) b += c; const j = JSON.parse(b), cur = files.get(p);
    if (process.env.FAKE_GH_LOG) console.log('   sha sent', j.sha || '-', 'have', cur ? cur.sha : '-');
    if (cur && j.sha !== cur.sha) return send(409, { message: 'sha mismatch' });
    if (!cur && j.sha) return send(422, { message: 'no such file' });
    const buf = Buffer.from(j.content, 'base64'), s = sha(buf); files.set(p, { buf, sha: s }); stats.puts++;
    return send(cur ? 200 : 201, { content: { path: p, sha: s } });
  }
  return send(405, {});
}
export const peek = () => [...files.keys()];
