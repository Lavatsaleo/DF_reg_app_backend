/*
 * Keeps applicants who are not eligible out of the selection committee.
 *
 * Eligibility is first decided when the application is submitted. The rules have changed since some
 * applications came in (age range, minimum education by country), so an applicant who passed then
 * may not pass now. Before anyone reaches the committee, and whenever the committee screens load,
 * their saved answers are checked again against the current rules. Anyone who is not eligible is
 * taken out of review and listed with every reason, in point form.
 *
 * Only a clear "not eligible" result removes someone. Answers that need a manual check (education
 * "Other", a location outside the area) are left with the committee as before.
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
const OPEN_ASSIGNMENT_STATUSES = ["ASSIGNED", "IN_REVIEW"];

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

/*
 * Every reason an applicant is not eligible, as short sentences for staff, built from the stored
 * reason codes and the answers behind them. Reasons that only ask for a manual check are left out.
 */
function describeIneligibilityReasons(applicant) {
  const codes = Array.isArray(applicant?.eligibilityReasonCodes) ? applicant.eligibilityReasonCodes : [];
  const details = applicant?.eligibilityDetails && typeof applicant.eligibilityDetails === "object"
    ? applicant.eligibilityDetails
    : {};
  const pathway = PATHWAY_TITLES[applicant?.pathway] || "this pathway";
  const country = applicant?.country || details.education?.country || "";
  const reasons = [];

  for (const code of codes) {
    if (code === "ACADEMY_AGE_OUTSIDE_RANGE") {
      const age = details.age?.ageAtApplication ?? applicant?.ageAtApplication;
      const range = details.age ? `${details.age.minEligibleAge}–${details.age.maxEligibleAge}` : "the pathway age range";
      reasons.push(`Age: ${age ?? "unknown"} at application. ${pathway} accepts applicants aged ${range}${details.age ? " years at the time of application" : ""}.`);
    } else if (code === "EDUCATION_BELOW_MINIMUM") {
      const level = details.education?.educationLevel || applicant?.educationLevel;
      const minimum = details.education?.minimumEducation;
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

  if (!reasons.length && applicant?.status === "INELIGIBLE") {
    reasons.push("Did not meet one or more of the pathway requirements (no further detail was recorded).");
  }

  return reasons;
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
 * Moves an applicant out of committee review because they are not eligible: the status becomes
 * "Not eligible", every reason is stored, and any open review is withdrawn from the committee member.
 * No email is sent here; staff send the reasons from the participant profile ("resend reason").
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
        rejectionEmailError: "Found not eligible when re-checked before committee review. Send the reasons from the participant profile.",
        ...RELEASE_ACTIVE_IDENTITY,
      },
    });

    await tx.applicantStatusHistory.create({
      data: {
        applicantId: applicant.id,
        status: "INELIGIBLE",
        note: `Removed from committee review: not eligible under the current pathway rules.\n${reasons.map((item) => `- ${item}`).join("\n")}`,
      },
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
 * Re-checks everyone waiting for, or in, committee review (in one country, or all) and moves out
 * anyone who is not eligible. Applicants with a recorded committee decision are not touched.
 *
 * The committee screens call this as they load. Calls for the same scope that arrive together share
 * one run, and a scope checked in the last few minutes is not checked again: new arrivals are already
 * checked when they are assigned, so this only catches records screened under older rules.
 */
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const sweepState = new Map();

async function runRemoval(normalizedCountry) {
  const applicants = await prisma.applicant.findMany({
    where: {
      ...(normalizedCountry ? { country: normalizedCountry } : {}),
      status: { in: COMMITTEE_STAGE_STATUSES },
      committeeReviews: { none: {} },
      OR: [
        { status: "SKILLS_TEST_COMPLETED_PENDING_REVIEW" },
        { committeeAssignments: { some: { status: { in: OPEN_ASSIGNMENT_STATUSES } } } },
      ],
    },
  });
  if (!applicants.length) return [];

  const responses = await prisma.registrationResponse.findMany({
    where: {
      applicantId: { in: applicants.map((applicant) => applicant.id) },
      OR: [{ formContext: "APPLICATION" }, { formContext: null }],
    },
  });
  const byApplicant = new Map();
  for (const response of responses) {
    if (!byApplicant.has(response.applicantId)) byApplicant.set(response.applicantId, []);
    byApplicant.get(response.applicantId).push(response);
  }

  const removed = [];
  for (const applicant of applicants) {
    const saved = byApplicant.get(applicant.id);
    if (!saved?.length || hasContinueDecision(applicant)) continue;
    try {
      const result = calculateEligibility(responsesToAnswers(saved), new Date(applicant.createdAt || Date.now()), applicant.pathway);
      if (result.screeningStatus !== "NOT_ELIGIBLE") continue;
      const reasons = await markNotEligibleForCommittee(applicant, result);
      if (reasons) removed.push({ applicantId: applicant.id, reasons });
    } catch (error) {
      console.error(`Eligibility re-check failed for applicant ${applicant.id}:`, error.message);
    }
  }
  if (removed.length) {
    console.warn(`[committee-eligibility] ${removed.length} applicant(s) moved out of committee review as not eligible${normalizedCountry ? ` (${normalizedCountry})` : ""}.`);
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
  hasContinueDecision,
  responsesToAnswers,
  describeIneligibilityReasons,
  rescreenApplicant,
  ensureEligibleForCommittee,
  removeIneligibleFromCommittee,
};
