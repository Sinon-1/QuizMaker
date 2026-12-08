(() => {
  const $ = id => document.getElementById(id);
  const root = $('live');
  const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };

  let pollTimer = null, polling = false, ticker = null, latest = null, lastKey = '';
  let roomCode = '', hostToken = '', playerId = '', playerName = '';
  let draft = '', draftKey = '', lanIp = '', myAnswer, myAnswerKey = '';

  const post = async (path, body) => {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  };

  fetch('/api/status').then(r => r.json()).then(status => {
    if (status && Array.isArray(status.addresses) && status.addresses.length) lanIp = status.addresses[0];
    if (latest && hostToken) render();
  }).catch(() => {});

  function show() { root.classList.remove('hide'); document.body.classList.add('inlive'); }
  function hide() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    polling = false;
    clearInterval(ticker);
    latest = null; lastKey = ''; roomCode = ''; hostToken = ''; playerId = ''; playerName = '';
    draft = ''; draftKey = ''; myAnswer = undefined; myAnswerKey = '';
    root.classList.add('hide');
    root.replaceChildren();
    document.body.classList.remove('inlive');
    window.dispatchEvent(new Event('live-close'));
  }

  function paint(...nodes) {
    const wrap = el('div', 'livewrap');
    nodes.forEach(node => wrap.append(node));
    root.replaceChildren(wrap);
  }

  function toast(message) {
    const node = el('div', 'toast', message);
    root.append(node);
    setTimeout(() => node.remove(), 3200);
  }

  function joinUrl(code) {
    const isLocal = ['localhost', '127.0.0.1', '::1', ''].includes(location.hostname);
    const host = isLocal && lanIp ? lanIp : location.hostname;
    const port = location.port ? ':' + location.port : '';
    return `${location.protocol}//${host}${port}/?join=${code}`;
  }

  function simpleHeader(title, subtitle) {
    const head = el('div', 'livehead');
    const back = el('button', 's sm', '‹ Back');
    back.addEventListener('click', hide);
    const brand = el('div', 'livebrand');
    brand.append(el('b', '', title), el('span', '', subtitle || ''));
    head.append(back, brand);
    return head;
  }

  function roomHeader(room) {
    const head = el('div', 'livehead');
    const back = el('button', 's sm', hostToken ? '‹ Close' : '‹ Leave');
    back.addEventListener('click', hide);
    const brand = el('div', 'livebrand');
    const me = room.players.find(player => player.id === playerId);
    brand.append(el('b', '', room.title), el('span', '', hostToken ? `Hosting · ${room.code}` : `${playerName} · ${me ? me.score : 0} pts`));
    head.append(back, brand);
    return head;
  }

  function playerRows(room) {
    const list = el('div', 'players');
    if (!room.players.length) {
      list.append(el('div', 'empty2', 'Waiting for players to join…'));
      return list;
    }
    room.players.forEach(player => {
      const row = el('div', 'pl' + (player.id === playerId ? ' me' : ''));
      const avatar = el('span', 'av' + (player.connected ? ' on' : ''), (Array.from(player.name.trim())[0] || '?').toUpperCase());
      row.append(avatar, el('span', 'pname', player.name));
      if (room.state !== 'lobby' && player.streak >= 2) row.append(el('span', 'streak', '🔥' + player.streak));
      if (player.rank <= 3 && room.state !== 'lobby') row.append(el('span', 'rank', '#' + player.rank));
      if (room.state !== 'lobby') row.append(el('span', 'pts', player.score + ' pts'));
      if (hostToken && room.state !== 'ended' && player.id !== playerId) {
        const kick = el('button', 'kick', 'Remove');
        kick.type = 'button'; kick.setAttribute('aria-label', 'Remove ' + player.name);
        kick.addEventListener('click', () => kickPlayer(room, player));
        row.append(kick);
      }
      list.append(row);
    });
    return list;
  }

  function drawQr(container, code) {
    if (!window.QRCode) {
      QM.loadLib('qr').then(() => drawQr(container, code)).catch(() => container.append(el('div', 'hint', 'Scanning is unavailable — share the link above.')));
      return;
    }
    container.replaceChildren();
    try {
      new window.QRCode(container, {
        text: joinUrl(code),
        width: 150,
        height: 150,
        colorDark: '#2b2f3a',
        colorLight: '#ffffff',
        correctLevel: window.QRCode.CorrectLevel.M
      });
    } catch {
      container.append(el('div', 'hint', 'Could not draw the QR code — share the link above.'));
    }
  }

  function hostLobby(room) {
    const info = el('div', 'card livecard');
    info.append(el('div', 'tag', 'Room code'));
    const codeRow = el('div', 'codebox');
    const code = el('div', 'code', room.code);
    const copy = el('button', 's', 'Copy link');
    copy.addEventListener('click', async () => {
      const url = joinUrl(room.code);
      try {
        if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(url);
        else window.prompt('Copy this join link:', url);
        copy.textContent = 'Copied!';
      } catch { window.prompt('Copy this join link:', url); }
      setTimeout(() => { copy.textContent = 'Copy link'; }, 1800);
    });
    codeRow.append(code, copy);
    info.append(codeRow);
    info.append(el('div', 'joinurl', joinUrl(room.code)));
    info.append(el('div', 'scantag', 'Scan to join'));
    const qr = el('div', 'qr');
    info.append(qr);
    setTimeout(() => drawQr(qr, room.code), 0);

    const playersCard = el('div', 'card livecard');
    const top = el('div', 'liveqtop');
    top.append(el('b', '', `Players (${room.playerCount})`));
    const duration = el('select', 'ldur');
    [[10, '10s'], [20, '20s'], [30, '30s'], [45, '45s']].forEach(([value, label]) => {
      const option = el('option', '', label + ' / question');
      option.value = String(value);
      duration.append(option);
    });
    duration.value = '20';
    top.append(duration);
    playersCard.append(top, playerRows(room));

    if (!playerId) {
      const play = el('button', 's', 'Play along as host');
      play.type = 'button';
      play.addEventListener('click', () => joinAsHost(room, play));
      playersCard.append(play);
    } else playersCard.append(el('div', 'hint', `You are playing along as ${playerName}.`));

    const start = el('button', 'p', room.playerCount ? `Start quiz (${room.playerCount})` : 'Waiting for players…');
    start.disabled = !room.playerCount;
    start.addEventListener('click', async () => {
      start.disabled = true;
      start.textContent = 'Starting…';
      try { await post(`/api/rooms/${encodeURIComponent(room.code)}/start`, { hostToken, duration: Number(duration.value) }); }
      catch (error) { toast(error.message); start.disabled = false; start.textContent = 'Start quiz'; }
    });
    playersCard.append(start);
    return [info, playersCard];
  }

  function playerLobby(room) {
    const card = el('div', 'card livecard center');
    card.append(el('div', 'tag', 'You are in'));
    card.append(el('div', 'big', `Welcome, ${playerName}!`));
    card.append(el('div', 'hint', 'Waiting for the host to start the quiz. Get ready!'));
    card.append(el('div', 'lobbydots', '• • •'));
    card.append(playerRows(room));
    const foot = el('div', 'livefoot', `${room.playerCount} player${room.playerCount === 1 ? '' : 's'} in the room`);
    card.append(foot);
    return card;
  }

  function questionView(room) {
    const question = room.question;
    const card = el('div', 'card livecard');
    const top = el('div', 'liveqtop');
    top.append(el('div', 'tag', `Question ${room.index + 1} of ${room.total}`));
    const clock = el('div', 'clock');
    clock.append(document.createTextNode(''), el('b', '', String(Math.ceil(room.remaining / 1000))), document.createTextNode('s'));
    top.append(clock);
    card.append(top);
    if (room.paused) card.append(el('div', 'notice', 'Paused by the host'));
    const bar = el('div', 'timerbar');
    bar.append(el('i'));
    card.append(bar);
    card.append(el('div', 'q', question.q));

    const me = room.players.find(player => player.id === playerId);
    const answered = Boolean(me && me.answered);
    const answerKey = `${room.code}:${room.index}`;
    if (myAnswerKey !== answerKey) { myAnswer = undefined; myAnswerKey = answerKey; }
    const chosen = myAnswer !== undefined ? myAnswer : (me ? me.answer : undefined);
    const opts = el('div', 'liveopts');

    if (question.type === 'mcq' || question.type === 'tf') {
      const labels = question.type === 'tf' ? ['True', 'False'] : question.choices;
      const values = question.type === 'tf' ? [true, false] : question.choices.map((_, i) => i);
      labels.forEach((label, i) => {
        const button = el('button', 'opt liveopt');
        button.append(el('span', 'key', question.type === 'tf' ? (values[i] ? 'T' : 'F') : String.fromCharCode(65 + i)), el('span', 'txt', String(label)));
        button.disabled = answered || !playerId || room.paused;
        if (chosen === values[i]) button.classList.add('picked');
        button.addEventListener('click', () => answer(values[i], opts));
        opts.append(button);
      });
    } else {
      if (draftKey !== answerKey) { draftKey = answerKey; draft = ''; }
      const input = el('input');
      input.type = 'text';
      input.placeholder = 'Type your answer';
      input.maxLength = 120;
      input.value = draft;
      input.disabled = answered || !playerId || room.paused;
      input.addEventListener('input', () => { draft = input.value; });
      const submit = el('button', 'p', 'Submit answer');
      submit.disabled = answered || !playerId || room.paused;
      const send = () => { if (input.value.trim()) answer(input.value.trim(), opts); };
      submit.addEventListener('click', send);
      input.addEventListener('keydown', event => { if (event.key === 'Enter') send(); });
      opts.append(input, submit);
    }
    card.append(opts);

    const count = room.players.filter(player => player.answered).length;
    const foot = el('div', 'livefoot');
    const progressText = `${count} of ${room.players.length} answered`;
    if (!playerId) foot.textContent = progressText;
    else foot.textContent = (answered ? 'Answer locked · waiting for the others…' : room.paused ? 'Paused · hang tight.' : 'Tap your answer before the timer runs out.') + (hostToken ? ' · ' + progressText : '');
    card.append(foot);

    if (hostToken) {
      const tools = el('div', 'livetools');
      const pause = el('button', 's', room.paused ? 'Resume' : 'Pause');
      pause.type = 'button';
      pause.addEventListener('click', () => togglePause(room, pause));
      const revealNow = el('button', 's', 'Reveal answer now');
      revealNow.type = 'button';
      revealNow.addEventListener('click', () => advance(room, revealNow));
      tools.append(pause, revealNow);
      card.append(tools);
    }
    return card;
  }

  function revealView(room) {
    const question = room.question;
    const reveal = room.reveal || {};
    const card = el('div', 'card livecard');
    const top = el('div', 'liveqtop');
    top.append(el('div', 'tag', `Question ${room.index + 1} of ${room.total}`));
    card.append(top, el('div', 'q', question.q));

    const me = room.players.find(player => player.id === playerId);
    if (question.type === 'mcq' || question.type === 'tf') {
      const labels = question.type === 'tf' ? ['True', 'False'] : question.choices;
      const values = question.type === 'tf' ? [true, false] : question.choices.map((_, i) => i);
      labels.forEach((label, i) => {
        const correct = values[i] === reveal.answer;
        const picked = Boolean(me && me.answer === values[i]);
        const row = el('div', 'opt liveopt' + (correct ? ' ok' : picked ? ' no' : ''));
        const optionCounts = reveal.counts && reveal.counts.options;
        if (optionCounts) {
          const answeredTotal = Math.max(1, reveal.counts.correct + reveal.counts.wrong);
          const fill = el('span', 'optbar');
          fill.style.width = (optionCounts[i] / answeredTotal * 100) + '%';
          row.append(fill);
        }
        row.append(el('span', 'key', question.type === 'tf' ? (values[i] ? 'T' : 'F') : String.fromCharCode(65 + i)), el('span', 'txt', String(label)));
        if (optionCounts) row.append(el('span', 'optcount', String(optionCounts[i])));
        row.append(el('span', 'badge', correct ? '✓' : picked ? '✕' : ''));
        card.append(row);
      });
    } else {
      const box = el('div', 'answerbox', 'Answer: ' + reveal.label);
      card.append(box);
      if (me && me.answer !== undefined) card.append(el('div', 'livefoot', 'Your answer: ' + me.answer));
    }

    if (question.type === 'tf' && reveal.answer === false && reveal.correction) card.append(el('div', 'fb', 'Correct statement: ' + reveal.correction));
    if (reveal.explanation) card.append(el('div', 'fb', reveal.explanation));
    if (me && me.points !== undefined) {
      card.append(el('div', 'livefoot', me.correct ? `+${me.points} points${me.streak >= 2 ? ' · 🔥 ' + me.streak + ' in a row' : ''}` : 'No points this time'));
    }

    if (reveal.counts) {
      const stats = el('div', 'stats');
      [['Correct', reveal.counts.correct, 'ok'], ['Wrong', reveal.counts.wrong, 'no'], ['No answer', reveal.counts.unanswered, '']].forEach(([label, value, cls]) => {
        const stat = el('div', 'stat ' + cls);
        stat.append(el('b', '', String(value)), el('span', '', label));
        stats.append(stat);
      });
      card.append(stats);
    }

    if (hostToken) {
      const next = el('button', 'p', room.index >= room.total - 1 ? 'Finish quiz' : 'Next question');
      next.addEventListener('click', () => advance(room, next));
      card.append(next);
    } else {
      card.append(el('div', 'livefoot', 'Waiting for the next question…'));
    }
    return card;
  }

  function endedView(room) {
    const me = room.players.find(player => player.id === playerId);
    const wrap = el('div', 'card livecard center');
    const title = el('div', 'big', 'Final results');
    wrap.append(title);

    const podium = el('div', 'podium' + (room.players.length === 1 ? ' solo' : ''));
    const spots = [[room.players[1], '🥈', 'p2'], [room.players[0], '🥇', 'p1'], [room.players[2], '🥉', 'p3']];
    spots.forEach(([player, medal, cls]) => {
      if (!player) return;
      const pod = el('div', 'pod ' + cls);
      pod.append(el('div', 'medal', medal), el('div', 'podname', player.name), el('div', 'podpts', player.score + ' pts'));
      podium.append(pod);
    });
    if (room.players.length) wrap.append(podium);

    if (me) {
      wrap.append(el('div', 'hint', `You finished #${me.rank} with ${me.score} points.`));
    }

    return [wrap, rankingCard(room, true)];
  }

  function rankingCard(room, withClose = false) {
    const card = el('div', 'card livecard');
    card.append(el('div', 'tag', 'Leaderboard'));
    card.append(playerRows(room));
    if (hostToken && withClose) {
      const exportButton = el('button', 's', 'Download results (CSV)');
      exportButton.type = 'button';
      exportButton.addEventListener('click', () => exportResults(room));
      card.append(exportButton);
    }
    if (hostToken && withClose) {
      const close = el('button', 'p', 'Close lobby');
      close.addEventListener('click', hide);
      card.append(close);
    }
    return card;
  }

  async function advance(room, button) {
    button.disabled = true;
    try { await post(`/api/rooms/${encodeURIComponent(room.code)}/next`, { hostToken }); }
    catch (error) { toast(error.message); button.disabled = false; }
  }

  async function answer(value, group) {
    myAnswer = value;
    myAnswerKey = latest ? `${latest.code}:${latest.index}` : '';
    group.querySelectorAll('button').forEach(button => { button.disabled = true; });
    const input = group.querySelector('input');
    if (input) input.disabled = true;
    try { await post(`/api/rooms/${encodeURIComponent(roomCode)}/answer`, { playerId, value }); }
    catch (error) {
      myAnswer = undefined;
      toast(error.message);
      group.querySelectorAll('button, input').forEach(control => { control.disabled = false; });
    }
  }

  async function kickPlayer(room, player) {
    if (!(await QM.confirmBox({ title: 'Remove player?', message: `Remove ${player.name} from this room? They will not be able to rejoin.`, confirmText: 'Remove', danger: true }))) return;
    try { await post(`/api/rooms/${encodeURIComponent(room.code)}/kick`, { hostToken, playerId: player.id }); }
    catch (error) { toast(error.message); }
  }

  async function togglePause(room, button) {
    button.disabled = true;
    try { await post(`/api/rooms/${encodeURIComponent(room.code)}/${room.paused ? 'resume' : 'pause'}`, { hostToken }); }
    catch (error) { toast(error.message); button.disabled = false; }
  }

  async function joinAsHost(room, button) {
    const name = await QM.promptText({ title: 'Play along', label: 'Your name', value: localStorage.getItem('quizmaker:player-name') || '', maxLength: 20, confirmText: 'Join' });
    if (!name) return;
    button.disabled = true;
    try {
      const data = await post(`/api/rooms/${encodeURIComponent(room.code)}/join`, { name, playerId: '' });
      playerId = data.playerId; playerName = name;
      localStorage.setItem('quizmaker:player-name', name);
      connect();
    } catch (error) { toast(error.message); button.disabled = false; }
  }

  function exportResults(room) {
    const cell = value => { const text = String(value); return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text; };
    const rows = [['Rank', 'Name', 'Score', 'Correct answers', 'Questions']]
      .concat(room.players.map(player => [player.rank, player.name, player.score, player.correctCount, room.total]));
    const name = (room.title || 'quiz').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'quiz';
    QM.download(name + '-results.csv', '\ufeff' + rows.map(row => row.map(cell).join(',')).join('\r\n'), 'text/csv');
  }

  function render() {
    if (!latest) return;
    const room = latest;
    if (playerId && !room.players.some(player => player.id === playerId)) {
      localStorage.removeItem('quizmaker:player:' + roomCode);
      hide();
      QM.toast('The host removed you from the room.');
      return;
    }
    const key = room.state + ':' + room.index;
    const changed = key !== lastKey;
    lastKey = key;
    const scroll = root.scrollTop;
    clearInterval(ticker);

    const nodes = [roomHeader(room)];
    if (room.state === 'lobby') nodes.push(...(hostToken ? hostLobby(room) : [playerLobby(room)]));
    else if (room.state === 'question') nodes.push(questionView(room));
    else if (room.state === 'reveal') nodes.push(revealView(room), rankingCard(room));
    else nodes.push(...endedView(room));

    paint(...nodes);
    root.scrollTop = changed ? 0 : scroll;
    if (room.state === 'question') startTicker();
  }

  function startTicker() {
    const total = Math.max(1, latest.duration * 1000);
    const deadline = Date.now() + latest.remaining;
    const fill = root.querySelector('.timerbar i');
    const clock = root.querySelector('.clock b');
    if (latest.paused) {
      if (fill) fill.style.width = (latest.remaining / total * 100) + '%';
      if (clock) clock.textContent = '⏸';
      return;
    }
    const paintTime = () => {
      const left = Math.max(0, deadline - Date.now());
      if (fill) fill.style.width = (left / total * 100) + '%';
      if (clock) clock.textContent = String(Math.ceil(left / 1000));
      if (left <= 0) clearInterval(ticker);
    };
    paintTime();
    ticker = setInterval(paintTime, 200);
  }

  function connect() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    polling = false;
    latest = null;
    lastKey = '';
    paint(simpleHeader('Connecting', roomCode), (() => { const card = el('div', 'card livecard center'); card.append(el('div', 'lobbydots', '• • •')); return card; })());
    const query = playerId ? '?playerId=' + encodeURIComponent(playerId) : '';
    const tick = async () => {
      if (polling) return;
      polling = true;
      try {
        const response = await fetch(`/api/rooms/${encodeURIComponent(roomCode)}/state${query}`, { cache: 'no-store' });
        if (response.ok) {
          latest = await response.json();
          render();
        }
      } catch {}
      finally { polling = false; }
    };
    tick();
    pollTimer = setInterval(tick, 1200);
  }

  function joinCard(prefill) {
    const card = el('div', 'card livecard');
    card.append(el('div', 'tag', 'Join a live quiz'));
    card.append(el('div', 'hint', 'Ask the host for the room code, or scan their QR code. You can play from your phone on the same Wi‑Fi.'));

    const codeInput = el('input', 'lcode');
    codeInput.type = 'text';
    codeInput.placeholder = 'ROOM CODE';
    codeInput.maxLength = 5;
    codeInput.autocapitalize = 'characters';
    codeInput.value = (prefill || '').toUpperCase();
    codeInput.addEventListener('input', () => { codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5); });

    const nameInput = el('input');
    nameInput.type = 'text';
    nameInput.placeholder = 'Your name';
    nameInput.maxLength = 20;
    nameInput.value = localStorage.getItem('quizmaker:player-name') || '';

    const error = el('div', 'liveerr hide');
    const join = el('button', 'p', 'Join quiz');
    const submit = async () => {
      const code = codeInput.value.trim().toUpperCase();
      const name = nameInput.value.trim();
      if (code.length < 4) { error.textContent = 'Enter the 5-character room code.'; error.classList.remove('hide'); return; }
      if (!name) { error.textContent = 'Enter your name.'; error.classList.remove('hide'); return; }
      error.classList.add('hide');
      join.disabled = true;
      join.textContent = 'Joining…';
      try {
        const saved = localStorage.getItem('quizmaker:player:' + code);
        const data = await post(`/api/rooms/${encodeURIComponent(code)}/join`, { name, playerId: saved || '' });
        roomCode = code;
        playerId = data.playerId;
        playerName = name;
        localStorage.setItem('quizmaker:player-name', name);
        localStorage.setItem('quizmaker:player:' + code, playerId);
        connect();
      } catch (err) {
        error.textContent = err.message;
        error.classList.remove('hide');
        join.disabled = false;
        join.textContent = 'Join quiz';
      }
    };
    join.addEventListener('click', submit);
    nameInput.addEventListener('keydown', event => { if (event.key === 'Enter') submit(); });
    codeInput.addEventListener('keydown', event => { if (event.key === 'Enter') submit(); });

    card.append(codeInput, nameInput, error, join);
    return card;
  }

  function openJoin(prefill = '') {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    clearInterval(ticker);
    roomCode = ''; hostToken = ''; playerId = ''; playerName = ''; latest = null; lastKey = '';
    myAnswer = undefined; myAnswerKey = '';
    show();
    paint(simpleHeader('Join a quiz', 'Play with friends'), joinCard(prefill));
  }

  async function host(questions, title) {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    clearInterval(ticker);
    hostToken = ''; playerId = ''; playerName = ''; latest = null; lastKey = '';
    myAnswer = undefined; myAnswerKey = '';
    show();
    paint(simpleHeader('Hosting', 'Setting up your room'), (() => {
      const card = el('div', 'card livecard center');
      card.append(el('div', 'lobbydots', '• • •'), el('div', 'hint', 'Creating your lobby…'));
      return card;
    })());
    try {
      const data = await post('/api/rooms', { title, questions });
      roomCode = data.code;
      hostToken = data.hostToken;
      connect();
    } catch (error) {
      const card = el('div', 'card livecard center');
      card.append(el('div', 'liveerr', error.message), el('div', 'hint', 'Live hosting needs the app server to be running.'));
      const back = el('button', 's', 'Back');
      back.addEventListener('click', hide);
      card.append(back);
      paint(simpleHeader('Hosting', 'Could not create a room'), card);
    }
  }

  window.QuizLive = { openJoin, host, close: hide };

  const params = new URLSearchParams(location.search);
  const joinFromUrl = (params.get('join') || '').toUpperCase();
  if (joinFromUrl) openJoin(joinFromUrl);
})();
