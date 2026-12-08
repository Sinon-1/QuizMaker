const G = require('../public/js/grade.js');
const P = require(__dirname + '/../public/js/parser.js');
let fail = 0;
const t = (name, got, want) => { if (got !== want) { fail++; console.log('FAIL', name, 'got', got, 'want', want); } };
const c = (g, a, alt) => G.isCorrectText(g, a, alt);
t('exact', c('mitochondria', 'Mitochondria'), true);
t('old bug synt', c('synt', 'photosynthesis'), false);
t('typo', c('mitochondira', 'mitochondria'), true);
t('mitosis vs meiosis', c('meiosis', 'mitosis'), false);
t('order', c('Versailles treaty', 'Treaty of Versailles'), true);
t('subset single', c('Versailles', 'Treaty of Versailles'), false);
t('extra words', c('it is the mitochondria', 'mitochondria'), true);
t('negation', c('not mitochondria', 'mitochondria'), false);
t('numbers', c('1,000', '1000'), true);
t('numbers wrong', c('1001', '1000'), false);
t('decimal', c('3.14', '3.14'), true);
t('alt', c('ATP', 'adenosine triphosphate', ['ATP']), true);
t('cell vs cell wall', c('cell wall', 'cell membrane'), false);
t('accent', c('café', 'cafe'), true);
t('empty', c('', 'x'), false);
const sample = `1. What is the powerhouse of the cell?
a) Nucleus
b) Mitochondria
c) Ribosome
d) Golgi
Answer: b
Explanation: Mitochondria make ATP.

2. True or False: The sun is a planet.
Answer: False
Explanation: It is a star.

Q: Capital of France?
A: Paris | City of Light

3) Which gas do plants absorb?
A. Oxygen
B. Carbon dioxide
Answer: Carbon dioxide

Broken question with no answer
`;
const r = P.parse(sample);
t('count', r.questions.length, 4);
t('errors', r.errors.length, 1);
t('mcq idx', r.questions[0].answer, 1);
t('mcq expl', r.questions[0].explanation, 'Mitochondria make ATP.');
t('tf', r.questions[1].type + r.questions[1].answer, 'tffalse'.replace('tffalse','tffalse') && 'tffalse');
t('tf text', r.questions[1].q, 'The sun is a planet.');
t('id alt', JSON.stringify(r.questions[2].alt), '["City of Light"]');
t('text answer mcq', r.questions[3].answer, 1);
console.log(JSON.stringify(r.errors));
console.log(fail ? fail + ' FAILED' : 'all logic tests passed');
