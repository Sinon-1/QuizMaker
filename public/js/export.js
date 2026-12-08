/* Print sheet and CSV export for quizzes. */
(() => {
  const { $, el, download } = QM;
  const LETTERS = 'ABCDEF';
  const answerText = q => (q.type === 'tf' ? (q.answer ? 'True' : 'False') : q.type === 'mcq' ? q.choices[Number(q.answer)] : q.answer);

  const csvCell = value => {
    const text = String(value == null ? '' : value);
    return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  const csv = rows => rows.map(row => row.map(csvCell).join(',')).join('\r\n');
  const safeName = title => String(title || 'quiz').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'quiz';

  const QuizExport = {
    /* Full export: one row per question. */
    csv(title, questions) {
      const rows = [['Type', 'Question', 'Choices', 'Answer', 'Explanation', 'Topic']];
      questions.forEach(q => rows.push([
        { mcq: 'Multiple choice', tf: 'True/False', id: 'Identification' }[q.type], q.q,
        q.type === 'mcq' ? q.choices.map((c, i) => LETTERS[i] + ') ' + c).join(' | ') : '',
        answerText(q), q.explanation || '', q.topic || ''
      ]));
      download(safeName(title) + '.csv', '\ufeff' + csv(rows), 'text/csv');
    },
    /* Two columns (term, definition) that flashcard sites can import. */
    flashcardsCsv(title, questions) {
      const rows = questions.map(q => {
        const statement = q.type === 'tf' && q.answer === false && q.correction ? q.correction : q.q;
        const back = q.type === 'tf' ? (q.answer ? 'True' : 'False' + (q.correction ? ' — ' + q.correction : '')) : answerText(q);
        return [q.q, back + (q.explanation ? ' — ' + q.explanation : '')];
      });
      download(safeName(title) + '-flashcards.csv', '\ufeff' + csv(rows), 'text/csv');
    },
    json(title, record) {
      download(safeName(title) + '.json', QuizStore.exportData([record.id]), 'application/json');
    },
    /* Fills the hidden print sheet and opens the browser's print dialog (Save as PDF works too). */
    print(title, questions) {
      const sheet = $('printsheet');
      sheet.replaceChildren();
      sheet.append(el('h1', '', title), el('div', 'pmeta', 'Name: ______________________    Date: ______________'));
      questions.forEach((q, i) => {
        const block = el('div', 'pq');
        block.append(el('div', 'pqt', `${i + 1}. ${q.q}`));
        if (q.type === 'mcq') q.choices.forEach((c, k) => block.append(el('div', 'pc', `${LETTERS[k]}) ${c}`)));
        else if (q.type === 'tf') block.append(el('div', 'pc', 'True  /  False'));
        else block.append(el('div', 'pline', ''));
        sheet.append(block);
      });
      const key = el('div', 'pq pagebreak');
      key.append(el('h2', '', 'Answer key'));
      questions.forEach((q, i) => {
        const line = el('div', 'pa');
        const label = q.type === 'mcq' ? `${LETTERS[Number(q.answer)]}) ${answerText(q)}` : answerText(q);
        line.append(el('b', '', `${i + 1}. `), document.createTextNode(label));
        if (q.explanation) line.append(el('span', 'px', ' — ' + q.explanation));
        key.append(line);
      });
      sheet.append(key);
      const clear = () => { sheet.replaceChildren(); window.removeEventListener('afterprint', clear); };
      window.addEventListener('afterprint', clear);
      window.print();
    }
  };
  window.QuizExport = QuizExport;
})();
