const test = require("node:test");
const assert = require("node:assert/strict");

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// In-memory stand-ins for the database and email, loaded before the code under test.
const db = { basicSkillsTestInvitation: [], participantRegistrationInvitation: [], registrationDraft: [], applicant: [] };
const mail = { sent: [], failWith: null };

function dueForReminder(row, where) {
  const cutoff = where.AND?.[0]?.OR?.[1]?.reminderSentAt?.lte;
  if (row.reminderSentAt && cutoff && new Date(row.reminderSentAt) > cutoff) return false;
  const status = where.AND?.[1]?.status;
  if (status?.in && !status.in.includes(row.status)) return false;
  if (typeof status === "string" && row.status !== status) return false;
  return true;
}

function table(name) {
  return {
    // The services filter in SQL; here the test sets up only rows that are due, unless told otherwise.
    findMany: async () => db[name].filter((row) => !row.notDue),
    count: async ({ where }) => db[name].filter((row) => row.reminderSentAt && new Date(row.reminderSentAt) > where.reminderSentAt.gt).length,
    updateMany: async ({ where, data }) => {
      const row = db[name].find((item) => item.id === where.id);
      if (!row || !dueForReminder(row, where)) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
    update: async ({ where, data }) => {
      const row = db[name].find((item) => item.id === where.id);
      for (const [key, value] of Object.entries(data)) {
        row[key] = value && typeof value === "object" && "increment" in value ? (row[key] || 0) + value.increment : value;
      }
      return row;
    },
  };
}

const fakePrisma = {
  basicSkillsTestInvitation: table("basicSkillsTestInvitation"),
  participantRegistrationInvitation: table("participantRegistrationInvitation"),
  registrationDraft: {
    ...table("registrationDraft"),
    findMany: async () => db.registrationDraft.filter((row) => row.status === "INCOMPLETE"),
  },
  applicant: { findMany: async () => [] },
};
const prismaPath = require.resolve("../src/config/prisma");
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: fakePrisma };
const emailPath = require.resolve("../src/services/email.service");
require.cache[emailPath] = {
  id: emailPath, filename: emailPath, loaded: true,
  exports: {
    isSmtpConfigured: () => true,
    sendEmail: async (message) => {
      if (mail.failWith) return { sent: false, reason: mail.failWith };
      mail.sent.push(message);
      return { sent: true };
    },
  },
};
process.env.BULK_EMAIL_DELAY_MS = "0";
process.env.AUTO_REMINDER_DELAY_MS = "0";
process.env.FRONTEND_BASE_URL = "https://digitalfutures.example.org";

const auto = require("../src/services/autoReminder.service");
const { getContactNumberCandidates, looksLikePhoneNumber } = require("../src/controllers/registration.controller");

const NOON = Date.UTC(2026, 11, 11, 12, 0, 0);

function testInvite(id, extra = {}) {
  return {
    id, status: "SENT", invitationUrl: `https://digitalfutures.example.org/basic-skills-test/${id}`,
    expiresAt: new Date(NOON + 2 * DAY), reminderSentAt: null, reminderCount: 0,
    applicant: { id: `a-${id}`, firstName: "Amina", email: `${id}@example.test` }, attempts: [], ...extra,
  };
}

function registrationInvite(id, extra = {}) {
  return {
    id, status: "SENT", invitationUrl: `https://digitalfutures.example.org/participant-registration/${id}`,
    tokenHash: "old-hash", expiresAt: new Date(NOON + 7 * DAY), draftSavedAt: null, accessSessionExpiresAt: null,
    reminderSentAt: null, reminderCount: 0, applicant: { id: `a-${id}`, firstName: "Kofi", email: `${id}@example.test` }, ...extra,
  };
}

function draft(id, extra = {}) {
  return {
    id, draftReference: `DRAFT-${id}`, pathway: "PHYSICAL_ACADEMY", status: "INCOMPLETE",
    email: `${id}@example.test`, normalizedEmail: `${id}@example.test`, normalizedContactNumber: null, normalizedNationalId: null,
    answers: { COUNTRY: "Kenya", FIRST_NAME: "Wanjiru" }, lastSavedAt: new Date(NOON - 2 * DAY),
    reminderSentAt: null, reminderCount: 0, ...extra,
  };
}

function reset() {
  for (const key of Object.keys(db)) db[key] = [];
  mail.sent = []; mail.failWith = null;
  auto.resetForTests();
  delete process.env.AUTO_REMINDER_DAILY_LIMIT;
  delete process.env.AUTO_REMINDER_MAX_PER_PERSON;
  delete process.env.AUTO_REMINDERS_ENABLED;
}

test("a mobile number is found however the person types it", () => {
  const stored = "254712374549";
  for (const typed of ["712374549", "0712374549", "+254712374549", "254 712 374 549", "+254 0712374549"]) {
    assert.ok(getContactNumberCandidates(typed).includes(stored), `${typed} should match ${stored}`);
  }
  assert.ok(getContactNumberCandidates("8031234567").includes("2348031234567"), "Nigeria without the 0");
  assert.deepEqual(getContactNumberCandidates("12345"), [], "too short to be a number");
  assert.equal(looksLikePhoneNumber("+254 (0) 712-374.549"), true);
  assert.equal(looksLikePhoneNumber("DRAFT-DF-2026-123456"), false, "a reference is never matched as a phone number");
  assert.equal(looksLikePhoneNumber("APP-DF-2026-AB12CD"), false);
});

test("tests, then registrations, then applications each get one reminder, recorded", async () => {
  reset();
  db.basicSkillsTestInvitation = [testInvite("t1", { attempts: [{ startedAt: new Date(NOON - DAY) }] })];
  db.participantRegistrationInvitation = [registrationInvite("r1")];
  db.registrationDraft = [draft("d1")];

  const summary = await auto.runAutoReminders({ now: NOON });
  assert.deepEqual(summary.byKind, { test: 1, registration: 1, application: 1 });
  assert.deepEqual(mail.sent.map((message) => message.to), ["t1@example.test", "r1@example.test", "d1@example.test"]);
  assert.match(mail.sent[0].subject, /Basic IT Skills Test/);
  assert.match(mail.sent[0].text, /started the Digital Futures Basic IT Skills Test/);
  assert.match(mail.sent[0].text, /basic-skills-test\/t1/);
  assert.match(mail.sent[1].text, /participant-registration\/r1/);
  assert.doesNotMatch(mail.sent[2].text, /sorry/i, "no apology in the application reminder");
  for (const row of [db.basicSkillsTestInvitation[0], db.participantRegistrationInvitation[0], db.registrationDraft[0]]) {
    assert.equal(row.reminderCount, 1);
    assert.ok(Math.abs(new Date(row.reminderSentAt).getTime() - NOON) < 5000, "reminded at the time of the run");
  }

  // An hour later nobody is due again.
  mail.sent = [];
  await auto.runAutoReminders({ now: NOON + HOUR });
  assert.equal(mail.sent.length, 0);
});

test("the daily limit counts every reminder sent in the last 24 hours", async () => {
  reset();
  process.env.AUTO_REMINDER_DAILY_LIMIT = "2";
  db.registrationDraft = [draft("old", { reminderSentAt: new Date(NOON - 2 * HOUR), notDue: true, status: "SUBMITTED" }), draft("d1"), draft("d2"), draft("d3")];
  const summary = await auto.runAutoReminders({ now: NOON });
  assert.equal(summary.sent, 1, "one was already sent today, so one more fits");
  assert.equal(summary.reason, "daily-limit-reached");
});

test("a sending limit from the mail server pauses reminders and gives the claim back", async () => {
  reset();
  db.registrationDraft = [draft("d1"), draft("d2")];
  mail.failWith = "550 5.4.5 Daily user sending limit exceeded";
  const summary = await auto.runAutoReminders({ now: NOON });
  assert.equal(summary.reason, "mail-limit-or-login-error");
  assert.equal(summary.failed, 1);
  assert.equal(db.registrationDraft[0].reminderSentAt, null, "not marked as reminded");
  assert.equal(db.registrationDraft[0].reminderCount, 0);

  mail.failWith = null;
  const paused = await auto.runAutoReminders({ now: NOON + HOUR });
  assert.equal(paused.reason, "paused-after-mail-limit");
  assert.equal(mail.sent.length, 0);
});

test("nothing is sent at night, when switched off, or past the per-person limit", async () => {
  reset();
  db.registrationDraft = [draft("d1")];
  assert.equal((await auto.runAutoReminders({ now: Date.UTC(2026, 11, 11, 22) })).reason, "outside-sending-hours");
  process.env.AUTO_REMINDERS_ENABLED = "false";
  assert.equal((await auto.runAutoReminders({ now: NOON })).reason, "disabled");
  delete process.env.AUTO_REMINDERS_ENABLED;

  process.env.AUTO_REMINDER_MAX_PER_PERSON = "3";
  db.registrationDraft = [draft("d1", { reminderCount: 3, reminderSentAt: new Date(NOON - 2 * DAY) })];
  db.basicSkillsTestInvitation = [testInvite("t1", { reminderCount: 3 })];
  const summary = await auto.runAutoReminders({ now: NOON });
  assert.equal(summary.sent, 0);
});

test("an older registration invitation gets a new link only once the email has gone", async () => {
  reset();
  db.participantRegistrationInvitation = [
    registrationInvite("legacy", { invitationUrl: null, draftSavedAt: new Date(NOON - 3 * DAY) }),
    // The form is open on someone's phone right now: its link is left alone.
    registrationInvite("open", { invitationUrl: null, accessSessionExpiresAt: new Date(NOON + HOUR) }),
  ];
  await auto.runAutoReminders({ now: NOON });
  assert.equal(mail.sent.length, 1);
  const row = db.participantRegistrationInvitation[0];
  assert.match(row.invitationUrl, /^https:\/\/digitalfutures\.example\.org\/participant-registration\//);
  assert.notEqual(row.tokenHash, "old-hash");
  assert.ok(mail.sent[0].text.includes(row.invitationUrl));
  assert.match(mail.sent[0].text, /replaces the link we sent before/);
  assert.equal(db.participantRegistrationInvitation[1].tokenHash, "old-hash");

  // If the email fails, the old link keeps working.
  reset();
  db.participantRegistrationInvitation = [registrationInvite("legacy", { invitationUrl: null })];
  mail.failWith = "ETIMEDOUT";
  await auto.runAutoReminders({ now: NOON });
  assert.equal(db.participantRegistrationInvitation[0].tokenHash, "old-hash");
  assert.equal(db.participantRegistrationInvitation[0].invitationUrl, null);
});
