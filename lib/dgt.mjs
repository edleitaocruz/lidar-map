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
const UA = 'Mozilla/5.0 (LIDAR map; personal viewer)';

export const hasCredentials = () => !!(process.env.DGT_EMAIL && process.env.DGT_PASSWORD);

/* ---------- cookie jar ---------- */
class Jar {
  constructor(data) { this.c = data || {}; }
  store(url, res) {
    const host = new URL(url).hostname;
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : splitCookies(res.headers.get('set-cookie'));
    for (const line of list) {
      const [pair, ...attrs] = line.split(';');
      const eq = pair.indexOf('='); if (eq < 1) continue;
      const name = pair.slice(0, eq).trim(), value = pair.slice(eq + 1).trim();
      let domain = host;
      for (const a of attrs) { const [k, v] = a.split('='); if (k && k.trim().toLowerCase() === 'domain' && v) domain = v.trim().replace(/^\./, ''); }
      const expired = attrs.some(a => /max-age=0\b/i.test(a)) || (/expires=/i.test(line) && /1970/.test(line));
      this.c[domain] = this.c[domain] || {};
      if (expired) delete this.c[domain][name]; else this.c[domain][name] = value;
    }
  }
  header(url) {
    const host = new URL(url).hostname, parts = [];
    for (const [d, kv] of Object.entries(this.c)) if (host === d || host.endsWith('.' + d)) for (const [k, v] of Object.entries(kv)) parts.push(`${k}=${v}`);
    return parts.join('; ');
  }
}
function splitCookies(h) { return h ? h.split(/,(?=\s*[^;=\s]+=)/) : []; }

async function request(jar, url, opts = {}, follow = true) {
  let method = opts.method || 'GET', body = opts.body, headers = { 'User-Agent': UA, ...(opts.headers || {}) };
  for (let hop = 0; hop < 12; hop++) {
    const ck = jar.header(url);
    const res = await fetch(url, { method, body, headers: ck ? { ...headers, Cookie: ck } : headers, redirect: 'manual', signal: opts.signal });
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
  const html = { 'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'pt-PT,pt;q=0.9,en;q=0.8' };
  await request(jar, MAIN, { headers: html });
  const q = new URLSearchParams({ client_id: 'aai-oidc-dgt', response_type: 'code', redirect_uri: `${MAIN}/auth/callback`, scope: 'openid profile email' });
  const { res } = await request(jar, `${OIDC}/auth?${q}`, { headers: html });
  const page = await res.text();
  const form = /<form[^>]*id=['"]kc-form-login['"][^>]*action=['"]([^'"]+)['"]/i.exec(page) || /<form[^>]*action=['"]([^'"]+)['"][^>]*id=['"]kc-form-login['"]/i.exec(page);
  if (form) {
    const fields = new URLSearchParams();
    for (const m of page.matchAll(/<input[^>]*type=['"]hidden['"][^>]*>/gi)) {
      const n = /name=['"]([^'"]+)['"]/.exec(m[0]), v = /value=['"]([^'"]*)['"]/.exec(m[0]);
      if (n) fields.set(n[1], v ? decodeHtml(v[1]) : '');
    }
    fields.set('username', process.env.DGT_EMAIL); fields.set('password', process.env.DGT_PASSWORD);
    const action = new URL(decodeHtml(form[1]), `${AUTH}/`).toString();
    const r = await request(jar, action, { method: 'POST', body: fields.toString(), headers: { ...html, 'Content-Type': 'application/x-www-form-urlencoded', Origin: AUTH } });
    // A failed sign-in leaves us on the Keycloak page with the login form shown again.
    if (r.url.startsWith(AUTH) && r.res.status === 200 && /kc-form-login/i.test(await r.res.text())) throw Object.assign(new Error('DGT rejected the email or password.'), { code: 'bad-credentials' });
  }
  if (!(await sessionWorks(jar))) throw Object.assign(new Error('Signed in to DGT, but the data centre did not accept the session.'), { code: 'session-failed' });
  memo = { jar, t: Date.now() };
  const s = await getStoreFor('dgt');
  await s.setJSON('session', { c: jar.c, t: memo.t });
  return jar;
}

async function sessionWorks(jar) {
  const { res } = await request(jar, SEARCH, { method: 'POST', body: JSON.stringify({ bbox: [-8.5, 40.09, -8.49, 40.1], limit: 1 }), headers: { 'Content-Type': 'application/json', Accept: 'application/json' } }, false);
  return res.status === 200;
}

async function session(force = false) {
  if (!force && memo && Date.now() - memo.t < SESSION_MAX_AGE) return memo.jar;
  if (!force) {
    const s = await getStoreFor('dgt'), saved = await s.getJSON('session');
    if (saved && Date.now() - saved.t < SESSION_MAX_AGE) { memo = { jar: new Jar(saved.c), t: saved.t }; return memo.jar; }
  }
  return login();
}

/* ---------- STAC search ---------- */
/** Items of one collection intersecting a lon/lat bbox: [{ id, num, href, ring:[[lon,lat]...] }]. */
export async function search(collection, [w, s, e, n]) {
  const body = JSON.stringify({ bbox: [w, s, e, n], collections: [collection], limit: 1000 });
  for (let attempt = 0; attempt < 2; attempt++) {
    const jar = await session(attempt > 0);
    const { res } = await request(jar, SEARCH, { method: 'POST', body, headers: { 'Content-Type': 'application/json', Accept: 'application/json' } }, false);
    if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) continue;
    if (res.status !== 200) throw new Error(`DGT search failed (HTTP ${res.status})`);
    const json = await res.json();
    const feats = json.features || (json.data && json.data.features) || [];
    return feats.map(f => {
      const assets = Object.values(f.assets || {});
      const a = assets.find(x => /tiff/i.test(x.type || '') || /\.tiff?($|\?)/i.test(x.href || '')) || assets[0];
      const ring = f.geometry && f.geometry.coordinates ? (f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates[0][0] : f.geometry.coordinates[0]) : null;
      const id = f.id || '';
      const num = (/-(\d{6})-/.exec(id) || /(\d{6})/.exec(id) || [])[1] || id;
      return { id, num, href: a && a.href, ring, bbox: f.bbox };
    }).filter(x => x.href && x.ring);
  }
  throw new Error('DGT session expired and signing in again failed.');
}

/* ---------- download ---------- */
const debug = (...a) => { if (process.env.LIDAR_DEBUG) console.log('  [dgt]', ...a); };
const where = u => { try { const x = new URL(u); return x.host + x.pathname; } catch { return '(bad url)'; } };
async function peek(res) { try { return (await res.text()).replace(/\s+/g, ' ').slice(0, 300); } catch { return ''; } }

/** Downloads one sheet (GeoTIFF bytes). The data centre answers with a redirect to a signed link. */
export async function download(href, signal) {
  let last = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const jar = await session(attempt === 2);
    const { res } = await request(jar, href, { signal, headers: { Accept: '*/*' } }, false);
    const raw = res.headers.get('location');
    debug(`GET ${where(href)} -> ${res.status} ${res.headers.get('content-type') || ''}${raw ? ' -> ' + where(new URL(raw, href).toString()) : ''}`);
    if (res.status >= 300 && res.status < 400 && raw) {
      // Use the signed link exactly as given: re-encoding it can break its signature.
      const loc = /^https?:\/\//i.test(raw) ? raw : new URL(raw, href).toString();
      if (/\/login|openid-connect|\/auth\b/i.test(loc)) { last = 'session expired'; await session(true); continue; }
      let file = await fetch(loc, { signal, headers: { Accept: '*/*' } });
      debug(`GET signed ${where(loc)} -> ${file.status} ${file.headers.get('content-type') || ''} ${file.headers.get('content-length') || ''}`);
      if (!file.ok) {
        // Some servers want the session cookies on the signed link too.
        const ck = jar.header(loc);
        if (ck) { file = await fetch(loc, { signal, headers: { Accept: '*/*', Cookie: ck } }); debug(`GET signed with cookies -> ${file.status}`); }
      }
      if (file.ok) return new Uint8Array(await file.arrayBuffer());
      last = `HTTP ${file.status} from the file server: ${await peek(file)}`;
      debug(last);
      continue;
    }
    if (res.status === 200) {
      const type = res.headers.get('content-type') || '';
      if (/tiff|octet|binary/i.test(type)) return new Uint8Array(await res.arrayBuffer());
      const text = await peek(res);
      // Some deployments answer with JSON holding the signed link.
      const m = /"(https?:\/\/[^"]+)"/.exec(text);
      debug(`200 ${type}: ${text.slice(0, 200)}`);
      if (m && /json/i.test(type)) { const f = await fetch(m[1].replace(/\\u0026/g, '&'), { signal }); debug(`GET link from JSON -> ${f.status}`); if (f.ok) return new Uint8Array(await f.arrayBuffer()); last = `HTTP ${f.status} from the file server`; continue; }
      last = `unexpected ${type || 'response'}`; continue;
    }
    last = `HTTP ${res.status} from the data centre: ${await peek(res)}`;
    debug(last);
    if (res.status === 401 || res.status === 403) await session(true);
  }
  throw new Error(`Sheet download failed (${last.slice(0, 200)})`);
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
