/*
 * Sends a fresh Basic IT Skills Test link to every applicant who is waiting for one but never received
 * it (for example while email was not working). Started from the Test invitations screen.
 *
 * Who gets a link: eligible Physical and Virtual Academy applicants waiting for the test, with an
 * email address, who have not started or submitted the test, and whose latest link was never sent,
 * failed, or has expired. Anyone whose link was sent and still works is left alone, and so is anyone
 * part-way through the test (a new link would stop their current one working).
 *
 * Sending runs in the background through bulkEmailJob.service: one email at a time, in batches,
 * stopping on a login error or sending limit. Only one bulk send of any kind runs at a time.
 */
const prisma = require("../config/prisma");
const { isSmtpConfigured } = require("./email.service");
const { createBasicSkillsTestInvitation, sendBasicSkillsTestInvitation } = require("./basicSkillsTestInvitation.service");
const bulkJob = require("./bulkEmailJob.service");

const TEST_PATHWAYS = ["PHYSICAL_ACADEMY", "VIRTUAL_ACADEMY"];
const RESENDABLE_STATUSES = ["PENDING", "EMAIL_FAILED", "EXPIRED", "CANCELLED"];

function isLinkStillUsable(invitation, now = Date.now()) {
  if (!invitation) return false;
  if (!["SENT", "OPENED"].includes(invitation.status)) return false;
  return new Date(invitation.expiresAt).getTime() > now;
}

// Applicants in scope who are waiting for a test link that never reached them (or has expired).
async function findApplicantsAwaitingTestLink(countryFilter = {}, now = Date.now()) {
  const applicants = await prisma.applicant.findMany({
    where: {
      ...countryFilter,
      status: "ELIGIBLE_PENDING_SKILLS_TEST",
      isEligible: true,
      pathway: { in: TEST_PATHWAYS },
      email: { not: null },
      // Not started (a new link would stop a test in progress) and not submitted.
      skillsTestAttempts: { none: { OR: [{ status: "SUBMITTED" }, { startedAt: { not: null } }] } },
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      country: true,
      pathway: true,
      applicationReference: true,
      participantCode: true,
      createdAt: true,
      skillsTestInvitations: { orderBy: { createdAt: "desc" }, take: 1 },
    },
    orderBy: { createdAt: "asc" },
  });

  return applicants.filter((applicant) => {
    if (!String(applicant.email || "").trim()) return false;
    const latest = applicant.skillsTestInvitations[0] || null;
    if (!latest) return true;
    if (isLinkStillUsable(latest, now)) return false;
    return RESENDABLE_STATUSES.includes(latest.status) || new Date(latest.expiresAt).getTime() <= now;
  });
}

const KIND = "skills-test-links";

// Sends one applicant a fresh link, after checking they still need one.
async function sendFreshLink(applicantId) {
  // Re-read: the applicant may have started the test or been sent a link since the run began.
  const [applicant] = await findApplicantsAwaitingTestLink({ id: applicantId });
  if (!applicant) return { skipped: true };
  const invitationData = await prisma.$transaction((tx) => createBasicSkillsTestInvitation(tx, applicant));
  return sendBasicSkillsTestInvitation(applicant, invitationData.invitation, { delayedSend: true });
}

/*
 * Starts a background run for the applicants in scope. Returns the run's public state.
 * country: the country the run is limited to (null = every country, super admins only).
 */
async function startBulkResend({ user, countryFilter, country }) {
  bulkJob.assertNoRunInProgress(user);
  if (!isSmtpConfigured()) {
    throw bulkJob.jobError(503, "Email is not set up on the server yet (SMTP settings are missing), so no links can be sent.");
  }

  const waiting = await findApplicantsAwaitingTestLink(countryFilter);
  if (!waiting.length) throw bulkJob.jobError(409, "Nobody is waiting for a test link.");

  return bulkJob.startJob({
    kind: KIND,
    user,
    country,
    ids: waiting.map((applicant) => applicant.id),
    processOne: sendFreshLink,
  });
}

async function getBulkResendStatus({ user, countryFilter }) {
  const waiting = await findApplicantsAwaitingTestLink(countryFilter);
  return {
    waitingCount: waiting.length,
    smtpConfigured: isSmtpConfigured(),
    ...bulkJob.getJobStatus(user, KIND),
  };
}

function stopBulkResend({ user }) {
  return bulkJob.stopJob(user, KIND);
}

module.exports = {
  findApplicantsAwaitingTestLink,
  getStopReason: bulkJob.getStopReason,
  isLinkStillUsable,
  startBulkResend,
  getBulkResendStatus,
  stopBulkResend,
  // For tests only.
  resetBulkResendForTests: bulkJob.resetForTests,
  getJobForTests: bulkJob.getJobForTests,
};
