/*
 * Staff review of applicants the system found not eligible.
 *
 * The automatic check cannot see everything (an education level typed under "Other", a date of birth
 * entered wrongly, a qualification that is equivalent). Admins look at each one and decide:
 *
 *  - CONTINUE: the application is reopened at the step it would have reached. Physical and Virtual
 *    Academy applicants get a Basic IT Skills Test link (unless they already took the test);
 *    Digital Entrepreneurship applicants go to committee review. They are emailed that, after
 *    review, they are eligible and can continue. The automatic re-check will not close it again.
 *  - TERMINATE: the "not eligible" result is confirmed. If the applicant was never told why, the
 *    reasons are emailed now.
 *
 * The same two decisions close an application that was held for a manual check (age not given,
 * education "Other", location outside the area). Those applicants were never told anything, so the
 * Continue email does not mention an earlier "could not go forward" email.
 */
const prisma = require("../config/prisma");
const { sendEmail } = require("./email.service");
const { escapeHtml } = require("../utils/html");
const { COUNTRY_CONTACTS } = require("../data/physicalAcademyConsent");
const { canAccessCountry } = require("../utils/countryAccess");
const { buildActiveIdentityKeys, findActiveApplication, isActiveIdentityConflict } = require("../utils/applicationIdentity");
const { createBasicSkillsTestInvitation, sendBasicSkillsTestInvitation } = require("./basicSkillsTestInvitation.service");
const { sendApplicationOutcome } = require("./applicationOutcome.service");
const {
  describeIneligibilityReasons,
  isAwaitingEligibilityCheck,
  NEEDS_CHECK_STATUSES,
} = require("./committeeEligibility.service");
const { RELEASE_ACTIVE_IDENTITY } = require("../utils/applicationIdentity");
const { assignApplicantToLeastLoadedMember } = require("./committeeAssignment.service");

const DECISIONS = ["CONTINUE", "TERMINATE"];
const TEST_PATHWAYS = ["PHYSICAL_ACADEMY", "VIRTUAL_ACADEMY"];
const MIN_NOTE_LENGTH = 10;
const MAX_NOTE_LENGTH = 2000;

const PATHWAY_TITLES = {
  PHYSICAL_ACADEMY: "Physical Academy",
  VIRTUAL_ACADEMY: "Virtual Academy",
  DIGITAL_ENTREPRENEURSHIP: "Digital Entrepreneurship",
};

function reviewError(statusCode, message, extra = {}) {
  return Object.assign(new Error(message), { statusCode, ...extra });
}

function validateDecision({ decision, note }) {
  const cleanDecision = String(decision || "").trim().toUpperCase();
  const cleanNote = String(note || "").trim().slice(0, MAX_NOTE_LENGTH);
  if (!DECISIONS.includes(cleanDecision)) {
    return { error: "Choose whether to continue or terminate this application." };
  }
  if (cleanNote.length < MIN_NOTE_LENGTH) {
    return { error: `Write why you made this decision (at least ${MIN_NOTE_LENGTH} characters). It is kept for staff and is not sent to the applicant.` };
  }
  return { decision: cleanDecision, note: cleanNote };
}

// Where a continued application goes next.
function getContinuedStatus(applicant, hasSubmittedTest) {
  if (TEST_PATHWAYS.includes(applicant.pathway)) {
    return hasSubmittedTest ? "SKILLS_TEST_COMPLETED_PENDING_REVIEW" : "ELIGIBLE_PENDING_SKILLS_TEST";
  }
  return "PENDING_REVIEW";
}

function reviewerName(user) {
  return String(user?.fullName || user?.email || "Staff").slice(0, 191);
}

// The database condition for "still waiting for this decision", so only one of two staff wins.
function openForDecisionWhere(applicant) {
  if (isAwaitingEligibilityCheck(applicant)) {
    return { id: applicant.id, status: { in: NEEDS_CHECK_STATUSES }, screeningStatus: "PENDING_REVIEW", eligibilityReviewDecision: null };
  }
  return { id: applicant.id, status: "INELIGIBLE" };
}

// Email for a continued application that does not need a test link.
function buildContinuedEmail(applicant, { status, afterCheck = false }) {
  const name = applicant.firstName || "Applicant";
  const pathway = PATHWAY_TITLES[applicant.pathway] || "Digital Futures";
  const contact = COUNTRY_CONTACTS[applicant.country]?.questions || null;
  const nextStep = status === "SKILLS_TEST_COMPLETED_PENDING_REVIEW"
    ? "You have already completed the Basic IT Skills Test, so your application now goes to the selection committee for review."
    : "Your application now goes to the selection committee for review.";
  const lines = afterCheck
    ? [`Our team has checked your ${pathway} application. You are eligible to continue your application.`, nextStep]
    : [
      `Our team has looked at your ${pathway} application again. After this review, you are eligible to continue your application.`,
      "Please ignore the earlier email that said your application could not go forward.",
      nextStep,
    ];
  lines.push(
    "We will email you when there is a decision. You can also follow your application on the Check status page of the Digital Futures website.",
  );
  const contactLine = contact ? `If you have any questions, email ${contact}.` : "";
  const subject = "Good news: you can continue your Digital Futures application";
  const text = [
    `Dear ${name},`,
    "",
    ...lines,
    "",
    `Application reference: ${applicant.applicationReference || "Pending"}`,
    `Participant code: ${applicant.participantCode || "Pending"}`,
    "",
    contactLine,
    "",
    "Regards,",
    "Digital Futures Registration Team",
  ].filter((line, index, all) => !(line === "" && all[index - 1] === "")).join("\n");
  const html = [
    `<p>Dear ${escapeHtml(name)},</p>`,
    ...lines.map((line) => `<p>${escapeHtml(line)}</p>`),
    `<p><strong>Application reference:</strong> ${escapeHtml(applicant.applicationReference || "Pending")}<br />`,
    `<strong>Participant code:</strong> ${escapeHtml(applicant.participantCode || "Pending")}</p>`,
    contactLine ? `<p>${escapeHtml(contactLine)}</p>` : "",
    "<p>Regards,<br />Digital Futures Registration Team</p>",
  ].join("");
  return { subject, text, html };
}

async function sendContinuedEmail(applicant, status, afterCheck = false) {
  if (!applicant.email) return { sent: false, status: "NO_EMAIL" };
  try {
    const result = await sendEmail({ to: applicant.email, ...buildContinuedEmail(applicant, { status, afterCheck }) });
    return { sent: Boolean(result?.sent), status: result?.sent ? "SENT" : "FAILED", reason: result?.reason || null };
  } catch (error) {
    return { sent: false, status: "FAILED", reason: error.message };
  }
}

async function loadApplicantForReview(applicantId, user) {
  const applicant = await prisma.applicant.findUnique({
    where: { id: String(applicantId || "") },
    include: {
      skillsTestAttempts: { where: { status: "SUBMITTED" }, select: { id: true }, take: 1 },
    },
  });
  // Another country's applicant is reported as not found.
  if (!applicant || !canAccessCountry(user, applicant.country)) {
    throw reviewError(404, "Applicant not found.");
  }
  return applicant;
}

async function continueApplication(applicant, { note, user }) {
  const status = getContinuedStatus(applicant, applicant.skillsTestAttempts.length > 0);
  const needsTestLink = status === "ELIGIBLE_PENDING_SKILLS_TEST";
  const afterCheck = isAwaitingEligibilityCheck(applicant);
  const reasons = describeIneligibilityReasons(applicant);
  const reviewedAt = new Date();

  let outcome;
  try {
    outcome = await prisma.$transaction(async (tx) => {
      // The person may have applied again after being told they were not eligible.
      const other = await findActiveApplication(tx, applicant, { id: true, applicationReference: true });
      if (other && other.id !== applicant.id) {
        throw reviewError(409, `This person already has another open application (${other.applicationReference || "reference not set"}). Close that one first, or leave this application terminated.`, { code: "ACTIVE_APPLICATION_EXISTS" });
      }

      // Only one decision wins if two staff act at once.
      const claimed = await tx.applicant.updateMany({
        where: openForDecisionWhere(applicant),
        data: {
          status,
          ...(afterCheck ? { eligibilityDetails: { ...(applicant.eligibilityDetails || {}), neededCheck: true } } : {}),
          isEligible: true,
          screeningStatus: "ELIGIBLE",
          ...buildActiveIdentityKeys(applicant, status),
          rejectionReasonCode: null,
          rejectionReason: null,
          rejectionEmailStatus: null,
          rejectionEmailSentAt: null,
          rejectionEmailError: null,
          eligibilityReviewDecision: "CONTINUE",
          eligibilityReviewNote: note,
          eligibilityReviewedAt: reviewedAt,
          eligibilityReviewedById: user?.id || null,
          eligibilityReviewedByName: reviewerName(user),
        },
      });
      if (!claimed.count) throw reviewError(409, "This application is no longer waiting for this decision. Refresh the list.");

      await tx.applicantStatusHistory.create({
        data: {
          applicantId: applicant.id,
          status,
          note: [
            `Eligibility reviewed by ${reviewerName(user)}: application continued after review.`,
            `Staff note: ${note}`,
            reasons.length ? `${afterCheck ? "Answers the system could not check" : "Reasons the system gave for \"not eligible\""}:\n${reasons.map((item) => `- ${item}`).join("\n")}` : "",
          ].filter(Boolean).join("\n"),
        },
      });

      const updated = await tx.applicant.findUnique({ where: { id: applicant.id } });
      const invitationData = needsTestLink ? await createBasicSkillsTestInvitation(tx, updated) : null;
      if (invitationData) {
        await tx.applicantStatusHistory.create({
          data: { applicantId: applicant.id, status, note: "Basic IT skills test invitation created after the eligibility review." },
        });
      }
      return { updated, invitation: invitationData?.invitation || null };
    });
  } catch (error) {
    if (isActiveIdentityConflict(error)) {
      throw reviewError(409, "This person already has another open application. Close that one first, or leave this application terminated.", { code: "ACTIVE_APPLICATION_EXISTS" });
    }
    throw error;
  }

  // Digital Entrepreneurship goes straight to a reviewer, as it does when eligible at application.
  let assignedToCommittee = false;
  if (status === "PENDING_REVIEW" && applicant.pathway === "DIGITAL_ENTREPRENEURSHIP") {
    try {
      const assignment = await assignApplicantToLeastLoadedMember({
        applicantId: applicant.id,
        assignedByType: "SYSTEM",
        checkEligibility: false,
        reason: "Assigned after staff reviewed the eligibility result and continued the application.",
      });
      assignedToCommittee = Boolean(assignment);
    } catch (error) {
      console.error(`Assignment after eligibility review failed for applicant ${applicant.id}:`, error.message);
    }
  }

  const email = outcome.invitation
    ? await sendBasicSkillsTestInvitation(outcome.updated, outcome.invitation, afterCheck ? { afterEligibilityCheck: true } : { afterEligibilityReview: true })
    : await sendContinuedEmail(outcome.updated, status, afterCheck);

  return {
    decision: "CONTINUE",
    status,
    testLinkSent: Boolean(outcome.invitation && email?.sent),
    emailSent: Boolean(email?.sent),
    emailStatus: email?.status || null,
    assignedToCommittee,
  };
}

// Closes an application that was held for a manual check: it becomes "not eligible".
async function terminateCheckedApplication(applicant, { note, user }) {
  const reviewedAt = new Date();
  // The submission feedback for these answers only says they "need a manual check", so it is not reused.
  const feedback = ["Our team has checked your answers. Unfortunately, your application does not meet one or more of the requirements for this pathway."];

  const claimed = await prisma.applicant.updateMany({
    where: openForDecisionWhere(applicant),
    data: {
      status: "INELIGIBLE",
      isEligible: false,
      screeningStatus: "NOT_ELIGIBLE",
      eligibilityDetails: { ...(applicant.eligibilityDetails || {}), neededCheck: true },
      rejectionReasonCode: "NOT_ELIGIBLE",
      rejectionReason: feedback.join(" "),
      rejectionEmailStatus: "NOT_SENT",
      ...RELEASE_ACTIVE_IDENTITY,
      eligibilityReviewDecision: "TERMINATE",
      eligibilityReviewNote: note,
      eligibilityReviewedAt: reviewedAt,
      eligibilityReviewedById: user?.id || null,
      eligibilityReviewedByName: reviewerName(user),
    },
  });
  if (!claimed.count) throw reviewError(409, "This application is no longer waiting for this decision. Refresh the list.");

  const reasons = describeIneligibilityReasons(applicant);
  await prisma.applicantStatusHistory.create({
    data: {
      applicantId: applicant.id,
      status: "INELIGIBLE",
      note: [
        `Eligibility checked by ${reviewerName(user)}: application terminated (not eligible).`,
        `Staff note: ${note}`,
        reasons.length ? `Answers the system could not check:\n${reasons.map((item) => `- ${item}`).join("\n")}` : "",
      ].filter(Boolean).join("\n"),
    },
  });

  const email = await sendApplicationOutcome(
    { ...applicant, status: "INELIGIBLE", rejectionReason: feedback.join(" ") },
    { kind: "NOT_ELIGIBLE", reasonCode: "NOT_ELIGIBLE", reasons: feedback }
  );
  return {
    decision: "TERMINATE",
    status: "INELIGIBLE",
    emailSent: Boolean(email?.sent),
    emailStatus: email?.status || null,
    alreadyTold: false,
  };
}

async function terminateApplication(applicant, { note, user }) {
  if (applicant.eligibilityReviewDecision === "TERMINATE") {
    throw reviewError(409, "This application has already been terminated.");
  }
  const reviewedAt = new Date();
  // Only one decision wins if two staff act at once. (A plain "not TERMINATE" would skip NULL in SQL.)
  const claimed = await prisma.applicant.updateMany({
    where: {
      id: applicant.id,
      status: "INELIGIBLE",
      OR: [{ eligibilityReviewDecision: null }, { eligibilityReviewDecision: { not: "TERMINATE" } }],
    },
    data: {
      eligibilityReviewDecision: "TERMINATE",
      eligibilityReviewNote: note,
      eligibilityReviewedAt: reviewedAt,
      eligibilityReviewedById: user?.id || null,
      eligibilityReviewedByName: reviewerName(user),
    },
  });
  if (!claimed.count) throw reviewError(409, "This application is no longer waiting for an eligibility review. Refresh the list.");

  await prisma.applicantStatusHistory.create({
    data: {
      applicantId: applicant.id,
      status: "INELIGIBLE",
      note: `Eligibility reviewed by ${reviewerName(user)}: application terminated (not eligible confirmed).\nStaff note: ${note}`,
    },
  });

  // Applicants taken out of committee review were never told why; tell them now.
  let email = null;
  if (applicant.rejectionEmailStatus !== "SENT") {
    const reasons = String(applicant.rejectionReason || "").split(/(?<=\.)\s+(?=[A-Z])/).filter(Boolean);
    email = await sendApplicationOutcome(applicant, {
      kind: "NOT_ELIGIBLE",
      reasonCode: applicant.rejectionReasonCode || "NOT_ELIGIBLE",
      reasons: reasons.length ? reasons : ["Your application does not meet one or more of the requirements for this pathway."],
    });
  }

  return {
    decision: "TERMINATE",
    status: "INELIGIBLE",
    emailSent: Boolean(email?.sent),
    emailStatus: email ? email.status : applicant.rejectionEmailStatus,
    alreadyTold: applicant.rejectionEmailStatus === "SENT",
  };
}

async function reviewIneligibleApplicant({ applicantId, decision, note, user }) {
  const checked = validateDecision({ decision, note });
  if (checked.error) throw reviewError(400, checked.error);

  const applicant = await loadApplicantForReview(applicantId, user);
  const needsCheck = isAwaitingEligibilityCheck(applicant);
  if (applicant.status !== "INELIGIBLE" && !needsCheck) {
    throw reviewError(409, "This application is no longer waiting for this decision. Refresh the list.");
  }

  if (checked.decision === "CONTINUE") return continueApplication(applicant, { note: checked.note, user });
  return needsCheck
    ? terminateCheckedApplication(applicant, { note: checked.note, user })
    : terminateApplication(applicant, { note: checked.note, user });
}

module.exports = {
  DECISIONS,
  validateDecision,
  getContinuedStatus,
  buildContinuedEmail,
  reviewIneligibleApplicant,
};
