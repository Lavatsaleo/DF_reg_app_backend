const test = require('node:test');
const assert = require('node:assert/strict');

const { getWordCountProblem } = require('../src/controllers/registration.controller');
const { getApplicationQuestionsForPathway } = require('../src/data/applicationFormQuestions');

const words = (count) => Array.from({ length: count }, (_, i) => `word${i}`).join(' ');
const ranged = { metadata: { minWords: 50, maxWords: 200 } };

test('open-text answers must be between 50 and 200 words', () => {
  assert.match(getWordCountProblem(ranged, words(49)), /at least 50 words \(this answer has 49\)/);
  assert.equal(getWordCountProblem(ranged, words(50)), '');
  assert.equal(getWordCountProblem(ranged, words(200)), '');
  assert.match(getWordCountProblem(ranged, words(201)), /no more than 200 words \(this answer has 201\)/);
  // Line breaks and extra spaces do not count as words.
  assert.equal(getWordCountProblem(ranged, `  ${words(30)}\n\n${words(20)}  `), '');
  // An empty answer is left to the "required" check.
  assert.equal(getWordCountProblem(ranged, ''), '');
  // Questions without a range are not limited.
  assert.equal(getWordCountProblem({ metadata: {} }, words(3)), '');
});

test('every long-answer question on the application has the 50 to 200 word range', () => {
  for (const pathway of ['PHYSICAL_ACADEMY', 'VIRTUAL_ACADEMY', 'DIGITAL_ENTREPRENEURSHIP']) {
    const longAnswers = getApplicationQuestionsForPathway(pathway).filter((question) => question.responseType === 'LONG_TEXT');
    assert.ok(longAnswers.length > 0, pathway);
    for (const question of longAnswers) {
      assert.equal(question.metadata?.minWords, 50, `${pathway} ${question.questionCode}`);
      assert.equal(question.metadata?.maxWords, 200, `${pathway} ${question.questionCode}`);
    }
  }
});
