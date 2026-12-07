/*
 * Sends a fresh Basic IT Skills Test link to every applicant who is waiting for one but never received
 * it (for example while email was not working). Started from the Test invitations screen.
 *
 * Who gets a link: eligible Physical and Virtual Academy applicants waiting for the test, with an
 * email address, who have not started or submitted the test, and whose latest link was never sent,
 * failed, or has expired. Anyone whose link was sent and still works is left alone, and so is anyone
 * part-way through the test (a new link would stop their current one working).
 *
 * Sending runs in the background, one email at a time with a pause between them, because Gmail and
 * other mailboxes limit how many messages an account may send (a free Gmail account: about 500
 * recipients a day). Each run sends at most BULK_EMAIL_BATCH_SIZE emails and stops at once if the
 * mail server refuses the login or reports a sending limit, so nobody is skipped silently: they stay
 * on the list for the next run. Only one run happens at a time.
 */
const prisma = require("../config/prisma");
const { isSmtpConfigured } = require("./email.service");
const { createBasicSkillsTestInvitation, sendBasicSkillsTestInvitation } = require("./basicSkillsTestInvitation.service");
const { canAccessCountry } = require("../utils/countryAccess");

const TEST_PATHWAYS = ["PHYSICAL_ACADEMY", "VIRTUAL_ACADEMY"];
const RESENDABLE_STATUSES = ["PENDING", "EMAIL_FAILED", "EXPIRED", "CANCELLED"];

function getBatchSize() {
  const value = Number(process.env.BULK_EMAIL_BATCH_SIZE || 100);
  return Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), 400) : 100;
}

function getDelayMs() {
  const value = Number(process.env.BULK_EMAIL_DELAY_MS ?? 2000);
  return Number.isFinite(value) && value >= 0 ? value : 2000;
}

// Errors that mean every further email would fail too: stop rather than mark everyone failed.
const STOP_PATTERNS = [
  { pattern: /not configured/i, message: "Email is not set up on the server (SMTP settings are missing). Nothing more was sent." },
  { pattern: /\b535\b|invalid login|username and password not accepted|authentication/i, message: "The mail server refused the login. Check SMTP_USER and the app password, then try again." },
  { pattern: /daily|quota|limit exceeded|too many|rate limit|\b550[ -]5\.4\.5\b|\b421[ -]4\.7\.0\b/i, message: "The mailbox reached its sending limit. Try again tomorrow; the remaining applicants stay on the list." },
];

function getStopReason(reason) {
  const text = String(reason || "");
  return STOP_PATTERNS.find((item) => item.pattern.test(text))?.message || null;
}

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

let job = null;

function publicJob(current = job) {
  if (!current) return null;
  const { applicantIds, ...rest } = current;
  return { ...rest, remainingInRun: Math.max(0, (applicantIds?.length || 0) - current.processed) };
}

// A country admin only sees a run for their own country; super admins see every run.
function canSeeJob(user, current = job) {
  if (!current) return false;
  if (user?.role === "ADMIN") return true;
  return Boolean(current.country) && canAccessCountry(user, current.country);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runJob(current) {
  const delayMs = getDelayMs();
  try {
    for (const applicantId of current.applicantIds) {
      if (current.cancelRequested) {
        current.stoppedReason = "Stopped by staff. The remaining applicants stay on the list.";
        break;
      }

      // Re-read: the applicant may have started the test or been sent a link since the run began.
      const fresh = await findApplicantsAwaitingTestLink({ id: applicantId });
      const applicant = fresh[0];
      current.processed += 1;
      if (!applicant) {
        current.skipped += 1;
        continue;
      }

      let result;
      try {
        const invitationData = await prisma.$transaction((tx) => createBasicSkillsTestInvitation(tx, applicant));
        result = await sendBasicSkillsTestInvitation(applicant, invitationData.invitation, { delayedSend: true });
      } catch (error) {
        result = { sent: false, reason: error.message };
      }

      if (result?.sent) {
        current.sent += 1;
      } else {
        current.failed += 1;
        const stop = getStopReason(result?.reason);
        if (stop) {
          current.stoppedReason = stop;
          break;
        }
      }

      if (delayMs) await sleep(delayMs);
    }
  } catch (error) {
    console.error("Bulk test-link resend stopped:", error.message);
    current.stoppedReason = "Sending stopped because of a server error. The remaining applicants stay on the list.";
  } finally {
    current.running = false;
    current.finishedAt = new Date().toISOString();
    console.info("[bulk-test-links] finished", { sent: current.sent, failed: current.failed, skipped: current.skipped, stopped: Boolean(current.stoppedReason) });
  }
}

function startError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

/*
 * Starts a background run for the applicants in scope. Returns the run's public state.
 * country: the country the run is limited to (null = every country, super admins only).
 */
async function startBulkResend({ user, countryFilter, country }) {
  if (job?.running) {
    throw startError(409, canSeeJob(user)
      ? "Links are already being sent. Wait for this run to finish."
      : "Another country's links are being sent. Try again in a few minutes.");
  }
  if (!isSmtpConfigured()) {
    throw startError(503, "Email is not set up on the server yet (SMTP settings are missing), so no links can be sent.");
  }

  const waiting = await findApplicantsAwaitingTestLink(countryFilter);
  if (!waiting.length) throw startError(409, "Nobody is waiting for a test link.");

  const batch = waiting.slice(0, getBatchSize());
  job = {
    id: `${Date.now()}`,
    running: true,
    cancelRequested: false,
    country: country || null,
    startedAt: new Date().toISOString(),
    startedByName: String(user?.fullName || user?.email || "Staff"),
    finishedAt: null,
    totalWaiting: waiting.length,
    totalInRun: batch.length,
    processed: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    stoppedReason: null,
    applicantIds: batch.map((applicant) => applicant.id),
  };
  console.info("[bulk-test-links] started", { country: job.country, inRun: job.totalInRun, waiting: job.totalWaiting });
  // Runs after the response is sent; progress is read with getBulkResendStatus.
  setImmediate(() => runJob(job));
  return publicJob();
}

async function getBulkResendStatus({ user, countryFilter }) {
  const waiting = await findApplicantsAwaitingTestLink(countryFilter);
  return {
    waitingCount: waiting.length,
    batchSize: getBatchSize(),
    smtpConfigured: isSmtpConfigured(),
    job: canSeeJob(user) ? publicJob() : null,
    otherRunInProgress: Boolean(job?.running && !canSeeJob(user)),
  };
}

function stopBulkResend({ user }) {
  if (!job?.running || !canSeeJob(user)) throw startError(409, "No run is in progress.");
  job.cancelRequested = true;
  return publicJob();
}

// For tests only.
function resetBulkResendForTests() {
  job = null;
}

module.exports = {
  findApplicantsAwaitingTestLink,
  getStopReason,
  isLinkStillUsable,
  startBulkResend,
  getBulkResendStatus,
  stopBulkResend,
  resetBulkResendForTests,
  getJobForTests: () => job,
};
