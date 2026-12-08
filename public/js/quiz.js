/* Quiz engine: practice / exam / flashcard modes, results, spaced repetition and resume. */
(() => {
  const { $, el, shuffle, questionId, promptText, confirmBox } = QM;
  const root = $('quiz');
  const DAY = 24 * 60 * 60 * 1000;
  const INTERVAL_DAYS = [0, 1, 2, 4, 8, 16];            // Leitner boxes 0..5
  const TYPE_NAMES = { mcq: 'Multiple choice', tf: 'True or false', id: 'Identification' };
  const MODE_NAMES = { practice: 'Practice', exam: 'Exam', flashcards: 'Flashcards' };

  const state = {
    fullQuestions: [], questions: [], index: 0, results: [], title: 'Quiz', id: null,
    mode: 'practice', partial: false, finished: false, percent: 0, shownAt: 0
  };
  let timer = null, audio = null;

  /* ---------- small helpers ---------- */
  const choicesOf = q => (q.type === 'tf' ? ['True', 'False'] : q.choices);
  const correctIndex = q => (q.type === 'tf' ? (q.answer ? 0 : 1) : Number(q.answer));
  const answerText = q => (q.type === 'id' ? q.answer : String(choicesOf(q)[correctIndex(q)]));
  /* For a true/false question, the sentence that is actually true. */
  const correctStatement = q => (q.type !== 'tf' ? '' : q.answer ? q.q : (q.correction || ''));
  const keyLabel = (q, i) => (q.type === 'tf' ? (i === 0 ? 'T' : 'F') : String.fromCharCode(65 + i));

  function sound(correct) {
    if (!$('snd').checked) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      const now = audio.currentTime, tones = correct ? [[660, 0], [880, .12], [1175, .24]] : [[220, 0], [165, .16]];
      tones.forEach(([frequency, delay]) => {
        const oscillator = audio.createOscillator(), gain = audio.createGain();
        oscillator.type = correct ? 'sine' : 'triangle'; oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(.0001, now + delay);
        gain.gain.exponentialRampToValueAtTime(.18, now + delay + .02);
        gain.gain.exponentialRampToValueAtTime(.0001, now + delay + .22);
        oscillator.connect(gain); gain.connect(audio.destination);
        oscillator.start(now + delay); oscillator.stop(now + delay + .24);
      });
    } catch {}
  }

  /* ---------- spaced repetition (Leitner boxes) ---------- */
  function applySrs(previous, questions, results) {
    const next = { ...previous };
    questions.forEach((q, i) => {
      const result = results[i]; if (!result) return;
      const id = questionId(q), box = result.correct ? Math.min(5, ((next[id] && next[id].box) || 0) + 1) : 1;
      next[id] = { box, due: Date.now() + INTERVAL_DAYS[box] * DAY };
    });
    return next;
  }
  function dueQuestions(record) {
    const now = Date.now(), srs = record.srs || {};
    return record.qs.filter(q => { const s = srs[questionId(q)]; return !s || s.due <= now; });
  }

  /* ---------- lifecycle ---------- */
  function prepare(items) {
    let list = items.map(q => {
      if (q.type !== 'mcq' || !$('shufA').checked) return { ...q };
      const choices = shuffle(q.choices.map((value, i) => ({ value, correct: i === Number(q.answer) })));
      return { ...q, choices: choices.map(x => x.value), answer: choices.findIndex(x => x.correct) };
    });
    if ($('shufQ').checked) list = shuffle(list);
    return list;
  }

  function openView() {
    $('setup').classList.add('hide'); $('review').classList.add('hide'); $('review').replaceChildren();
    root.classList.remove('hide'); document.body.classList.add('inquiz'); document.body.classList.remove('inreview');
    document.removeEventListener('keydown', onKey); document.addEventListener('keydown', onKey);
  }
  function closeView() {
    clearInterval(timer);
    root.classList.add('hide'); $('setup').classList.remove('hide'); document.body.classList.remove('inquiz');
    document.removeEventListener('keydown', onKey);
  }

  function start(items, title = state.title, id = null, options = {}) {
    Object.assign(state, {
      fullQuestions: items, title: title || 'Quiz', id, mode: options.mode || ($('mode') ? $('mode').value : 'practice'),
      partial: Boolean(options.partial), index: 0, results: [], finished: false
    });
    state.questions = prepare(items);
    openView(); show();
  }

  function resume(saved) {
    Object.assign(state, {
      title: saved.title, id: saved.id, mode: saved.mode, partial: saved.partial, fullQuestions: saved.full,
      questions: saved.questions, index: Math.min(saved.index, saved.questions.length - 1), results: saved.results || [], finished: false
    });
    openView();
    if (state.mode !== 'exam' && state.results[state.index]) state.index++;   // feedback is not restored; move on
    state.index >= state.questions.length ? finish() : show();
  }

  function persist() {
    if (state.finished) return;
    QuizProgress.set({
      title: state.title, id: state.id, mode: state.mode, partial: state.partial,
      full: state.fullQuestions, questions: state.questions, index: state.index, results: state.results, savedAt: Date.now()
    });
  }

  async function exit() {
    clearInterval(timer);
    if (!state.finished && state.results.length > 0) {
      const leave = await confirmBox({ title: 'Leave this quiz?', message: 'Your progress is saved. You can resume it from the New quiz screen.', confirmText: 'Leave' });
      if (!leave) return;
    } else if (!state.finished) QuizProgress.clear();
    closeView();
    window.dispatchEvent(new Event('quiz-exit'));
  }

  /* ---------- saving ---------- */
  async function saveCurrent() {
    if (state.id) return true;
    const name = await promptText({ title: 'Save quiz', label: 'Name this quiz', value: state.title, confirmText: 'Save' });
    if (name === null) return false;
    const record = QuizStore.add({
      title: name.slice(0, 60) || 'Untitled quiz', created: Date.now(), count: state.fullQuestions.length,
      attempts: 0, best: 0, history: [], srs: {}, qs: state.fullQuestions
    });
    state.id = record.id; state.title = record.title;
    if (state.finished) recordAttempt();               // credit the attempt that was just completed
    window.dispatchEvent(new Event('quiz-library-change'));
    return true;
  }

  function recordAttempt() {
    if (!state.id) return;
    const record = QuizStore.get(state.id); if (!record) return;
    const patch = { srs: applySrs(record.srs || {}, state.questions, state.results) };
    if (!state.partial) {
      patch.attempts = (record.attempts || 0) + 1;
      patch.best = Math.max(record.best || 0, state.percent);
      patch.history = [...(record.history || []), { t: Date.now(), pct: state.percent }].slice(-20);
    }
    QuizStore.update(state.id, patch);
    window.dispatchEvent(new Event('quiz-library-change'));
  }

  /* ---------- screens ---------- */
  function topRow() {
    const row = el('div', 'qtop');
    const exitButton = el('button', 's sm', '‹ Exit'), host = el('button', 's sm', 'Host live');
    const save = el('button', 's sm', state.id ? 'Saved ✓' : 'Save quiz');
    [exitButton, host, save].forEach(button => { button.type = 'button'; });
    save.disabled = Boolean(state.id);
    exitButton.addEventListener('click', exit);
    save.addEventListener('click', async () => { if (await saveCurrent()) { save.textContent = 'Saved ✓'; save.disabled = true; } });
    host.addEventListener('click', () => { if (window.QuizLive) window.QuizLive.host(state.fullQuestions, state.title); });
    row.append(exitButton, el('span', 'modetag', MODE_NAMES[state.mode]), host, save);
    return row;
  }

  function progressBar() {
    const bar = el('div', 'bar'), fill = el('i');
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Quiz progress');
    bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', String(state.questions.length));
    bar.setAttribute('aria-valuenow', String(state.index));
    fill.style.width = (state.index / state.questions.length * 100) + '%';
    bar.append(fill); return bar;
  }

  function show() {
    clearInterval(timer);
    const q = state.questions[state.index];
    state.shownAt = Date.now();
    persist();
    const card = state.mode === 'flashcards' ? flashcardCard(q) : questionCard(q);
    addSwipe(card);
    root.replaceChildren(topRow(), progressBar(), card);
    const heading = card.querySelector('.q');
    if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
  }

  function questionTag(q) {
    return el('div', 'tag', `Question ${state.index + 1} of ${state.questions.length} · ${TYPE_NAMES[q.type] || 'Question'}${q.topic ? ' · ' + q.topic : ''}`);
  }

  function goNext() {
    clearInterval(timer);
    state.index++;
    state.index < state.questions.length ? show() : finish();
  }

  function feedbackNodes(q, correct, label) {
    const nodes = [];
    const head = el('div', '');
    head.append(el('b', '', correct ? 'Correct. ' : 'Not quite. '), document.createTextNode(correct ? (q.explanation || '') : 'Answer: ' + label + '.'));
    nodes.push(head);
    if (!correct) {
      const fix = correctStatement(q);
      if (fix) { const line = el('div', 'fbline'); line.append(el('b', '', 'Correct statement: '), document.createTextNode(fix)); nodes.push(line); }
      if (q.explanation) { const line = el('div', 'fbline'); line.append(el('b', '', 'Why: '), document.createTextNode(q.explanation)); nodes.push(line); }
      if (q.source) nodes.push(el('div', 'fbline src', 'From your notes: “' + q.source + '”'));
    }
    return nodes;
  }

  function questionCard(q) {
    const exam = state.mode === 'exam';
    const last = state.index === state.questions.length - 1;
    const card = el('div', 'card'), body = el('div', 'qbody');
    const feedback = el('div', 'fb hide');
    feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite');
    const next = el('button', 'p hide', last ? (exam ? 'Finish exam' : 'See results') : 'Next');
    next.type = 'button'; next.dataset.next = '1';
    next.addEventListener('click', goNext);
    const foot = el('div', 'quizfoot', exam ? 'Answers are checked at the end.' : q.type === 'id' ? 'Type your answer, then press Check.' : 'Choose the best answer. Keys: ' + (q.type === 'tf' ? 'T / F' : 'A–D or 1–4'));
    body.append(questionTag(q), el('div', 'q', q.q));

    const reveal = (correct, label, given) => {
      state.results[state.index] = { correct, given, ms: Date.now() - state.shownAt };
      sound(correct); persist();
      feedback.classList.remove('hide');
      feedback.replaceChildren(...feedbackNodes(q, correct, label));
      next.classList.remove('hide'); foot.textContent = 'Press Enter, swipe left or tap Next';
      if (correct && $('auto').checked) startAutoNext(next);
    };

    if (q.type === 'id') {
      const input = el('input'); input.type = 'text'; input.placeholder = 'Type your answer'; input.autocomplete = 'off';
      input.setAttribute('aria-label', 'Your answer');
      const wrap = el('div');
      if (exam) {
        next.classList.remove('hide');
        state.results[state.index] = state.results[state.index] || { correct: false, given: '', ms: 0 };
        input.value = state.results[state.index].given || '';
        input.addEventListener('input', () => {
          state.results[state.index] = { correct: QuizGrade.isCorrectText(input.value, q.answer, q.alt), given: input.value, ms: Date.now() - state.shownAt };
          persist();
        });
        input.addEventListener('keydown', event => { if (event.key === 'Enter') next.click(); });
        wrap.append(input);
      } else {
        const check = el('button', 'p', 'Check'); check.type = 'button';
        const submit = () => {
          const given = input.value.trim(); if (!given) return;
          input.disabled = check.disabled = true;
          const correct = QuizGrade.isCorrectText(given, q.answer, q.alt);
          reveal(correct, q.answer, given);
          if (!correct) {
            const count = el('button', 's', 'Count mine as correct'); count.type = 'button';
            count.addEventListener('click', () => { Object.assign(state.results[state.index], { correct: true, overridden: true }); sound(true); count.remove(); persist(); });
            feedback.append(count);
          }
        };
        check.addEventListener('click', submit);
        input.addEventListener('keydown', event => { if (event.key === 'Enter') submit(); });
        wrap.append(input, check);
      }
      body.append(wrap);
    } else {
      const labels = choicesOf(q), right = correctIndex(q);
      const buttons = labels.map((label, i) => {
        const button = el('button', 'opt'); button.type = 'button';
        button.append(el('span', 'key', keyLabel(q, i)), el('span', 'txt', String(label)));
        button.addEventListener('click', () => {
          if (exam) {
            buttons.forEach((b, k) => { b.classList.toggle('picked', k === i); b.setAttribute('aria-pressed', String(k === i)); });
            state.results[state.index] = { correct: i === right, given: String(label), ms: Date.now() - state.shownAt };
            persist(); return;
          }
          buttons.forEach((b, k) => {
            b.disabled = true;
            if (k === right) { b.classList.add('ok'); b.append(el('span', 'badge', '✓')); }
            else if (k === i) { b.classList.add('no'); b.append(el('span', 'badge', '✕')); }
          });
          reveal(i === right, String(labels[right]), String(label));
        });
        body.append(button); return button;
      });
      if (exam) {
        next.classList.remove('hide');
        const earlier = state.results[state.index];
        if (earlier) buttons.forEach(b => { if (b.querySelector('.txt').textContent === earlier.given) b.classList.add('picked'); });
      }
    }
    card.append(body, feedback, next, foot);
    return card;
  }

  function startAutoNext(next) {
    let seconds = Math.min(10, Math.max(1, Number($('sec').value) || 3));
    const label = next.textContent; next.textContent = `${label} (${seconds})`;
    const stop = el('button', 's', 'Stop auto-next'); stop.type = 'button';
    stop.addEventListener('click', () => { clearInterval(timer); next.textContent = label; stop.remove(); });
    next.after(stop);
    timer = setInterval(() => {
      seconds--;
      if (seconds <= 0) { clearInterval(timer); next.click(); } else next.textContent = `${label} (${seconds})`;
    }, 1000);
  }

  function flashcardCard(q) {
    const card = el('div', 'card'), body = el('div', 'qbody');
    body.append(el('div', 'tag', `Card ${state.index + 1} of ${state.questions.length}${q.topic ? ' · ' + q.topic : ''}`), el('div', 'q', q.q));
    const answer = el('div', 'fb hide'); answer.setAttribute('role', 'status'); answer.setAttribute('aria-live', 'polite');
    const flip = el('button', 'p', 'Show answer'); flip.type = 'button'; flip.dataset.flip = '1';
    const row = el('div', 'fcrow hide');
    const learning = el('button', 's', 'Still learning (1)'), known = el('button', 'p', 'Got it (2)');
    [learning, known].forEach(button => { button.type = 'button'; });
    const rate = good => { state.results[state.index] = { correct: good, given: '', ms: Date.now() - state.shownAt }; sound(good); goNext(); };
    learning.addEventListener('click', () => rate(false)); known.addEventListener('click', () => rate(true));
    flip.addEventListener('click', () => {
      const head = el('div', ''); head.append(el('b', '', 'Answer: '), document.createTextNode(q.type === 'tf' ? (q.answer ? 'True' : 'False') : answerText(q)));
      answer.replaceChildren(head);
      const fix = q.type === 'tf' && !q.answer ? correctStatement(q) : '';
      if (fix) answer.append(el('div', 'fbline', fix));
      if (q.explanation) answer.append(el('div', 'fbline', q.explanation));
      answer.classList.remove('hide'); flip.classList.add('hide'); row.classList.remove('hide'); known.focus();
    });
    row.append(learning, known);
    card.append(body, answer, flip, row, el('div', 'quizfoot', 'Space to flip · 1 still learning · 2 got it'));
    return card;
  }

  /* ---------- keyboard + swipe ---------- */
  function onKey(event) {
    if (root.classList.contains('hide') || event.ctrlKey || event.metaKey || event.altKey) return;
    if (document.querySelector('.modal-back')) return;
    const tag = event.target.tagName;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
    const key = event.key.toLowerCase(), onButton = tag === 'BUTTON';

    const next = root.querySelector('[data-next]:not(.hide)');
    if (next && (key === 'arrowright' || key === 'n' || (key === 'enter' && !onButton))) { event.preventDefault(); next.click(); return; }
    const flip = root.querySelector('[data-flip]:not(.hide)');
    if (flip && (key === ' ' || (key === 'enter' && !onButton))) { event.preventDefault(); flip.click(); return; }
    const rating = root.querySelector('.fcrow:not(.hide)');
    if (rating && (key === '1' || key === '2')) { event.preventDefault(); rating.children[Number(key) - 1].click(); return; }

    const q = state.questions[state.index], options = [...root.querySelectorAll('.opt')];
    if (!q || !options.length) return;
    let index = -1;
    if (/^[1-9]$/.test(key)) index = Number(key) - 1;
    else if (q.type === 'tf') index = key === 't' ? 0 : key === 'f' ? 1 : -1;
    else if (/^[a-f]$/.test(key)) index = key.charCodeAt(0) - 97;
    if (options[index] && !options[index].disabled) { event.preventDefault(); options[index].click(); }
  }

  function addSwipe(card) {
    let x0 = null, y0 = null;
    card.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    card.addEventListener('touchend', e => {
      if (x0 === null) return;
      const touch = e.changedTouches[0], dx = touch.clientX - x0, dy = touch.clientY - y0; x0 = null;
      const next = card.querySelector('[data-next]:not(.hide)');
      if (next && dx < -70 && Math.abs(dy) < 50) next.click();
    }, { passive: true });
  }

  /* ---------- results ---------- */
  function sparkline(history) {
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 200 44'); svg.setAttribute('class', 'spark'); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Score history: ' + history.map(h => h.pct + '%').join(', '));
    const step = 190 / (history.length - 1);
    const points = history.map((h, i) => `${5 + i * step},${39 - h.pct / 100 * 34}`).join(' ');
    const line = document.createElementNS(ns, 'polyline');
    line.setAttribute('points', points); line.setAttribute('class', 'spl');
    svg.append(line);
    history.forEach((h, i) => {
      const dot = document.createElementNS(ns, 'circle');
      dot.setAttribute('cx', 5 + i * step); dot.setAttribute('cy', 39 - h.pct / 100 * 34); dot.setAttribute('r', '3'); dot.setAttribute('class', 'spd');
      svg.append(dot);
    });
    return svg;
  }

  function finish() {
    clearInterval(timer);
    state.finished = true; QuizProgress.clear();
    const total = state.questions.length;
    const rows = state.questions.map((q, i) => {
      const r = state.results[i] || { correct: false, given: '', ms: 0 };
      return { q, i, r, ok: Boolean(r.correct) };
    });
    const correct = rows.filter(x => x.ok).length, missed = rows.filter(x => !x.ok);
    state.percent = Math.round(correct / total * 100);
    recordAttempt();

    const hero = el('div', 'card hero'), ring = el('div', 'ring');
    const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 120 120');
    const track = document.createElementNS(ns, 'circle'), progress = document.createElementNS(ns, 'circle');
    [[track, 'rt'], [progress, 'rf']].forEach(([circle, cls]) => { circle.setAttribute('cx', '60'); circle.setAttribute('cy', '60'); circle.setAttribute('r', '50'); circle.setAttribute('class', cls); });
    progress.setAttribute('transform', 'rotate(-90 60 60)'); progress.setAttribute('stroke-dasharray', '314.16');
    progress.setAttribute('stroke-dashoffset', String(314.16 * (1 - state.percent / 100)));
    svg.append(track, progress); ring.append(svg, el('div', 'rp', state.percent + '%'));
    const p = state.percent;
    hero.append(ring, el('div', 'hh', p >= 90 ? 'Outstanding!' : p >= 70 ? 'Great job!' : p >= 50 ? 'Good effort!' : 'Keep practicing'), el('div', 'hs', `${correct} of ${total} correct`));

    let streak = 0, bestStreak = 0;
    rows.forEach(x => { streak = x.ok ? streak + 1 : 0; bestStreak = Math.max(bestStreak, streak); });
    const timed = rows.filter(x => x.r.ms > 0);
    const averageSeconds = timed.length ? Math.round(timed.reduce((sum, x) => sum + x.r.ms, 0) / timed.length / 1000) : 0;
    const stats = el('div', 'stats');
    const cells = [['Correct', correct, 'ok'], ['Missed', missed.length, 'no'], ['Best streak', bestStreak, '']];
    if (state.mode !== 'flashcards' && averageSeconds) cells.push(['Avg time', averageSeconds + 's', '']);
    cells.forEach(([label, value, cls]) => { const stat = el('div', 'stat ' + cls); stat.append(el('b', '', String(value)), el('span', '', label)); stats.append(stat); });
    hero.append(stats);
    const record = state.id ? QuizStore.get(state.id) : null;
    if (record && record.history && record.history.length >= 2) {
      const wrap = el('div', 'sparkwrap'); wrap.append(el('span', 'hint', 'Your last ' + record.history.length + ' scores'), sparkline(record.history)); hero.append(wrap);
    }

    const nodes = [hero];

    // topics to revisit
    const topics = {};
    rows.forEach(x => { const t = x.q.topic; if (!t) return; topics[t] = topics[t] || { ok: 0, total: 0 }; topics[t].total++; if (x.ok) topics[t].ok++; });
    const weak = Object.entries(topics).filter(([, v]) => v.ok / v.total < 0.8).sort((a, b) => a[1].ok / a[1].total - b[1].ok / b[1].total).slice(0, 3);
    if (weak.length) {
      const card = el('div', 'card weak'); card.append(el('div', 'tag', 'Topics to revisit'));
      weak.forEach(([name, v]) => { const line = el('div', 'weakrow'); line.append(el('span', '', name), el('b', '', `${v.ok}/${v.total}`)); card.append(line); });
      nodes.push(card);
    }

    // review list
    const review = el('div', 'card rev2'), top = el('div', 'rtop'), filter = el('div', 'seg sm');
    const all = el('button', 'on', `All (${total})`), onlyMissed = el('button', '', `Missed (${missed.length})`), list = el('div', 'rlist');
    [all, onlyMissed].forEach(button => { button.type = 'button'; });
    filter.append(all, onlyMissed); top.append(el('span', 'tag', 'Review'), filter); review.append(top, list);
    let showMissed = false;
    const draw = () => {
      const items = rows.filter(x => !showMissed || !x.ok);
      list.replaceChildren();
      if (!items.length) { list.append(el('div', 'empty2', 'Nothing missed. Perfect run!')); return; }
      items.forEach(item => {
        const details = el('details', 'ri'), summary = el('summary');
        summary.append(el('span', 'st ' + (item.ok ? 'ok' : 'no'), item.ok ? '✓' : '✗'), el('span', 'rq', `${item.i + 1}. ${item.q.q}`));
        const body = el('div', 'rd');
        if (!item.ok && item.r.given) { const mine = el('div', 'rline'); mine.append(el('b', '', 'Your answer: '), document.createTextNode(item.r.given)); body.append(mine); }
        else if (!item.ok && state.mode !== 'flashcards') body.append(el('div', 'rline', 'No answer given'));
        const line = el('div', 'rline'); line.append(el('b', '', 'Answer: '), document.createTextNode(item.q.type === 'tf' ? (item.q.answer ? 'True' : 'False') : answerText(item.q))); body.append(line);
        const fix = !item.ok ? correctStatement(item.q) : '';
        if (fix) { const f = el('div', 'rline'); f.append(el('b', '', 'Correct statement: '), document.createTextNode(fix)); body.append(f); }
        if (item.q.explanation) body.append(el('div', 'rx', item.q.explanation));
        details.append(summary, body); list.append(details);
      });
    };
    all.addEventListener('click', () => { showMissed = false; all.classList.add('on'); onlyMissed.classList.remove('on'); draw(); });
    onlyMissed.addEventListener('click', () => { showMissed = true; onlyMissed.classList.add('on'); all.classList.remove('on'); draw(); });
    draw(); nodes.push(review);

    // actions
    const actions = el('div', 'ract');
    const options = { partial: true };
    const primary = el('button', 'p', missed.length ? `Retake missed (${missed.length})` : 'Retake all'); primary.type = 'button';
    primary.addEventListener('click', () => (missed.length ? start(missed.map(x => x.q), state.title, state.id, options) : start(state.fullQuestions, state.title, state.id)));
    const row = el('div', 'r2');
    if (missed.length) { const again = el('button', 's', 'Retake all'); again.type = 'button'; again.addEventListener('click', () => start(state.fullQuestions, state.title, state.id)); row.append(again); }
    const save = el('button', 's', state.id ? 'Saved ✓' : 'Save quiz'); save.type = 'button'; save.disabled = Boolean(state.id);
    save.addEventListener('click', async () => { if (await saveCurrent()) { save.textContent = 'Saved ✓'; save.disabled = true; } });
    const done = el('button', 's', 'New quiz'); done.type = 'button'; done.addEventListener('click', exit);
    row.append(save, done); actions.append(primary, row); nodes.push(actions);
    root.replaceChildren(...nodes);
    root.scrollTop = 0;
  }

  window.QuizEngine = { start, resume, exit, dueQuestions, applySrs };
})();
