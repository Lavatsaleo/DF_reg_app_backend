const test = require('node:test');
const assert = require('node:assert/strict');
const { basicSkillsQuestionBankSeed } = require('../src/data/basicSkillsQuestionBankSeed');
const { BASIC_SKILLS_TEST_BLUEPRINT, BASIC_SKILLS_TEST_PASS_MARK, BASIC_SKILLS_TEST_PASSING_PERCENTAGE, getAttemptPassMark } = require('../src/data/basicSkillsTestQuestions');
const { pickQuestionsForBlueprint, hasCurrentQuestionSet, toAttemptQuestionCreateData, calculateAttemptResult } = require('../src/services/basicSkillsQuestionBank.service');

const pool = basicSkillsQuestionBankSeed.map((row) => ({ ...row, id: row.questionCode }));
const optionText = (question, key) => question[`option${key}`];

test('the seed is the 175-question DigComp bank with a valid answer key for every question', () => {
  assert.equal(pool.length, 175);
  assert.equal(new Set(pool.map((q) => q.questionCode)).size, 175);
  for (const q of pool) {
    assert.ok(['A', 'B', 'C', 'D'].includes(q.correctOption), q.questionCode);
    assert.equal(optionText(q, q.correctOption), q.correctAnswer, q.questionCode);
    assert.ok(BASIC_SKILLS_TEST_BLUEPRINT.some((item) => item.domains.includes(q.domain)), q.domain);
  }
});

test('every attempt draws 25 unique questions with the fixed domain quotas, grouped by category', () => {
  for (let run = 0; run < 200; run += 1) {
    const picked = pickQuestionsForBlueprint(pool);
    assert.equal(picked.length, 25);
    assert.equal(new Set(picked.map((q) => q.id)).size, 25);
    for (const item of BASIC_SKILLS_TEST_BLUEPRINT) {
      assert.equal(picked.filter((q) => item.domains.includes(q.domain)).length, item.count, item.category);
    }
    // One category after another, in blueprint order.
    const order = BASIC_SKILLS_TEST_BLUEPRINT.flatMap((item) => Array(item.count).fill(item.domains[0]));
    assert.deepEqual(picked.map((q) => q.domain), order);
  }
});

test('a domain short of its quota stops the draw instead of borrowing from other domains', () => {
  const short = pool.filter((q) => q.domain !== 'Information & Search' || q.questionCode.endsWith('1'));
  assert.throws(() => pickQuestionsForBlueprint(short), /Information and search/);
});

test('shuffled options keep the correct answer and scoring uses the 18/25 (72%) pass mark', () => {
  const attemptQuestions = pickQuestionsForBlueprint(pool).map((q, i) => ({ ...toAttemptQuestionCreateData(q, i + 1), questionId: q.id }));
  for (const q of attemptQuestions) {
    assert.equal(q.options.find((option) => option.value === q.correctOption).label, q.correctAnswer);
  }
  const answersWithCorrect = (count) => attemptQuestions.map((q, i) => ({
    questionCode: q.questionCode,
    answer: i < count ? q.correctOption : ['A', 'B', 'C', 'D'].find((key) => key !== q.correctOption),
  }));
  assert.equal(calculateAttemptResult(attemptQuestions, answersWithCorrect(25)).score, 25);
  const atMark = calculateAttemptResult(attemptQuestions, answersWithCorrect(18));
  const belowMark = calculateAttemptResult(attemptQuestions, answersWithCorrect(17));
  assert.equal(atMark.percentage, 72);
  assert.equal(atMark.score >= BASIC_SKILLS_TEST_PASS_MARK, true);
  assert.equal(belowMark.score >= BASIC_SKILLS_TEST_PASS_MARK, false);
  assert.equal(BASIC_SKILLS_TEST_PASSING_PERCENTAGE, 72);
  assert.equal(getAttemptPassMark({ maxScore: 25, passingPercentage: BASIC_SKILLS_TEST_PASSING_PERCENTAGE }), 18);
  // Results already scored under the 22/30 rule still show their own pass mark.
  assert.equal(getAttemptPassMark({ maxScore: 30, passingPercentage: 73.33 }), 22);
  assert.equal(getAttemptPassMark({ maxScore: 10, passingPercentage: 60 }), 6);
});

test('an unfinished attempt holding old-bank questions is redrawn', () => {
  const current = pickQuestionsForBlueprint(pool).map((q) => ({ questionId: q.id }));
  assert.equal(hasCurrentQuestionSet(current, pool), true);
  assert.equal(hasCurrentQuestionSet(current.slice(0, 10), pool), false);
  assert.equal(hasCurrentQuestionSet([...current.slice(1), { questionId: 'old-bank-question' }], pool), false);
});

test('unanswered questions score 0 when the time runs out', () => {
  const attemptQuestions = pickQuestionsForBlueprint(pool).map((q, i) => ({ ...toAttemptQuestionCreateData(q, i + 1), questionId: q.id }));
  const firstTen = Object.fromEntries(attemptQuestions.slice(0, 10).map((q) => [q.questionCode, q.correctOption]));
  const result = calculateAttemptResult(attemptQuestions, firstTen);
  assert.equal(result.score, 10);
  assert.equal(result.maxScore, 25);
  assert.equal(result.answerRecords.filter((record) => !record.isCorrect).length, 15);
});

test('the invitation email states how long the link works, and the one-time new link says it cannot be asked for again', () => {
  const { buildInviteEmail } = require('../src/services/basicSkillsTestInvitation.service');
  const applicant = { firstName: 'Test', lastName: 'Applicant', applicationReference: 'APP-DF-2026-TEST01' };
  const expiresAt = new Date('2026-12-07T09:30:00Z');

  const first = buildInviteEmail({ applicant, invitationUrl: 'https://example.org/t/abc', expiresAt });
  assert.match(first.subject, /expires in 3 days/);
  assert.match(first.text, /This link expires in 3 days, on 07 December 2026\./);
  assert.match(first.text, /ask for one new link .* works for 24 hours, and you can only ask once/);
  assert.match(first.text, /25 questions in 6 parts, and you have 45 minutes/);

  const replacement = buildInviteEmail({ applicant, invitationUrl: 'https://example.org/t/def', expiresAt, requestedByApplicant: true });
  assert.match(replacement.subject, /new .* link: it expires in 24 hours/);
  assert.match(replacement.text, /expires in 24 hours, on 07 December 2026.* 09:30 \(UTC\)/);
  assert.match(replacement.text, /you cannot ask for another one/);
});
