/*
 * The timed Basic IT skills test session: a 45-minute timer kept on the server, questions released one
 * category at a time, a pause allowed between categories, and answers saved as the applicant goes.
 *
 * The timer runs from Start until Pause, and again from Continue. Closing the browser does not stop
 * it: only Pause does, and Pause is only offered once a category is finished. When the time is used
 * up the test is scored with the answers saved so far; unanswered questions score 0.
 */
const BASIC_SKILLS_TEST_CONFIG = require("../data/basicSkillsTestQuestions");

const { BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS } = BASIC_SKILLS_TEST_CONFIG;

// Answers that arrive a few seconds after zero (network delay) still count.
const ANSWER_GRACE_SECONDS = 10;

function getTimeLimitSeconds(attempt) {
  return Number(attempt?.timeLimitSeconds) || BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS;
}

function getUsedSeconds(attempt, now = new Date()) {
  const earlier = Number(attempt?.usedSeconds || 0);
  if (!attempt?.timerRunningSince) return earlier;
  const running = Math.max(0, (now.getTime() - new Date(attempt.timerRunningSince).getTime()) / 1000);
  return earlier + running;
}

function getRemainingSeconds(attempt, now = new Date()) {
  return Math.max(0, Math.floor(getTimeLimitSeconds(attempt) - getUsedSeconds(attempt, now)));
}

function getTimerState(attempt) {
  if (!attempt?.startedAt) return "NOT_STARTED";
  return attempt.timerRunningSince ? "RUNNING" : "PAUSED";
}

// Out of time, allowing for the grace period when `withGrace` is set.
function isOutOfTime(attempt, now = new Date(), { withGrace = false } = {}) {
  if (!attempt?.startedAt) return false;
  const limit = getTimeLimitSeconds(attempt) + (withGrace ? ANSWER_GRACE_SECONDS : 0);
  return getUsedSeconds(attempt, now) >= limit;
}

function getDraftAnswers(attempt) {
  const value = attempt?.draftAnswers;
  return value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
}

// Categories in the order the questions are numbered, with how many are answered.
function getCategoryProgress(selectedQuestions = [], draftAnswers = {}) {
  const categories = [];
  const byName = new Map();

  [...selectedQuestions]
    .sort((a, b) => a.questionNumber - b.questionNumber)
    .forEach((question) => {
      const name = question.category || question.domain || "Basic IT skills";
      if (!byName.has(name)) {
        const entry = { category: name, questionCodes: [], total: 0, answered: 0 };
        byName.set(name, entry);
        categories.push(entry);
      }
      const entry = byName.get(name);
      entry.questionCodes.push(question.questionCode);
      entry.total += 1;
      if (draftAnswers[question.questionCode]) entry.answered += 1;
    });

  return categories.map((entry, index) => ({
    ...entry,
    number: index + 1,
    complete: entry.answered === entry.total,
  }));
}

// The categories the applicant can see: every finished category and the first unfinished one.
function getUnlockedCategoryCount(categories) {
  const firstOpen = categories.findIndex((category) => !category.complete);
  return firstOpen === -1 ? categories.length : firstOpen + 1;
}

function getUnlockedQuestionCodes(categories) {
  return new Set(categories.slice(0, getUnlockedCategoryCount(categories)).flatMap((category) => category.questionCodes));
}

// A pause is allowed between categories: each category is either finished or not yet started,
// at least one is finished, and at least one is still to do.
function canPauseNow(categories) {
  const finished = categories.filter((category) => category.complete).length;
  const untouchedOrDone = categories.every((category) => category.complete || category.answered === 0);
  return untouchedOrDone && finished > 0 && finished < categories.length;
}

function allAnswered(categories) {
  return categories.length > 0 && categories.every((category) => category.complete);
}

module.exports = {
  ANSWER_GRACE_SECONDS,
  allAnswered,
  canPauseNow,
  getCategoryProgress,
  getDraftAnswers,
  getRemainingSeconds,
  getTimeLimitSeconds,
  getTimerState,
  getUnlockedCategoryCount,
  getUnlockedQuestionCodes,
  getUsedSeconds,
  isOutOfTime,
};
