/* Setup wizard, AI generation, saved-quiz library, resume banner and theme. */
(() => {
  const { $, el, modal, promptText, confirmBox, toast, settings, download } = QM;

  // Which form controls are remembered between visits, and which property holds their value.
  const REMEMBERED = { n: 'value', d: 'value', tm: 'checked', tt: 'checked', ti: 'checked', snd: 'checked', shufQ: 'checked', shufA: 'checked', auto: 'checked', sec: 'value', mode: 'value', skipReview: 'checked' };

  // Generation limits
  const MAX_CHARS = 42000;      // study text sent to the AI per request
  const PER_BATCH = 20;         // questions per request
  const CONCURRENCY = 3;        // requests running at once
  const MAX_BATCHES = 8;
  const MIN_SLICE = 4000;       // shorter notes are sent whole to every batch
  const OVERLAP = 400;

  // No upper cap: any positive whole number of questions is allowed.
  const positiveCount = value => {
    const n = Math.round(Number(value));
    return Number.isFinite(n) && n >= 1 ? n : 10;
  };

  let tab = 'new', step = 1, source = 'ai', saved = [], lastRequest = null;

  const setError = message => { $('gmsg').textContent = message; $('gmsg').classList.remove('hide'); };
  const pages = () => (source === 'own' ? [1, 3] : [1, 2, 3]);

  /* ---------- remembered settings ---------- */
  function loadSettings() {
    const stored = settings.get();
    Object.entries(REMEMBERED).forEach(([id, prop]) => { if (stored[id] !== undefined && $(id)) $(id)[prop] = stored[id]; });
    if (stored.source === 'own') source = 'own';
  }
  function saveSettings() {
    const values = { source };
    Object.entries(REMEMBERED).forEach(([id, prop]) => { values[id] = $(id)[prop]; });
    settings.set(values);
  }

  /* ---------- gating ---------- */
  const hasMaterial = () => (QuizFiles.getText() + '\n' + $('paste').value).trim().length >= 20 || QuizFiles.getAttachments().length > 0;
  const ownParse = () => QuizParser.parse($('own').value);
  function canProceed() { return source === 'own' ? ownParse().questions.length > 0 : hasMaterial(); }

  function refreshGate() {
    const ok = canProceed();
    $('next').disabled = step === 1 && !ok;
    $('go').disabled = !ok; $('quick').disabled = !ok;
    $('quick').textContent = source === 'own' ? 'Build quiz now' : '⚡ Generate now with my saved settings';
    if (source === 'own') {
      const { questions, errors } = ownParse();
      $('need').textContent = questions.length
        ? `${questions.length} question${questions.length === 1 ? '' : 's'} found${errors.length ? ` · ${errors.length} block${errors.length === 1 ? '' : 's'} skipped` : ''}.`
        : 'Paste at least one question with an “Answer:” line to continue.';
      $('need').classList.toggle('hide', false);
    } else {
      $('need').textContent = 'Add a file, a photo or some notes (at least a few sentences) to continue.';
      $('need').classList.toggle('hide', ok);
    }
  }

  function navigate() {
    const list = pages(); if (!list.includes(step)) step = list[0];
    const index = list.indexOf(step), isLast = index === list.length - 1;
    $('tabNew').classList.toggle('on', tab === 'new'); $('tabSaved').classList.toggle('on', tab === 'saved');
    ['pgSaved', 'pg1', 'pg2', 'pg3'].forEach(id => $(id).classList.remove('on'));
    $(tab === 'saved' ? 'pgSaved' : 'pg' + step).classList.add('on');
    $('actions').classList.toggle('hide', tab === 'saved');
    $('back').style.visibility = index === 0 ? 'hidden' : 'visible';
    $('next').classList.toggle('hide', isLast); $('go').classList.toggle('hide', !isLast);
    $('go').textContent = source === 'own' ? 'Build quiz' : 'Generate quiz';
    $('dots').replaceChildren(...list.map((_, i) => el('i', i === index ? 'on' : '')));
    $('srcAi').classList.toggle('on', source === 'ai'); $('srcOwn').classList.toggle('on', source === 'own');
    $('srcAi').setAttribute('aria-pressed', String(source === 'ai')); $('srcOwn').setAttribute('aria-pressed', String(source === 'own'));
    $('aiSource').classList.toggle('hide', source !== 'ai'); $('ownSource').classList.toggle('hide', source !== 'own');
    $('quickHint').classList.toggle('hide', source !== 'ai');
    $('gmsg').classList.add('hide'); document.querySelector('.pages').scrollTop = 0;
    refreshGate();
  }

  /* ---------- resume banner ---------- */
  function renderResume() {
    const progress = QuizProgress.get(), box = $('resumeBox');
    if (!progress) { box.classList.add('hide'); box.replaceChildren(); return; }
    box.classList.remove('hide');
    const info = el('div', 'fi'); info.append(el('div', 'fn', 'Resume “' + progress.title + '”'), el('div', 'fm', `Question ${Math.min(progress.index + 1, progress.questions.length)} of ${progress.questions.length}`));
    const go = el('button', 'p sm', 'Resume'), drop = el('button', 's sm', 'Discard');
    [go, drop].forEach(b => { b.type = 'button'; });
    go.addEventListener('click', () => QuizEngine.resume(progress));
    drop.addEventListener('click', () => { QuizProgress.clear(); renderResume(); });
    box.replaceChildren(info, go, drop);
  }

  /* ---------- library ---------- */
  function renderCloudButton() {
    const button = $('libCloud');
    if (!button) return;
    const cloud = QuizStore.cloud || {};
    button.classList.toggle('hide', !cloud.available);
    if (!cloud.available) return;
    button.textContent = cloud.locked ? 'Cloud: enter key' : 'Cloud: on';
    button.title = cloud.locked
      ? 'Enter the sync key to load your cloud library.'
      : 'Saved quizzes sync to Supabase. Tap to change the sync key.';
  }

  async function editCloudKey() {
    const current = QuizStore.getCloudKey ? QuizStore.getCloudKey() : '';
    const key = await promptText({
      title: 'Cloud sync',
      label: 'Sync key (use the same key on your other devices)',
      value: current,
      maxLength: 200,
      confirmText: 'Save'
    });
    if (key === null) return;
    try {
      await QuizStore.setCloudKey(key);
      toast(key ? 'Cloud library connected' : 'Using the shared cloud library');
    } catch (error) {
      toast(error.message || 'Cloud sync failed');
    }
    renderCloudButton();
    renderLibrary();
  }

  function libraryMenu(item) {
    const choose = action => async () => { await action(); };
    const entries = [
      ['Edit questions', () => QuizReview.open({ title: item.title, questions: item.qs, savedId: item.id, dirtyGuard: false })],
      ['Rename', async () => { const name = await promptText({ title: 'Rename quiz', label: 'Quiz name', value: item.title }); if (name) { QuizStore.update(item.id, { title: name.slice(0, 60) }); renderLibrary(); } }],
      ['Print or save as PDF', () => QuizExport.print(item.title, item.qs)],
      ['Export as CSV', () => QuizExport.csv(item.title, item.qs)],
      ['Export for flashcard sites (CSV)', () => QuizExport.flashcardsCsv(item.title, item.qs)],
      ['Export as JSON (to share or back up)', () => QuizExport.json(item.title, item)]
    ];
    const list = el('div', 'menulist');
    const dialog = modal({ title: item.title, body: [list], actions: [{ label: 'Close' }] });
    entries.forEach(([label, action]) => {
      const button = el('button', 's block', label); button.type = 'button';
      button.addEventListener('click', () => { dialog.close(); choose(action)(); });
      list.append(button);
    });
  }

  function renderLibrary() {
    saved = QuizStore.all().sort((a, b) => (b.created || 0) - (a.created || 0));
    $('empty').classList.toggle('hide', saved.length > 0); $('cnt').textContent = saved.length; $('cnt').classList.toggle('hide', !saved.length);
    $('libExport').disabled = !saved.length;
    $('liblist').replaceChildren(...saved.map(item => {
      const due = item.attempts ? QuizEngine.dueQuestions(item) : [];
      const card = el('div', 'file lib'), info = el('div', 'fi');
      const meta = `${item.count} questions${item.attempts ? ` · Best ${item.best}% · Taken ${item.attempts}×` : ' · Not taken yet'}${due.length ? ` · ${due.length} due for review` : ''}`;
      info.append(el('div', 'fn', item.title), el('div', 'fm', meta));
      const actions = el('div', 'fa');
      const take = el('button', 'take', 'Take'), host = el('button', 'host', 'Host'), more = el('button', '', '⋯'), remove = el('button', '', '×');
      [take, host, more, remove].forEach(b => { b.type = 'button'; });
      take.addEventListener('click', () => { try { QuizEngine.start(item.qs, item.title, item.id); } catch { setError('That saved quiz could not be opened.'); } });
      host.title = 'Host this quiz live'; host.addEventListener('click', () => { if (window.QuizLive) QuizLive.host(item.qs, item.title); });
      more.title = 'More actions'; more.setAttribute('aria-label', 'More actions for ' + item.title); more.addEventListener('click', () => libraryMenu(item));
      remove.title = 'Delete quiz'; remove.setAttribute('aria-label', 'Delete ' + item.title);
      let armed = false, timeout;
      remove.addEventListener('click', () => {
        if (!armed) { armed = true; remove.textContent = 'Sure?'; remove.classList.add('arm'); timeout = setTimeout(() => { armed = false; remove.textContent = '×'; remove.classList.remove('arm'); }, 3000); }
        else { clearTimeout(timeout); QuizStore.remove(item.id); renderLibrary(); }
      });
      actions.append(take);
      if (due.length) {
        const review = el('button', 'take due', `Review ${due.length}`); review.type = 'button'; review.title = 'Practice the questions that are due again';
        review.addEventListener('click', () => QuizEngine.start(due, item.title, item.id, { partial: true }));
        actions.append(review);
      }
      actions.append(host, more, remove);
      card.append(info, actions); return card;
    }));
  }

  /* ---------- generation ---------- */
  const abortError = () => Object.assign(new Error('Cancelled'), { name: 'AbortError' });
  const delay = (ms, signal) => new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(abortError());
    const id = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(id); reject(abortError()); }, { once: true });
  });

  async function requestBatch(payload, signal) {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await delay(1500 * 2 ** (attempt - 1), signal);
      try {
        const response = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw Object.assign(new Error(data.error || 'AI generation failed.'), { status: response.status });
        return data.questions || [];
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        lastError = error;
        if (error.status >= 400 && error.status < 500 && error.status !== 429) break;   // bad key / bad request: retrying will not help
      }
    }
    throw lastError;
  }

  /* Splits long notes into sections so every part of the document gets questions. */
  function planBatches(material, total, terms) {
    const useTerms = terms.length > 0;
    let batches = Math.max(1, Math.ceil(total / PER_BATCH)), slices, truncated = false;
    if (useTerms || !material) {
      slices = Array(batches).fill(material.slice(0, MAX_CHARS));
      truncated = material.length > MAX_CHARS;
    } else {
      if (material.length > MAX_CHARS) batches = Math.max(batches, Math.min(MAX_BATCHES, Math.ceil(material.length / MAX_CHARS)));
      const sliceLength = Math.ceil(material.length / batches);
      if (sliceLength < MIN_SLICE) slices = Array(batches).fill(material);
      else {
        slices = Array.from({ length: batches }, (_, i) => material.slice(Math.max(0, i * sliceLength - OVERLAP), (i + 1) * sliceLength).slice(0, MAX_CHARS));
        truncated = sliceLength > MAX_CHARS;
      }
    }
    const jobs = slices.map((slice, i) => ({
      material: slice, part: i + 1, parts: batches,
      count: Math.floor((i + 1) * total / batches) - Math.floor(i * total / batches),   // spreads questions evenly
      terms: useTerms ? terms.filter((_, t) => t % batches === i) : []
    })).filter(job => job.count > 0);
    return { jobs, truncated };
  }

  async function runPool(items, limit, worker) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await worker(items[next++]);
    }));
  }

  const dedupeKey = q => String(q.q).toLowerCase().replace(/\W+/g, ' ').trim().slice(0, 120);

  async function generate(request, total, { progress, avoid = [] } = {}) {
    const { jobs, truncated } = planBatches(request.material, total, request.terms);
    const signal = progress && progress.signal;
    const results = [];
    let finished = 0, received = 0, lastError = null;
    await runPool(jobs, CONCURRENCY, async job => {
      if (signal && signal.aborted) throw abortError();
      try {
        const questions = await requestBatch({
          material: job.material, attachments: request.attachments, terms: job.terms, count: job.count,
          difficulty: request.difficulty, types: request.types, part: job.part, parts: job.parts, avoid: avoid.slice(0, 60)
        }, signal);
        results[job.part - 1] = questions; received += questions.length;
      } catch (error) { if (error.name === 'AbortError') throw error; lastError = error; }
      finished++;
      if (progress) progress.update(finished, jobs.length, `Part ${finished} of ${jobs.length} done · ${received} questions so far`);
    });
    const seen = new Set(avoid.map(a => dedupeKey({ q: a })));
    const questions = results.flat().filter(q => q && !seen.has(dedupeKey(q)) && seen.add(dedupeKey(q))).slice(0, total);
    return { questions, lastError, truncated };
  }

  function makeTitle(terms) {
    const sourceName = QuizFiles.getNames()[0];
    const pasted = ($('paste').value.trim() || $('own').value.trim()).split(/\s+/).slice(0, 4).join(' ');
    const base = terms.length ? terms.slice(0, 3).join(', ') : sourceName ? sourceName.replace(/\.[^.]+$/, '') : pasted || 'Quiz';
    return base.slice(0, 45) + ' · ' + new Date().toLocaleDateString();
  }

  function present({ title, questions, notice = '', missing = 0, canRegenerate = false }) {
    if ($('skipReview').checked && !notice) { QuizEngine.start(questions, title); return; }
    const context = { title, questions, notice, missing };
    if (canRegenerate && lastRequest) {
      const request = lastRequest;
      context.generateMore = async (count, existing) => (await generate(request, count, { avoid: existing.map(q => q.q) })).questions;
      context.regenerateOne = async (q, existing) => {
        const start = request.material.length > MAX_CHARS ? Math.floor(Math.random() * (request.material.length - MAX_CHARS)) : 0;
        const [fresh] = await requestBatch({
          material: request.material.slice(start, start + MAX_CHARS), attachments: request.attachments, terms: [], count: 1, difficulty: request.difficulty,
          types: [q.type], part: 1, parts: 1, avoid: existing.map(x => x.q).slice(0, 60)
        });
        if (!fresh) throw new Error('The AI did not return a new question. Try again.');
        return fresh;
      };
    }
    QuizReview.open(context);
  }

  async function runGeneration() {
    $('gmsg').classList.add('hide');
    if (source === 'own') {
      const { questions, errors } = ownParse();
      if (!questions.length) return setError('No questions could be read. Each question needs an “Answer:” line.');
      lastRequest = null;
      const notice = errors.length ? `${errors.length} block${errors.length === 1 ? ' was' : 's were'} skipped, for example “${errors[0].preview}…” (${errors[0].reason})` : '';
      return present({ title: makeTitle([]), questions, notice });
    }

    const material = (QuizFiles.getText() + '\n\n' + $('paste').value).trim(), attachments = QuizFiles.getAttachments();
    const terms = $('terms').value.split(/[\n,;]+/).map(x => x.trim()).filter(Boolean).slice(0, 140);
    if (material.length < 20 && !attachments.length) return setError('Add some study material first: a file, a photo or pasted notes.');
    const types = []; if ($('tm').checked) types.push('mcq'); if ($('tt').checked) types.push('tf'); if ($('ti').checked) types.push('id');
    if (!types.length) return setError('Pick at least one question type.');
    const count = positiveCount($('n').value); $('n').value = count;
    const total = terms.length ? Math.max(count, terms.length) : count;
    lastRequest = { material, attachments, terms, difficulty: $('d').value, types };

    const progress = QM.progressDialog({ title: 'Making your quiz' });
    progress.update(0, 1, 'Reading your material…');
    let result;
    try { result = await generate(lastRequest, total, { progress }); }
    catch (error) { progress.close(); if (error.name !== 'AbortError') setError(error.message || 'Something went wrong. Please try again.'); return; }
    progress.close();

    if (!result.questions.length) return setError(result.lastError ? result.lastError.message : 'No questions were generated. Try again with different study material.');
    const notices = [];
    const missing = Math.max(0, total - result.questions.length);
    if (missing) notices.push(`Generated ${result.questions.length} of ${total} questions.${result.lastError ? ' ' + result.lastError.message : ''}`);
    if (result.truncated) notices.push('Your material is very long, so only part of it could be used.');
    present({ title: makeTitle(terms), questions: result.questions, notice: notices.join(' '), missing, canRegenerate: true });
  }

  /* ---------- theme ---------- */
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.content = theme === 'light' ? '#eceef3' : '#23262d';
    $('theme').textContent = theme === 'light' ? '☾' : '☀';
    $('theme').setAttribute('aria-label', theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme');
  }

  /* ---------- wiring ---------- */
  loadSettings();
  $('tabNew').addEventListener('click', () => { tab = 'new'; navigate(); });
  $('tabSaved').addEventListener('click', () => { tab = 'saved'; renderLibrary(); navigate(); });
  $('tabJoin').addEventListener('click', () => { if (window.QuizLive) QuizLive.openJoin(); });
  $('back').addEventListener('click', () => { const list = pages(); step = list[Math.max(0, list.indexOf(step) - 1)]; navigate(); });
  $('next').addEventListener('click', () => { const list = pages(); step = list[Math.min(list.length - 1, list.indexOf(step) + 1)]; navigate(); });
  $('srcAi').addEventListener('click', () => { source = 'ai'; saveSettings(); navigate(); });
  $('srcOwn').addEventListener('click', () => { source = 'own'; saveSettings(); navigate(); });
  $('go').addEventListener('click', runGeneration);
  $('quick').addEventListener('click', runGeneration);
  $('paste').addEventListener('input', refreshGate); $('own').addEventListener('input', refreshGate);
  window.addEventListener('files-change', refreshGate);
  $('setup').addEventListener('change', saveSettings); $('setup').addEventListener('input', saveSettings);
  $('n').addEventListener('change', () => { $('n').value = positiveCount($('n').value); saveSettings(); });

  $('libExport').addEventListener('click', () => download('quizmaker-backup-' + new Date().toISOString().slice(0, 10) + '.json', QuizStore.exportData(), 'application/json'));
  $('libCloud').addEventListener('click', editCloudKey);
  $('libImport').addEventListener('click', () => $('libFile').click());
  $('libFile').addEventListener('change', async () => {
    const file = $('libFile').files[0]; $('libFile').value = ''; if (!file) return;
    try { const added = QuizStore.importData(await file.text()); toast(added ? `Imported ${added} quiz${added === 1 ? '' : 'zes'}` : 'No quizzes found in that file'); renderLibrary(); }
    catch { toast('That file is not a valid Quiz Maker backup.'); }
  });

  window.addEventListener('quiz-library-change', renderLibrary);
  window.addEventListener('quiz-cloud-status', renderCloudButton);
  window.addEventListener('live-close', navigate);
  window.addEventListener('quiz-exit', () => { renderResume(); renderLibrary(); navigate(); });
  window.addEventListener('review-close', () => { renderResume(); navigate(); });

  $('theme').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
    try { localStorage.setItem('quizmaker:theme', next); } catch {}
    applyTheme(next);
  });
  applyTheme(document.documentElement.dataset.theme || 'dark');

  fetch('/api/status').then(r => r.json()).then(status => {
    if (!status.configured) setError('AI setup needed: add your API key to .env and restart the app before generating a quiz. You can still build a quiz from your own questions.');
  }).catch(() => {});
  renderLibrary(); renderResume(); renderCloudButton(); navigate();
})();
