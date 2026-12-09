#!/usr/bin/env node
// Runs LIDAR map on your own computer: the website plus the same API the Netlify functions provide.
//   node local.mjs                 start (asks for your DGT login the first time)
//   node local.mjs --forget-login  delete the saved DGT login
//   PORT=9000 node local.mjs       use another port
// Downloaded sheets and tiles are kept in ./data. Your DGT login is kept in ./.dgt-login.json,
// readable only by your user account, and is never sent anywhere except the DGT sign-in page.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8888;
const LOGIN_FILE = path.join(root, '.dgt-login.json');

if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error(`LIDAR map needs Node.js 20 or newer; this is ${process.version}.`);
  process.exit(1);
}
if (process.argv.includes('--forget-login')) {
  fs.rmSync(LOGIN_FILE, { force: true });
  console.log('Saved DGT login deleted.');
  process.exit(0);
}

function ask(question, hidden = false) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = s => { if (s.includes(question)) process.stdout.write(s); };
    rl.question(question, a => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(a.trim()); });
  });
}

async function loadLogin() {
  if (process.env.DGT_EMAIL && process.env.DGT_PASSWORD) return;
  try {
    const { email, password } = JSON.parse(fs.readFileSync(LOGIN_FILE, 'utf8'));
    if (email && password) { process.env.DGT_EMAIL = email; process.env.DGT_PASSWORD = password; return; }
  } catch {}
  if (!process.stdin.isTTY) { console.log('No DGT login saved: Portugal will use the coarse global data.'); return; }
  console.log('\nLIDAR map uses your free DGT data-centre account (cdd.dgterritorio.gov.pt) to download');
  console.log('Portugal’s 50 cm LiDAR. It is saved on this computer only. Press Enter to skip.\n');
  const email = await ask('DGT email: ');
  if (!email) { console.log('Skipped: Portugal will use the coarse global data.'); return; }
  const password = await ask('DGT password (hidden): ', true);
  fs.writeFileSync(LOGIN_FILE, JSON.stringify({ email, password }), { mode: 0o600 });
  process.env.DGT_EMAIL = email; process.env.DGT_PASSWORD = password;
  console.log('Saved. Run "node local.mjs --forget-login" to remove it.');
}

await loadLogin();
const argAfter = flag => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv.slice(i + 1) : null; };
if (process.argv.includes('--test-madeira')) {
  process.env.LOCAL_STORE = path.join(root, 'data');
  const m = (await import('./adapters/pt-madeira.mjs')).default;
  try { await m.diagnose(path.join(root, 'data', 'madeira-debug')); } catch (e) { console.log('Madeira test failed:', e.message); }
  process.exit(0);
}
if (argAfter('--diagnose-download')) {
  process.env.LOCAL_STORE = path.join(root, 'data');
  const dgt = await import('./lib/dgt.mjs');
  const [coll = 'MDT-50cm', num = '190441'] = argAfter('--diagnose-download');
  console.log(`Trying four ways to download ${coll} ${num} (each with a fresh link)...`);
  console.log((await dgt.diagnoseDownload(coll, num)).join('\n'));
  process.exit(0);
}
if (argAfter('--test-link') || argAfter('--try-url')) {
  process.env.LOCAL_STORE = path.join(root, 'data');
  process.env.LIDAR_DEBUG ??= '1';
  const dgt = await import('./lib/dgt.mjs');
  if (argAfter('--test-link')) {
    const [coll = 'MDT-50cm', num = '169348'] = argAfter('--test-link');
    const r = await dgt.testLink(coll, num);
    console.log(`\nCookies held for DGT (names only): ${r.cookies.join(', ') || 'none'}`);
    if (!r.items.length) console.log(`No ${coll} sheet ${num} found.`);
    for (const i of r.items) console.log(`\n${i.id}  version ${i.version || '?'}\n${i.href}`);
    console.log('\nOpen the first link in Firefox (signed in to DGT) and say whether the file downloads.');
  } else {
    const [url] = argAfter('--try-url'), cookie = argAfter('--cookie')?.[0];
    console.log(await dgt.tryUrl(url, cookie));
  }
  process.exit(0);
}
if (process.argv.includes('--save-dgt-pages')) {
  const { savePages } = await import('./lib/dgt.mjs');
  process.env.LOCAL_STORE = path.join(root, 'data');
  const dir = path.join(root, 'dgt-pages');
  console.log('Signing in to DGT and saving its pages and scripts...');
  const out = await savePages(dir);
  console.log(out.join('\n') + `\n\nSaved to ${dir}`);
  process.exit(0);
}
process.env.LOCAL_STORE = path.join(root, 'data');
process.env.LIDAR_DEBUG ??= '1';

const routes = [];
for (const f of fs.readdirSync(path.join(root, 'netlify/functions')).filter(f => f.endsWith('.mjs'))) {
  const mod = await import(path.join(root, 'netlify/functions', f));
  routes.push({ re: new RegExp('^' + mod.config.path.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler: mod.default });
}

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const pub = path.join(root, 'public');

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    for (const r of routes) {
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await new Promise(ok => { const b = []; req.on('data', d => b.push(d)); req.on('end', () => ok(Buffer.concat(b))); });
      const resp = await r.handler(new Request(url, { method: req.method, headers: req.headers, body }), { params: m.groups || {} });
      if (url.pathname.startsWith('/api/fetch') || resp.status >= 400) console.log(`${new Date().toLocaleTimeString()} ${req.method} ${url.pathname}${url.search} -> ${resp.status}`);
      res.writeHead(resp.status, Object.fromEntries(resp.headers));
      return res.end(Buffer.from(await resp.arrayBuffer()));
    }
    const file = path.normalize(path.join(pub, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
    if (file.startsWith(pub) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(file));
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found');
  } catch (e) {
    console.error(e);
    res.writeHead(500, { 'Content-Type': 'text/plain' }); res.end(String(e.message));
  }
}).listen(PORT, '127.0.0.1', () => {
  const link = `http://localhost:${PORT}`;
  console.log(`\nLIDAR map is running at ${link}\nKeep this window open while you use it. Press Ctrl+C to stop.\n`);
  if (process.platform === 'darwin' && !process.env.NO_OPEN) spawn('open', [link], { stdio: 'ignore', detached: true }).unref();
});
