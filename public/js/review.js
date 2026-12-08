/* Review screen: check, edit, replace, add or delete questions before the quiz starts. */
(() => {
  const { $, el, modal, promptText, confirmBox, toast, cleanQuestion } = QM;
  const root = $('review');
  const TYPE_NAMES = { mcq: 'Multiple choice', tf: 'True or false', id: 'Identification' };
  let ctx = null;

  const answerLabel = q => (q.type === 'tf' ? (q.answer ? 'True' : 'False') : q.type === 'mcq' ? q.choices[Number(q.answer)] : q.answer);

  /* ---------- editor dialog ---------- */
  function editQuestion(original) {
    return new Promise(resolve => {
      const q = original || { type: 'mcq', q: '', choices: ['', '', '', ''], answer: 0, explanation: '', topic: '' };
      const field = (label, node) => { const wrap = el('div', 'field'); const l = el('label', 't', label); node.id = node.id || 'f' + Math.random().toString(36).slice(2, 7); l.setAttribute('for', node.id); wrap.append(l, node); return wrap; };
      const input = (value = '', placeholder = '') => { const n = el('input'); n.type = 'text'; n.value = value; n.placeholder = placeholder; return n; };

      const typeSelect = el('select');
      Object.entries(TYPE_NAMES).forEach(([value, label]) => { const o = el('option', '', label); o.value = value; typeSelect.append(o); });
      typeSelect.value = q.type;
      const text = el('textarea'); text.value = q.q; text.rows = 3;

      const choiceInputs = Array.from({ length: Math.max(4, (q.choices || []).length) }, (_, i) => input((q.choices || [])[i] || '', 'Choice ' + String.fromCharCode(65 + i)));
      const radios = choiceInputs.map((_, i) => { const r = el('input'); r.type = 'radio'; r.name = 'correct'; r.checked = q.type === 'mcq' && Number(q.answer) === i; r.setAttribute('aria-label', 'Correct choice ' + String.fromCharCode(65 + i)); return r; });
      if (!radios.some(r => r.checked)) radios[0].checked = true;
      const choiceBox = el('div', 'choicebox');
      choiceBox.append(el('label', 't', 'Choices (select the correct one)'));
      choiceInputs.forEach((n, i) => { const row = el('div', 'choicerow'); row.append(radios[i], n); choiceBox.append(row); });

      const tfSelect = el('select'); [['true', 'True'], ['false', 'False']].forEach(([v, l]) => { const o = el('option', '', l); o.value = v; tfSelect.append(o); });
      tfSelect.value = q.type === 'tf' && q.answer === false ? 'false' : 'true';
      const correction = input(q.correction || '', 'Correct statement (shown when the learner gets it wrong)');
      const tfBox = el('div'); tfBox.append(field('Correct answer', tfSelect), field('Correct statement (optional)', correction));

      const idAnswer = input(q.type === 'id' ? q.answer : '', 'Short answer');
      const idAlt = input((q.alt || []).join(', '), 'Other accepted answers, separated by commas');
      const idBox = el('div'); idBox.append(field('Answer', idAnswer), field('Other accepted answers', idAlt));

      const explanation = el('textarea'); explanation.value = q.explanation || ''; explanation.rows = 2;
      const topic = input(q.topic || '', 'Optional, e.g. Photosynthesis'); topic.maxLength = 40;
      const error = el('div', 'msg hide');

      const sync = () => { choiceBox.classList.toggle('hide', typeSelect.value !== 'mcq'); tfBox.classList.toggle('hide', typeSelect.value !== 'tf'); idBox.classList.toggle('hide', typeSelect.value !== 'id'); };
      typeSelect.addEventListener('change', sync); sync();

      const body = [field('Type', typeSelect), field('Question', text), choiceBox, tfBox, idBox, field('Explanation (optional)', explanation), field('Topic (optional)', topic), error];
      let done = false;
      const finish = value => { if (!done) { done = true; resolve(value); } };
      const dialog = modal({
        title: original ? 'Edit question' : 'Add question', body, wide: true,
        actions: [
          { label: 'Cancel', onClick: () => finish(null) },
          { label: 'Save', kind: 'p', keepOpen: true, onClick: handle => {
            const type = typeSelect.value;
            const candidate = { type, q: text.value, explanation: explanation.value, topic: topic.value, source: original ? original.source : '' };
            if (type === 'mcq') {
              const picked = radios.findIndex(r => r.checked);
              const kept = choiceInputs.map((n, i) => ({ value: n.value.trim(), right: i === picked })).filter(x => x.value);
              candidate.choices = kept.map(x => x.value); candidate.answer = kept.findIndex(x => x.right);
            } else if (type === 'tf') { candidate.answer = tfSelect.value === 'true'; candidate.correction = correction.value; }
            else { candidate.answer = idAnswer.value; candidate.alt = idAlt.value.split(',').map(s => s.trim()).filter(Boolean); }
            const clean = cleanQuestion(candidate);
            if (!clean) {
              error.textContent = type === 'mcq' ? 'Enter a question, at least two choices, and mark one choice as correct (it must not be empty).' : 'Enter a question and an answer.';
              error.classList.remove('hide'); return;
            }
            finish(clean); handle.close();
          } }
        ]
      });
      dialog.cancel = () => { finish(null); dialog.close(); };
    });
  }

  /* ---------- screen ---------- */
  function summaryText() {
    const counts = { mcq: 0, tf: 0, id: 0 };
    ctx.questions.forEach(q => counts[q.type]++);
    const parts = Object.entries(counts).filter(([, n]) => n).map(([type, n]) => `${n} ${TYPE_NAMES[type].toLowerCase()}`);
    return `${ctx.questions.length} question${ctx.questions.length === 1 ? '' : 's'}${parts.length ? ' · ' + parts.join(', ') : ''}`;
  }

  function card(q, index) {
    const node = el('div', 'card rq');
    node.append(el('div', 'tag', `${index + 1} · ${TYPE_NAMES[q.type]}${q.topic ? ' · ' + q.topic : ''}`), el('div', 'rqtext', q.q));
    if (q.type === 'mcq') {
      const list = el('div', 'rqchoices');
      q.choices.forEach((c, i) => list.append(el('div', 'rqc' + (i === Number(q.answer) ? ' right' : ''), String.fromCharCode(65 + i) + ') ' + c + (i === Number(q.answer) ? ' ✓' : ''))));
      node.append(list);
    } else node.append(el('div', 'rqans', 'Answer: ' + answerLabel(q) + (q.alt && q.alt.length ? '  (also: ' + q.alt.join(', ') + ')' : '')));
    if (q.type === 'tf' && q.answer === false && q.correction) node.append(el('div', 'rqexp', 'Correct statement: ' + q.correction));
    if (q.explanation) node.append(el('div', 'rqexp', q.explanation));

    const row = el('div', 'rqrow');
    const edit = el('button', 's sm', 'Edit'), del = el('button', 's sm', 'Delete');
    [edit, del].forEach(b => { b.type = 'button'; });
    edit.addEventListener('click', async () => { const updated = await editQuestion(q); if (updated) { ctx.questions[index] = updated; draw(); } });
    del.addEventListener('click', () => { ctx.questions.splice(index, 1); draw(); toast('Question deleted'); });
    row.append(edit);
    if (ctx.regenerateOne) {
      const redo = el('button', 's sm', 'Replace with new'); redo.type = 'button';
      redo.addEventListener('click', async () => {
        redo.disabled = true; redo.textContent = 'Working…';
        try { ctx.questions[index] = await ctx.regenerateOne(q, ctx.questions); draw(); }
        catch (error) { toast(error.message || 'Could not make a new question.'); redo.disabled = false; redo.textContent = 'Replace with new'; }
      });
      row.append(redo);
    }
    row.append(del); node.append(row);
    return node;
  }

  async function saveQuiz() {
    if (!ctx.questions.length) return null;
    if (ctx.savedId) {
      QuizStore.update(ctx.savedId, { title: ctx.title, qs: ctx.questions, count: ctx.questions.length });
      window.dispatchEvent(new Event('quiz-library-change')); toast('Saved changes'); return ctx.savedId;
    }
    const name = await promptText({ title: 'Save quiz', label: 'Name this quiz', value: ctx.title, confirmText: 'Save' });
    if (name === null) return null;
    ctx.title = name.slice(0, 60) || ctx.title;
    const record = QuizStore.add({ title: ctx.title, created: Date.now(), count: ctx.questions.length, attempts: 0, best: 0, history: [], srs: {}, qs: ctx.questions });
    ctx.savedId = record.id; window.dispatchEvent(new Event('quiz-library-change')); toast('Quiz saved'); draw(); return record.id;
  }

  function draw() {
    const scroll = root.querySelector('.rlist2') ? root.querySelector('.rlist2').scrollTop : 0;
    const head = el('div', 'qtop'), back = el('button', 's sm', '‹ Back'); back.type = 'button';
    back.addEventListener('click', async () => {
      if (ctx.dirtyGuard && !(await confirmBox({ title: 'Leave without starting?', message: 'Your generated questions will be lost unless you save them first.', confirmText: 'Leave' }))) return;
      close();
    });
    head.append(back, el('span', 'modetag', 'Review'));

    const titleField = el('input', 'rtitle'); titleField.type = 'text'; titleField.value = ctx.title; titleField.maxLength = 60; titleField.setAttribute('aria-label', 'Quiz title');
    titleField.addEventListener('input', () => { ctx.title = titleField.value; });
    const intro = el('div', 'rintro'); intro.append(titleField, el('div', 'hint', summaryText() + '. Check them over, then start.'));
    const nodes = [head, intro];
    if (ctx.notice) { const n = el('div', 'notice'); n.setAttribute('role', 'status'); n.textContent = ctx.notice; nodes.push(n); }

    const list = el('div', 'rlist2');
    if (!ctx.questions.length) list.append(el('div', 'empty2', 'No questions left. Add one below.'));
    ctx.questions.forEach((q, i) => list.append(card(q, i)));
    nodes.push(list);

    const foot = el('div', 'rfoot');
    const tools = el('div', 'rtools');
    const add = el('button', 's sm', '+ Add question'); add.type = 'button';
    add.addEventListener('click', async () => { const q = await editQuestion(null); if (q) { ctx.questions.push(q); draw(); root.querySelector('.rlist2').scrollTop = 1e6; } });
    tools.append(add);
    if (ctx.generateMore && ctx.missing > 0) {
      const more = el('button', 's sm', `Generate ${ctx.missing} more`); more.type = 'button';
      more.addEventListener('click', async () => {
        more.disabled = true; more.textContent = 'Generating…';
        try {
          const extra = await ctx.generateMore(ctx.missing, ctx.questions);
          ctx.questions.push(...extra); ctx.missing = Math.max(0, ctx.missing - extra.length);
          ctx.notice = ctx.missing ? `Still ${ctx.missing} short of your target. You can try again or just start.` : ''; draw();
        } catch (error) { toast(error.message || 'Could not generate more.'); more.disabled = false; more.textContent = `Generate ${ctx.missing} more`; }
      });
      tools.append(more);
    }
    const main = el('div', 'ract');
    const startButton = el('button', 'p', 'Start quiz'); startButton.type = 'button'; startButton.disabled = !ctx.questions.length;
    startButton.addEventListener('click', () => { const id = ctx.savedId; if (id) QuizStore.update(id, { title: ctx.title, qs: ctx.questions, count: ctx.questions.length }); QuizEngine.start(ctx.questions, ctx.title, id || null); });
    const row = el('div', 'r2');
    const host = el('button', 's', 'Host live'); host.type = 'button'; host.disabled = !ctx.questions.length;
    host.addEventListener('click', () => window.QuizLive && QuizLive.host(ctx.questions, ctx.title));
    const save = el('button', 's', ctx.savedId ? 'Save changes' : 'Save quiz'); save.type = 'button'; save.disabled = !ctx.questions.length;
    save.addEventListener('click', saveQuiz);
    row.append(host, save); main.append(startButton, row);
    foot.append(tools, main); nodes.push(foot);
    root.replaceChildren(...nodes);
    const newList = root.querySelector('.rlist2'); if (newList) newList.scrollTop = scroll;
  }

  function open(context) {
    ctx = { missing: 0, notice: '', savedId: null, dirtyGuard: true, ...context, questions: context.questions.map(q => ({ ...q })) };
    $('setup').classList.add('hide'); $('quiz').classList.add('hide'); root.classList.remove('hide');
    document.body.classList.add('inreview');
    draw();
  }
  function close() {
    root.classList.add('hide'); root.replaceChildren(); $('setup').classList.remove('hide');
    document.body.classList.remove('inreview'); ctx = null;
    window.dispatchEvent(new Event('review-close'));
  }

  window.QuizReview = { open, close };
})();
