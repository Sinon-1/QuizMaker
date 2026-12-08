/* Verifies Supabase mode with a tiny in-memory mock of the Supabase REST API. */
process.env.GEMINI_API_KEY = 'test-key';
process.env.GEMINI_API_BASE = 'http://127.0.0.1:4200/v1beta/models';
process.env.SUPABASE_URL = 'http://127.0.0.1:4201';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.GENERATE_PER_MINUTE = '100';

const http = require('http');
let fail = 0;
const ok = (name, cond, extra) => { if (!cond) { fail++; console.log('FAIL', name, extra !== undefined ? JSON.stringify(extra) : ''); } };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const rooms = new Map();
const library = new Map();
const readBody = req => new Promise(resolve => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : null); } catch { resolve(null); } });
});

const supabase = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:4201');
  const table = url.pathname.split('/')[3] || '';
  const send = (status, body) => {
    res.statusCode = status;
    if (body === undefined) return res.end();
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  };
  const code = url.searchParams.get('code')?.replace(/^eq\./, '');
  const version = Number(url.searchParams.get('version')?.replace(/^eq\./, ''));
  const owner = url.searchParams.get('owner')?.replace(/^eq\./, '');

  if (table === 'quiz_rooms') {
    if (req.method === 'POST') {
      const rows = await readBody(req) || [];
      const row = rows[0];
      if (rooms.has(row.code)) return send(409, { message: 'duplicate key' });
      rooms.set(row.code, { ...row, version: 1 });
      return send(201, undefined);
    }
    if (req.method === 'GET') {
      const row = code ? rooms.get(code) : null;
      return send(200, row ? [row] : []);
    }
    if (req.method === 'PATCH') {
      const patch = await readBody(req) || {};
      const row = rooms.get(code);
      if (!row || row.version !== version) return send(200, []);
      const next = { ...row, ...patch, version: version + 1 };
      rooms.set(code, next);
      return send(200, [next]);
    }
  }

  if (table === 'quiz_library') {
    if (req.method === 'GET') {
      const rows = [...library.values()].filter(item => item.owner === owner).map(item => ({ id: item.id, data: item.data }));
      return send(200, rows);
    }
    if (req.method === 'DELETE') {
      for (const [key, item] of library) if (item.owner === owner) library.delete(key);
      return send(204, undefined);
    }
    if (req.method === 'POST') {
      const rows = await readBody(req) || [];
      for (const row of rows) library.set(row.owner + '\u0000' + row.id, row);
      return send(201, undefined);
    }
  }

  send(404, { message: 'not found' });
});

const gemini = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify([
      { type: 'mcq', q: 'Question?', choices: ['A', 'B', 'C', 'D'], answer: '1', explanation: 'Because.' }
    ]) }] } }] }));
  });
});

const post = async (path, body) => {
  const response = await fetch('http://127.0.0.1:4202' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
};
const state = async (code, playerId = '') => {
  const response = await fetch(`http://127.0.0.1:4202/api/rooms/${code}/state${playerId ? `?playerId=${playerId}` : ''}`);
  return { status: response.status, body: await response.json().catch(() => ({})) };
};

(async () => {
  await new Promise(resolve => gemini.listen(4200, resolve));
  await new Promise(resolve => supabase.listen(4201, resolve));
  const app = require('../server.js');
  const server = await new Promise(resolve => { const s = app.listen(4202, () => resolve(s)); });

  const status = await (await fetch('http://127.0.0.1:4202/api/status')).json();
  ok('database mode enabled', status.database === true && status.libraryKeyRequired === false, status);

  const created = await post('/api/rooms', { title: 'DB quiz', questions: [
    { type: 'mcq', q: 'Q1?', choices: ['a', 'b', 'c', 'd'], answer: 1, explanation: 'e1' },
    { type: 'tf', q: 'Q2', answer: false, correction: 'fix', explanation: 'e2' }
  ] });
  ok('db room created', created.status === 200 && created.body.code, created);
  const { code, hostToken } = created.body;

  const joinA = await post(`/api/rooms/${code}/join`, { name: 'Ann' });
  const joinB = await post(`/api/rooms/${code}/join`, { name: 'Bob' });
  ok('db join', joinA.status === 200 && joinB.status === 200, { joinA, joinB });
  const A = joinA.body.playerId, B = joinB.body.playerId;

  ok('db no name rejected', (await post(`/api/rooms/${code}/join`, { name: '' })).status === 400);
  ok('db dup name rejected', (await post(`/api/rooms/${code}/join`, { name: 'ann' })).status === 409);
  ok('db state lobby', (await state(code)).body.state === 'lobby');

  ok('db start needs host', (await post(`/api/rooms/${code}/start`, { hostToken: 'no' })).status === 403);
  ok('db start', (await post(`/api/rooms/${code}/start`, { hostToken, duration: 30 })).status === 200);
  let snap = (await state(code, A)).body;
  ok('db question state', snap.state === 'question' && snap.question.q === 'Q1?', snap);
  ok('db join during question blocked', (await post(`/api/rooms/${code}/join`, { name: 'Cat' })).status === 409);

  ok('db pause', (await post(`/api/rooms/${code}/pause`, { hostToken })).status === 200);
  snap = (await state(code, A)).body;
  ok('db paused', snap.paused === true && snap.remaining > 0, snap);
  ok('db answer while paused blocked', (await post(`/api/rooms/${code}/answer`, { playerId: A, value: 1 })).status === 409);
  ok('db resume', (await post(`/api/rooms/${code}/resume`, { hostToken })).status === 200);

  ok('db answer A', (await post(`/api/rooms/${code}/answer`, { playerId: A, value: 1 })).status === 200);
  ok('db duplicate answer blocked', (await post(`/api/rooms/${code}/answer`, { playerId: A, value: 0 })).status === 409);
  ok('db answer B', (await post(`/api/rooms/${code}/answer`, { playerId: B, value: 0 })).status === 200);
  await wait(500);
  snap = (await state(code, A)).body;
  ok('db auto reveal', snap.state === 'reveal' && snap.reveal.counts.correct === 1, snap);
  const ann = snap.players.find(player => player.id === A);
  const bob = snap.players.find(player => player.id === B);
  ok('db scores', ann.score >= 100 && bob.score === 0, { ann, bob });

  ok('db advance', (await post(`/api/rooms/${code}/next`, { hostToken })).status === 200);
  snap = (await state(code, A)).body;
  ok('db next question', snap.state === 'question' && snap.index === 1, snap);
  ok('db kick', (await post(`/api/rooms/${code}/kick`, { hostToken, playerId: B })).status === 200);
  ok('db kicked cannot rejoin', (await post(`/api/rooms/${code}/join`, { name: 'Bob', playerId: B })).status === 403);
  ok('db end', (await post(`/api/rooms/${code}/end`, { hostToken })).status === 200);
  ok('db ended state', (await state(code, A)).body.state === 'ended');

  const libraryHeaders = { 'Content-Type': 'application/json', 'x-library-key': 'my-secret' };
  let response = await fetch('http://127.0.0.1:4202/api/library', {
    method: 'PUT', headers: libraryHeaders,
    body: JSON.stringify({ quizzes: [{ id: 'q1', title: 'Saved', qs: [{ type: 'tf', q: 'T?', answer: true, explanation: 'x' }] }] })
  });
  ok('db library write', response.status === 200, await response.text());
  response = await fetch('http://127.0.0.1:4202/api/library', { headers: { 'x-library-key': 'my-secret' } });
  const saved = await response.json();
  ok('db library read', response.status === 200 && saved.quizzes.length === 1 && saved.quizzes[0].id === 'q1', saved);
  response = await fetch('http://127.0.0.1:4202/api/library', { headers: { 'x-library-key': 'other' } });
  const other = await response.json();
  ok('db library scoped by key', Array.isArray(other.quizzes) && other.quizzes.length === 0, other);

  console.log(fail ? `${fail} FAILED` : 'all database tests passed');
  server.close(); supabase.close(); gemini.close(); process.exit(fail ? 1 : 0);
})().catch(error => { console.error('crash', error); process.exit(2); });
