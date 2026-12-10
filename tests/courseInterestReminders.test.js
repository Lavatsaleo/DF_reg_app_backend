const test = require('node:test');
const assert = require('node:assert/strict');

// In-memory stand-ins for the database and email, loaded before the code under test.
const state = { interest: [], drafts: [], applicants: [], emails: [], draftUpdates: [], codes: [] };

const fakePrisma = {
  applicationInterest: {
    findFirst: async ({ where }) => state.interest.find((row) => row.country === where.country
      && where.OR.some((option) => Object.entries(option).every(([key, value]) => row[key] === value))) || null,
    create: async ({ data }) => { const row = { id: `i${state.interest.length + 1}`, ...data }; state.interest.push(row); return row; },
    update: async ({ where, data }) => Object.assign(state.interest.find((row) => row.id === where.id), data),
    findMany: async ({ where }) => state.interest.filter((row) => !where.country || row.country === where.country),
  },
  registrationDraft: {
    findMany: async ({ where }) => state.drafts.filter((draft) => (!where.id || draft.id === where.id)
      && (!where.draftReference || draft.draftReference === where.draftReference)
      && draft.status === 'INCOMPLETE'),
    update: async ({ where, data }) => { state.draftUpdates.push({ id: where.id, ...data }); return Object.assign(state.drafts.find((d) => d.id === where.id), data); },
  },
  verificationCode: {
    findMany: async () => [...state.codes].sort((a, b) => b.createdAt - a.createdAt),
    updateMany: async ({ where, data }) => {
      const rows = state.codes.filter((row) => row.consumedAt == null && (!where.id?.not || row.id !== where.id.not));
      rows.forEach((row) => Object.assign(row, data));
      return { count: rows.length };
    },
    create: async ({ data }) => { const row = { id: `c${state.codes.length + 1}`, channels: 'EMAIL', createdAt: new Date(), ...data }; state.codes.push(row); return row; },
    update: async ({ where, data }) => Object.assign(state.codes.find((row) => row.id === where.id), data),
  },
  applicant: {
    findMany: async ({ where }) => state.applicants.filter((a) => where.OR.some((option) => {
      const [key, value] = Object.entries(option)[0];
      return value.in.includes(a[key]);
    })),
  },
};
const prismaPath = require.resolve('../src/config/prisma');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: fakePrisma };
const emailPath = require.resolve('../src/services/email.service');
require.cache[emailPath] = {
  id: emailPath, filename: emailPath, loaded: true,
  exports: {
    isSmtpConfigured: () => true,
    sendEmail: async (message) => {
      if (state.emailDown) return { sent: false, status: 'FAILED' };
      state.emails.push(message);
      return { sent: true };
    },
  },
};
process.env.BULK_EMAIL_DELAY_MS = '0';
process.env.FRONTEND_BASE_URL = 'https://digitalfutures.example.org/';

const { parseCourseChoice, cleanCourseChoice } = require('../src/utils/courseChoice');
const availability = require('../src/data/countryAvailability');
const { registerInterest } = require('../src/controllers/applicationInterest.controller');
const reminders = require('../src/services/bulkDraftReminder.service');
const bulkJob = require('../src/services/bulkEmailJob.service');
const { summarizeApplications } = require('../src/services/applicationDashboard.service');

function fakeRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    set() { return this; },
  };
}

const HOUR = 60 * 60 * 1000;

test('a course choice splits into course, institution and training location', () => {
  assert.deepEqual(
    parseCourseChoice('Software Development – Digital Bridge Institute (Lagos campus, Cappa-Oshodi)'),
    { course: 'Software Development', institution: 'Digital Bridge Institute', location: 'Lagos campus, Cappa-Oshodi' },
  );
  // Brackets inside the institution name stay with the institution.
  assert.deepEqual(
    parseCourseChoice('Cybersecurity – National Industrial Training Authority (NITA) (Kisumu campus)'),
    { course: 'Cybersecurity', institution: 'National Industrial Training Authority (NITA)', location: 'Kisumu campus' },
  );
  assert.deepEqual(parseCourseChoice(null), { course: null, institution: null, location: null });
  // Only academies have a course; extra spaces are tidied.
  assert.equal(cleanCourseChoice('  Data  Analytics – UG (Online) ', 'VIRTUAL_ACADEMY'), 'Data Analytics – UG (Online)');
  assert.equal(cleanCourseChoice('Anything', 'DIGITAL_ENTREPRENEURSHIP'), null);
});

test('Zambia is closed by default and can be opened from the server settings', () => {
  delete process.env.APPLICATIONS_CLOSED_COUNTRIES;
  assert.equal(availability.isCountryOpen('Zambia'), false);
  assert.equal(availability.isCountryOpen('zambia '), false);
  assert.equal(availability.isCountryOpen('Kenya'), true);
  assert.deepEqual(availability.getCountryAvailability(), { closedCountries: [{ country: 'Zambia', opensText: 'early 2027' }] });
  assert.match(availability.buildClosedCountryMessage('Zambia'), /early 2027/);

  process.env.APPLICATIONS_CLOSED_COUNTRIES = 'none';
  assert.equal(availability.isCountryOpen('Zambia'), true);
  process.env.APPLICATIONS_CLOSED_COUNTRIES = 'Zambia, Ghana';
  assert.deepEqual(availability.getClosedCountries(), ['Ghana', 'Zambia']);
  delete process.env.APPLICATIONS_CLOSED_COUNTRIES;
});

test('people can leave an email or phone for a closed country, once per contact', async () => {
  state.interest = [];
  let res = fakeRes();
  await registerInterest({ body: { country: 'Zambia', email: 'Ann@Example.test', consentToContact: true } }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(state.interest.length, 1);
  assert.equal(state.interest[0].normalizedEmail, 'ann@example.test');

  // Same email again, now with a phone: the entry is updated, not duplicated.
  res = fakeRes();
  await registerInterest({ body: { country: 'Zambia', email: 'ann@example.test', phone: '+260 97 123 4567', consentToContact: true } }, res);
  assert.equal(res.statusCode, 201);
  assert.equal(state.interest.length, 1);
  assert.equal(state.interest[0].normalizedPhone, '260971234567');

  res = fakeRes();
  await registerInterest({ body: { country: 'Zambia', consentToContact: true } }, res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /email address or a phone number/);

  res = fakeRes();
  await registerInterest({ body: { country: 'Zambia', email: 'not-an-email', consentToContact: true } }, res);
  assert.equal(res.statusCode, 400);

  res = fakeRes();
  await registerInterest({ body: { country: 'Zambia', email: 'b@example.test' } }, res);
  assert.equal(res.statusCode, 400, 'agreement to be contacted is required');

  res = fakeRes();
  await registerInterest({ body: { country: 'Kenya', email: 'k@example.test', consentToContact: true } }, res);
  assert.equal(res.statusCode, 409, 'open countries apply instead');
});

function draft(id, extra = {}) {
  return {
    id, draftReference: `DRAFT-${id}`, pathway: 'PHYSICAL_ACADEMY', status: 'INCOMPLETE',
    email: `${id}@example.test`, normalizedEmail: `${id}@example.test`, normalizedContactNumber: `0700${id}`,
    normalizedNationalId: null, answers: { COUNTRY: 'Kenya', FIRST_NAME: 'Wanjiru' },
    lastSavedAt: new Date(Date.now() - 48 * HOUR), reminderSentAt: null, ...extra,
  };
}

test('reminders go to unfinished applications only, in scope, and not twice in a week', async () => {
  state.drafts = [
    draft('d1'),
    draft('d2', { answers: { COUNTRY: 'Ghana' } }),
    draft('zm', { answers: { COUNTRY: 'Zambia' } }),
    draft('recent', { lastSavedAt: new Date(Date.now() - HOUR) }),
    draft('reminded', { reminderSentAt: new Date(Date.now() - 2 * 24 * HOUR) }),
    draft('applied'),
    draft('noemail', { email: null }),
  ];
  state.applicants = [{ activeEmailKey: 'applied@example.test', activePhoneKey: null, activeNationalIdKey: null }];

  const all = await reminders.findDraftsAwaitingReminder(null);
  assert.deepEqual(all.map((d) => d.id).sort(), ['d1', 'd2']);
  const kenya = await reminders.findDraftsAwaitingReminder('Kenya');
  assert.deepEqual(kenya.map((d) => d.id), ['d1']);
});

test('the reminder email links to Continue my application with the reference filled in', () => {
  const message = reminders.buildReminderEmail(draft('d9'));
  assert.equal(message.subject, 'Finish your Digital Futures application');
  assert.match(message.text, /Dear Wanjiru/);
  assert.match(message.text, /https:\/\/digitalfutures\.example\.org\/continue\?ref=DRAFT-d9/);
  assert.match(message.text, /Send a new code/);
  assert.doesNotMatch(message.text, /\b\d{6}\b/, 'no code is sent in the reminder');
  assert.match(message.html, /Continue my application/);
});

test('a reminder run sends, records the date, and shares one runner with test links', async () => {
  bulkJob.resetForTests();
  state.emails = []; state.draftUpdates = [];
  state.applicants = [];
  state.drafts = [draft('r1'), draft('r2')];
  const started = await reminders.startDraftReminders({ user: { role: 'ADMIN' }, country: null });
  assert.equal(started.totalInRun, 2);
  for (let i = 0; i < 200 && bulkJob.getJobForTests()?.running; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(bulkJob.getJobForTests().sent, 2);
  assert.equal(state.emails.length, 2);
  assert.equal(state.draftUpdates.length, 2);
  // Both now reminded, so nobody is left waiting.
  assert.equal((await reminders.findDraftsAwaitingReminder(null)).length, 0);

  const status = await reminders.getDraftReminderStatus({ user: { role: 'ADMIN' }, country: null });
  assert.equal(status.job.sent, 2);
  // The test-link card does not show this run as its own.
  assert.equal(bulkJob.getJobStatus({ role: 'ADMIN' }, 'skills-test-links').job, null);
});

test('staff see every unfinished application with where it stands, and can send one reminder now', async () => {
  state.emails = []; state.draftUpdates = [];
  state.drafts = [
    draft('ready'),
    draft('recent', { lastSavedAt: new Date(Date.now() - HOUR) }),
    draft('reminded', { reminderSentAt: new Date(Date.now() - 2 * 24 * HOUR) }),
    draft('applied'),
    draft('noemail', { email: null, normalizedEmail: null }),
    draft('zm', { answers: { COUNTRY: 'Zambia' } }),
    draft('gh', { answers: { COUNTRY: 'Ghana' } }),
  ];
  state.applicants = [{ activeEmailKey: 'applied@example.test', activePhoneKey: null, activeNationalIdKey: null }];

  const list = await reminders.listIncompleteApplications('Kenya');
  const byRef = Object.fromEntries(list.rows.map((row) => [row.draftReference, row]));
  assert.equal(list.total, 5, 'Ghana and Zambia are out of scope for Kenya');
  assert.equal(byRef['DRAFT-ready'].reminderState, 'ready');
  assert.equal(byRef['DRAFT-recent'].reminderState, 'saved-recently');
  assert.equal(byRef['DRAFT-reminded'].reminderState, 'reminded-recently');
  assert.equal(byRef['DRAFT-applied'].canRemind, false);
  assert.equal(byRef['DRAFT-noemail'].canRemind, false);
  const everyCountry = await reminders.listIncompleteApplications(null);
  assert.equal(everyCountry.total, 7);
  assert.equal(everyCountry.rows.find((row) => row.draftReference === 'DRAFT-zm').reminderState, 'country-closed');
  assert.equal(byRef['DRAFT-ready'].firstName, 'Wanjiru');

  // Sending now skips the 7-day wait, but not the other checks, and stays in the country.
  const sent = await reminders.sendReminderNow({ draftReference: 'DRAFT-reminded', country: 'Kenya' });
  assert.equal(sent.sent, true);
  assert.equal(state.emails.length, 1);
  assert.equal(state.draftUpdates.length, 1);
  await assert.rejects(reminders.sendReminderNow({ draftReference: 'DRAFT-applied', country: 'Kenya' }), { statusCode: 409 });
  await assert.rejects(reminders.sendReminderNow({ draftReference: 'DRAFT-gh', country: 'Kenya' }), { statusCode: 404 });
});

test('the dashboard counts academy applicants by course and training centre', () => {
  const rows = [
    { country: 'Nigeria', pathway: 'PHYSICAL_ACADEMY', preferredCourse: 'Software Development – Digital Bridge Institute (Lagos campus, Cappa-Oshodi)', sex: 'Female', createdAt: new Date('2026-12-01') },
    { country: 'Nigeria', pathway: 'PHYSICAL_ACADEMY', preferredCourse: 'Software Development – Digital Bridge Institute (Lagos campus, Cappa-Oshodi)', sex: 'Male', createdAt: new Date('2026-12-01') },
    { country: 'Nigeria', pathway: 'PHYSICAL_ACADEMY', preferredCourse: null, sex: 'Male', createdAt: new Date('2026-12-01') },
    { country: 'Nigeria', pathway: 'DIGITAL_ENTREPRENEURSHIP', preferredCourse: null, sex: 'Male', createdAt: new Date('2026-12-01') },
  ];
  const result = summarizeApplications(rows, { country: '', month: '', sex: '', assignedCountry: '', countries: ['Kenya', 'Nigeria', 'Ghana', 'Zambia'] });
  assert.equal(result.courses.length, 2);
  assert.equal(result.courses[0].name, 'Software Development – Digital Bridge Institute (Lagos campus, Cappa-Oshodi)');
  assert.equal(result.courses[0].count, 2);
  assert.equal(result.courses[0].bySex.Female, 1);
  assert.equal(result.courses[1].name, 'Course not recorded');
});

test('codes that could not be emailed do not use up the hourly or daily limit', async () => {
  process.env.AUTH_TOKEN_SECRET = process.env.AUTH_TOKEN_SECRET || 'test-secret';
  const { issueVerificationCode } = require('../src/services/verificationCode.service');
  const longAgo = (minutes) => new Date(Date.now() - minutes * 60 * 1000);
  const subject = { purpose: 'APPLICATION_ACCESS', subjectType: 'DRAFT', subjectId: 'd1', email: 'a@example.test', purposeText: 'continue' };

  // Ten failed attempts during the email outage, the last one 2 minutes ago.
  state.codes = Array.from({ length: 10 }, (_, i) => ({ id: `old${i}`, channels: 'NONE', createdAt: longAgo(2 + i * 5) }));
  const result = await issueVerificationCode(subject);
  assert.deepEqual(result, { issued: true });
  assert.equal(state.emails.at(-1).subject, 'Your Digital Futures verification code');

  // Five codes that did arrive in the last hour still hit the limit.
  state.codes = Array.from({ length: 5 }, (_, i) => ({ id: `ok${i}`, channels: 'email', createdAt: longAgo(2 + i * 5) }));
  assert.deepEqual(await issueVerificationCode(subject), { issued: false, reason: 'hourly_limit' });
});

test('a resend that cannot be emailed leaves the earlier code working', async () => {
  process.env.AUTH_TOKEN_SECRET = process.env.AUTH_TOKEN_SECRET || 'test-secret';
  const { issueVerificationCode } = require('../src/services/verificationCode.service');
  const subject = { purpose: 'APPLICATION_ACCESS', subjectType: 'DRAFT', subjectId: 'd2', email: 'b@example.test', purposeText: 'continue' };
  const earlier = { id: 'earlier', channels: 'EMAIL', createdAt: new Date(Date.now() - 3 * 60 * 1000), consumedAt: null };

  state.codes = [earlier];
  state.emailDown = true;
  try {
    const failed = await issueVerificationCode(subject);
    assert.equal(failed.issued, false);
    assert.equal(earlier.consumedAt, null, 'the code already in the inbox still works');
    assert.ok(state.codes.find((row) => row.id !== 'earlier').consumedAt, 'the unsent code is closed');
  } finally {
    state.emailDown = false;
  }

  state.codes = [{ ...earlier, consumedAt: null }];
  const sent = await issueVerificationCode(subject);
  assert.deepEqual(sent, { issued: true });
  assert.ok(state.codes[0].consumedAt, 'a delivered new code replaces the earlier one');
  assert.equal(state.codes[1].consumedAt, undefined);
});

test('the list shows when someone tried to submit and it failed', async () => {
  state.applicants = [];
  state.drafts = [draft('stuck', { submitFailedAt: new Date(), submitFailureReason: '429: Too many requests', submitFailureCount: 3 }), draft('fine')];
  const list = await reminders.listIncompleteApplications('Kenya');
  const stuck = list.rows.find((row) => row.draftReference === 'DRAFT-stuck');
  assert.deepEqual({ reason: stuck.submitFailure.reason, count: stuck.submitFailure.count }, { reason: '429: Too many requests', count: 3 });
  assert.equal(list.rows.find((row) => row.draftReference === 'DRAFT-fine').submitFailure, null);
});
