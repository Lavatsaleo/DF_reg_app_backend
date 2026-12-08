const test = require('node:test');
const assert = require('node:assert/strict');

// In-memory stand-ins for the database and email.
const state = { applicants: [], invitations: [], emails: [], emailResult: () => ({ sent: true }) };

const fakePrisma = {
  applicant: {
    // Applies the parts of the bulk query that matter here: id, country and "test not started".
    findMany: async ({ where }) => state.applicants
      .filter((a) => (!where.id || a.id === where.id) && (!where.country || a.country === where.country))
      .filter((a) => a.status === 'ELIGIBLE_PENDING_SKILLS_TEST' && !a.testStarted)
      .map((a) => ({ ...a, skillsTestInvitations: state.invitations.filter((i) => i.applicantId === a.id).slice(-1) })),
  },
  basicSkillsTestInvitation: {
    updateMany: async () => ({ count: 0 }),
    create: async ({ data }) => { const inv = { id: `inv${state.invitations.length + 1}`, createdAt: new Date(), ...data }; state.invitations.push(inv); return inv; },
    update: async ({ where, data }) => Object.assign(state.invitations.find((i) => i.id === where.id), data),
  },
  $transaction: async (fn) => fn(fakePrisma),
};
const prismaPath = require.resolve('../src/config/prisma');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: fakePrisma };
const emailPath = require.resolve('../src/services/email.service');
require.cache[emailPath] = {
  id: emailPath, filename: emailPath, loaded: true,
  exports: {
    isSmtpConfigured: () => true,
    sendEmail: async (message) => { state.emails.push(message); return state.emailResult(message); },
  },
};
process.env.BULK_EMAIL_DELAY_MS = '0';

const bulk = require('../src/services/bulkSkillsTestResend.service');

const HOUR = 60 * 60 * 1000;
const admin = { role: 'ADMIN', fullName: 'Super Admin' };
const ghanaAdmin = { role: 'COUNTRY_ADMIN', country: 'Ghana' };

function applicant(id, extra = {}) {
  return { id, firstName: 'A', lastName: id, email: `${id}@example.test`, country: 'Ghana', pathway: 'PHYSICAL_ACADEMY', status: 'ELIGIBLE_PENDING_SKILLS_TEST', isEligible: true, applicationReference: `APP-${id}`, createdAt: new Date(), ...extra };
}
function invitation(applicantId, status, expiresInHours) {
  return { id: `old-${applicantId}`, applicantId, status, expiresAt: new Date(Date.now() + expiresInHours * HOUR), createdAt: new Date(Date.now() - HOUR) };
}
function reset() {
  state.applicants = []; state.invitations = []; state.emails = []; state.emailResult = () => ({ sent: true });
  bulk.resetBulkResendForTests();
}
async function waitForJob() {
  for (let i = 0; i < 200 && bulk.getJobForTests()?.running; i += 1) await new Promise((r) => setTimeout(r, 5));
  return bulk.getJobForTests();
}

test('only applicants whose link never arrived, failed or expired are chosen', async () => {
  reset();
  state.applicants = [
    applicant('never'), applicant('failed'), applicant('expired'), applicant('working'),
    applicant('opened'), applicant('noemail', { email: '' }), applicant('started', { testStarted: true }),
    applicant('other', { status: 'UNDER_REVIEW' }),
  ];
  state.invitations = [
    invitation('failed', 'EMAIL_FAILED', 70), invitation('expired', 'SENT', -1),
    invitation('working', 'SENT', 20), invitation('opened', 'OPENED', 20),
  ];
  const waiting = await bulk.findApplicantsAwaitingTestLink();
  assert.deepEqual(waiting.map((a) => a.id).sort(), ['expired', 'failed', 'never']);
});

test('a run sends a fresh link with an apology line to each waiting applicant', async () => {
  reset();
  state.applicants = [applicant('a1'), applicant('a2'), applicant('k1', { country: 'Kenya' })];
  const started = await bulk.startBulkResend({ user: ghanaAdmin, countryFilter: { country: 'Ghana' }, country: 'Ghana' });
  assert.equal(started.totalInRun, 2);
  const job = await waitForJob();
  assert.equal(job.sent, 2);
  assert.equal(state.emails.length, 2);
  assert.match(state.emails[0].text, /sorry this email is late/);
  assert.match(state.emails[0].text, /basic-skills-test\//);
  // Nobody is left waiting in Ghana; Kenya was not touched.
  assert.equal((await bulk.findApplicantsAwaitingTestLink({ country: 'Ghana' })).length, 0);
  assert.equal((await bulk.findApplicantsAwaitingTestLink({ country: 'Kenya' })).length, 1);
});

test('a sending limit stops the run and leaves the rest on the list', async () => {
  reset();
  state.applicants = ['b1', 'b2', 'b3', 'b4'].map((id) => applicant(id));
  let calls = 0;
  state.emailResult = () => (++calls >= 2 ? { sent: false, reason: '550 5.4.5 Daily user sending limit exceeded' } : { sent: true });
  await bulk.startBulkResend({ user: admin, countryFilter: {}, country: null });
  const job = await waitForJob();
  assert.equal(job.sent, 1);
  assert.equal(job.failed, 1);
  assert.match(job.stoppedReason, /sending limit/);
  assert.equal(state.emails.length, 2);
  assert.equal((await bulk.findApplicantsAwaitingTestLink()).length, 3);
});

test('only one run at a time, and country admins do not see another country\'s run', async () => {
  reset();
  state.applicants = ['c1', 'c2', 'c3'].map((id) => applicant(id, { country: 'Kenya' }));
  process.env.BULK_EMAIL_DELAY_MS = '30';
  await bulk.startBulkResend({ user: admin, countryFilter: { country: 'Kenya' }, country: 'Kenya' });
  await assert.rejects(bulk.startBulkResend({ user: ghanaAdmin, countryFilter: { country: 'Ghana' }, country: 'Ghana' }), { statusCode: 409, message: /Another country/ });
  const status = await bulk.getBulkResendStatus({ user: ghanaAdmin, countryFilter: { country: 'Ghana' } });
  assert.equal(status.job, null);
  assert.equal(status.otherRunInProgress, true);
  bulk.stopBulkResend({ user: admin });
  const job = await waitForJob();
  assert.match(job.stoppedReason, /Stopped by staff/);
  process.env.BULK_EMAIL_DELAY_MS = '0';
});

test('login and configuration errors are recognised as reasons to stop', () => {
  assert.match(bulk.getStopReason('Invalid login: 535-5.7.8 Username and Password not accepted'), /refused the login/);
  assert.match(bulk.getStopReason('SMTP is not configured. Set SMTP_HOST'), /not set up/);
  assert.equal(bulk.getStopReason('The SMTP server did not accept the recipient address.'), null);
});

test('the unopened group is sent links that went out and still work but were never opened', async () => {
  reset();
  state.applicants = [
    applicant('unopened'), applicant('opened'), applicant('expired'), applicant('failed'), applicant('never'),
    applicant('started', { testStarted: true }),
  ];
  state.invitations = [
    { ...invitation('unopened', 'SENT', 20), sentAt: new Date() },
    { ...invitation('opened', 'OPENED', 20), sentAt: new Date(), openedAt: new Date() },
    { ...invitation('expired', 'SENT', -1), sentAt: new Date() },
    invitation('failed', 'EMAIL_FAILED', 70),
    { ...invitation('started', 'SENT', 20), sentAt: new Date() },
  ];
  const unopened = await bulk.findApplicantsAwaitingTestLink({}, Date.now(), 'unopened');
  assert.deepEqual(unopened.map((a) => a.id), ['unopened']);

  await bulk.startBulkResend({ user: admin, countryFilter: {}, country: null, group: 'unopened' });
  const job = await waitForJob();
  assert.equal(job.sent, 1);
  assert.match(state.emails[0].text, /did not open for you, we are sorry/);
  assert.doesNotMatch(state.emails[0].text, /this email is late/);
  // The waiting group's run is a different kind, so it does not show this run.
  assert.equal((await bulk.getBulkResendStatus({ user: admin, countryFilter: {} })).job, null);
});

test('an expired link that was emailed before gets the apology, not the "late" line', async () => {
  reset();
  state.applicants = [applicant('expired')];
  state.invitations = [{ ...invitation('expired', 'SENT', -1), sentAt: new Date() }];
  await bulk.startBulkResend({ user: admin, countryFilter: {}, country: null });
  await waitForJob();
  assert.match(state.emails[0].text, /did not open for you, we are sorry/);
});
