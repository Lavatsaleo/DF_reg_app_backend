const prisma = require("../config/prisma");
const { sendEmail } = require("./email.service");
const { generateSecureToken, hashToken } = require("../utils/tokenUtils");
const {
  BASIC_SKILLS_TEST_BLUEPRINT,
  BASIC_SKILLS_TEST_INVITE_EXPIRY_DAYS,
  BASIC_SKILLS_TEST_LENGTH,
  BASIC_SKILLS_TEST_REQUESTED_LINK_EXPIRY_HOURS,
  BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS,
} = require("../data/basicSkillsTestQuestions");

// Programme policy: a link works for 3 days, or 24 hours for the one new link an applicant may ask
// for. The email states this, so it is not read from .env.
function getInviteExpiryDate({ requestedByApplicant = false } = {}) {
  const hours = requestedByApplicant
    ? BASIC_SKILLS_TEST_REQUESTED_LINK_EXPIRY_HOURS
    : BASIC_SKILLS_TEST_INVITE_EXPIRY_DAYS * 24;
  return new Date(Date.now() + hours * 60 * 60 * 1000);
}

function describeValidity(requestedByApplicant) {
  return requestedByApplicant
    ? `${BASIC_SKILLS_TEST_REQUESTED_LINK_EXPIRY_HOURS} hours`
    : `${BASIC_SKILLS_TEST_INVITE_EXPIRY_DAYS} days`;
}

function buildFrontendTestUrl(rawToken) {
  const baseUrl = (process.env.FRONTEND_BASE_URL || "http://localhost:5173").replace(/\/$/, "");
  return `${baseUrl}/basic-skills-test/${encodeURIComponent(rawToken)}`;
}

// Names are typed by applicants, so they must not be able to inject markup or links into the email.
function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Sent instead of the usual opening when staff reviewed a "not eligible" result and continued the application.
const AFTER_REVIEW_LINES = [
  "Our team has looked at your application again. After this review, you are eligible to continue your application.",
  "Please ignore the earlier email that said your application could not go forward.",
  "The next step is the Basic IT Skills Test.",
];

// For an application held for a manual check: the applicant was never told it could not go forward.
const AFTER_CHECK_LINES = [
  "Our team has checked your application. You are eligible to continue your application.",
  "The next step is the Basic IT Skills Test.",
];

// Added to links sent late in bulk (for example after an email outage).
const DELAYED_SEND_LINE = "We are sorry this email is late: a technical problem stopped us sending it earlier. Your new link below works for the full time shown.";

// Added to links sent again after the test would not open (the question bank was missing on the server).
// Worded so it also reads correctly for anyone who had not tried their link yet.
const RESENT_AFTER_PROBLEM_LINE = "If your earlier test link did not open for you, we are sorry: a technical problem stopped the test from loading. It is fixed now. Please use the new link below, as your earlier link no longer works.";

function buildInviteEmail({ applicant, invitationUrl, expiresAt, requestedByApplicant = false, afterEligibilityReview = false, afterEligibilityCheck = false, delayedSend = false, resentAfterProblem = false }) {
  const fullName = `${applicant.firstName || ""} ${applicant.lastName || ""}`.trim() || "Applicant";
  // With a 24-hour link the time matters too. Times are in UTC, so the email says so.
  const expiryText = requestedByApplicant
    ? `${expiresAt.toLocaleString("en-GB", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} (UTC)`
    : expiresAt.toLocaleDateString("en-GB", { year: "numeric", month: "long", day: "2-digit" });

  const validity = describeValidity(requestedByApplicant);
  const minutes = Math.round(BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS / 60);
  const parts = BASIC_SKILLS_TEST_BLUEPRINT.length;
  const expirySentence = `This link expires in ${validity}, on ${expiryText}. Please start and finish the test before then.`;
  const replacementNote = requestedByApplicant
    ? "This is the new link you asked for. It replaces your earlier link, and you cannot ask for another one, so please complete the test before it expires."
    : `If this link expires before you finish, you can ask for one new link from the application status page. That link works for ${BASIC_SKILLS_TEST_REQUESTED_LINK_EXPIRY_HOURS} hours, and you can only ask once.`;
  const aboutTest = [
    `The test has ${BASIC_SKILLS_TEST_LENGTH} questions in ${parts} parts, and you have ${minutes} minutes in total.`,
    "The timer starts when you press Start. After each part you can take a break: the timer stops until you continue.",
    "If the time runs out, the test ends and the answers you have given are submitted.",
  ];

  const subject = afterEligibilityReview || afterEligibilityCheck
    ? `Good news: you can continue your Digital Futures application (test link expires in ${validity})`
    : requestedByApplicant
      ? `Your new Basic IT Skills Test link: it expires in ${validity}`
      : `Basic IT Skills Test: your link expires in ${validity}`;
  const openingLines = [
    ...(afterEligibilityCheck
      ? AFTER_CHECK_LINES
      : afterEligibilityReview
      ? AFTER_REVIEW_LINES
      : [
        "Thank you for applying to the Digital Futures registration portal.",
        "You have passed the initial eligibility screening and are invited to complete the Basic IT Skills Test.",
      ]),
    ...(resentAfterProblem ? [RESENT_AFTER_PROBLEM_LINE] : delayedSend ? [DELAYED_SEND_LINE] : []),
  ];
  const text = [
    `Dear ${fullName},`,
    "",
    ...openingLines,
    "",
    `Application reference: ${applicant.applicationReference}`,
    `Participant code: ${applicant.participantCode || "Pending"}`,
    "",
    `Open your test using this link: ${invitationUrl}`,
    expirySentence,
    "The link can only be used for this application and the test can only be submitted once.",
    replacementNote,
    "",
    ...aboutTest,
    "",
    "After you submit the test, the review committee will review your registration details, uploaded documents, and test result together.",
    "",
    "Regards,",
    "Digital Futures Registration Team",
  ].join("\n");

  const html = `
    <p>Dear ${escapeHtml(fullName)},</p>
    ${openingLines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}
    <p><strong>Application reference:</strong> ${escapeHtml(applicant.applicationReference)}<br />
    <strong>Participant code:</strong> ${escapeHtml(applicant.participantCode || "Pending")}</p>
    <p><a href="${escapeHtml(invitationUrl)}">Open your Basic IT Skills Test</a></p>
    <p><strong>This link expires in ${validity}, on ${expiryText}.</strong> Please start and finish the test before then. The link can only be used for this application and the test can only be submitted once.</p>
    <p>${escapeHtml(replacementNote)}</p>
    <p>${aboutTest.map(escapeHtml).join(" ")}</p>
    <p>After you submit the test, the review committee will review your registration details, uploaded documents, and test result together.</p>
    <p>Regards,<br />Digital Futures Registration Team</p>
  `;

  return { subject, text, html };
}

async function createBasicSkillsTestInvitation(tx, applicant, { requestedByApplicant = false } = {}) {
  const rawToken = generateSecureToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = getInviteExpiryDate({ requestedByApplicant });
  const invitationUrl = buildFrontendTestUrl(rawToken);

  // Only the newest link should work, e.g. after staff correct a mistyped email address.
  await tx.basicSkillsTestInvitation.updateMany({
    where: {
      applicantId: applicant.id,
      status: { in: ["PENDING", "SENT", "EMAIL_FAILED", "OPENED"] },
    },
    data: { status: "CANCELLED" },
  });

  const invitation = await tx.basicSkillsTestInvitation.create({
    data: {
      applicantId: applicant.id,
      tokenHash,
      emailTo: applicant.email || null,
      invitationUrl,
      expiresAt,
      status: "PENDING",
      requestedByApplicant,
    },
  });

  return {
    rawToken,
    invitationUrl,
    invitation,
  };
}

async function sendBasicSkillsTestInvitation(applicant, invitation, { afterEligibilityReview = false, afterEligibilityCheck = false, delayedSend = false, resentAfterProblem = false } = {}) {
  if (!invitation) return null;

  const emailContent = buildInviteEmail({
    applicant,
    invitationUrl: invitation.invitationUrl,
    expiresAt: invitation.expiresAt,
    requestedByApplicant: Boolean(invitation.requestedByApplicant),
    afterEligibilityReview,
    afterEligibilityCheck,
    delayedSend,
    resentAfterProblem,
  });

  try {
    const result = await sendEmail({
      to: applicant.email,
      ...emailContent,
    });

    const status = result.sent ? "SENT" : "EMAIL_FAILED";

    await prisma.basicSkillsTestInvitation.update({
      where: { id: invitation.id },
      data: {
        status,
        sentAt: result.sent ? new Date() : null,
        emailError: result.reason || null,
      },
    });

    return {
      sent: result.sent,
      status,
      reason: result.reason || null,
    };
  } catch (error) {
    await prisma.basicSkillsTestInvitation.update({
      where: { id: invitation.id },
      data: {
        status: "EMAIL_FAILED",
        emailError: error.message,
      },
    });

    return {
      sent: false,
      status: "EMAIL_FAILED",
      reason: error.message,
    };
  }
}

// options: how the link is made (requestedByApplicant); emailOptions: extra wording for the email.
async function createAndSendBasicSkillsTestInvitation(applicant, options = {}, emailOptions = {}) {
  const invitationData = await prisma.$transaction(async (tx) =>
    createBasicSkillsTestInvitation(tx, applicant, options)
  );

  const emailResult = await sendBasicSkillsTestInvitation(
    applicant,
    invitationData.invitation,
    emailOptions
  );

  return {
    ...invitationData,
    emailResult,
  };
}

module.exports = {
  buildFrontendTestUrl,
  buildInviteEmail,
  createBasicSkillsTestInvitation,
  createAndSendBasicSkillsTestInvitation,
  sendBasicSkillsTestInvitation,
};
