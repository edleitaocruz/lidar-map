// GET /api/status — checks the DGT login and search step by step (no secrets in the answer).
import { byId } from '../../adapters/index.mjs';
import { json } from '../../lib/http.mjs';

export default async () => {
  try { return json({ 'pt-dgt': await byId('pt-dgt').diagnose() }); }
  catch (e) { return json({ error: e.message }, 500); }
};
export const config = { path: '/api/status' };
