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

/*
 * Unfinished applications in scope that should get a reminder.
 * country: limit to one country (null = every country, super admins only).
 */
async function findDraftsAwaitingReminder(country = null, { id, now = Date.now() } = {}) {
  const drafts = await prisma.registrationDraft.findMany({
    where: {
      ...(id ? { id } : {}),
      status: "INCOMPLETE",
      email: { not: null },
      normalizedEmail: { not: null },
      lastSavedAt: { lt: new Date(now - RECENTLY_SAVED_HOURS * HOUR_MS) },
      OR: [{ reminderSentAt: null }, { reminderSentAt: { lt: new Date(now - REMIND_AGAIN_DAYS * DAY_MS) } }],
    },
    select: {
      id: true,
      draftReference: true,
      pathway: true,
      email: true,
      normalizedEmail: true,
      normalizedContactNumber: true,
      normalizedNationalId: true,
      answers: true,
      lastSavedAt: true,
    },
    orderBy: { lastSavedAt: "asc" },
  });

  const inScope = drafts.filter((draft) => {
    const draftCountryName = draftCountry(draft);
    if (!isCountryOpen(draftCountryName)) return false;
    if (country && draftCountryName.toLowerCase() !== String(country).toLowerCase()) return false;
    return Boolean(String(draft.email || "").trim());
  });
  if (!inScope.length) return [];

  // Leave out anyone who has already submitted an application (on another device or pathway).
  const emails = inScope.map((draft) => draft.normalizedEmail).filter(Boolean);
  const phones = inScope.map((draft) => draft.normalizedContactNumber).filter(Boolean);
  const ids = inScope.map((draft) => draft.normalizedNationalId).filter(Boolean);
  const active = await prisma.applicant.findMany({
    where: {
      OR: [
        ...(emails.length ? [{ activeEmailKey: { in: emails } }] : []),
        ...(phones.length ? [{ activePhoneKey: { in: phones } }] : []),
        ...(ids.length ? [{ activeNationalIdKey: { in: ids } }] : []),
      ],
    },
    select: { activeEmailKey: true, activePhoneKey: true, activeNationalIdKey: true },
  });
  const taken = new Set(active.flatMap((row) => [row.activeEmailKey, row.activePhoneKey, row.activeNationalIdKey]).filter(Boolean));

  return inScope.filter((draft) =>
    ![draft.normalizedEmail, draft.normalizedContactNumber, draft.normalizedNationalId].some((key) => key && taken.has(key))
  );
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

function stopDraftReminders({ user }) {
  return bulkJob.stopJob(user, KIND);
}

module.exports = {
  findDraftsAwaitingReminder,
  buildReminderEmail,
  startDraftReminders,
  getDraftReminderStatus,
  stopDraftReminders,
};
