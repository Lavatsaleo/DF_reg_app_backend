const test = require('node:test');
const assert = require('node:assert/strict');
const session = require('../src/services/basicSkillsTestSession.service');
const { BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS } = require('../src/data/basicSkillsTestQuestions');

// Two parts of two questions and one of one, numbered in order, as the draw creates them.
const QUESTIONS = [
  { questionCode: 'A1', questionNumber: 1, category: 'Part A' },
  { questionCode: 'A2', questionNumber: 2, category: 'Part A' },
  { questionCode: 'B1', questionNumber: 3, category: 'Part B' },
  { questionCode: 'B2', questionNumber: 4, category: 'Part B' },
  { questionCode: 'C1', questionNumber: 5, category: 'Part C' },
];
const at = (iso) => new Date(`2026-12-04T${iso}Z`);

test('the test lasts 45 minutes', () => {
  assert.equal(BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS, 45 * 60);
});

test('the timer counts only running time, and stops while paused', () => {
  const notStarted = { startedAt: null, timerRunningSince: null, usedSeconds: 0 };
  assert.equal(session.getTimerState(notStarted), 'NOT_STARTED');
  assert.equal(session.getRemainingSeconds(notStarted), 45 * 60);

  const running = { startedAt: at('09:00:00'), timerRunningSince: at('09:00:00'), usedSeconds: 0, timeLimitSeconds: 2700 };
  assert.equal(session.getTimerState(running), 'RUNNING');
  assert.equal(session.getRemainingSeconds(running, at('09:10:00')), 35 * 60);

  // Paused after 20 minutes; a day later the remaining time is still 25 minutes.
  const paused = { ...running, timerRunningSince: null, usedSeconds: 20 * 60 };
  assert.equal(session.getTimerState(paused), 'PAUSED');
  assert.equal(session.getRemainingSeconds(paused, new Date('2026-12-05T09:00:00Z')), 25 * 60);

  // Continued the next day: the clock runs again from where it stopped.
  const resumed = { ...paused, timerRunningSince: at('15:00:00') };
  assert.equal(session.getRemainingSeconds(resumed, at('15:05:00')), 20 * 60);
  assert.equal(session.isOutOfTime(resumed, at('15:24:59')), false);
  assert.equal(session.isOutOfTime(resumed, at('15:25:00')), true);
  // A few seconds of grace for answers already on their way when the time ran out.
  assert.equal(session.isOutOfTime(resumed, at('15:25:05'), { withGrace: true }), false);
  assert.equal(session.getRemainingSeconds(resumed, at('16:00:00')), 0);
});

test('questions are released one part at a time', () => {
  let categories = session.getCategoryProgress(QUESTIONS, {});
  assert.deepEqual([...session.getUnlockedQuestionCodes(categories)], ['A1', 'A2']);

  categories = session.getCategoryProgress(QUESTIONS, { A1: 'B' });
  assert.deepEqual([...session.getUnlockedQuestionCodes(categories)], ['A1', 'A2']);

  categories = session.getCategoryProgress(QUESTIONS, { A1: 'B', A2: 'C' });
  assert.deepEqual([...session.getUnlockedQuestionCodes(categories)], ['A1', 'A2', 'B1', 'B2']);
  assert.equal(session.getUnlockedCategoryCount(categories), 2);
});

test('a break is offered only between parts', () => {
  const canPause = (answers) => session.canPauseNow(session.getCategoryProgress(QUESTIONS, answers));
  assert.equal(canPause({}), false, 'not before the first part is done');
  assert.equal(canPause({ A1: 'A' }), false, 'not in the middle of a part');
  assert.equal(canPause({ A1: 'A', A2: 'B' }), true, 'after part A');
  assert.equal(canPause({ A1: 'A', A2: 'B', B1: 'C' }), false, 'not in the middle of part B');
  assert.equal(canPause({ A1: 'A', A2: 'B', B1: 'C', B2: 'D' }), true, 'after part B');
  assert.equal(canPause({ A1: 'A', A2: 'B', B1: 'C', B2: 'D', C1: 'A' }), false, 'not once everything is answered');
  assert.equal(session.allAnswered(session.getCategoryProgress(QUESTIONS, { A1: 'A', A2: 'B', B1: 'C', B2: 'D', C1: 'A' })), true);
});
