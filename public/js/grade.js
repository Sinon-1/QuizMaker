/* Answer grading shared by the browser quiz and the live-room server.
 * Handles typos, word order, articles, numbers and alternate answers. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QuizGrade = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const ARTICLES = new Set(['a', 'an', 'the', 'of', 'and', 'in', 'on', 'at', 'to', 'for']);  // filler words ignored when grading
  const NEGATIONS = new Set(['not', 'no', 'never', 'nor', 'cannot', 'isnt', 'arent', 'wasnt', 'dont', 'doesnt', 'without']);

  function normalize(value) {
    return String(value == null ? '' : value)
      .toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/['’`]/g, '')
      .replace(/(\d),(?=\d{3}(\D|$))/g, '$1')      // 1,000 -> 1000
      .replace(/(\d)\.(\d)/g, '$1_$2')              // keep decimals together
      .replace(/[^\p{L}\p{N}_ ]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function editDistance(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const row = [i];
      for (let j = 1; j <= b.length; j++) {
        row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = row;
    }
    return prev[b.length];
  }

  const hasDigit = text => /\d/.test(text);
  const tolerance = length => (length < 5 ? 0 : length <= 8 ? 1 : length <= 16 ? 2 : 3);

  // Two single words count as the same if they are equal or a small typo apart.
  function sameToken(a, b) {
    if (a === b) return true;
    if (hasDigit(a) || hasDigit(b)) return false;
    return editDistance(a, b) <= tolerance(Math.max(a.length, b.length)) && Math.min(a.length, b.length) >= 4;
  }

  function tokens(text) {
    const all = normalize(text).split(' ').filter(Boolean);
    const kept = all.filter(token => !ARTICLES.has(token));
    return kept.length ? kept : all;
  }

  function matchOne(given, candidate) {
    const g = tokens(given), c = tokens(candidate);
    if (!g.length || !c.length) return false;

    const gText = g.join(' '), cText = c.join(' ');
    if (gText === cText) return true;
    if (!hasDigit(gText) && !hasDigit(cText) && editDistance(gText, cText) <= tolerance(Math.max(gText.length, cText.length))) return true;

    const candidateHits = c.filter(token => g.some(other => sameToken(token, other))).length;
    const givenHits = g.filter(token => c.some(other => sameToken(token, other)));
    const givenUnmatched = g.filter(token => !c.some(other => sameToken(token, other)));

    // Everything expected is present; allow a few extra words but never a negation.
    if (candidateHits === c.length) {
      return givenUnmatched.length <= 3 && !givenUnmatched.some(token => NEGATIONS.has(token));
    }
    // A shortened but still specific answer ("Versailles treaty" for "Treaty of Versailles").
    if (givenHits.length === g.length && g.length >= 2 && g.length / c.length >= 0.75) return true;
    return false;
  }

  function isCorrectText(given, answer, alternates) {
    if (!String(given == null ? '' : given).trim()) return false;
    const candidates = [answer].concat(Array.isArray(alternates) ? alternates : []);
    return candidates.some(candidate => String(candidate || '').trim() && matchOne(given, candidate));
  }

  return { normalize, editDistance, isCorrectText };
});
