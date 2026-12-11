/*
 * Runs one bulk email send at a time in the background (test links, "finish your application"
 * reminders). Sharing one runner means the two kinds never send at the same moment, which keeps the
 * Sightsavers (Microsoft 365) mailbox under its sending limits (about 10,000 recipients a day and 30
 * messages a minute).
 *
 * Each run sends at most BULK_EMAIL_BATCH_SIZE emails, one at a time with BULK_EMAIL_DELAY_MS between
 * them, and stops at once if the mail server refuses the login or reports a sending limit, so nobody
 * is skipped silently: they stay on the list for the next run.
 */
const { canAccessCountry } = require("../utils/countryAccess");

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
  { pattern: /\b535\b|invalid login|username and password not accepted|authentication/i, message: "The mail server refused the login. Check the SMTP settings (user, password or OAuth2 app), then try again." },
  // Includes Microsoft 365's SubmissionQuotaExceeded, throttling, 5.7.708 and 4.3.2 replies.
  { pattern: /daily|quota|limit exceeded|too many|rate limit|throttl|SubmissionQuota|RecipientRateLimit|\b5\.7\.708\b|\b4\.3\.2\b|\b550[ -]5\.4\.5\b|\b421[ -]4\.7\.0\b/i, message: "The mailbox reached its sending limit. Try again tomorrow; the remaining people stay on the list." },
];

function getStopReason(reason) {
  const text = String(reason || "");
  return STOP_PATTERNS.find((item) => item.pattern.test(text))?.message || null;
}

let job = null;

function publicJob(current = job) {
  if (!current) return null;
  const { ids, processOne, ...rest } = current;
  return { ...rest, remainingInRun: Math.max(0, (ids?.length || 0) - current.processed) };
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
    for (const id of current.ids) {
      if (current.cancelRequested) {
        current.stoppedReason = "Stopped by staff. The remaining people stay on the list.";
        break;
      }

      let result;
      try {
        result = await current.processOne(id);
      } catch (error) {
        result = { sent: false, reason: error.message };
      }
      current.processed += 1;

      if (result?.skipped) {
        current.skipped += 1;
        continue;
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
    console.error(`Bulk email (${current.kind}) stopped:`, error.message);
    current.stoppedReason = "Sending stopped because of a server error. The remaining people stay on the list.";
  } finally {
    current.running = false;
    current.finishedAt = new Date().toISOString();
    console.info(`[bulk-email:${current.kind}] finished`, { sent: current.sent, failed: current.failed, skipped: current.skipped, stopped: Boolean(current.stoppedReason) });
  }
}

function jobError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function assertNoRunInProgress(user) {
  if (!job?.running) return;
  throw jobError(409, canSeeJob(user)
    ? "Emails are already being sent. Wait for this run to finish."
    : "Another country's emails are being sent. Try again in a few minutes.");
}

/*
 * Starts a background run. ids: everyone waiting, oldest first; the first batch is sent.
 * processOne(id) re-checks the person and returns { sent }, { sent: false, reason } or { skipped: true }.
 */
function startJob({ kind, user, country, ids, processOne }) {
  assertNoRunInProgress(user);
  const batch = ids.slice(0, getBatchSize());
  job = {
    id: `${Date.now()}`,
    kind,
    running: true,
    cancelRequested: false,
    country: country || null,
    startedAt: new Date().toISOString(),
    startedByName: String(user?.fullName || user?.email || "Staff"),
    finishedAt: null,
    totalWaiting: ids.length,
    totalInRun: batch.length,
    processed: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    stoppedReason: null,
    ids: batch,
    processOne,
  };
  console.info(`[bulk-email:${kind}] started`, { country: job.country, inRun: job.totalInRun, waiting: job.totalWaiting });
  // Runs after the response is sent; progress is read with getJobStatus.
  const current = job;
  setImmediate(() => runJob(current));
  return publicJob();
}

// The latest run of this kind the user may see, and whether some other run is sending right now.
function getJobStatus(user, kind) {
  const visible = Boolean(job && job.kind === kind && canSeeJob(user));
  return {
    batchSize: getBatchSize(),
    job: visible ? publicJob() : null,
    otherRunInProgress: Boolean(job?.running && !visible),
  };
}

function stopJob(user, kind) {
  if (!job?.running || job.kind !== kind || !canSeeJob(user)) throw jobError(409, "No run is in progress.");
  job.cancelRequested = true;
  return publicJob();
}

// Whether a staff bulk send is running now (the automatic reminders wait for it to finish).
function isRunInProgress() {
  return Boolean(job?.running);
}

module.exports = {
  isRunInProgress,
  getBatchSize,
  getDelayMs,
  getStopReason,
  assertNoRunInProgress,
  jobError,
  startJob,
  getJobStatus,
  stopJob,
  // For tests only.
  resetForTests: () => { job = null; },
  getJobForTests: () => job,
};
