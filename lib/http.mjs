export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

export function parseBbox(s) {
  const b = (s || '').split(',').map(Number);
  if (b.length !== 4 || b.some(v => !Number.isFinite(v))) return null;
  const [w, so, e, n] = b;
  if (w >= e || so >= n || Math.abs(so) > 85 || Math.abs(n) > 85) return null;
  return b;
}
