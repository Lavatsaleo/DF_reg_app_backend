// IT skills assessment configuration from the DigComp 3.0 question bank guidance (October 2026),
// revised December 2026: every applicant gets 25 questions drawn by fixed category quotas, 1 mark per
// correct answer, pass mark 18/25 (72%), and 45 minutes in total. Questions come one category at a
// time, and the applicant may pause between categories; the timer stops while paused.
// These values are programme policy, so they are not read from .env.
const BASIC_SKILLS_TEST_VERSION = "DF_IT_DIGCOMP3_BANK_20261204_TIMED";
const BASIC_SKILLS_TEST_LENGTH = 25;
const BASIC_SKILLS_TEST_PASS_MARK = 18;
const BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS = 45 * 60;
// The invitation link works for 3 days after it is sent. An applicant may ask for one new link
// themselves (e.g. after the first expires); it works for 24 hours, and they cannot ask again.
// Staff can still send a new 3-day link at any time.
const BASIC_SKILLS_TEST_INVITE_EXPIRY_DAYS = 3;
const BASIC_SKILLS_TEST_REQUESTED_LINK_EXPIRY_HOURS = 24;
const BASIC_SKILLS_TEST_PASSING_PERCENTAGE =
  Math.round((BASIC_SKILLS_TEST_PASS_MARK / BASIC_SKILLS_TEST_LENGTH) * 10000) / 100;

const BASIC_SKILLS_TEST_BLUEPRINT = [
  {
    key: "deviceFileOperations",
    category: "Device and file operations",
    count: 6,
    domains: ["Device & File Operations"],
  },
  {
    key: "informationSearch",
    category: "Information and search",
    count: 3,
    domains: ["Information & Search"],
  },
  {
    key: "communicationOnlineLearning",
    category: "Communication and online learning",
    count: 4,
    domains: ["Communication & Online Learning"],
  },
  {
    key: "safetyPrivacy",
    category: "Safety and privacy",
    count: 4,
    domains: ["Safety & Privacy"],
  },
  {
    key: "productivityContent",
    category: "Productivity and content",
    count: 4,
    domains: ["Productivity & Content"],
  },
  {
    key: "troubleshootingConnectivity",
    category: "Troubleshooting and connectivity",
    count: 4,
    domains: ["Troubleshooting & Connectivity"],
  },
];

function getBlueprintTotalQuestions() {
  return BASIC_SKILLS_TEST_BLUEPRINT.reduce(
    (sum, item) => sum + Number(item.count || 0),
    0
  );
}

// Attempts store the percentage threshold they were scored against; this gives the pass mark in points.
function getAttemptPassMark(attempt) {
  if (!attempt?.maxScore) return null;
  return Math.round((Number(attempt.passingPercentage || 0) * Number(attempt.maxScore)) / 100);
}

module.exports = {
  BASIC_SKILLS_TEST_BLUEPRINT,
  BASIC_SKILLS_TEST_INVITE_EXPIRY_DAYS,
  BASIC_SKILLS_TEST_REQUESTED_LINK_EXPIRY_HOURS,
  BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS,
  BASIC_SKILLS_TEST_LENGTH,
  BASIC_SKILLS_TEST_PASS_MARK,
  BASIC_SKILLS_TEST_PASSING_PERCENTAGE,
  BASIC_SKILLS_TEST_VERSION,
  getAttemptPassMark,
  getBlueprintTotalQuestions,
};
