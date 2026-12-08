require('dotenv').config();
const express = require('express');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { isCorrectText } = require('./public/js/grade.js');
const db = require('./lib/database');

const app = express();
const DB_ENABLED = db.enabled;
const LIBRARY_KEY = process.env.LIBRARY_KEY || '';
if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? true : process.env.TRUST_PROXY);

const PORT = Number(process.env.PORT || 3000);
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const GEMINI_API_BASE = process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta/models';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/* ------------------------------------------------------------------ *
 *  Small in-memory rate limiter (no extra packages).
 * ------------------------------------------------------------------ */
function rateLimit({ windowMs, max, message }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.reset <= now) hits.delete(key);
  }, windowMs).unref();

  return (req, res, next) => {
    const now = Date.now();
    let entry = hits.get(req.ip);
    if (!entry || entry.reset <= now) { entry = { count: 0, reset: now + windowMs }; hits.set(req.ip, entry); }
    entry.count++;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.reset - now) / 1000)));
      return res.status(429).json({ error: message || 'Too many requests. Please slow down and try again.' });
    }
    next();
  };
}

/* ------------------------------------------------------------------ *
 *  Gemini
 * ------------------------------------------------------------------ */
const QUESTION_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      type: { type: 'STRING', enum: ['mcq', 'tf', 'id'] },
      q: { type: 'STRING' },
      choices: { type: 'ARRAY', items: { type: 'STRING' } },
      answer: { type: 'STRING' },
      explanation: { type: 'STRING' },
      topic: { type: 'STRING' },
      source: { type: 'STRING' },
      correction: { type: 'STRING' },
      alt: { type: 'ARRAY', items: { type: 'STRING' } }
    },
    required: ['type', 'q', 'answer', 'explanation']
  }
};

async function callGemini(parts, apiKey, { useSchema = true } = {}) {
  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
  const generationConfig = { responseMimeType: 'application/json', maxOutputTokens: 8192, temperature: 0.7 };
  if (useSchema) generationConfig.responseSchema = QUESTION_SCHEMA;
  let lastError;

  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await sleep(1200 * 2 ** (attempt - 1) + Math.floor(Math.random() * 400));
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'x-goog-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig })
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) return { data };

      const message = data.error?.message || `Gemini returned HTTP ${response.status}.`;
      if (!RETRYABLE_STATUS.has(response.status) || attempt === 3) return { data, status: response.status, message };
      lastError = message;
    } catch (error) {
      lastError = error.message;
      if (attempt === 3) break;
    }
  }
  return { data: {}, status: 503, message: lastError || 'Could not reach Gemini. Please try again.' };
}

function parseQuestionArray(raw) {
  const cleaned = String(raw).replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const start = cleaned.indexOf('[');
  if (start < 0) return null;

  const end = cleaned.lastIndexOf(']');
  if (end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch {}
  }

  // Recover when the model response was cut off in the middle of the array.
  const tail = cleaned.slice(start);
  let cursor = tail.lastIndexOf('}');
  while (cursor > 0) {
    try {
      const parsed = JSON.parse(tail.slice(0, cursor + 1) + ']');
      if (Array.isArray(parsed) && parsed.length) return parsed;
    } catch {}
    cursor = tail.lastIndexOf('}', cursor - 1);
  }
  return null;
}

/* Accepts answers as native values or as strings ("2", "true") and returns a clean question. */
function normalizeGenerated(raw, allowedTypes) {
  if (!raw || typeof raw.q !== 'string' || !raw.q.trim() || !allowedTypes.includes(raw.type)) return null;
  const base = {
    type: raw.type,
    q: raw.q.trim().slice(0, 600),
    explanation: text(raw.explanation, 600),
    topic: text(raw.topic, 40),
    source: text(raw.source, 240)
  };

  if (raw.type === 'mcq') {
    const choices = Array.isArray(raw.choices) ? raw.choices.map(choice => text(String(choice), 300)) : [];
    const answer = Number(raw.answer);
    if (choices.length !== 4 || choices.some(choice => !choice) || !Number.isInteger(answer) || answer < 0 || answer > 3) return null;
    return { ...base, choices, answer };
  }
  if (raw.type === 'tf') {
    const value = typeof raw.answer === 'boolean' ? raw.answer : String(raw.answer).trim().toLowerCase();
    if (value !== true && value !== false && value !== 'true' && value !== 'false') return null;
    return { ...base, answer: value === true || value === 'true', correction: text(raw.correction, 400) };
  }
  const answer = text(typeof raw.answer === 'string' ? raw.answer : String(raw.answer ?? ''), 200);
  if (!answer) return null;
  const alt = Array.isArray(raw.alt) ? raw.alt.map(item => text(String(item), 200)).filter(Boolean).slice(0, 6) : [];
  return { ...base, answer, alt };
}

const ATTACHMENT_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
const MAX_ATTACHMENT_CHARS = 16 * 1024 * 1024; // base64 characters across all attachments

function cleanAttachments(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  let total = 0;
  for (const item of value.slice(0, 6)) {
    if (!item || !ATTACHMENT_TYPES.has(item.mimeType) || typeof item.data !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(item.data)) continue;
    total += item.data.length;
    if (total > MAX_ATTACHMENT_CHARS) break;
    out.push({ inlineData: { mimeType: item.mimeType, data: item.data } });
  }
  return out;
}

function buildPrompt({ questionCount, difficulty, allowed, terms, part, parts, avoid, material, hasAttachments }) {
  const lines = [
    'You create accurate study quizzes from the supplied study material (text and/or attached documents and images).',
    'Return ONLY a valid JSON array. Do not use Markdown fences or add commentary.',
    `Create exactly ${questionCount} questions at ${difficulty} difficulty.`,
    `Allowed question types: ${allowed.join(', ')}. Mix the allowed types.`,
    'Write every question, choice and explanation in the same language as the material.',
    'Do not use all-of-the-above or none-of-the-above. Vary which choice position is correct.',
    parts > 1
      ? `This is part ${part} of ${parts}; draw questions from across portion ${part} of ${parts} of the material and avoid repeating questions from other parts.`
      : '',
    terms.length
      ? `Focus on these terms where possible: ${terms.join('; ')}. Use the supplied material as the source of truth.`
      : 'Use only the supplied study material. Do not introduce unsupported facts.',
    avoid.length ? `Do not repeat or rephrase any of these existing questions:\n${avoid.map(item => '- ' + item).join('\n')}` : '',
    'Every item has: "type", "q", "answer", "explanation" (one or two sentences), "topic" (a 1-3 word subject label), and "source" (a quote of at most 25 words copied from the material that supports the answer; use an empty string if the material is an image).',
    'mcq: also "choices" with exactly four plausible options; "answer" is the zero-based index of the correct choice written as a string, for example "2".',
    'tf: "answer" is "true" or "false"; "correction" is one sentence stating the correct fact when the statement is false, otherwise an empty string.',
    'id: "answer" is a short answer; "alt" lists other acceptable wordings (synonyms, abbreviations, alternate spellings) and may be empty.',
    'Keep explanations grounded in the material.',
    hasAttachments && !material ? '' : `\nSTUDY MATERIAL:\n${material}`
  ];
  return lines.filter(Boolean).join('\n');
}

/* ------------------------------------------------------------------ *
 *  Middleware
 * ------------------------------------------------------------------ */
app.use('/api/generate', express.json({ limit: '25mb' }));
app.use('/api/library', express.json({ limit: '10mb' }));
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const generateLimit = rateLimit({ windowMs: 60 * 1000, max: Number(process.env.GENERATE_PER_MINUTE || 30), message: 'Too many generation requests. Wait a minute and try again.' });
const createRoomLimit = rateLimit({ windowMs: 10 * 60 * 1000, max: 20, message: 'You created too many rooms. Try again in a few minutes.' });
const joinLimit = rateLimit({ windowMs: 60 * 1000, max: 40, message: 'Too many join attempts. Wait a moment.' });

/* ------------------------------------------------------------------ *
 *  Live quiz rooms (host + players) — in-memory, no extra packages.
 * ------------------------------------------------------------------ */
const ROOM_TTL = 4 * 60 * 60 * 1000;
const MAX_ROOMS = 100;
const MAX_PLAYERS = 150;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const rooms = new Map();
const listeners = new Map();

const makeToken = () => crypto.randomBytes(16).toString('hex');
const safeEqual = (a, b) => {
  const left = Buffer.from(String(a)), right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

function newRoomCode(isTaken = code => rooms.has(code)) {
  let code;
  do {
    code = Array.from({ length: 5 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
  } while (isTaken(code));
  return code;
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const address of list || []) {
      if (address.family === 'IPv4' && !address.internal) out.push(address.address);
    }
  }
  const rank = address => address.startsWith('192.168.') ? 0
    : address.startsWith('10.') ? 1
    : /^172\.(1[6-9]|2\d|3[01])\./.test(address) ? 2 : 3;
  return [...new Set(out)].sort((a, b) => rank(a) - rank(b));
}

function cleanQuestion(question) {
  if (!question || typeof question.q !== 'string' || !question.q.trim()) return null;
  const base = {
    q: question.q.trim().slice(0, 600),
    explanation: text(question.explanation, 600),
    topic: text(question.topic, 40),
    source: text(question.source, 240)
  };

  if (question.type === 'mcq') {
    const choices = Array.isArray(question.choices) ? question.choices.slice(0, 6).map(choice => String(choice).slice(0, 300)) : [];
    const answer = Number(question.answer);
    if (choices.length < 2 || !Number.isInteger(answer) || answer < 0 || answer >= choices.length) return null;
    return { type: 'mcq', ...base, choices, answer };
  }
  if (question.type === 'tf') {
    if (typeof question.answer !== 'boolean') return null;
    return { type: 'tf', ...base, answer: question.answer, correction: text(question.correction, 400) };
  }
  if (question.type === 'id') {
    if (typeof question.answer !== 'string' || !question.answer.trim()) return null;
    const alt = Array.isArray(question.alt) ? question.alt.map(item => text(String(item), 200)).filter(Boolean).slice(0, 6) : [];
    return { type: 'id', ...base, answer: question.answer.slice(0, 200), alt };
  }
  return null;
}

function publicQuestion(question) {
  if (question.type === 'mcq') return { type: 'mcq', q: question.q, choices: question.choices };
  return { type: question.type, q: question.q };
}

function answerLabel(question) {
  if (question.type === 'mcq') return question.choices[Number(question.answer)];
  if (question.type === 'tf') return question.answer ? 'True' : 'False';
  return String(question.answer);
}

function isCorrect(question, value) {
  if (question.type === 'mcq') return Number(value) === Number(question.answer);
  if (question.type === 'tf') return Boolean(value) === Boolean(question.answer);
  return isCorrectText(value, question.answer, question.alt);
}

const getRoom = req => rooms.get(String(req.params.code || '').toUpperCase());
const isHost = (room, req) => Boolean(room) && safeEqual(req.body?.hostToken || '', room.hostToken);

function sortedPlayers(room) {
  return [...room.players.values()].sort((a, b) => b.score - a.score || a.joinedAt - b.joinedAt);
}

function currentRemaining(room) {
  if (room.state !== 'question') return 0;
  return room.paused ? room.pausedRemaining : Math.max(0, room.endsAt - Date.now());
}

function roomSnapshot(room) {
  const question = room.index >= 0 ? room.questions[room.index] : null;
  const reveal = room.state === 'reveal' || room.state === 'ended';
  const now = Date.now();
  const online = player => player.connected === false ? false : (player.lastSeen ? now - player.lastSeen < 15000 : true);
  return {
    code: room.code,
    title: room.title,
    state: room.state,
    paused: room.paused,
    index: room.index,
    total: room.questions.length,
    duration: room.duration,
    remaining: currentRemaining(room),
    playerCount: room.players.size,
    players: sortedPlayers(room).map((player, i) => {
      const record = question ? player.answers[room.index] : null;
      return {
        id: player.id,
        name: player.name,
        score: player.score,
        streak: player.streak,
        correctCount: player.correctCount,
        connected: online(player),
        rank: i + 1,
        answered: Boolean(record),
        answer: reveal && record ? record.value : undefined,
        correct: reveal && record ? Boolean(record.correct) : undefined,
        points: reveal && record ? (record.points || 0) : undefined
      };
    }),
    question: question ? publicQuestion(question) : null,
    reveal: reveal && question ? {
      answer: question.answer,
      label: answerLabel(question),
      explanation: question.explanation || '',
      correction: question.type === 'tf' ? (question.correction || '') : '',
      counts: room.lastCounts || null
    } : null
  };
}

function broadcast(room) {
  const set = listeners.get(room.code);
  if (!set || !set.size) return;
  const payload = `event: room\ndata: ${JSON.stringify(roomSnapshot(room))}\n\n`;
  for (const response of set) {
    try { response.write(payload); } catch { set.delete(response); }
  }
}

function beginQuestion(room) {
  clearTimeout(room.timer);
  room.state = 'question';
  room.paused = false;
  room.questionStartedAt = Date.now();
  room.endsAt = room.questionStartedAt + room.duration * 1000;
  room.lastCounts = null;
  room.allAnsweredAt = 0;
  room.nextAt = 0;
  if (!room.dbMode) room.timer = setTimeout(() => revealQuestion(room), room.duration * 1000);
  broadcast(room);
}

function revealQuestion(room) {
  if (room.state !== 'question') return;
  clearTimeout(room.timer);
  room.paused = false;
  const question = room.questions[room.index];
  const counts = { correct: 0, wrong: 0, unanswered: 0, options: null };
  if (question.type === 'mcq') counts.options = question.choices.map(() => 0);
  if (question.type === 'tf') counts.options = [0, 0]; // [true, false]

  for (const player of room.players.values()) {
    const record = player.answers[room.index];
    if (!record) { counts.unanswered++; player.streak = 0; continue; }

    if (counts.options) {
      const slot = question.type === 'mcq' ? Number(record.value) : (record.value ? 0 : 1);
      if (counts.options[slot] !== undefined) counts.options[slot]++;
    }
    if (isCorrect(question, record.value)) {
      player.streak++;
      player.correctCount++;
      const speedBonus = Math.max(0, Math.round(100 * (1 - record.at / (room.duration * 1000))));
      const streakBonus = Math.min(50, (player.streak - 1) * 10);
      record.correct = true;
      record.points = 100 + speedBonus + streakBonus;
      player.score += record.points;
      counts.correct++;
    } else {
      record.correct = false;
      record.points = 0;
      player.streak = 0;
      counts.wrong++;
    }
  }

  room.lastCounts = counts;
  room.state = 'reveal';
  room.allAnsweredAt = 0;
  room.nextAt = Date.now() + 6000;
  if (!room.dbMode) room.timer = setTimeout(() => nextQuestion(room), 6000);
  broadcast(room);
}

function nextQuestion(room) {
  clearTimeout(room.timer);
  if (room.index >= room.questions.length - 1) {
    room.state = 'ended';
    room.nextAt = 0;
    broadcast(room);
    return;
  }
  room.index++;
  beginQuestion(room);
}

/* Applies time-based transitions for database rooms (no server timers on Vercel). */
function lazyTick(room, now = Date.now()) {
  let changed = false;
  for (let guard = 0; guard < 4; guard++) {
    if (room.state === 'question' && !room.paused) {
      const allDone = room.allAnsweredAt && now >= room.allAnsweredAt;
      if (allDone || now >= room.endsAt) { revealQuestion(room); changed = true; continue; }
    }
    if (room.state === 'reveal' && room.nextAt && now >= room.nextAt) { nextQuestion(room); changed = true; continue; }
    break;
  }
  return changed;
}

/* ------------------------------------------------------------------ *
 *  Supabase room store (used when SUPABASE_* variables are configured)
 * ------------------------------------------------------------------ */
function roomToData(room) {
  return {
    code: room.code,
    title: room.title,
    hostToken: room.hostToken,
    questions: room.questions,
    players: Object.fromEntries([...room.players].map(([id, player]) => [id, { ...player, offlineTimer: undefined }])),
    banned: [...room.banned],
    state: room.state,
    paused: room.paused,
    pausedRemaining: room.pausedRemaining || 0,
    pausedAt: room.pausedAt || 0,
    index: room.index,
    duration: room.duration,
    questionStartedAt: room.questionStartedAt || 0,
    endsAt: room.endsAt || 0,
    allAnsweredAt: room.allAnsweredAt || 0,
    nextAt: room.nextAt || 0,
    lastCounts: room.lastCounts || null,
    createdAt: room.createdAt
  };
}

function roomFromData(data) {
  return {
    ...data,
    dbMode: true,
    timer: null,
    players: new Map(Object.entries(data.players || {})),
    banned: new Set(data.banned || []),
    pausedRemaining: data.pausedRemaining || 0,
    pausedAt: data.pausedAt || 0,
    allAnsweredAt: data.allAnsweredAt || 0,
    nextAt: data.nextAt || 0,
    lastCounts: data.lastCounts || null
  };
}

async function loadDbRoom(code) {
  const rows = await db.select(db.roomsTable, `code=eq.${encodeURIComponent(code)}&select=code,data,version&limit=1`);
  if (!rows || !rows.length) return null;
  return { room: roomFromData(rows[0].data), version: rows[0].version };
}

async function saveDbRoom(room, version) {
  const rows = await db.update(db.roomsTable, `code=eq.${encodeURIComponent(room.code)}&version=eq.${version}`, {
    data: roomToData(room),
    version: version + 1,
    updated_at: new Date().toISOString()
  });
  return Array.isArray(rows) && rows.length > 0;
}

async function dbRoomState(code, playerId) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const loaded = await loadDbRoom(code);
    if (!loaded) return null;
    const { room, version } = loaded;
    const now = Date.now();
    let changed = lazyTick(room, now);
    if (playerId && room.players.has(playerId)) {
      const player = room.players.get(playerId);
      if (!player.connected || now - (player.lastSeen || 0) > 10000) {
        player.connected = true;
        player.lastSeen = now;
        changed = true;
      }
    }
    if (!changed) return room;
    if (await saveDbRoom(room, version)) return room;
  }
  throw new Error('The room was busy. Please try again.');
}

async function dbMutate(code, action) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const loaded = await loadDbRoom(code);
    if (!loaded) return { status: 404, body: { error: 'Room not found.' } };
    const { room, version } = loaded;
    const now = Date.now();
    lazyTick(room, now);
    const result = action(room, now) || {};
    if (result.error) {
      await saveDbRoom(room, version).catch(() => {});
      return { status: result.status || 400, body: { error: result.error } };
    }
    if (await saveDbRoom(room, version)) return { status: result.status || 200, body: result.body || { ok: true } };
  }
  return { status: 409, body: { error: 'The room is busy. Please try again.' } };
}

async function createDbRoom(title, questions) {
  const room = {
    code: '', title, hostToken: makeToken(), questions,
    players: new Map(), banned: new Set(),
    state: 'lobby', paused: false, pausedRemaining: 0, pausedAt: 0,
    index: -1, duration: 20, questionStartedAt: 0, endsAt: 0,
    allAnsweredAt: 0, nextAt: 0, lastCounts: null,
    timer: null, createdAt: Date.now(), dbMode: true
  };

  for (let attempt = 0; attempt < 8; attempt++) {
    room.code = newRoomCode(() => false);
    try {
      await db.insert(db.roomsTable, [{ code: room.code, data: roomToData(room), version: 1, created_at: new Date().toISOString() }]);
      return room;
    } catch (error) {
      if (error.status !== 409) throw error;   // 409 = code already used, try another
    }
  }
  throw new Error('Could not create a room code. Try again.');
}

async function dbJoin(req, res) {
  const code = String(req.params.code || '').toUpperCase();
  const name = String(req.body?.name || '').trim().slice(0, 20);
  const requestedId = String(req.body?.playerId || '');
  const result = await dbMutate(code, room => {
    if (room.banned.has(requestedId)) return { status: 403, error: 'The host removed you from this room.' };
    const existing = room.players.get(requestedId);
    if (existing) {
      existing.connected = true;
      existing.lastSeen = Date.now();
      if (name) existing.name = name;
      return { body: { playerId: existing.id, code: room.code, title: room.title } };
    }
    if (room.state === 'question') return { status: 409, error: 'A question is in progress. Try again when the answer is shown.' };
    if (room.state === 'ended') return { status: 409, error: 'That quiz has already finished.' };
    if (room.players.size >= MAX_PLAYERS) return { status: 409, error: 'This room is full.' };
    if (!name) return { status: 400, error: 'Enter your name to join.' };
    if ([...room.players.values()].some(player => player.name.toLowerCase() === name.toLowerCase())) {
      return { status: 409, error: 'That name is already taken in this room. Pick another.' };
    }
    const player = { id: makeToken().slice(0, 12), name, score: 0, streak: 0, correctCount: 0, connected: true, lastSeen: Date.now(), answers: {}, joinedAt: Date.now() };
    room.players.set(player.id, player);
    return { body: { playerId: player.id, code: room.code, title: room.title } };
  });
  res.status(result.status).json(result.body);
}

async function dbAnswer(req, res) {
  const code = String(req.params.code || '').toUpperCase();
  const result = await dbMutate(code, (room, now) => {
    if (room.state !== 'question') return { status: 409, error: 'The question is closed.' };
    if (room.paused) return { status: 409, error: 'The host paused the quiz.' };
    const player = room.players.get(String(req.body?.playerId || ''));
    if (!player) return { status: 404, error: 'Join the room again to answer.' };
    if (player.answers[room.index]) return { status: 409, error: 'You already answered this question.' };

    const question = room.questions[room.index];
    let value = req.body?.value;
    if (question.type === 'mcq') {
      value = Number(value);
      if (!Number.isInteger(value) || value < 0 || value >= question.choices.length) return { status: 400, error: 'Pick one of the options.' };
    } else if (question.type === 'tf') {
      if (typeof value !== 'boolean') return { status: 400, error: 'Pick true or false.' };
    } else {
      value = String(value || '').trim().slice(0, 120);
      if (!value) return { status: 400, error: 'Type an answer.' };
    }

    player.answers[room.index] = { value, at: Math.max(0, now - room.questionStartedAt) };
    player.lastSeen = now;
    if ([...room.players.values()].every(item => item.answers[room.index])) room.allAnsweredAt = now + 300;
    return { body: { ok: true } };
  });
  res.status(result.status).json(result.body);
}

async function dbStart(req, res) {
  const code = String(req.params.code || '').toUpperCase();
  const result = await dbMutate(code, room => {
    if (!isHost(room, req)) return { status: 403, error: 'Only the host can start the quiz.' };
    if (room.state !== 'lobby') return { status: 409, error: 'This quiz has already started.' };
    room.duration = Math.min(120, Math.max(5, Number(req.body?.duration) || 20));
    room.index = 0;
    beginQuestion(room);
    return { body: { ok: true } };
  });
  res.status(result.status).json(result.body);
}

async function dbNext(req, res) {
  const code = String(req.params.code || '').toUpperCase();
  const result = await dbMutate(code, room => {
    if (!isHost(room, req)) return { status: 403, error: 'Only the host can advance the quiz.' };
    if (room.state === 'question') revealQuestion(room);
    else if (room.state === 'reveal') nextQuestion(room);
    else return { status: 409, error: 'Nothing to advance right now.' };
    return { body: { ok: true } };
  });
  res.status(result.status).json(result.body);
}

async function dbPause(req, res) {
  const code = String(req.params.code || '').toUpperCase();
  const result = await dbMutate(code, (room, now) => {
    if (!isHost(room, req)) return { status: 403, error: 'Only the host can pause the quiz.' };
    if (room.state !== 'question' || room.paused) return { status: 409, error: 'There is nothing to pause right now.' };
    room.paused = true;
    room.pausedAt = now;
    room.pausedRemaining = Math.max(0, room.endsAt - now);
    return { body: { ok: true } };
  });
  res.status(result.status).json(result.body);
}

async function dbResume(req, res) {
  const code = String(req.params.code || '').toUpperCase();
  const result = await dbMutate(code, (room, now) => {
    if (!isHost(room, req)) return { status: 403, error: 'Only the host can resume the quiz.' };
    if (room.state !== 'question' || !room.paused) return { status: 409, error: 'The quiz is not paused.' };
    const shift = now - room.pausedAt;
    room.questionStartedAt += shift;
    room.endsAt += shift;
    if (room.allAnsweredAt) room.allAnsweredAt += shift;
    room.paused = false;
    return { body: { ok: true } };
  });
  res.status(result.status).json(result.body);
}

async function dbKick(req, res) {
  const code = String(req.params.code || '').toUpperCase();
  const result = await dbMutate(code, (room, now) => {
    if (!isHost(room, req)) return { status: 403, error: 'Only the host can remove players.' };
    const id = String(req.body?.playerId || '');
    if (!room.players.has(id)) return { status: 404, error: 'That player is not in the room.' };
    room.players.delete(id);
    room.banned.add(id);
    return { body: { ok: true } };
  });
  res.status(result.status).json(result.body);
}

async function dbEnd(req, res) {
  const code = String(req.params.code || '').toUpperCase();
  const result = await dbMutate(code, room => {
    if (!isHost(room, req)) return { status: 403, error: 'Only the host can end the quiz.' };
    room.paused = false;
    room.state = 'ended';
    room.nextAt = 0;
    room.allAnsweredAt = 0;
    return { body: { ok: true } };
  });
  res.status(result.status).json(result.body);
}

app.post('/api/rooms', createRoomLimit, async (req, res) => {
  const raw = Array.isArray(req.body?.questions) ? req.body.questions : [];
  const questions = raw.map(cleanQuestion).filter(Boolean);
  if (!questions.length) return res.status(400).json({ error: 'Add at least one valid question before hosting.' });
  const title = String(req.body?.title || 'Live quiz').trim().slice(0, 60) || 'Live quiz';

  if (DB_ENABLED) {
    try {
      const room = await createDbRoom(title, questions);
      return res.json({ code: room.code, hostToken: room.hostToken, title: room.title });
    } catch (error) {
      console.error('Room create error:', error);
      return res.status(503).json({ error: 'Could not create the room. Try again.' });
    }
  }

  if (rooms.size >= MAX_ROOMS) return res.status(503).json({ error: 'The server is busy with too many live rooms. Try again later.' });

  const room = {
    code: newRoomCode(),
    title,
    hostToken: makeToken(),
    questions,
    players: new Map(),
    banned: new Set(),
    state: 'lobby',
    paused: false,
    pausedRemaining: 0,
    pausedAt: 0,
    index: -1,
    duration: 20,
    questionStartedAt: 0,
    endsAt: 0,
    allAnsweredAt: 0,
    nextAt: 0,
    lastCounts: null,
    timer: null,
    createdAt: Date.now()
  };
  rooms.set(room.code, room);
  res.json({ code: room.code, hostToken: room.hostToken, title: room.title });
});

app.get('/api/rooms/:code', async (req, res) => {
  if (DB_ENABLED) {
    const code = String(req.params.code || '').toUpperCase();
    try {
      const room = await dbRoomState(code);
      if (!room) return res.status(404).json({ error: 'That room code was not found.' });
      return res.json({ code: room.code, title: room.title, state: room.state, playerCount: room.players.size });
    } catch (error) {
      return res.status(503).json({ error: 'Could not read the room. Try again.' });
    }
  }
  const room = getRoom(req);
  if (!room) return res.status(404).json({ error: 'That room code was not found.' });
  res.json({ code: room.code, title: room.title, state: room.state, playerCount: room.players.size });
});

/* Polling endpoint. This is what the browser uses on Vercel (no long-lived SSE). */
app.get('/api/rooms/:code/state', async (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const playerId = String(req.query.playerId || '');
  if (DB_ENABLED) {
    try {
      const room = await dbRoomState(code, playerId);
      if (!room) return res.status(404).json({ error: 'That room code was not found.' });
      return res.json(roomSnapshot(room));
    } catch (error) {
      console.error('Room state error:', error);
      return res.status(503).json({ error: 'Could not read the room. Try again.' });
    }
  }
  const room = getRoom(req);
  if (!room) return res.status(404).json({ error: 'That room code was not found.' });
  const player = room.players.get(playerId);
  if (player) { player.connected = true; player.lastSeen = Date.now(); }
  res.json(roomSnapshot(room));
});

app.post('/api/rooms/:code/join', joinLimit, async (req, res) => {
  if (DB_ENABLED) return dbJoin(req, res);
  const room = getRoom(req);
  if (!room) return res.status(404).json({ error: 'That room code was not found. Check the code and try again.' });

  const name = String(req.body?.name || '').trim().slice(0, 20);
  const requestedId = String(req.body?.playerId || '');
  if (room.banned.has(requestedId)) return res.status(403).json({ error: 'The host removed you from this room.' });

  const existing = room.players.get(requestedId);
  if (existing) {
    existing.connected = true;
    if (name) existing.name = name;
    broadcast(room);
    return res.json({ playerId: existing.id, code: room.code, title: room.title });
  }

  // New players may join in the lobby or while an answer is being shown (between questions).
  if (room.state === 'question') return res.status(409).json({ error: 'A question is in progress. Try again when the answer is shown.' });
  if (room.state === 'ended') return res.status(409).json({ error: 'That quiz has already finished.' });
  if (room.players.size >= MAX_PLAYERS) return res.status(409).json({ error: 'This room is full.' });
  if (!name) return res.status(400).json({ error: 'Enter your name to join.' });
  if ([...room.players.values()].some(player => player.name.toLowerCase() === name.toLowerCase())) {
    return res.status(409).json({ error: 'That name is already taken in this room. Pick another.' });
  }

  const player = { id: makeToken().slice(0, 12), name, score: 0, streak: 0, correctCount: 0, connected: false, answers: {}, joinedAt: Date.now() };
  room.players.set(player.id, player);
  broadcast(room);
  res.json({ playerId: player.id, code: room.code, title: room.title });
});

app.get('/api/rooms/:code/events', (req, res) => {
  if (DB_ENABLED) return res.status(501).json({ error: 'This server uses polling. Update the app to the latest version.' });
  const room = getRoom(req);
  if (!room) return res.status(404).end();

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 2000\n\n');

  const send = () => {
    try { res.write(`event: room\ndata: ${JSON.stringify(roomSnapshot(room))}\n\n`); } catch {}
  };
  send();

  const set = listeners.get(room.code) || new Set();
  listeners.set(room.code, set);
  set.add(res);

  const player = room.players.get(String(req.query.playerId || ''));
  if (player) {
    clearTimeout(player.offlineTimer);
    if (!player.connected) { player.connected = true; broadcast(room); }
  }

  const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
  req.on('close', () => {
    clearInterval(heartbeat);
    set.delete(res);
    if (player) {
      clearTimeout(player.offlineTimer);
      player.offlineTimer = setTimeout(() => {
        player.connected = false;
        broadcast(room);
      }, 8000);
    }
  });
});

app.post('/api/rooms/:code/answer', async (req, res) => {
  if (DB_ENABLED) return dbAnswer(req, res);
  const room = getRoom(req);
  if (!room) return res.status(404).json({ error: 'Room not found.' });
  if (room.state !== 'question') return res.status(409).json({ error: 'The question is closed.' });
  if (room.paused) return res.status(409).json({ error: 'The host paused the quiz.' });

  const player = room.players.get(String(req.body?.playerId || ''));
  if (!player) return res.status(404).json({ error: 'Join the room again to answer.' });
  if (player.answers[room.index]) return res.status(409).json({ error: 'You already answered this question.' });

  const question = room.questions[room.index];
  let value = req.body?.value;
  if (question.type === 'mcq') {
    value = Number(value);
    if (!Number.isInteger(value) || value < 0 || value >= question.choices.length) {
      return res.status(400).json({ error: 'Pick one of the options.' });
    }
  } else if (question.type === 'tf') {
    if (typeof value !== 'boolean') return res.status(400).json({ error: 'Pick true or false.' });
  } else {
    value = String(value || '').trim().slice(0, 120);
    if (!value) return res.status(400).json({ error: 'Type an answer.' });
  }

  player.answers[room.index] = { value, at: Math.max(0, Date.now() - room.questionStartedAt) };
  player.lastSeen = Date.now();
  broadcast(room);

  if ([...room.players.values()].every(item => item.answers[room.index])) {
    room.allAnsweredAt = Date.now() + 300;
    if (!room.dbMode) {
      clearTimeout(room.timer);
      room.timer = setTimeout(() => revealQuestion(room), 300);
    }
  }
  res.json({ ok: true });
});

app.post('/api/rooms/:code/start', async (req, res) => {
  if (DB_ENABLED) return dbStart(req, res);
  const room = getRoom(req);
  if (!room) return res.status(404).json({ error: 'Room not found.' });
  if (!isHost(room, req)) return res.status(403).json({ error: 'Only the host can start the quiz.' });
  if (room.state !== 'lobby') return res.status(409).json({ error: 'This quiz has already started.' });

  room.duration = Math.min(120, Math.max(5, Number(req.body?.duration) || 20));
  room.index = 0;
  beginQuestion(room);
  res.json({ ok: true });
});

app.post('/api/rooms/:code/next', async (req, res) => {
  if (DB_ENABLED) return dbNext(req, res);
  const room = getRoom(req);
  if (!room) return res.status(404).json({ error: 'Room not found.' });
  if (!isHost(room, req)) return res.status(403).json({ error: 'Only the host can advance the quiz.' });

  if (room.state === 'question') revealQuestion(room);
  else if (room.state === 'reveal') nextQuestion(room);
  else return res.status(409).json({ error: 'Nothing to advance right now.' });
  res.json({ ok: true });
});

app.post('/api/rooms/:code/pause', async (req, res) => {
  if (DB_ENABLED) return dbPause(req, res);
  const room = getRoom(req);
  if (!room) return res.status(404).json({ error: 'Room not found.' });
  if (!isHost(room, req)) return res.status(403).json({ error: 'Only the host can pause the quiz.' });
  if (room.state !== 'question' || room.paused) return res.status(409).json({ error: 'There is nothing to pause right now.' });

  clearTimeout(room.timer);
  room.paused = true;
  room.pausedAt = Date.now();
  room.pausedRemaining = Math.max(0, room.endsAt - room.pausedAt);
  broadcast(room);
  res.json({ ok: true });
});

app.post('/api/rooms/:code/resume', async (req, res) => {
  if (DB_ENABLED) return dbResume(req, res);
  const room = getRoom(req);
  if (!room) return res.status(404).json({ error: 'Room not found.' });
  if (!isHost(room, req)) return res.status(403).json({ error: 'Only the host can resume the quiz.' });
  if (room.state !== 'question' || !room.paused) return res.status(409).json({ error: 'The quiz is not paused.' });

  const shift = Date.now() - room.pausedAt;
  room.questionStartedAt += shift;   // keeps the speed bonus fair
  room.endsAt += shift;
  room.paused = false;
  room.timer = setTimeout(() => revealQuestion(room), room.pausedRemaining);
  broadcast(room);
  res.json({ ok: true });
});

app.post('/api/rooms/:code/kick', async (req, res) => {
  if (DB_ENABLED) return dbKick(req, res);
  const room = getRoom(req);
  if (!room) return res.status(404).json({ error: 'Room not found.' });
  if (!isHost(room, req)) return res.status(403).json({ error: 'Only the host can remove players.' });

  const id = String(req.body?.playerId || '');
  if (!room.players.has(id)) return res.status(404).json({ error: 'That player is not in the room.' });
  room.players.delete(id);
  room.banned.add(id);
  broadcast(room);
  res.json({ ok: true });
});

app.post('/api/rooms/:code/end', async (req, res) => {
  if (DB_ENABLED) return dbEnd(req, res);
  const room = getRoom(req);
  if (!room) return res.status(404).json({ error: 'Room not found.' });
  if (!isHost(room, req)) return res.status(403).json({ error: 'Only the host can end the quiz.' });
  clearTimeout(room.timer);
  room.paused = false;
  room.state = 'ended';
  broadcast(room);
  res.json({ ok: true });
});

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.createdAt > ROOM_TTL) {
      clearTimeout(room.timer);
      rooms.delete(code);
      listeners.delete(code);
    }
  }
}, 10 * 60 * 1000).unref?.();

/* ------------------------------------------------------------------ *
 *  Status + AI generation
 * ------------------------------------------------------------------ */
function vendoredFiles() {
  try { return require('fs').readdirSync(path.join(__dirname, 'public', 'vendor')); } catch { return []; }
}

app.get('/api/status', (_req, res) => {
  res.json({
    vendor: vendoredFiles(),
    configured: Boolean(process.env.GEMINI_API_KEY),
    provider: 'Gemini',
    model: GEMINI_MODEL,
    port: PORT,
    addresses: lanAddresses(),
    database: DB_ENABLED,
    libraryKeyRequired: Boolean(LIBRARY_KEY)
  });
});

/* ------------------------------------------------------------------ *
 *  Saved quiz library (optional Supabase cloud sync)
 * ------------------------------------------------------------------ */
function libraryOwner(req) {
  const key = String(req.get('x-library-key') || '').trim();
  if (LIBRARY_KEY && key !== LIBRARY_KEY) {
    return { error: 'The cloud sync key is not correct.' };
  }
  return { owner: db.ownerFor(key) };
}

app.get('/api/library', async (req, res) => {
  if (!DB_ENABLED) return res.status(503).json({ error: 'Cloud storage is not configured.' });
  const { owner, error } = libraryOwner(req);
  if (error) return res.status(401).json({ error });
  try {
    const rows = await db.select(db.libraryTable, `owner=eq.${encodeURIComponent(owner)}&select=id,data&order=updated_at.desc`);
    res.json({ database: true, quizzes: (rows || []).map(row => row.data).filter(Boolean) });
  } catch (err) {
    console.error('Library read error:', err);
    res.status(503).json({ error: 'Could not read the cloud library. Try again.' });
  }
});

app.put('/api/library', async (req, res) => {
  if (!DB_ENABLED) return res.status(503).json({ error: 'Cloud storage is not configured.' });
  const { owner, error } = libraryOwner(req);
  if (error) return res.status(401).json({ error });
  const quizzes = Array.isArray(req.body?.quizzes) ? req.body.quizzes : null;
  if (!quizzes) return res.status(400).json({ error: 'Send a "quizzes" array.' });
  if (quizzes.length > 500) return res.status(400).json({ error: 'The cloud library can hold up to 500 quizzes.' });

  const clean = quizzes.map(item => {
    if (!item || typeof item !== 'object') return null;
    const id = typeof item.id === 'string' ? item.id.slice(0, 80) : '';
    const title = typeof item.title === 'string' ? item.title.slice(0, 60) : 'Quiz';
    const qs = Array.isArray(item.qs) ? item.qs : [];
    if (!id || !qs.length) return null;
    return { ...item, id, title, qs };
  }).filter(Boolean);

  try {
    await db.remove(db.libraryTable, `owner=eq.${encodeURIComponent(owner)}`);
    if (clean.length) {
      const now = new Date().toISOString();
      await db.insert(db.libraryTable, clean.map(item => ({ owner, id: item.id, data: item, updated_at: now })));
    }
    res.json({ ok: true, saved: clean.length });
  } catch (err) {
    console.error('Library write error:', err);
    res.status(503).json({ error: 'Could not save the cloud library. Try again.' });
  }
});

app.post('/api/generate', generateLimit, async (req, res) => {
  const {
    material = '',
    terms = [],
    count = 10,
    difficulty = 'Medium',
    types = ['mcq', 'tf'],
    part = 1,
    parts = 1,
    avoid = []
  } = req.body || {};

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ error: 'Gemini API key is missing. Add GEMINI_API_KEY to your .env file and restart Quiz Maker.' });
  }

  const attachments = cleanAttachments(req.body?.attachments);
  const studyText = typeof material === 'string' ? material.trim().slice(0, 42000) : '';
  if (studyText.length < 20 && !attachments.length) {
    return res.status(400).json({ error: 'Please provide more study material.' });
  }
  if (!Array.isArray(types) || !types.length) {
    return res.status(400).json({ error: 'Choose at least one question type.' });
  }

  const allowed = types.filter(type => ['mcq', 'tf', 'id'].includes(type));
  if (!allowed.length) return res.status(400).json({ error: 'Choose at least one supported question type.' });

  const questionCount = Math.min(20, Math.max(1, Number(count) || 10));
  const prompt = buildPrompt({
    questionCount,
    difficulty: String(difficulty).slice(0, 30),
    allowed,
    terms: Array.isArray(terms) ? terms.filter(term => typeof term === 'string').slice(0, 140) : [],
    part: Number(part) || 1,
    parts: Number(parts) || 1,
    avoid: Array.isArray(avoid) ? avoid.filter(item => typeof item === 'string').slice(0, 60).map(item => item.slice(0, 200)) : [],
    material: studyText,
    hasAttachments: attachments.length > 0
  });
  const parts_ = [...attachments, { text: prompt }];

  try {
    let result = await callGemini(parts_, apiKey, { useSchema: true });
    // Some models reject a response schema; fall back to plain JSON mode.
    if (result.status === 400) result = await callGemini(parts_, apiKey, { useSchema: false });
    const { data, status, message } = result;

    if (status) {
      if (status === 401 || status === 403) {
        return res.status(status).json({ error: 'Gemini rejected the API key. Check GEMINI_API_KEY in your .env file.' });
      }
      if (status === 429) {
        return res.status(429).json({ error: 'Gemini free-tier quota or rate limit reached. Wait a little and try again.' });
      }
      return res.status(status >= 500 ? 503 : status).json({ error: message || 'Gemini returned an error.' });
    }

    const finishReason = data.candidates?.[0]?.finishReason;
    const output = (data.candidates?.[0]?.content?.parts || []).map(item => item.text || '').join('\n').trim();

    if (!output) {
      throw new Error(finishReason === 'SAFETY'
        ? 'Gemini blocked this request. Try different study material.'
        : 'Gemini returned an empty response. Please try again.');
    }

    const parsed = parseQuestionArray(output);
    if (!parsed) {
      throw new Error(finishReason === 'MAX_TOKENS'
        ? 'The AI response was cut off before the question list finished. Please try again.'
        : 'Gemini did not return a valid JSON question list. Please try again.');
    }

    const questions = parsed.map(item => normalizeGenerated(item, allowed)).filter(Boolean);
    if (!questions.length) throw new Error('Gemini did not return any valid questions. Try different study material.');

    res.json({ questions });
  } catch (error) {
    console.error('Quiz generation error:', error);
    res.status(500).json({ error: error.message || 'Could not generate questions.' });
  }
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Quiz Maker is running at http://localhost:${PORT}`);
    const addresses = lanAddresses();
    if (addresses.length) {
      console.log('Players on your Wi-Fi can join at:');
      addresses.forEach(address => console.log(`  http://${address}:${PORT}`));
    }
    console.log(`AI provider: Gemini (${GEMINI_MODEL})`);
  });
}

module.exports = app;
