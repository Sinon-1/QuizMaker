process.env.GEMINI_API_KEY = 'test-key';
process.env.GEMINI_API_BASE = 'http://127.0.0.1:4100/v1beta/models';
process.env.GENERATE_PER_MINUTE = '8';
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
const http = require('http');
let fail = 0;
const ok = (name, cond, extra) => { if (!cond) { fail++; console.log('FAIL', name, extra !== undefined ? JSON.stringify(extra) : ''); } };

// ---- fake Gemini ----
let lastBody = null, rejectSchema = false;
const mock = http.createServer((req, res) => {
  let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
    lastBody = JSON.parse(raw);
    res.setHeader('Content-Type', 'application/json');
    if (rejectSchema && lastBody.generationConfig.responseSchema) { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: 'schema unsupported' } })); }
    const questions = [
      { type: 'mcq', q: 'Powerhouse of the cell?', choices: ['Nucleus', 'Mitochondria', 'Ribosome', 'Golgi'], answer: '1', explanation: 'Makes ATP.', topic: 'Cells', source: 'mitochondria make ATP' },
      { type: 'tf', q: 'The sun is a planet.', answer: 'false', explanation: 'It is a star.', correction: 'The sun is a star.', topic: 'Space' },
      { type: 'id', q: 'Energy currency of cells?', answer: 'ATP', alt: ['adenosine triphosphate'], explanation: 'x', topic: 'Cells' },
      { type: 'mcq', q: 'Bad one', choices: ['a', 'b'], answer: '0', explanation: '' },
      { type: 'tf', q: 'Bad tf', answer: 'maybe', explanation: '' }
    ];
    res.end(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(questions) }] } }] }));
  });
});

const app = require('../server.js');
const post = async (path, body, base = 'http://127.0.0.1:4101') => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  await new Promise(r => mock.listen(4100, r));
  const server = await new Promise(r => { const s = app.listen(4101, () => r(s)); });
  const material = 'Mitochondria are organelles that generate most of the ATP in a cell. '.repeat(5);

  // --- generation ---
  let r = await post('/api/generate', { material, count: 5, types: ['mcq', 'tf', 'id'] });
  ok('generate 200', r.status === 200, r);
  ok('invalid dropped (3 of 5 valid)', r.body.questions && r.body.questions.length === 3, r.body);
  ok('mcq answer int', r.body.questions[0].answer === 1);
  ok('tf bool + correction', r.body.questions[1].answer === false && r.body.questions[1].correction === 'The sun is a star.');
  ok('id alt', JSON.stringify(r.body.questions[2].alt) === '["adenosine triphosphate"]');
  ok('schema sent', !!lastBody.generationConfig.responseSchema);
  ok('prompt asks language+topic', /same language/.test(lastBody.contents[0].parts[0].text) && /"topic"/.test(lastBody.contents[0].parts[0].text));

  rejectSchema = true;
  r = await post('/api/generate', { material, count: 3, types: ['mcq'] });
  ok('fallback without schema works', r.status === 200 && r.body.questions.length >= 1, r);
  ok('fallback request had no schema', !lastBody.generationConfig.responseSchema);
  rejectSchema = false;

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64').toString('base64');
  r = await post('/api/generate', { material: '', attachments: [{ mimeType: 'image/png', data: png }, { mimeType: 'text/html', data: 'AAAA' }], count: 2, types: ['mcq'], avoid: ['Old question?'] });
  ok('attachment-only generate ok', r.status === 200, r);
  const sent = lastBody.contents[0].parts;
  ok('inlineData first, bad mime dropped', sent.length === 2 && sent[0].inlineData && sent[0].inlineData.mimeType === 'image/png', sent.map(p => Object.keys(p)));
  ok('avoid list in prompt', /Old question\?/.test(sent[1].text));
  r = await post('/api/generate', { material: 'short', count: 2, types: ['mcq'] });
  ok('too little material 400', r.status === 400);

  // --- rooms ---
  const questions = [
    { type: 'mcq', q: 'Q1?', choices: ['a', 'b', 'c'], answer: 1, explanation: 'e1' },         // 3 choices now allowed
    { type: 'tf', q: 'Q2 statement', answer: false, correction: 'Actually true thing.', explanation: 'e2' },
    { type: 'id', q: 'Q3?', answer: 'Treaty of Versailles', alt: ['TOV'], explanation: 'e3' }
  ];
  const created = await post('/api/rooms', { title: 'Test', questions });
  ok('room created', created.status === 200 && created.body.code, created);
  const { code, hostToken } = created.body;
  const A = (await post(`/api/rooms/${code}/join`, { name: 'Ann' })).body.playerId;
  const B = (await post(`/api/rooms/${code}/join`, { name: 'Bob' })).body.playerId;
  ok('dup name rejected', (await post(`/api/rooms/${code}/join`, { name: 'ann' })).status === 409);
  const stateResponse = await fetch(`http://127.0.0.1:4101/api/rooms/${code}/state`);
  const stateBody = await stateResponse.json();
  ok('state polling works (memory)', stateResponse.status === 200 && stateBody.code === code && Array.isArray(stateBody.players) && stateBody.players.length === 2, stateBody);
  ok('start needs host token', (await post(`/api/rooms/${code}/start`, { hostToken: 'nope' })).status === 403);
  ok('start ok', (await post(`/api/rooms/${code}/start`, { hostToken, duration: 30 })).status === 200);
  ok('join during question blocked', (await post(`/api/rooms/${code}/join`, { name: 'Cat' })).status === 409);

  const snap = async () => {
    const res = await fetch(`http://127.0.0.1:4101/api/rooms/${code}/events`);
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
    while (!/event: room\ndata: (.+)\n\n/.test(buf)) { const { value } = await reader.read(); buf += dec.decode(value); }
    reader.cancel();
    return JSON.parse(/event: room\ndata: (.+)\n\n/.exec(buf)[1]);
  };

  // pause blocks answers, resume restores
  ok('pause ok', (await post(`/api/rooms/${code}/pause`, { hostToken })).status === 200);
  let s = await snap();
  ok('snapshot paused + frozen remaining', s.paused === true && s.remaining > 25000, { p: s.paused, r: s.remaining });
  ok('answer while paused blocked', (await post(`/api/rooms/${code}/answer`, { playerId: A, value: 1 })).status === 409);
  ok('resume ok', (await post(`/api/rooms/${code}/resume`, { hostToken })).status === 200);

  await post(`/api/rooms/${code}/answer`, { playerId: A, value: 1 });   // correct
  await post(`/api/rooms/${code}/answer`, { playerId: B, value: 0 });   // wrong
  await wait(700);
  s = await snap();
  ok('auto reveal after all answered', s.state === 'reveal', s.state);
  ok('option counts', JSON.stringify(s.reveal.counts.options) === '[1,1,0]', s.reveal.counts);
  const ann = s.players.find(p => p.id === A), bob = s.players.find(p => p.id === B);
  ok('Ann scored + streak 1', ann.score >= 100 && ann.streak === 1 && ann.correctCount === 1, ann);
  ok('Bob zero', bob.score === 0 && bob.streak === 0);

  // late join during reveal
  const C = (await post(`/api/rooms/${code}/join`, { name: 'Cat' })).body.playerId;
  ok('late join in reveal works', !!C);

  await post(`/api/rooms/${code}/next`, { hostToken });
  await post(`/api/rooms/${code}/answer`, { playerId: A, value: false }); // correct
  await post(`/api/rooms/${code}/answer`, { playerId: B, value: true });
  await post(`/api/rooms/${code}/answer`, { playerId: C, value: false });
  await wait(700);
  s = await snap();
  ok('tf counts [true,false]', JSON.stringify(s.reveal.counts.options) === '[1,2]', s.reveal.counts);
  ok('tf correction in reveal', s.reveal.correction === 'Actually true thing.');
  const ann2 = s.players.find(p => p.id === A);
  ok('streak bonus applied (streak 2 => +10)', ann2.streak === 2 && ann2.points >= 110, ann2);

  // kick
  ok('kick needs host', (await post(`/api/rooms/${code}/kick`, { playerId: B, hostToken: 'x' })).status === 403);
  ok('kick works', (await post(`/api/rooms/${code}/kick`, { playerId: B, hostToken })).status === 200);
  ok('kicked cannot rejoin', (await post(`/api/rooms/${code}/join`, { name: 'Bob', playerId: B })).status === 403);

  await post(`/api/rooms/${code}/next`, { hostToken });
  await post(`/api/rooms/${code}/answer`, { playerId: A, value: 'versailles treaty' });  // fuzzy correct
  await post(`/api/rooms/${code}/answer`, { playerId: C, value: 'Treaty of Paris' });    // wrong
  await wait(700);
  s = await snap();
  ok('fuzzy id grading on server', s.players.find(p => p.id === A).correct === true && s.players.find(p => p.id === C).correct === false);
  await post(`/api/rooms/${code}/next`, { hostToken });
  s = await snap();
  ok('quiz ended', s.state === 'ended' && s.players[0].id === A, s.state);
  ok('question snapshot never leaks answer/alt', !JSON.stringify(s.question || {}).includes('alt'));

  // limits: generate limiter (8/min set)
  let limited = false;
  for (let i = 0; i < 12; i++) { const x = await post('/api/generate', { material, count: 1, types: ['mcq'] }); if (x.status === 429) { limited = true; break; } }
  ok('generate rate limit triggers', limited);

  console.log(fail ? `${fail} FAILED` : 'all server tests passed');
  server.close(); mock.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error('crash', e); process.exit(2); });
