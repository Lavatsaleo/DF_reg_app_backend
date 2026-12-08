/*
 * Keeps applicants who are not eligible out of the selection committee.
 *
 * Eligibility is first decided when the application is submitted. The rules have changed since some
 * applications came in (age range, minimum education by country), so an applicant who passed then
 * may not pass now. Before anyone reaches the committee, and whenever the staff screens load, the
 * saved answers of everyone who has no committee decision yet (waiting for the test, waiting for a
 * reviewer, or in review) are checked again against the current rules. Anyone who is not eligible
 * is moved to "Not eligible" and listed there with every reason, in point form, for staff to
 * continue or terminate.
 *
 * Applications flagged at submission for a manual check (age not given, education "Other", a
 * location outside the area) are listed on the same screen as "Needs a check", so staff can decide
 * instead of the application waiting with nobody looking at it.
 */
const prisma = require("../config/prisma");
const { QUESTION_SETS } = require("../data/applicationFormQuestions");
const { RELEASE_ACTIVE_IDENTITY } = require("../utils/applicationIdentity");
const { normalizeCountry } = require("../utils/countryAccess");

const PATHWAY_TITLES = {
  PHYSICAL_ACADEMY: "Physical Academy",
  VIRTUAL_ACADEMY: "Virtual Academy",
  DIGITAL_ENTREPRENEURSHIP: "Digital Entrepreneurship",
};

// Statuses in which an applicant is waiting for, or in, committee review without a decision yet.
const COMMITTEE_STAGE_STATUSES = ["SKILLS_TEST_COMPLETED_PENDING_REVIEW", "PENDING_REVIEW", "UNDER_REVIEW"];
// Every status before a committee decision (the older DHIS2 statuses included): anyone here is re-checked.
const PRE_DECISION_STATUSES = [
  "SUBMITTED",
  "PENDING_REVIEW",
  "ELIGIBLE_PENDING_SKILLS_TEST",
  "SKILLS_TEST_COMPLETED_PENDING_REVIEW",
  "UNDER_REVIEW",
  "ELIGIBLE_PENDING_DHIS2_SYNC",
  "SYNCED_TO_DHIS2_PENDING_REVIEW",
  "SYNC_FAILED",
];
// Where an application flagged for a manual check waits (it gets no test link and no reviewer).
const NEEDS_CHECK_STATUSES = ["SUBMITTED", "PENDING_REVIEW", "ELIGIBLE_PENDING_DHIS2_SYNC", "SYNCED_TO_DHIS2_PENDING_REVIEW", "SYNC_FAILED"];
const OPEN_ASSIGNMENT_STATUSES = ["ASSIGNED", "IN_REVIEW"];
const OPEN_INVITATION_STATUSES = ["PENDING", "SENT", "OPENED", "EMAIL_FAILED"];

// Database filter for applications waiting for staff to check an answer the rules cannot decide.
function needsCheckWhere() {
  return {
    status: { in: NEEDS_CHECK_STATUSES },
    screeningStatus: "PENDING_REVIEW",
    eligibilityReviewDecision: null,
  };
}

// The opposite of needsCheckWhere (written out, because NOT over a nullable column drops NULL rows).
function notNeedsCheckWhere() {
  return {
    OR: [
      { status: { notIn: NEEDS_CHECK_STATUSES } },
      { screeningStatus: null },
      { screeningStatus: { not: "PENDING_REVIEW" } },
      { eligibilityReviewDecision: { not: null } },
    ],
  };
}

// The same test for a record already loaded (without its relations).
function isAwaitingEligibilityCheck(applicant) {
  return Boolean(
    applicant &&
      NEEDS_CHECK_STATUSES.includes(applicant.status) &&
      applicant.screeningStatus === "PENDING_REVIEW" &&
      !applicant.eligibilityReviewDecision
  );
}

// Staff reviewed a "not eligible" result and chose to continue the application: the automatic
// re-check must not close it again.
function hasContinueDecision(applicant) {
  return applicant?.eligibilityReviewDecision === "CONTINUE";
}

// The registration controller requires the assignment service, which requires this file, so the
// eligibility rules are loaded when first used rather than at start-up.
function calculateEligibility(...args) {
  return require("../controllers/registration.controller").calculateEligibility(...args);
}

// The applicant's saved answers in the shape the eligibility rules read: [{ questionCode, answer }].
function responsesToAnswers(responses = []) {
  return responses.map((response) => {
    let answer = response.valueJson;
    if (answer === null || answer === undefined) answer = response.valueText;
    if ((answer === null || answer === undefined || answer === "") && response.valueNumber !== null && response.valueNumber !== undefined) {
      answer = response.valueNumber;
    }
    if ((answer === null || answer === undefined || answer === "") && response.valueBoolean !== null && response.valueBoolean !== undefined) {
      answer = response.valueBoolean ? "Yes" : "No";
    }
    if ((answer === null || answer === undefined || answer === "") && response.valueDate) {
      answer = new Date(response.valueDate).toISOString().slice(0, 10);
    }
    return { questionCode: response.questionCode, answer };
  });
}

function educationName(level) {
  return String(level || "").replace(/\s*\/\s*/g, " / ").replace(/^Highter /, "Higher ");
}

function listLevels(levels = []) {
  const names = levels.map(educationName);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}` : names[0] || "";
}

// Answer rules that live on question metadata (Digital Entrepreneurship V4), by reason code.
const ANSWER_RULES = Object.fromEntries(
  Object.values(QUESTION_SETS)
    .flat()
    .filter((question) => question.metadata?.ineligibleReasonCode)
    .map((question) => [question.metadata.ineligibleReasonCode, question])
);

function formatAnswer(answer) {
  if (Array.isArray(answer)) return answer.join(", ");
  return answer === null || answer === undefined || answer === "" ? "no answer" : String(answer);
}

function quoteList(items = []) {
  const names = items.map((item) => `"${item}"`);
  if (names.length > 6) return `${names.slice(0, 6).join(", ")} and ${names.length - 6} more`;
  return names.join(", ");
}

/*
 * Every reason an applicant is not eligible, as short sentences for staff, built from the stored
 * reason codes and the answers behind them. Answers that only need a manual check come after them,
 * starting "To check".
 */
function describeIneligibilityReasons(applicant) {
  const codes = Array.isArray(applicant?.eligibilityReasonCodes) ? applicant.eligibilityReasonCodes : [];
  const details = applicant?.eligibilityDetails && typeof applicant.eligibilityDetails === "object"
    ? applicant.eligibilityDetails
    : {};
  const pathway = PATHWAY_TITLES[applicant?.pathway] || "this pathway";
  const country = applicant?.country || details.education?.country || "";
  const age = details.age?.ageAtApplication ?? applicant?.ageAtApplication;
  const ageRange = details.age ? `${details.age.minEligibleAge}–${details.age.maxEligibleAge}` : "the pathway age range";
  const minimum = details.education?.minimumEducation;
  const reasons = [];
  const checks = [];

  for (const code of codes) {
    if (code === "ACADEMY_AGE_OUTSIDE_RANGE") {
      reasons.push(`Age: ${age ?? "unknown"} at application. ${pathway} accepts applicants aged ${ageRange}${details.age ? " years at the time of application" : ""}.`);
    } else if (code === "EDUCATION_BELOW_MINIMUM") {
      const level = details.education?.educationLevel || applicant?.educationLevel;
      reasons.push(
        `Education: highest completed level is "${educationName(level) || "not given"}". ${pathway}${country ? ` in ${country}` : ""} requires ${minimum?.length ? listLevels(minimum) : "a higher level"}.`
      );
    } else if (code === "DISABILITY_REQUIRED") {
      reasons.push("Disability: answered \"No\" to having a disability. Digital Futures is for young people with disabilities.");
    } else if (code === "ACADEMY_AVAILABILITY_REQUIRED") {
      reasons.push("Availability: said they are not available for the full training period.");
    } else if (code === "ENTREPRENEURSHIP_AVAILABILITY_REQUIRED") {
      reasons.push("Availability: did not confirm they can give about 5 hours a week for at least 3 months.");
    } else if (ANSWER_RULES[code]) {
      const question = ANSWER_RULES[code];
      const rule = (details.answerRules || []).find((item) => item.reasonCode === code);
      const message = question.metadata.ineligibleFeedback?.message || "This answer ends the application.";
      reasons.push(`${question.questionText} Answered "${formatAnswer(rule?.answer)}". ${message}`);
    } else if (code === "MISSING_AGE_INFORMATION") {
      checks.push("To check – age: no usable date or year of birth was given, so the age could not be worked out.");
    } else if (code === "AGE_DATA_OUTLIER") {
      checks.push(`To check – age: the date of birth gives an age of ${age ?? "unknown"}, which looks like a typing mistake.`);
    } else if (code === "AGE_OUTSIDE_REVIEW_RANGE") {
      checks.push(`To check – age: ${age ?? "unknown"} at application. ${pathway} is for applicants aged ${ageRange}.`);
    } else if (code === "EDUCATION_OTHER_REVIEW") {
      checks.push(`To check – education: answered "Other" for the highest completed level${applicant?.courseStudied ? ` (${applicant.courseStudied})` : ""}. ${pathway}${country ? ` in ${country}` : ""} requires ${minimum?.length ? listLevels(minimum) : "a minimum level"}.`);
    } else if (code === "LOCATION_OUTSIDE_AREA_REVIEW") {
      const location = details.location || {};
      checks.push(`To check – location: "${location.answer || "not given"}" is outside the programme area${location.allowed?.length ? ` (${quoteList(location.allowed)})` : ""}.`);
    }
  }

  // Older records may only hold the text that was emailed to the applicant.
  if (!reasons.length && applicant?.rejectionReason && applicant?.status === "INELIGIBLE") {
    String(applicant.rejectionReason)
      .split(/(?<=\.)\s+(?=[A-Z])/)
      .map((item) => item.trim())
      .filter(Boolean)
      .forEach((item) => reasons.push(item));
  }

  if (!reasons.length && !checks.length && applicant?.status === "INELIGIBLE") {
    reasons.push("Did not meet one or more of the pathway requirements (no further detail was recorded).");
  }
  if (!reasons.length && !checks.length && isAwaitingEligibilityCheck(applicant)) {
    checks.push("To check – the system flagged this application for a manual check but did not record which answer. Open the profile and check the application.");
  }

  return [...reasons, ...checks];
}

/*
 * Reasons for a list of applicants, as describeIneligibilityReasons gives them. Older records that
 * never stored their reason codes are worked out again from their saved answers (only to describe
 * them: nothing is changed). Returns a Map of applicant id -> reasons.
 */
async function describeReasonsForList(applicants = []) {
  const reasonsById = new Map();
  const missing = applicants.filter((applicant) =>
    applicant.pathway && !(Array.isArray(applicant.eligibilityReasonCodes) && applicant.eligibilityReasonCodes.length)
  );
  const recomputed = new Map();
  if (missing.length) {
    const responses = await prisma.registrationResponse.findMany({
      where: { applicantId: { in: missing.map((applicant) => applicant.id) }, OR: [{ formContext: "APPLICATION" }, { formContext: null }] },
    });
    const byApplicant = new Map();
    for (const response of responses) {
      if (!byApplicant.has(response.applicantId)) byApplicant.set(response.applicantId, []);
      byApplicant.get(response.applicantId).push(response);
    }
    for (const applicant of missing) {
      const saved = byApplicant.get(applicant.id);
      if (!saved?.length) continue;
      try {
        const result = calculateEligibility(responsesToAnswers(saved), new Date(applicant.createdAt || Date.now()), applicant.pathway);
        if (result.reasonCodes.length) recomputed.set(applicant.id, result);
      } catch (error) {
        console.error(`Could not work out eligibility reasons for applicant ${applicant.id}:`, error.message);
      }
    }
  }
  for (const applicant of applicants) {
    const result = recomputed.get(applicant.id);
    reasonsById.set(applicant.id, describeIneligibilityReasons(result
      ? { ...applicant, eligibilityReasonCodes: result.reasonCodes, eligibilityDetails: { ...result.criterionResults, ...(applicant.eligibilityDetails || {}) } }
      : applicant));
  }
  return reasonsById;
}

// Checks one applicant's saved answers against today's rules. Returns the eligibility result, or null.
async function rescreenApplicant(applicant, db = prisma) {
  if (!applicant?.id || !applicant.pathway) return null;
  const responses = await db.registrationResponse.findMany({
    where: { applicantId: applicant.id, OR: [{ formContext: "APPLICATION" }, { formContext: null }] },
  });
  if (!responses.length) return null;
  // Age is taken at the date the person applied, as it was at submission.
  return calculateEligibility(responsesToAnswers(responses), new Date(applicant.createdAt || Date.now()), applicant.pathway);
}

/*
 * Moves an applicant who has no committee decision yet to "Not eligible": the status changes, every
 * reason is stored, any open review is withdrawn from the committee member and any unused test link
 * stops working. No email is sent here: staff look at the reasons and continue or terminate the
 * application (terminating emails the reasons).
 */
async function markNotEligibleForCommittee(applicant, result, db = prisma) {
  const reasons = describeIneligibilityReasons({
    ...applicant,
    status: "INELIGIBLE",
    eligibilityReasonCodes: result.reasonCodes,
    eligibilityDetails: result.criterionResults,
  });
  const removedAt = new Date();
  const run = async (tx) => {
    const current = await tx.applicant.findUnique({ where: { id: applicant.id }, select: { status: true, eligibilityReviewDecision: true } });
    if (!current || current.status === "INELIGIBLE" || hasContinueDecision(current)) return false;

    const openAssignment = await tx.committeeAssignment.findFirst({
      where: { applicantId: applicant.id, status: { in: OPEN_ASSIGNMENT_STATUSES } },
    });

    await tx.applicant.update({
      where: { id: applicant.id },
      data: {
        status: "INELIGIBLE",
        isEligible: false,
        screeningStatus: "NOT_ELIGIBLE",
        screeningVersion: result.screeningVersion,
        screenedAt: removedAt,
        eligibilityReason: result.reason,
        eligibilityReasonCodes: result.reasonCodes,
        eligibilityDetails: {
          ...result.criterionResults,
          removedFromCommittee: {
            at: removedAt.toISOString(),
            previousStatus: applicant.status,
            previousScreeningStatus: applicant.screeningStatus,
            hadOpenReview: Boolean(openAssignment),
          },
        },
        rejectionReasonCode: "NOT_ELIGIBLE",
        rejectionReason: result.publicFeedback.join(" ") || null,
        rejectionEmailStatus: "NOT_SENT",
        rejectionEmailSentAt: null,
        rejectionEmailError: "Found not eligible when re-checked against the current rules. Continue or terminate it under Not eligible.",
        ...RELEASE_ACTIVE_IDENTITY,
      },
    });

    await tx.applicantStatusHistory.create({
      data: {
        applicantId: applicant.id,
        status: "INELIGIBLE",
        note: `Moved to Not eligible: not eligible under the current pathway rules.\n${reasons.map((item) => `- ${item}`).join("\n")}`,
      },
    });

    // An unused test link must not let them carry on.
    await tx.basicSkillsTestInvitation.updateMany({
      where: { applicantId: applicant.id, status: { in: OPEN_INVITATION_STATUSES } },
      data: { status: "CANCELLED" },
    });

    if (openAssignment) {
      await tx.committeeAssignmentHistory.create({
        data: {
          assignmentId: null,
          applicantId: applicant.id,
          fromCommitteeMemberId: openAssignment.committeeMemberId,
          toCommitteeMemberId: openAssignment.committeeMemberId,
          changeType: "REMOVED_NOT_ELIGIBLE",
          reason: "Withdrawn from review: the applicant is not eligible under the current pathway rules.",
        },
      });
      await tx.committeeAssignment.delete({ where: { id: openAssignment.id } });
    }
    return true;
  };

  const changed = db === prisma ? await prisma.$transaction(run) : await run(db);
  return changed ? reasons : null;
}

/*
 * Re-checks one applicant before they are given to a reviewer. Returns { eligible: true } or
 * { eligible: false, reasons } after moving them out of review.
 */
async function ensureEligibleForCommittee(applicant, db = prisma) {
  if (hasContinueDecision(applicant)) return { eligible: true, result: null };
  const result = await rescreenApplicant(applicant, db);
  if (!result || result.screeningStatus !== "NOT_ELIGIBLE") return { eligible: true, result };
  const reasons = await markNotEligibleForCommittee(applicant, result, db);
  return { eligible: false, reasons: reasons || describeIneligibilityReasons({ ...applicant, status: "INELIGIBLE", eligibilityReasonCodes: result.reasonCodes, eligibilityDetails: result.criterionResults }), result };
}

/*
 * Re-checks everyone without a committee decision (in one country, or all) and moves anyone who is
 * not eligible to "Not eligible". Applicants staff already continued are not touched.
 *
 * The staff screens call this as they load. Calls for the same scope that arrive together share
 * one run, and a scope checked in the last few minutes is not checked again.
 */
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const SWEEP_BATCH_SIZE = 200;
const sweepState = new Map();

async function runRemoval(normalizedCountry) {
  const applicants = await prisma.applicant.findMany({
    where: {
      ...(normalizedCountry ? { country: normalizedCountry } : {}),
      status: { in: PRE_DECISION_STATUSES },
      committeeReviews: { none: {} },
    },
    orderBy: { createdAt: "asc" },
  });
  const toCheck = applicants.filter((applicant) => applicant.pathway && !hasContinueDecision(applicant));
  if (!toCheck.length) return [];

  const removed = [];
  // In batches, so a large country does not load every saved answer at once.
  for (let start = 0; start < toCheck.length; start += SWEEP_BATCH_SIZE) {
    const batch = toCheck.slice(start, start + SWEEP_BATCH_SIZE);
    const responses = await prisma.registrationResponse.findMany({
      where: {
        applicantId: { in: batch.map((applicant) => applicant.id) },
        OR: [{ formContext: "APPLICATION" }, { formContext: null }],
      },
    });
    const byApplicant = new Map();
    for (const response of responses) {
      if (!byApplicant.has(response.applicantId)) byApplicant.set(response.applicantId, []);
      byApplicant.get(response.applicantId).push(response);
    }

    for (const applicant of batch) {
      const saved = byApplicant.get(applicant.id);
      if (!saved?.length) continue;
      try {
        const result = calculateEligibility(responsesToAnswers(saved), new Date(applicant.createdAt || Date.now()), applicant.pathway);
        if (result.screeningStatus !== "NOT_ELIGIBLE") continue;
        const reasons = await markNotEligibleForCommittee(applicant, result);
        if (reasons) removed.push({ applicantId: applicant.id, reasons });
      } catch (error) {
        console.error(`Eligibility re-check failed for applicant ${applicant.id}:`, error.message);
      }
    }
  }
  if (removed.length) {
    console.warn(`[committee-eligibility] ${removed.length} applicant(s) moved to Not eligible${normalizedCountry ? ` (${normalizedCountry})` : ""}.`);
  }
  return removed;
}

async function removeIneligibleFromCommittee({ country = null, force = false } = {}) {
  const normalizedCountry = normalizeCountry(country) || null;
  const key = normalizedCountry || "ALL";
  const state = sweepState.get(key);
  if (state?.running) return state.running;
  if (!force && state?.finishedAt && Date.now() - state.finishedAt < SWEEP_INTERVAL_MS) return [];

  const running = runRemoval(normalizedCountry).finally(() => {
    sweepState.set(key, { finishedAt: Date.now() });
  });
  sweepState.set(key, { ...state, running });
  return running;
}

module.exports = {
  COMMITTEE_STAGE_STATUSES,
  PRE_DECISION_STATUSES,
  NEEDS_CHECK_STATUSES,
  needsCheckWhere,
  notNeedsCheckWhere,
  isAwaitingEligibilityCheck,
  hasContinueDecision,
  responsesToAnswers,
  describeIneligibilityReasons,
  describeReasonsForList,
  rescreenApplicant,
  ensureEligibleForCommittee,
  removeIneligibleFromCommittee,
};
