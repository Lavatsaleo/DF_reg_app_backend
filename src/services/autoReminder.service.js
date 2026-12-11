/*
 * Automatic reminder emails, at most one every 24 hours per person, for:
 *   1. the Basic IT Skills Test: a test link was sent and still works, and the test is not submitted;
 *   2. the participant registration: a registration link was sent and still works, and the form is not
 *      submitted;
 *   3. an unfinished application: saved but not submitted (bulkDraftReminder.service decides who).
 *
 * Mail goes out through the same Sightsavers (Microsoft 365) mailbox as the 6-digit codes. Microsoft
 * allows about 10,000 recipients a day and 30 messages a minute per mailbox; past either, every email
 * fails or is delayed, codes included. So reminders:
 *   - stop at AUTO_REMINDER_DAILY_LIMIT a day (default 1000; every kind of reminder counts, including
 *     those staff send), leaving the rest of the day's sending for codes and other emails;
 *   - go out one at a time, AUTO_REMINDER_DELAY_MS apart (default 3 seconds: 20 a minute), leaving
 *     room within the per-minute limit for codes sent at the same time;
 *   - stop for 12 hours as soon as the mail server reports a sending limit or refuses the login;
 *   - wait while a staff bulk send is running;
 *   - stop for a person after AUTO_REMINDER_MAX_PER_PERSON reminders of a kind (default 14; 0 = no
 *     limit), because repeated unread email gets the mailbox marked as spam, and then codes land in spam;
 *   - are sent only between AUTO_REMINDER_HOURS_UTC (default 6-18 UTC: 9am to 9pm in Kenya, 7am to
 *     7pm in Nigeria and Ghana).
 * Tests come first (their links expire soonest), then registrations, then unfinished applications.
 *
 * Turn off with AUTO_REMINDERS_ENABLED=false. One API instance is assumed (like the rate limits);
 * each person is claimed before sending, so two runs never email the same person twice.
 */
const prisma = require("../config/prisma");
const { sendEmail, isSmtpConfigured } = require("./email.service");
const { escapeHtml } = require("../utils/html");
const { generateSecureToken, hashToken } = require("../utils/tokenUtils");
const bulkJob = require("./bulkEmailJob.service");
const draftReminders = require("./bulkDraftReminder.service");
const { buildParticipantRegistrationUrl } = require("./participantRegistrationInvitation.service");

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const CHECK_EVERY_MS = HOUR_MS;
const PAUSE_AFTER_LIMIT_MS = 12 * HOUR_MS;
// A link must still work for at least this long to be worth a reminder.
const MIN_TIME_LEFT_MS = 2 * HOUR_MS;
const TEST_PATHWAYS = ["PHYSICAL_ACADEMY", "VIRTUAL_ACADEMY"];
const ENDED_STATUSES = ["INELIGIBLE", "REJECTED_BY_REVIEW_COMMITTEE"];

function isEnabled() {
  return String(process.env.AUTO_REMINDERS_ENABLED ?? "true").toLowerCase() !== "false";
}

function readNumber(name, fallback, { min = 0, max = Infinity } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= min ? Math.min(Math.floor(value), max) : fallback;
}

function getDailyLimit() {
  return readNumber("AUTO_REMINDER_DAILY_LIMIT", 1000, { min: 0, max: 9000 });
}

// 0 means no limit.
function getMaxPerPerson() {
  return readNumber("AUTO_REMINDER_MAX_PER_PERSON", 14, { min: 0, max: 1000 });
}

function getSendingHours() {
  const match = String(process.env.AUTO_REMINDER_HOURS_UTC || "6-18").match(/^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/);
  const start = match ? Number(match[1]) : 6;
  const end = match ? Number(match[2]) : 18;
  return start <= 23 && end <= 24 && start < end ? { start, end } : { start: 6, end: 18 };
}

function isWithinSendingHours(now = Date.now()) {
  const { start, end } = getSendingHours();
  const hour = new Date(now).getUTCHours();
  return hour >= start && hour < end;
}

function belowPersonLimit(count) {
  const max = getMaxPerPerson();
  return !max || Number(count || 0) < max;
}

function remindedOverADayAgo(now) {
  return { OR: [{ reminderSentAt: null }, { reminderSentAt: { lte: new Date(now - DAY_MS) } }] };
}

function formatDate(date) {
  return new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function firstNameOf(applicant) {
  return String(applicant?.firstName || "").trim().slice(0, 80);
}

function buildEmail({ firstName, subject, lines, steps, buttonLabel, link, footer }) {
  const text = [
    `Dear ${firstName || "applicant"},`,
    "",
    ...lines.flatMap((line) => [line, ""]),
    ...(steps.length ? ["What to do:", ...steps.map((step, index) => `${index + 1}. ${step}`), ""] : []),
    link,
    "",
    ...footer.flatMap((line) => [line]),
    "",
    "Digital Futures programme team",
  ].join("\n");
  const html = `
    <p>Dear ${escapeHtml(firstName || "applicant")},</p>
    ${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}
    ${steps.length ? `<p><strong>What to do:</strong></p><ol>${steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol>` : ""}
    <p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#403a60;color:#ffffff;text-decoration:none;border-radius:4px;font-weight:600">${escapeHtml(buttonLabel)}</a></p>
    <p>Or copy this link into your browser: ${escapeHtml(link)}</p>
    ${footer.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}
    <p>Digital Futures programme team</p>
  `;
  return { subject, text, html };
}

function buildTestReminderEmail({ applicant, invitationUrl, expiresAt, started }) {
  return buildEmail({
    firstName: firstNameOf(applicant),
    subject: "Reminder: complete your Digital Futures Basic IT Skills Test",
    lines: [
      started
        ? "You started the Digital Futures Basic IT Skills Test but have not finished it yet. Your answers so far are saved."
        : "You have not taken the Digital Futures Basic IT Skills Test yet. It is the next step in your application.",
      `Your test link works until ${formatDate(expiresAt)}. Please ${started ? "finish" : "take"} the test before then.`,
    ],
    steps: [
      "Open the link below, on a phone or computer with a steady internet connection.",
      started ? "Continue from where you stopped and submit your answers." : "Start the test when you are ready, answer every question and submit.",
    ],
    buttonLabel: started ? "Continue the test" : "Take the test",
    link: invitationUrl,
    footer: ["This link is personal to you. Please do not share it.", "If you have already finished the test, you can ignore this email."],
  });
}

function buildRegistrationReminderEmail({ applicant, invitationUrl, expiresAt, started, newLink }) {
  return buildEmail({
    firstName: firstNameOf(applicant),
    subject: "Reminder: complete your Digital Futures participant registration",
    lines: [
      started
        ? "You started your Digital Futures Participant Registration & Baseline Survey but have not submitted it yet. Your answers are saved."
        : "You have been selected for Digital Futures, and your Participant Registration & Baseline Survey is not finished yet.",
      `Please complete it by ${formatDate(expiresAt)} to keep your place.`,
      ...(newLink ? ["Please use the link in this email: it replaces the link we sent before. Anything you have already filled in is kept."] : []),
    ],
    steps: [
      "Open the link below.",
      "We email you a 6-digit code. Enter it to open your form. If it does not arrive within a few minutes, check your spam or junk folder, then ask for a new code.",
      "Complete the form and submit it.",
    ],
    buttonLabel: "Complete my registration",
    link: invitationUrl,
    footer: ["This link is personal to you. Please do not share it.", "If you have already submitted your registration, you can ignore this email."],
  });
}

/*
 * Claims a person for a reminder: sets the reminder date only if they are still due (stillDue: the
 * conditions that must still hold, e.g. not submitted since the list was made), so no other run
 * emails them too. Returns the previous date (to put back if the email fails), or false if not due.
 */
async function claim(model, row, now, stillDue = {}) {
  const result = await prisma[model].updateMany({
    where: { id: row.id, AND: [remindedOverADayAgo(now), stillDue] },
    data: { reminderSentAt: new Date(now) },
  });
  return result.count === 1 ? { previous: row.reminderSentAt || null } : false;
}

async function release(model, row, previous) {
  await prisma[model].update({ where: { id: row.id }, data: { reminderSentAt: previous } }).catch(() => {});
}

async function sendClaimed({ model, row, message, to, now, stillDue = {}, extraData = {} }) {
  const claimed = await claim(model, row, now, stillDue);
  if (!claimed) return { skipped: true };
  let result;
  try {
    result = await sendEmail({ to, ...message });
  } catch (error) {
    result = { sent: false, reason: error.code || error.message };
  }
  if (result?.sent) {
    await prisma[model].update({ where: { id: row.id }, data: { reminderCount: { increment: 1 }, ...extraData } });
  } else {
    await release(model, row, claimed.previous);
  }
  return result || { sent: false };
}

// People due a test reminder: a working link sent over a day ago, test not submitted.
async function findTestReminders(now = Date.now()) {
  const rows = await prisma.basicSkillsTestInvitation.findMany({
    where: {
      status: { in: ["SENT", "OPENED"] },
      invitationUrl: { not: null },
      sentAt: { lte: new Date(now - DAY_MS) },
      expiresAt: { gt: new Date(now + MIN_TIME_LEFT_MS) },
      ...remindedOverADayAgo(now),
      applicant: {
        status: "ELIGIBLE_PENDING_SKILLS_TEST",
        pathway: { in: TEST_PATHWAYS },
        email: { not: null },
        skillsTestAttempts: { none: { status: "SUBMITTED" } },
      },
    },
    select: {
      id: true,
      invitationUrl: true,
      expiresAt: true,
      reminderSentAt: true,
      reminderCount: true,
      applicant: { select: { id: true, firstName: true, email: true } },
      attempts: { select: { startedAt: true }, take: 1 },
    },
    orderBy: { expiresAt: "asc" },
  });
  return rows.filter((row) => String(row.applicant?.email || "").trim() && belowPersonLimit(row.reminderCount));
}

async function sendTestReminder(row, now = Date.now()) {
  const message = buildTestReminderEmail({
    applicant: row.applicant,
    invitationUrl: row.invitationUrl,
    expiresAt: row.expiresAt,
    started: Boolean(row.attempts?.[0]?.startedAt),
  });
  return sendClaimed({
    model: "basicSkillsTestInvitation",
    row,
    message,
    to: row.applicant.email,
    now,
    stillDue: { status: { in: ["SENT", "OPENED"] }, expiresAt: { gt: new Date(now) } },
  });
}

// People due a registration reminder: a working link sent over a day ago, nothing saved in the last
// day, and the registration not submitted.
async function findRegistrationReminders(now = Date.now()) {
  const dayAgo = new Date(now - DAY_MS);
  const rows = await prisma.participantRegistrationInvitation.findMany({
    where: {
      status: { in: ["SENT", "OPENED"] },
      sentAt: { lte: dayAgo },
      expiresAt: { gt: new Date(now + MIN_TIME_LEFT_MS) },
      AND: [
        remindedOverADayAgo(now),
        { OR: [{ draftSavedAt: null }, { draftSavedAt: { lte: dayAgo } }] },
      ],
      applicant: {
        email: { not: null },
        status: { notIn: ENDED_STATUSES },
        participantRegistrationInvitations: { none: { status: "SUBMITTED" } },
      },
    },
    select: {
      id: true,
      invitationUrl: true,
      expiresAt: true,
      draftSavedAt: true,
      accessSessionExpiresAt: true,
      reminderSentAt: true,
      reminderCount: true,
      applicant: { select: { id: true, firstName: true, email: true } },
    },
    orderBy: { expiresAt: "asc" },
  });
  return rows.filter((row) => {
    if (!String(row.applicant?.email || "").trim() || !belowPersonLimit(row.reminderCount)) return false;
    // An older invitation without a stored link gets a new link, but not while the form is open somewhere.
    if (!row.invitationUrl && row.accessSessionExpiresAt && new Date(row.accessSessionExpiresAt).getTime() > now) return false;
    return true;
  });
}

async function sendRegistrationReminder(row, now = Date.now()) {
  let invitationUrl = row.invitationUrl;
  let extraData = {};
  if (!invitationUrl) {
    // Invitations made before links were stored: the same invitation (and its saved answers) gets a
    // new link, which replaces the old one only once the email has gone.
    const rawToken = generateSecureToken();
    invitationUrl = buildParticipantRegistrationUrl(rawToken);
    extraData = { tokenHash: hashToken(rawToken), invitationUrl };
  }
  const message = buildRegistrationReminderEmail({
    applicant: row.applicant,
    invitationUrl,
    expiresAt: row.expiresAt,
    started: Boolean(row.draftSavedAt),
    newLink: !row.invitationUrl,
  });
  return sendClaimed({
    model: "participantRegistrationInvitation",
    row,
    message,
    to: row.applicant.email,
    now,
    stillDue: {
      status: { in: ["SENT", "OPENED"] },
      expiresAt: { gt: new Date(now) },
      // The link only changes if they have not opened the form since the list was made.
      ...(row.invitationUrl ? {} : { OR: [{ accessSessionExpiresAt: null }, { accessSessionExpiresAt: { lte: new Date(now) } }] }),
    },
    extraData,
  });
}

async function findDraftReminders(now = Date.now()) {
  const drafts = await draftReminders.findDraftsAwaitingReminder(null, { now });
  return drafts.filter((draft) => belowPersonLimit(draft.reminderCount));
}

async function sendDraftReminder(draft, now = Date.now()) {
  // Claimed like the others, so a staff "Remind" run at the same moment skips them.
  return sendClaimed({
    model: "registrationDraft",
    row: draft,
    message: draftReminders.buildReminderEmail(draft),
    to: draft.email,
    now,
    stillDue: { status: "INCOMPLETE", lastSavedAt: { lte: new Date(now - DAY_MS) } },
  });
}

// Reminders of every kind (automatic and by staff) sent in the last 24 hours.
async function countSentInLastDay(now = Date.now()) {
  const where = { reminderSentAt: { gt: new Date(now - DAY_MS) } };
  const [drafts, tests, registrations] = await Promise.all([
    prisma.registrationDraft.count({ where }),
    prisma.basicSkillsTestInvitation.count({ where }),
    prisma.participantRegistrationInvitation.count({ where }),
  ]);
  return drafts + tests + registrations;
}

const state = { running: false, pausedUntil: 0, lastRun: null };

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/*
 * One run: sends what is due, within today's limit. Returns a summary (also logged).
 * Safe to call at any time; does nothing outside sending hours, while paused, or while another run
 * or a staff bulk send is going.
 */
async function runAutoReminders({ now = Date.now(), ignoreHours = false } = {}) {
  const summary = { sent: 0, failed: 0, skipped: 0, byKind: { test: 0, registration: 0, application: 0 }, reason: null };
  if (!isEnabled()) return { ...summary, reason: "disabled" };
  if (!isSmtpConfigured()) return { ...summary, reason: "smtp-not-configured" };
  if (!ignoreHours && !isWithinSendingHours(now)) return { ...summary, reason: "outside-sending-hours" };
  if (state.pausedUntil > now) return { ...summary, reason: "paused-after-mail-limit" };
  if (state.running) return { ...summary, reason: "already-running" };
  if (bulkJob.isRunInProgress()) return { ...summary, reason: "staff-bulk-send-running" };

  state.running = true;
  try {
    let budget = getDailyLimit() - (await countSentInLastDay(now));
    if (budget <= 0) return { ...summary, reason: "daily-limit-reached" };

    const delayMs = readNumber("AUTO_REMINDER_DELAY_MS", 3000, { min: 0, max: 60000 });
    // The time of each send, counted from the run's start time.
    const startedAt = Date.now();
    const clock = () => now + (Date.now() - startedAt);
    const queues = [
      ["test", await findTestReminders(now), sendTestReminder],
      ["registration", await findRegistrationReminders(now), sendRegistrationReminder],
      ["application", await findDraftReminders(now), sendDraftReminder],
    ];

    for (const [kind, rows, send] of queues) {
      for (const row of rows) {
        if (budget <= 0) { summary.reason = "daily-limit-reached"; return summary; }
        if (bulkJob.isRunInProgress()) { summary.reason = "staff-bulk-send-running"; return summary; }
        let result;
        try {
          result = await send(row, clock());
        } catch (error) {
          result = { sent: false, reason: error.message };
        }
        if (result?.skipped) { summary.skipped += 1; continue; }
        if (result?.sent) {
          summary.sent += 1;
          summary.byKind[kind] += 1;
          budget -= 1;
        } else {
          summary.failed += 1;
          const stop = bulkJob.getStopReason(result?.reason);
          if (stop) {
            state.pausedUntil = clock() + PAUSE_AFTER_LIMIT_MS;
            summary.reason = "mail-limit-or-login-error";
            console.warn("[auto-reminders] paused for 12 hours:", stop);
            return summary;
          }
        }
        if (delayMs) await sleep(delayMs);
      }
    }
    return summary;
  } finally {
    state.running = false;
    state.lastRun = { at: new Date(now).toISOString(), ...summary };
    if (summary.sent || summary.failed) console.info("[auto-reminders] run finished", summary);
  }
}

function scheduleAutoReminders() {
  if (!isEnabled()) {
    console.info("[auto-reminders] off (AUTO_REMINDERS_ENABLED=false).");
    return;
  }
  const run = () => runAutoReminders().catch((error) => {
    state.running = false;
    console.warn("[auto-reminders] run failed:", error.message);
  });
  // First run a few minutes after start-up, so a restart loop cannot send in bursts.
  setTimeout(run, 5 * 60 * 1000).unref();
  setInterval(run, CHECK_EVERY_MS).unref();
}

module.exports = {
  scheduleAutoReminders,
  runAutoReminders,
  findTestReminders,
  findRegistrationReminders,
  findDraftReminders,
  buildTestReminderEmail,
  buildRegistrationReminderEmail,
  isWithinSendingHours,
  getDailyLimit,
  getMaxPerPerson,
  // Exported for tests.
  resetForTests: () => { state.running = false; state.pausedUntil = 0; state.lastRun = null; },
  getStateForTests: () => state,
};
