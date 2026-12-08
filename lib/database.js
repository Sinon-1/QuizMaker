/* Small Supabase REST helper. No extra packages: uses fetch (Node 18+). */
const crypto = require('crypto');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/i, '');
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const ROOMS_TABLE = process.env.SUPABASE_ROOMS_TABLE || 'quiz_rooms';
const LIBRARY_TABLE = process.env.SUPABASE_LIBRARY_TABLE || 'quiz_library';

const enabled = Boolean(SUPABASE_URL && SUPABASE_KEY);

async function request(path, options = {}) {
  if (!enabled) throw new Error('Supabase is not configured.');
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const raw = await response.text();
  let data = null;
  if (raw) {
    try { data = JSON.parse(raw); } catch { data = raw; }
  }
  if (!response.ok) {
    const message = data?.message || data?.error_description || data?.hint || `Supabase returned HTTP ${response.status}.`;
    throw Object.assign(new Error(message), { status: response.status });
  }
  return data;
}

const select = (table, query) => request(`${table}?${query}`, { headers: { Accept: 'application/json' } });
const insert = (table, rows) => request(table, {
  method: 'POST',
  body: JSON.stringify(rows),
  headers: { Prefer: 'return=minimal' }
});
const update = (table, query, patch) => request(`${table}?${query}`, {
  method: 'PATCH',
  body: JSON.stringify(patch),
  headers: { Prefer: 'return=representation' }
});
const remove = (table, query) => request(`${table}?${query}`, {
  method: 'DELETE',
  headers: { Prefer: 'return=minimal' }
});

/* The library key is never stored in plain text. An empty key means the shared public library. */
const ownerFor = key => (key ? crypto.createHash('sha256').update(String(key)).digest('hex') : 'public');

module.exports = {
  enabled,
  roomsTable: ROOMS_TABLE,
  libraryTable: LIBRARY_TABLE,
  select,
  insert,
  update,
  remove,
  ownerFor
};
