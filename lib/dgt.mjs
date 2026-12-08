// Client for the DGT data centre (cdd.dgterritorio.gov.pt): Keycloak login with a cookie session,
// STAC search, and sheet download through a signed redirect. Modelled on the dgt_lidar function in
// GMT.jl (GPL-2.0), itself based on qgispt/dgtcd_downer.
// Credentials come from DGT_EMAIL / DGT_PASSWORD and are never logged or returned.
import { getStoreFor } from './store.mjs';

const MAIN = process.env.DGT_BASE || 'https://cdd.dgterritorio.gov.pt';
const AUTH = process.env.DGT_AUTH_BASE || 'https://auth.cdd.dgterritorio.gov.pt';
const OIDC = `${AUTH}/realms/dgterritorio/protocol/openid-connect`;
const SEARCH = `${MAIN}/dgt-be/v1/search`;
const SESSION_MAX_AGE = 20 * 60 * 1000;
// The data centre is built for browsers; requests look like the ones the reference downloader sends.
const BROWSER = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:161.0) Gecko/20100101 Firefox/161.0',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-GB,en;q=0.9',
};
// Exactly what Firefox sends when the download arrow on the portal's Downloads page is clicked.
const DOWNLOAD_CLICK = () => ({
  Referer: `${MAIN}/dgt-fe/downloads?redirect=/dgt-fe/mapa`,
  'Upgrade-Insecure-Requests': '1',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'same-origin',
  'Sec-Fetch-User': '?1',
  Priority: 'u=0, i',
});

const debug = (...a) => { if (process.env.LIDAR_DEBUG) console.log('  [dgt]', ...a); };

export const hasCredentials = () => !!(process.env.DGT_EMAIL && process.env.DGT_PASSWORD);

/* ---------- cookie jar (by domain, path and name, like a browser) ---------- */
class Jar {
  constructor(data) { this.c = Array.isArray(data) ? data : []; }
  store(url, res) {
    const u = new URL(url);
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : splitCookies(res.headers.get('set-cookie'));
    for (const line of list) {
      const [pair, ...attrs] = line.split(';');
      const eq = pair.indexOf('='); if (eq < 1) continue;
      const name = pair.slice(0, eq).trim(), value = pair.slice(eq + 1).trim();
      let domain = u.hostname, hostOnly = true, path = u.pathname.replace(/\/[^/]*$/, '') || '/';
      for (const a of attrs) {
        const i = a.indexOf('='), k = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase(), v = i < 0 ? '' : a.slice(i + 1).trim();
        if (k === 'domain' && v) { domain = v.replace(/^\./, '').toLowerCase(); hostOnly = false; }
        if (k === 'path' && v.startsWith('/')) path = v;
      }
      const expired = attrs.some(a => /max-age\s*=\s*(0|-)/i.test(a)) || (/expires=/i.test(line) && /1970/.test(line));
      this.c = this.c.filter(x => !(x.name === name && x.domain === domain && x.path === path));
      if (!expired) this.c.push({ name, value, domain, path, hostOnly });
    }
  }
  header(url) {
    const u = new URL(url), host = u.hostname;
    return this.c
      .filter(x => (x.hostOnly ? host === x.domain : host === x.domain || host.endsWith('.' + x.domain)) && (u.pathname === x.path || u.pathname.startsWith(x.path.endsWith('/') ? x.path : x.path + '/')))
      .sort((a, b) => b.path.length - a.path.length)
      .map(x => `${x.name}=${x.value}`).join('; ');
  }
}
function splitCookies(h) { return h ? h.split(/,(?=\s*[^;=\s]+=)/) : []; }

async function request(jar, url, opts = {}, follow = true) {
  let method = opts.method || 'GET', body = opts.body, headers = { ...BROWSER, ...(opts.headers || {}) };
  for (let hop = 0; hop < 12; hop++) {
    const ck = jar.header(url);
    const res = await fetch(url, { method, body, headers: ck ? { ...headers, Cookie: ck } : headers, redirect: 'manual', signal: opts.signal || AbortSignal.timeout(30000) });
    jar.store(url, res);
    const loc = res.headers.get('location');
    if (!follow || res.status < 300 || res.status >= 400 || !loc) return { res, url };
    url = new URL(loc, url).toString();
    if (res.status === 302 || res.status === 303 || (res.status === 301 && method === 'POST')) { method = 'GET'; body = undefined; delete headers['Content-Type']; }
  }
  throw new Error('Too many redirects');
}

const decodeHtml = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/* ---------- session ---------- */
let memo = null; // { jar, t }

async function login() {
  if (!hasCredentials()) throw Object.assign(new Error('DGT login is not set up (DGT_EMAIL / DGT_PASSWORD).'), { code: 'no-credentials' });
  const jar = new Jar();
  await request(jar, MAIN);
  // Sign in through the portal's own login route (its "Autenticar" button). It sets up the
  // OIDC state the backend needs for downloads; building the Keycloak address by hand gives a
  // session that can search but fails on downloads with HTTP 500.
  let { res, url: formPage } = await request(jar, `${MAIN}/auth/login`);
  let page = await res.text();
  if (!/kc-form-login/i.test(page)) {
    debug(`login route ended at ${where(formPage)} without a form; trying the Keycloak address directly`);
    const q = new URLSearchParams({ client_id: 'aai-oidc-dgt', response_type: 'code', redirect_uri: `${MAIN}/auth/callback`, scope: 'openid profile email' });
    ({ res, url: formPage } = await request(jar, `${OIDC}/auth?${q}`));
    page = await res.text();
  }
  const form = /<form[^>]*id=['"]kc-form-login['"][^>]*action=['"]([^'"]+)['"]/i.exec(page) || /<form[^>]*action=['"]([^'"]+)['"][^>]*id=['"]kc-form-login['"]/i.exec(page);
  if (form) {
    const fields = new URLSearchParams();
    for (const m of page.matchAll(/<input[^>]*type=['"]hidden['"][^>]*>/gi)) {
      const n = /name=['"]([^'"]+)['"]/.exec(m[0]), v = /value=['"]([^'"]*)['"]/.exec(m[0]);
      if (n) fields.set(n[1], v ? decodeHtml(v[1]) : '');
    }
    fields.set('username', process.env.DGT_EMAIL); fields.set('password', process.env.DGT_PASSWORD);
    const action = new URL(decodeHtml(form[1]), formPage).toString();
    const r = await request(jar, action, { method: 'POST', body: fields.toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: new URL(formPage).origin, Referer: formPage } });
    debug(`login finished at ${where(r.url)} (HTTP ${r.res.status})`);
    // A failed sign-in leaves us on the Keycloak page with the login form shown again.
    if (r.url.startsWith(AUTH) && r.res.status === 200 && /kc-form-login/i.test(await r.res.text())) throw Object.assign(new Error('DGT rejected the email or password.'), { code: 'bad-credentials' });
  } else debug(`no login form found at ${where(formPage)}`);
  if (!(await sessionWorks(jar))) throw Object.assign(new Error('Signed in to DGT, but the data centre did not accept the session.'), { code: 'session-failed' });
  memo = { jar, t: Date.now() };
  const s = await getStoreFor('dgt');
  await s.setJSON('session', { c: jar.c, t: memo.t, v: 3 });
  return jar;
}

async function sessionWorks(jar) {
  const { res } = await request(jar, SEARCH, { method: 'POST', body: JSON.stringify({ bbox: [-8.5, 40.09, -8.49, 40.1], limit: 1 }), headers: { 'Content-Type': 'application/json' } }, false);
  return res.status === 200;
}

async function session(force = false) {
  if (!force && memo && Date.now() - memo.t < SESSION_MAX_AGE) return memo.jar;
  if (!force) {
    const s = await getStoreFor('dgt'), saved = await s.getJSON('session');
    if (saved && saved.v === 3 && Date.now() - saved.t < SESSION_MAX_AGE) { memo = { jar: new Jar(saved.c), t: saved.t }; return memo.jar; }
  }
  return login();
}

/* ---------- STAC search ---------- */
// The portal's own map searches with a CQL2 filter (area AND collection), 200 per page, paging
// with a token. Download links from that search work; links from the older {bbox, collections}
// form fail with HTTP 500, so the CQL2 form is used and the old one is only a fallback.
function parseItems(json) {
  const feats = json.features || (json.data && json.data.features) || [];
  return feats.map(f => {
    const assets = Object.values(f.assets || {});
    const a = assets.find(x => /tiff/i.test(x.type || '') || /\.tiff?($|\?)/i.test(x.href || '')) || assets[0];
    const ring = f.geometry && f.geometry.coordinates ? (f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates[0][0] : f.geometry.coordinates[0]) : null;
    const id = f.id || '';
    const num = (/-(\d{6})-/.exec(id) || /(\d{6})/.exec(id) || [])[1] || id;
    const p = f.properties || {};
    return { id, num, href: a && a.href, ring, bbox: f.bbox, version: Number(p.version) || 0, date: p.datetime || p.end_datetime || '' };
  }).filter(x => x.href && x.ring);
}

async function post(jar, body, collection) {
  const headers = { 'Content-Type': 'application/json', Accept: '*/*', Origin: MAIN, Referer: `${MAIN}/dgt-fe/mapa?collection=${encodeURIComponent(collection)}` };
  const { res } = await request(jar, SEARCH, { method: 'POST', body: JSON.stringify(body), headers }, false);
  return res;
}

/** Items of one collection intersecting a lon/lat bbox: [{ id, num, href, ring, version }], newest version first. */
export async function search(collection, [w, s, e, n]) {
  const polygon = { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
  const cql = token => ({
    'filter-lang': 'cql2-json',
    filter: { op: 'and', args: [{ op: 'intersects', args: [{ property: 'geometry' }, polygon] }, { op: 'eq', args: [{ property: 'collection' }, collection] }] },
    limit: 200, ...(token ? { token } : {}),
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const jar = await session(attempt > 0);
    let items = [], token = null, res, pages = 0, form = 'cql2';
    do {
      res = await post(jar, cql(token), collection);
      if (res.status !== 200) break;
      const json = await res.json();
      if (json.code || json.error) { res = { status: 502 }; break; }
      items.push(...parseItems(json));
      token = (json.links || []).find(l => l.rel === 'next')?.body?.token || null;
    } while (token && ++pages < 10);
    if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) continue;
    if (res.status !== 200) {
      // Fallback: the older search form.
      form = 'bbox';
      res = await post(jar, { bbox: [w, s, e, n], collections: [collection], limit: 1000 }, collection);
      if (res.status === 401 || res.status === 403) continue;
      if (res.status !== 200) throw new Error(`DGT search failed (HTTP ${res.status})`);
      items = parseItems(await res.json());
    }
    debug(`search ${collection} (${form}): ${items.length} item(s)`);
    return items.sort((x, y) => (x.num === y.num ? (y.version - x.version) || String(y.date).localeCompare(String(x.date)) || y.id.localeCompare(x.id) : 0));
  }
  throw new Error('DGT session expired and signing in again failed.');
}

/* ---------- download ---------- */
const where = u => { try { const x = new URL(u); return x.host + x.pathname; } catch { return '(bad url)'; } };
async function peek(res) { try { return (await res.text()).replace(/\s+/g, ' ').slice(0, 300); } catch { return ''; } }

/** Downloads one sheet. Links from a search are single-use and short-lived, so each call uses
 * a fresh link and never retries the same one. Throws { retryable } on failure. */
let lastStart = 0;

// The portal answers HTTP 500 to download requests made by Node's own HTTP client, and accepts
// the identical request made by curl (tested 2026-12-08). So the portal step goes through curl,
// and the file itself is then fetched from the storage server it redirects to.
async function curlStep(href, headers, opts = {}) {
  const { spawn } = await import('node:child_process'), os = await import('node:os'), fsp = await import('node:fs/promises'), path = await import('node:path');
  const tmp = path.join(os.tmpdir(), `dgt-${process.pid}-${Date.now()}.bin`);
  const args = ['-s', '--connect-timeout', '20', '--max-time', String(opts.maxTime || 60), '-o', tmp, '-w', '%{http_code}\n%{redirect_url}\n%{content_type}', href];
  for (const [k, v] of Object.entries(headers)) if (v) args.push('-H', `${k}: ${v}`);
  const out = await new Promise((resolve, reject) => {
    const p = spawn('curl', args); let o = '';
    p.stdout.on('data', d => o += d); p.on('error', reject); p.on('close', code => (code === 0 ? resolve(o) : reject(new Error(`curl exited with ${code}`))));
  });
  const [code, redirect, type] = out.split('\n');
  let body = null; try { body = await fsp.readFile(tmp); } catch {} finally { fsp.rm(tmp, { force: true }).catch(() => {}); }
  return { status: Number(code) || 0, redirect: redirect || '', type: type || '', body };
}

export async function download(href, signal) {
  // Be gentle with the portal: at most one download start every 1.5 s from this process.
  const wait = lastStart + 1500 - Date.now(); lastStart = Math.max(Date.now(), lastStart + 1500);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  const jar = await session();
  debug(`asking the portal for ${where(href)} ...`);
  const headers = { ...BROWSER, ...DOWNLOAD_CLICK(), Cookie: jar.header(href) };
  let step;
  try { step = await curlStep(href, headers); }
  catch (e) {
    if (e.code !== 'ENOENT') throw Object.assign(new Error(`curl failed: ${e.message}`), { retryable: true });
    // No curl on this machine: try Node's client (the portal may refuse it).
    const { res, url } = await request(jar, href, { signal, headers: DOWNLOAD_CLICK() }, false);
    step = { status: res.status, redirect: res.headers.get('location') ? new URL(res.headers.get('location'), url).toString() : '', type: res.headers.get('content-type') || '', body: Buffer.from(await res.arrayBuffer()) };
  }
  debug(`GET ${where(href)} -> ${step.status} ${step.type}${step.redirect ? ' -> ' + where(step.redirect) : ''}`);
  if (step.status >= 300 && step.status < 400 && step.redirect) {
    if (/\/login|openid-connect|\/auth\b/i.test(step.redirect)) { memo = null; throw Object.assign(new Error('DGT session expired'), { retryable: true }); }
    // The file itself, from the storage server: curl first (proven with this portal), Node as a fallback.
    debug(`downloading ${where(step.redirect)} ...`);
    try {
      const f = await curlStep(step.redirect, { 'User-Agent': BROWSER['User-Agent'] }, { maxTime: 240 });
      debug(`curl ${where(step.redirect)} -> ${f.status} ${f.type} ${f.body ? f.body.length : 0} bytes`);
      if (f.status === 200 && f.body && f.body.length > 1000) return new Uint8Array(f.body);
    } catch (e) { debug(`curl failed: ${e.message}`); }
    const file = await fetch(step.redirect, { signal: AbortSignal.timeout(180000), headers: { 'User-Agent': BROWSER['User-Agent'] } }).catch(e => ({ ok: false, status: 'timeout/' + e.name }));
    debug(`node ${where(step.redirect)} -> ${file.status}`);
    if (file.ok) return new Uint8Array(await file.arrayBuffer());
    throw Object.assign(new Error(`The file server did not deliver the sheet (${file.status})`), { retryable: true });
  }
  if (step.status === 200 && step.body && !/text\/html|json/i.test(step.type)) return new Uint8Array(step.body);
  const text = step.body ? step.body.toString('utf8', 0, 300).replace(/\s+/g, ' ') : '';
  if (/text\/html/i.test(step.type) || step.status === 401) memo = null;
  throw Object.assign(new Error(`HTTP ${step.status} from the data centre${text ? ': ' + text.slice(0, 120) : ''}`), { retryable: true });
}

/** Step-by-step check used by /api/status. Never includes credentials. */
export async function diagnose() {
  const steps = [];
  if (!hasCredentials()) return { ok: false, steps: [{ step: 'credentials', ok: false, detail: 'DGT_EMAIL and/or DGT_PASSWORD are not set in Netlify.' }] };
  steps.push({ step: 'credentials', ok: true });
  try { await session(true); steps.push({ step: 'login', ok: true }); }
  catch (e) { steps.push({ step: 'login', ok: false, detail: e.message }); return { ok: false, steps }; }
  try {
    const items = await search('MDT-50cm', [-8.495, 40.097, -8.488, 40.102]);
    steps.push({ step: 'search', ok: items.length > 0, detail: `${items.length} sheet(s) at Conímbriga: ${items.map(i => i.id).join(', ')}` });
  } catch (e) { steps.push({ step: 'search', ok: false, detail: e.message }); }
  return { ok: steps.every(s => s.ok), steps };
}

/** Saves the portal's pages and their scripts (signed in) to a folder, to study how its cart works.
 * Used by `node local.mjs --save-dgt-pages`. Writes no credentials or cookies. */
export async function savePages(dir) {
  const fs = await import('node:fs/promises'), path = await import('node:path');
  await fs.mkdir(dir, { recursive: true });
  const jar = await session(true), seen = new Set(), saved = [];
  const name = u => new URL(u).pathname.replace(/^\/+/, '').replace(/[^\w.-]+/g, '_').slice(-120) || 'index';
  async function get(u) {
    if (seen.has(u)) return null; seen.add(u);
    try {
      const { res, url } = await request(jar, u);
      const body = await res.text();
      const file = path.join(dir, name(url) + (/\.(js|css|html?)$/i.test(url.split('?')[0]) ? '' : '.html'));
      await fs.writeFile(file, body); saved.push(`${res.status} ${url.split('?')[0]} -> ${path.basename(file)} (${body.length} bytes)`);
      return { body, url };
    } catch (e) { saved.push(`ERR ${u}: ${e.message}`); return null; }
  }
  const host = new URL(MAIN).host, queue = [], texts = {};
  const add = (ref, base) => { try { const u = new URL(ref.replace(/\$\{window\.basePath\}/g, '/dgt-fe'), base); if (u.host === host && /\.m?js$/.test(u.pathname)) queue.push(u.toString()); } catch {} };
  for (const p of ['/dgt-fe/mapa?collection=MDT-50cm', '/dgt-fe/downloads', '/dgt-fe/assets/js/cart.js']) {
    if (p.endsWith('.js')) { queue.push(MAIN + p); continue; }
    const page = await get(MAIN + p); if (!page) continue;
    texts[page.url] = page.body;
    for (const m of page.body.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)) add(m[1], page.url);
    for (const m of page.body.matchAll(/[`'"]([^`'"\s]*\.m?js)[`'"]/g)) add(m[1], page.url);
  }
  // Follow ES module imports through the whole app.
  while (queue.length && seen.size < 250) {
    const u = queue.shift(); if (seen.has(u)) continue;
    const r = await get(u); if (!r) continue;
    texts[r.url] = r.body;
    for (const m of r.body.matchAll(/(?:import|export)\s[^'"`;]*?from\s*["'`]([^"'`]+)["'`]|import\s*\(\s*["'`]([^"'`]+)["'`]\s*\)|import\s+["'`]([^"'`]+)["'`]|[`'"]([^`'"\s]*\.m?js)[`'"]/g)) add(m[1] || m[2] || m[3] || m[4], r.url);
  }
  // One summary file: every line that mentions the API, the cart or downloads.
  const lines = [];
  for (const [u, t] of Object.entries(texts)) t.split('\n').forEach((l, i) => { if (/apiUrl|dgt-be|\/download|cart|carrinho|fetch\(|href\b.*asset/i.test(l) && l.length < 600) lines.push(`${new URL(u).pathname}:${i + 1}: ${l.trim()}`); });
  await fs.writeFile(path.join(dir, '_api_lines.txt'), lines.join('\n') + '\n');
  await fs.writeFile(path.join(dir, '_index.txt'), saved.join('\n') + '\n');
  return saved;
}

/** Diagnostics for `node local.mjs --test-link` / `--try-url`. Prints no cookie values or passwords. */
export async function testLink(collection, num) {
  const { fromPT } = await import('./geo.mjs');
  const ei = Number(num.slice(0, 3)), ni = Number(num.slice(3));
  const [lo, la] = fromPT((ei - 200) * 1000 + 500, (ni - 300) * 1000 - 500), d = 0.0005;
  const items = (await search(collection, [lo - d, la - d, lo + d, la + d])).filter(i => i.num === num);
  const jar = await session();
  return { items: items.map(i => ({ id: i.id, version: i.version, href: i.href })), cookies: jar.c.map(c => `${c.name} (${c.domain}${c.path})`) };
}
export async function tryUrl(url, browserCookie) {
  // With browserCookie (copied from the browser), the request uses that session instead of ours.
  const jar = browserCookie ? new Jar() : await session();
  if (browserCookie) for (const part of browserCookie.split(';')) { const i = part.indexOf('='); if (i > 0) jar.c.push({ name: part.slice(0, i).trim(), value: part.slice(i + 1).trim(), domain: new URL(MAIN).hostname, path: '/', hostOnly: true }); }
  const { res, url: final } = await request(jar, url, { headers: DOWNLOAD_CLICK() }, true);
  const type = res.headers.get('content-type') || '';
  const out = { status: res.status, type, length: res.headers.get('content-length'), finalHost: new URL(final).host };
  if (!res.ok || /json|html/.test(type)) out.body = await peek(res); else await res.body?.cancel?.();
  return out;
}

/* ---------- download method experiment (`node local.mjs --diagnose-download`) ---------- */
// Each variant uses a fresh single-use link and stops at the redirect (302 = accepted).
async function curlStatus(url, headers) {
  const { spawn } = await import('node:child_process');
  const args = ['-s', '-o', '/dev/null', '-w', '%{http_code}', url];
  for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
  return new Promise((resolve, reject) => {
    const p = spawn('curl', args); let out = '';
    p.stdout.on('data', d => out += d); p.on('error', reject); p.on('close', () => resolve(Number(out) || 0));
  });
}
export async function diagnoseDownload(collection, num) {
  const jar = await session(true);
  const only = name => jar.c.filter(c => c.name === name && new URL(MAIN).hostname.endsWith(c.domain)).map(c => `${c.name}=${c.value}`).join('; ');
  const variants = [
    ['node, all cookies', 'node', () => jar.header(MAIN + '/dgt-be/v1/download/x')],
    ['node, connect.sid only', 'node', () => only('connect.sid')],
    ['curl, connect.sid only', 'curl', () => only('connect.sid')],
    ['curl, all cookies', 'curl', () => jar.header(MAIN + '/dgt-be/v1/download/x')],
  ];
  const out = [];
  for (const [label, client, cookie] of variants) {
    const link = (await testLink(collection, num)).items[0];
    if (!link) { out.push(`${label}: no link found`); continue; }
    const headers = { ...BROWSER, ...DOWNLOAD_CLICK(), Cookie: cookie() };
    let status;
    try {
      if (client === 'curl') status = await curlStatus(link.href, headers);
      else status = (await fetch(link.href, { headers, redirect: 'manual' })).status;
    } catch (e) { status = 'error: ' + e.message; }
    out.push(`${label}: ${status}${status === 302 ? '  <- works' : ''}`);
    await new Promise(r => setTimeout(r, 1500));
  }
  return out;
}
