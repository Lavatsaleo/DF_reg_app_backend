/*
 * "Finish your application" reminders for people who saved an application but did not submit it,
 * for example because the code to continue never reached them while email was not working.
 * Started from the committee workspace by super admins and country admins.
 *
 * Who is reminded: unfinished applications with an email address, in a country that is open, not
 * saved in the last few hours (the person may be filling it in now), not reminded in the last
 * REMIND_AGAIN_DAYS days, and where the person has not already submitted an application another way.
 *
 * The email does not contain a code (a code lasts 10 minutes). It links to "Continue my application"
 * with the saved application's reference filled in; the person asks for a code there and it arrives
 * at once now that email works. Sending runs through bulkEmailJob.service, one email at a time.
 */
const prisma = require("../config/prisma");
const { sendEmail, isSmtpConfigured } = require("./email.service");
const { retentionDays } = require("./draftRetention.service");
const { isCountryOpen } = require("../data/countryAvailability");
const { escapeHtml } = require("../utils/html");
const bulkJob = require("./bulkEmailJob.service");

const KIND = "draft-reminders";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const REMIND_AGAIN_DAYS = 7;
const RECENTLY_SAVED_HOURS = 3;
const PATHWAY_TITLES = {
  PHYSICAL_ACADEMY: "Physical Academy",
  VIRTUAL_ACADEMY: "Virtual Academy",
  DIGITAL_ENTREPRENEURSHIP: "Digital Entrepreneurship",
};

function draftCountry(draft) {
  const value = draft?.answers && typeof draft.answers === "object" ? draft.answers.COUNTRY : null;
  return typeof value === "string" ? value.trim() : "";
}

// Where an unfinished application stands for reminders. Only "ready" ones are in a bulk run.
const REMINDER_STATES = {
  ready: "Will get the next reminder",
  "no-email": "No email address",
  "country-closed": "Country not open yet",
  "already-applied": "Already applied another way",
  "saved-recently": "Saved in the last few hours",
  "reminded-recently": "Reminded in the last 7 days",
};

function reminderState(draft, now = Date.now()) {
  if (!String(draft.email || "").trim() || !draft.normalizedEmail) return "no-email";
  if (!isCountryOpen(draftCountry(draft))) return "country-closed";
  if (draft.alreadyApplied) return "already-applied";
  if (new Date(draft.lastSavedAt).getTime() >= now - RECENTLY_SAVED_HOURS * HOUR_MS) return "saved-recently";
  if (draft.reminderSentAt && new Date(draft.reminderSentAt).getTime() >= now - REMIND_AGAIN_DAYS * DAY_MS) return "reminded-recently";
  return "ready";
}

/*
 * Every unfinished application in scope, each marked alreadyApplied when the person has submitted an
 * application another way (same email, phone or ID number on an active application).
 * country: limit to one country (null = every country, super admins only).
 */
async function loadIncompleteDrafts(country = null, { id, draftReference } = {}) {
  const drafts = await prisma.registrationDraft.findMany({
    where: {
      ...(id ? { id } : {}),
      ...(draftReference ? { draftReference } : {}),
      status: "INCOMPLETE",
    },
    select: {
      id: true,
      draftReference: true,
      pathway: true,
      email: true,
      contactNumber: true,
      normalizedEmail: true,
      normalizedContactNumber: true,
      normalizedNationalId: true,
      answers: true,
      completionPercent: true,
      lastSavedAt: true,
      reminderSentAt: true,
      createdAt: true,
      submitFailedAt: true,
      submitFailureReason: true,
      submitFailureCount: true,
    },
    orderBy: { lastSavedAt: "asc" },
  });

  const inScope = drafts.filter((draft) =>
    !country || draftCountry(draft).toLowerCase() === String(country).toLowerCase()
  );
  if (!inScope.length) return [];

  const emails = inScope.map((draft) => draft.normalizedEmail).filter(Boolean);
  const phones = inScope.map((draft) => draft.normalizedContactNumber).filter(Boolean);
  const ids = inScope.map((draft) => draft.normalizedNationalId).filter(Boolean);
  const conditions = [
    ...(emails.length ? [{ activeEmailKey: { in: emails } }] : []),
    ...(phones.length ? [{ activePhoneKey: { in: phones } }] : []),
    ...(ids.length ? [{ activeNationalIdKey: { in: ids } }] : []),
  ];
  const active = conditions.length
    ? await prisma.applicant.findMany({
        where: { OR: conditions },
        select: { activeEmailKey: true, activePhoneKey: true, activeNationalIdKey: true },
      })
    : [];
  const taken = new Set(active.flatMap((row) => [row.activeEmailKey, row.activePhoneKey, row.activeNationalIdKey]).filter(Boolean));

  return inScope.map((draft) => ({
    ...draft,
    alreadyApplied: [draft.normalizedEmail, draft.normalizedContactNumber, draft.normalizedNationalId].some((key) => key && taken.has(key)),
  }));
}

// Unfinished applications in scope that should get the next bulk reminder.
async function findDraftsAwaitingReminder(country = null, { id, now = Date.now() } = {}) {
  const drafts = await loadIncompleteDrafts(country, { id });
  return drafts.filter((draft) => reminderState(draft, now) === "ready");
}

const LIST_LIMIT = 2000;

// The unfinished applications staff see in the list, newest saved first, with where each stands.
async function listIncompleteApplications(country = null, { now = Date.now() } = {}) {
  const drafts = await loadIncompleteDrafts(country);
  const rows = drafts
    .map((draft) => {
      const answers = draft.answers && typeof draft.answers === "object" ? draft.answers : {};
      const state = reminderState(draft, now);
      return {
        draftReference: draft.draftReference,
        firstName: String(answers.FIRST_NAME || "").trim().slice(0, 80),
        lastName: String(answers.LAST_NAME || "").trim().slice(0, 80),
        email: draft.email || "",
        contactNumber: draft.contactNumber || String(answers.CONTACT_NUMBER || "").trim(),
        country: draftCountry(draft),
        pathway: draft.pathway,
        completionPercent: draft.completionPercent || 0,
        startedAt: draft.createdAt,
        lastSavedAt: draft.lastSavedAt,
        reminderSentAt: draft.reminderSentAt,
        reminderState: state,
        reminderStateLabel: REMINDER_STATES[state],
        // Tried to submit and it failed: they are stuck at the last step.
        submitFailure: draft.submitFailureCount > 0
          ? { at: draft.submitFailedAt, reason: draft.submitFailureReason, count: draft.submitFailureCount }
          : null,
        // Staff may send one now unless there is nowhere to send it or nothing left to finish.
        canRemind: !["no-email", "already-applied", "country-closed"].includes(state),
      };
    })
    .sort((a, b) => new Date(b.lastSavedAt) - new Date(a.lastSavedAt));
  return { total: rows.length, limit: LIST_LIMIT, rows: rows.slice(0, LIST_LIMIT) };
}

// One unfinished application in scope, with where it stands for reminders (null if not found).
async function getIncompleteDraft(draftReference, country = null, { now = Date.now() } = {}) {
  const reference = String(draftReference || "").trim().toUpperCase();
  if (!reference) return null;
  const [draft] = await loadIncompleteDrafts(country, { draftReference: reference });
  if (!draft) return null;
  const state = reminderState(draft, now);
  return {
    ...draft,
    country: draftCountry(draft),
    reminderState: state,
    reminderStateLabel: REMINDER_STATES[state],
    canRemind: !["no-email", "already-applied", "country-closed"].includes(state),
  };
}

function formatDate(date) {
  return new Date(date).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function buildReminderEmail(draft) {
  const baseUrl = (process.env.FRONTEND_BASE_URL || "http://localhost:5173").replace(/\/$/, "");
  const link = `${baseUrl}/continue?ref=${encodeURIComponent(draft.draftReference)}`;
  const firstName = String(draft.answers?.FIRST_NAME || "").trim().slice(0, 80);
  const pathway = PATHWAY_TITLES[draft.pathway] || "Digital Futures";
  const keptUntil = formatDate(new Date(draft.lastSavedAt).getTime() + retentionDays() * DAY_MS);

  const lines = [
    `You started a Digital Futures ${pathway} application but have not submitted it yet. Your answers are saved.`,
    "We are sorry if you tried to continue and did not receive the 6-digit code. Our emails were not working for a few days. This is now fixed.",
  ];
  const steps = [
    "Open the link below.",
    "Your saved application reference is already filled in. Select \"Send me a code\".",
    "Enter the 6-digit code we email you. It works for 10 minutes. If it expires, select \"Send a new code\".",
    "Finish your application and submit it.",
  ];

  const text = [
    `Dear ${firstName || "applicant"},`,
    "",
    ...lines.flatMap((line) => [line, ""]),
    "To continue:",
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    "",
    link,
    "",
    `Saved application reference: ${draft.draftReference}`,
    `Your saved answers are kept until ${keptUntil}.`,
    "",
    "If you no longer wish to apply, you can ignore this email.",
    "",
    "Digital Futures programme team",
  ].join("\n");

  const html = `
    <p>Dear ${escapeHtml(firstName || "applicant")},</p>
    ${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}
    <p><strong>To continue:</strong></p>
    <ol>${steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("")}</ol>
    <p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#403a60;color:#ffffff;text-decoration:none;border-radius:4px;font-weight:600">Continue my application</a></p>
    <p>Or copy this link into your browser: ${escapeHtml(link)}</p>
    <p><strong>Saved application reference:</strong> ${escapeHtml(draft.draftReference)}<br />
    Your saved answers are kept until ${escapeHtml(keptUntil)}.</p>
    <p>If you no longer wish to apply, you can ignore this email.</p>
    <p>Digital Futures programme team</p>
  `;

  return { subject: "Finish your Digital Futures application", text, html };
}

async function sendReminder(draftId) {
  // Re-check: the person may have submitted or saved since the run began.
  const [draft] = await findDraftsAwaitingReminder(null, { id: draftId });
  if (!draft) return { skipped: true };

  const message = buildReminderEmail(draft);
  const result = await sendEmail({ to: draft.email, ...message });
  if (result?.sent) {
    await prisma.registrationDraft.update({ where: { id: draft.id }, data: { reminderSentAt: new Date() } });
  }
  return result;
}

async function startDraftReminders({ user, country }) {
  bulkJob.assertNoRunInProgress(user);
  if (!isSmtpConfigured()) {
    throw bulkJob.jobError(503, "Email is not set up on the server yet (SMTP settings are missing), so no reminders can be sent.");
  }
  const waiting = await findDraftsAwaitingReminder(country);
  if (!waiting.length) throw bulkJob.jobError(409, "Nobody needs a reminder right now.");

  return bulkJob.startJob({
    kind: KIND,
    user,
    country,
    ids: waiting.map((draft) => draft.id),
    processOne: sendReminder,
  });
}

async function getDraftReminderStatus({ user, country }) {
  const waiting = await findDraftsAwaitingReminder(country);
  return {
    waitingCount: waiting.length,
    smtpConfigured: isSmtpConfigured(),
    remindAgainDays: REMIND_AGAIN_DAYS,
    ...bulkJob.getJobStatus(user, KIND),
  };
}

/*
 * Staff send one reminder now, for example after speaking to the person. This skips the "saved in the
 * last few hours" and "reminded in the last 7 days" waits, but not the other checks.
 * country: the staff member's country scope (null = every country).
 */
async function sendReminderNow({ draftReference, country = null }) {
  if (!isSmtpConfigured()) {
    throw bulkJob.jobError(503, "Email is not set up on the server yet (SMTP settings are missing), so no reminder can be sent.");
  }
  const [draft] = await loadIncompleteDrafts(country, { draftReference: String(draftReference || "").trim() });
  if (!draft) throw bulkJob.jobError(404, "No unfinished application was found with that reference.");
  const state = reminderState(draft);
  if (state === "no-email") throw bulkJob.jobError(409, "This application has no email address, so a reminder cannot be sent. Call the person instead.");
  if (state === "already-applied") throw bulkJob.jobError(409, "This person has already submitted an application, so no reminder is needed.");
  if (state === "country-closed") throw bulkJob.jobError(409, "Applications are not open in this country yet, so the person cannot finish the application.");

  const result = await sendEmail({ to: draft.email, ...buildReminderEmail(draft) });
  if (result?.sent) {
    await prisma.registrationDraft.update({ where: { id: draft.id }, data: { reminderSentAt: new Date() } });
  }
  return { sent: Boolean(result?.sent), reason: result?.sent ? null : result?.reason || "The email could not be sent.", email: draft.email };
}

function stopDraftReminders({ user }) {
  return bulkJob.stopJob(user, KIND);
}

module.exports = {
  REMINDER_STATES,
  findDraftsAwaitingReminder,
  listIncompleteApplications,
  getIncompleteDraft,
  sendReminderNow,
  buildReminderEmail,
  startDraftReminders,
  getDraftReminderStatus,
  stopDraftReminders,
};
