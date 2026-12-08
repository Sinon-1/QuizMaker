/* Turns pasted "question / choices / answer" text into quiz questions (no AI needed). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QuizParser = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const QUESTION_START = /^\s*(?:Q(?:uestion)?\s*\d*\s*[:.)\-]|\d+\s*[.)])\s*(.*)$/i;
  const CHOICE = /^\s*\(?([A-Fa-f])(?:\)|\.)\s*(.+)$/;
  const ANSWER = /^\s*(?:(?:answer|ans|correct answer|correct)\s*[:=\-–]|A\s*[:=])\s*(.+)$/i;
  const EXPLANATION = /^\s*(?:explanation|explain|why|reason|rationale|because)\s*[:\-–]\s*(.+)$/i;
  const TF_PREFIX = /^\s*true\s*(?:or|\/)\s*false\s*[:\-–?]?\s*/i;

  function splitBlocks(text) {
    const blocks = [];
    let current = null;
    const flush = () => { if (current && current.lines.length) blocks.push(current.lines); current = null; };
    for (const raw of String(text).replace(/\r/g, '').split('\n')) {
      const line = raw.trim();
      if (!line) { if (current && current.answered) flush(); continue; }
      if (QUESTION_START.test(line) && current && current.answered) flush();
      if (!current) current = { lines: [], answered: false };
      current.lines.push(line);
      if (ANSWER.test(line)) current.answered = true;
    }
    flush();
    return blocks;
  }

  function parseBlock(lines) {
    const questionLines = [], choices = [], explanation = [];
    let answerRaw = null, mode = 'q';
    for (const line of lines) {
      let m;
      if ((m = EXPLANATION.exec(line))) { explanation.push(m[1].trim()); mode = 'x'; continue; }
      if ((m = ANSWER.exec(line))) { answerRaw = m[1].trim(); mode = 'a'; continue; }
      if ((mode === 'q' || mode === 'c') && (m = CHOICE.exec(line))) { choices.push(m[2].trim()); mode = 'c'; continue; }
      if (mode === 'x') explanation.push(line);
      else if (mode === 'c' && choices.length) choices[choices.length - 1] += ' ' + line;
      else if (mode === 'q') questionLines.push(line);
    }
    if (!questionLines.length) return { error: 'No question text found.' };
    const first = QUESTION_START.exec(questionLines[0]);
    if (first) questionLines[0] = first[1];
    let q = questionLines.join(' ').trim();
    if (!q) return { error: 'No question text found.' };
    if (answerRaw === null) return { error: 'No "Answer:" line found.' };
    const base = { q, explanation: explanation.join(' ').trim() };

    if (choices.length >= 2) {
      const letter = /^\(?([A-Fa-f])\)?\.?$/.exec(answerRaw);
      let index = letter ? letter[1].toUpperCase().charCodeAt(0) - 65 : -1;
      if (index < 0 && /^\d$/.test(answerRaw)) index = Number(answerRaw) - 1;
      if (index < 0) {
        const wanted = answerRaw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        index = choices.findIndex(choice => choice.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === wanted);
      }
      if (index < 0 || index >= choices.length) return { error: 'The answer does not match any choice.' };
      return { question: Object.assign({ type: 'mcq', choices: choices.slice(0, 6), answer: index }, base) };
    }

    const flag = answerRaw.toLowerCase().replace(/[.!]/g, '');
    if (['true', 'false', 't', 'f'].includes(flag)) {
      return { question: Object.assign({ type: 'tf', answer: flag[0] === 't' }, base, { q: q.replace(TF_PREFIX, '') || q }) };
    }
    const [answer, ...alt] = answerRaw.split(/\s*(?:\||;)\s*/).filter(Boolean);
    if (!answer) return { error: 'The answer is empty.' };
    return { question: Object.assign({ type: 'id', answer, alt }, base) };
  }

  function parse(text) {
    const questions = [], errors = [];
    splitBlocks(text).forEach((lines, i) => {
      const result = parseBlock(lines);
      if (result.question) questions.push(result.question);
      else errors.push({ number: i + 1, preview: lines[0].slice(0, 60), reason: result.error });
    });
    return { questions, errors };
  }

  return { parse };
});
