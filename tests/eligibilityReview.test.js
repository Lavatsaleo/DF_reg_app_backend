const test = require('node:test');
const assert = require('node:assert/strict');

// A small in-memory stand-in for the database and email, loaded before the services.
const db = { applicants: new Map(), history: [], invitations: [], emails: [], assignments: [] };

function matches(record, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'OR') return value.some((option) => matches(record, option));
    if (key === 'NOT') return !matches(record, value);
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('in' in value) return value.in.includes(record[key]);
      if ('not' in value) return record[key] !== null && record[key] !== undefined && record[key] !== value.not;
      return true;
    }
    return (record[key] ?? null) === value;
  });
}

const applicantModel = {
  findUnique: async ({ where }) => {
    const found = db.applicants.get(where.id);
    if (!found) return null;
    return { ...found, skillsTestAttempts: found.submittedTest ? [{ id: 't1' }] : [] };
  },
  findFirst: async ({ where }) => [...db.applicants.values()].find((a) => matches(a, where)) || null,
  updateMany: async ({ where, data }) => {
    const rows = [...db.applicants.values()].filter((a) => matches(a, where));
    rows.forEach((row) => Object.assign(row, data));
    return { count: rows.length };
  },
  update: async ({ where, data }) => Object.assign(db.applicants.get(where.id), data),
};
const fakePrisma = {
  applicant: applicantModel,
  applicantStatusHistory: { create: async ({ data }) => { db.history.push(data); return data; } },
  basicSkillsTestInvitation: {
    updateMany: async () => ({ count: 0 }),
    create: async ({ data }) => { const inv = { id: `inv${db.invitations.length + 1}`, ...data }; db.invitations.push(inv); return inv; },
    update: async ({ data }) => data,
  },
  committeeAssignment: {
    findUnique: async () => null,
    create: async ({ data }) => { db.assignments.push(data); return { id: 'as1', ...data }; },
  },
  $transaction: async (fn) => fn(fakePrisma),
};
const prismaPath = require.resolve('../src/config/prisma');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: fakePrisma };
const emailPath = require.resolve('../src/services/email.service');
require.cache[emailPath] = {
  id: emailPath, filename: emailPath, loaded: true,
  exports: { sendEmail: async (message) => { db.emails.push(message); return { sent: true }; } },
};

const { validateDecision, getContinuedStatus, buildContinuedEmail, reviewIneligibleApplicant } = require('../src/services/eligibilityReview.service');
const { hasContinueDecision } = require('../src/services/committeeEligibility.service');

const ghanaAdmin = { id: 'u1', role: 'COUNTRY_ADMIN', country: 'Ghana', fullName: 'Ama Admin' };

function addApplicant(overrides = {}) {
  const applicant = {
    id: overrides.id || `a${db.applicants.size + 1}`,
    firstName: 'Kofi', lastName: 'Mensah', email: 'kofi@example.test',
    normalizedEmail: 'kofi@example.test', normalizedContactNumber: '233200000000', normalizedNationalId: null,
    activeEmailKey: null, activePhoneKey: null, activeNationalIdKey: null,
    country: 'Ghana', pathway: 'PHYSICAL_ACADEMY', status: 'INELIGIBLE', isEligible: false,
    applicationReference: 'APP-DF-1', participantCode: 'DF-1',
    eligibilityReasonCodes: ['ACADEMY_AGE_OUTSIDE_RANGE'], eligibilityDetails: { age: { ageAtApplication: 34, minEligibleAge: 18, maxEligibleAge: 33 } },
    rejectionReasonCode: 'NOT_ELIGIBLE', rejectionReason: 'You are outside the age range.', rejectionEmailStatus: 'SENT',
    eligibilityReviewDecision: null, createdAt: new Date('2026-12-05'),
    ...overrides,
  };
  db.applicants.set(applicant.id, applicant);
  return applicant;
}

function reset() {
  db.applicants.clear(); db.history.length = 0; db.invitations.length = 0; db.emails.length = 0; db.assignments.length = 0;
}

test('a decision and a staff note are both required', () => {
  assert.ok(validateDecision({ decision: 'maybe', note: 'Long enough note' }).error);
  assert.ok(validateDecision({ decision: 'CONTINUE', note: 'short' }).error);
  assert.deepEqual(validateDecision({ decision: 'continue', note: '  Degree is equivalent  ' }), { decision: 'CONTINUE', note: 'Degree is equivalent' });
});

test('a continued application goes to the step it would have reached', () => {
  assert.equal(getContinuedStatus({ pathway: 'PHYSICAL_ACADEMY' }, false), 'ELIGIBLE_PENDING_SKILLS_TEST');
  assert.equal(getContinuedStatus({ pathway: 'VIRTUAL_ACADEMY' }, true), 'SKILLS_TEST_COMPLETED_PENDING_REVIEW');
  assert.equal(getContinuedStatus({ pathway: 'DIGITAL_ENTREPRENEURSHIP' }, false), 'PENDING_REVIEW');
});

test('continuing an academy application reopens it and emails a test link', async () => {
  reset();
  addApplicant({ id: 'gh1' });
  const result = await reviewIneligibleApplicant({ applicantId: 'gh1', decision: 'CONTINUE', note: 'Date of birth was typed wrongly', user: ghanaAdmin });
  const saved = db.applicants.get('gh1');
  assert.equal(result.status, 'ELIGIBLE_PENDING_SKILLS_TEST');
  assert.equal(saved.status, 'ELIGIBLE_PENDING_SKILLS_TEST');
  assert.equal(saved.isEligible, true);
  assert.equal(saved.activeEmailKey, 'kofi@example.test');
  assert.equal(saved.eligibilityReviewDecision, 'CONTINUE');
  assert.equal(saved.eligibilityReviewedByName, 'Ama Admin');
  assert.equal(saved.rejectionReason, null);
  assert.equal(db.invitations.length, 1);
  assert.equal(db.emails.length, 1);
  assert.match(db.emails[0].subject, /continue your Digital Futures application/);
  assert.match(db.emails[0].text, /After this review, you are eligible to continue/);
  assert.match(db.emails[0].text, /basic-skills-test\//);
  assert.ok(db.history.some((entry) => /continued after review/.test(entry.note) && /Date of birth/.test(entry.note)));
  // The automatic re-check now leaves this application alone.
  assert.equal(hasContinueDecision(saved), true);
});

test('an applicant who already took the test goes to committee review without a new link', async () => {
  reset();
  addApplicant({ id: 'gh2', submittedTest: true });
  const result = await reviewIneligibleApplicant({ applicantId: 'gh2', decision: 'CONTINUE', note: 'Qualification is equivalent', user: ghanaAdmin });
  assert.equal(result.status, 'SKILLS_TEST_COMPLETED_PENDING_REVIEW');
  assert.equal(db.invitations.length, 0);
  assert.match(db.emails[0].text, /already completed the Basic IT Skills Test/);
});

test('country admins cannot review another country, and the record is reported as not found', async () => {
  reset();
  addApplicant({ id: 'ke1', country: 'Kenya' });
  await assert.rejects(
    reviewIneligibleApplicant({ applicantId: 'ke1', decision: 'CONTINUE', note: 'Trying another country', user: ghanaAdmin }),
    { statusCode: 404 }
  );
  assert.equal(db.applicants.get('ke1').status, 'INELIGIBLE');
});

test('an application is not reopened while the person has another open application', async () => {
  reset();
  addApplicant({ id: 'old' });
  addApplicant({ id: 'new', status: 'ELIGIBLE_PENDING_SKILLS_TEST', activeEmailKey: 'kofi@example.test', applicationReference: 'APP-DF-2' });
  await assert.rejects(
    reviewIneligibleApplicant({ applicantId: 'old', decision: 'CONTINUE', note: 'Was wrongly screened out', user: ghanaAdmin }),
    { statusCode: 409, message: /APP-DF-2/ }
  );
  assert.equal(db.applicants.get('old').status, 'INELIGIBLE');
  assert.equal(db.emails.length, 0);
});

test('terminating records the decision and only emails applicants who were never told', async () => {
  reset();
  addApplicant({ id: 'told' });
  addApplicant({ id: 'untold', email: 'b@example.test', normalizedEmail: 'b@example.test', rejectionEmailStatus: 'NOT_SENT' });
  const told = await reviewIneligibleApplicant({ applicantId: 'told', decision: 'TERMINATE', note: 'Age is clearly outside the range', user: ghanaAdmin });
  assert.equal(told.alreadyTold, true);
  assert.equal(db.emails.length, 0);
  assert.equal(db.applicants.get('told').eligibilityReviewDecision, 'TERMINATE');
  assert.equal(db.applicants.get('told').status, 'INELIGIBLE');

  const untold = await reviewIneligibleApplicant({ applicantId: 'untold', decision: 'TERMINATE', note: 'Age is clearly outside the range', user: ghanaAdmin });
  assert.equal(untold.emailSent, true);
  assert.equal(db.emails.length, 1);
  assert.match(db.emails[0].subject, /eligibility result/);

  await assert.rejects(
    reviewIneligibleApplicant({ applicantId: 'told', decision: 'TERMINATE', note: 'Clicked twice by mistake', user: ghanaAdmin }),
    { statusCode: 409 }
  );
});

test('a terminated application can still be continued if staff change their mind', async () => {
  reset();
  addApplicant({ id: 'gh3', eligibilityReviewDecision: 'TERMINATE' });
  const result = await reviewIneligibleApplicant({ applicantId: 'gh3', decision: 'CONTINUE', note: 'New evidence of qualification', user: ghanaAdmin });
  assert.equal(result.decision, 'CONTINUE');
  assert.equal(db.applicants.get('gh3').eligibilityReviewDecision, 'CONTINUE');
});

test('the continue email escapes names typed by applicants', () => {
  const email = buildContinuedEmail({ firstName: '<b>X</b>', pathway: 'DIGITAL_ENTREPRENEURSHIP', country: 'Ghana', applicationReference: 'R1' }, { status: 'PENDING_REVIEW' });
  assert.ok(!email.html.includes('<b>X</b>'));
  assert.match(email.text, /selection committee for review/);
});

test('an application held for a manual check can be continued; the email does not mention an earlier rejection', async () => {
  reset();
  addApplicant({
    id: 'chk1', status: 'PENDING_REVIEW', screeningStatus: 'PENDING_REVIEW', isEligible: false,
    activeEmailKey: 'kofi@example.test', eligibilityReasonCodes: ['EDUCATION_OTHER_REVIEW'], eligibilityDetails: {},
    rejectionReasonCode: null, rejectionReason: null, rejectionEmailStatus: null,
  });
  const result = await reviewIneligibleApplicant({ applicantId: 'chk1', decision: 'CONTINUE', note: 'HND is equivalent to a diploma', user: ghanaAdmin });
  const saved = db.applicants.get('chk1');
  assert.equal(result.status, 'ELIGIBLE_PENDING_SKILLS_TEST');
  assert.equal(saved.eligibilityDetails.neededCheck, true);
  assert.equal(db.invitations.length, 1);
  assert.match(db.emails[0].text, /checked your application\. You are eligible/);
  assert.doesNotMatch(db.emails[0].text, /ignore the earlier email/);
});

test('terminating an application held for a manual check closes it and tells the applicant', async () => {
  reset();
  addApplicant({
    id: 'chk2', status: 'PENDING_REVIEW', screeningStatus: 'PENDING_REVIEW', isEligible: false,
    activeEmailKey: 'kofi@example.test', activePhoneKey: '233200000000', eligibilityReasonCodes: ['MISSING_AGE_INFORMATION'], eligibilityDetails: {},
    rejectionReasonCode: null, rejectionReason: null, rejectionEmailStatus: null,
  });
  const result = await reviewIneligibleApplicant({ applicantId: 'chk2', decision: 'TERMINATE', note: 'ID shows they are 40 years old', user: ghanaAdmin });
  const saved = db.applicants.get('chk2');
  assert.equal(result.status, 'INELIGIBLE');
  assert.equal(saved.status, 'INELIGIBLE');
  assert.equal(saved.activeEmailKey, null);
  assert.equal(saved.activePhoneKey, null);
  assert.equal(saved.eligibilityReviewDecision, 'TERMINATE');
  assert.equal(result.emailSent, true);
  assert.doesNotMatch(db.emails[0].text, /manual check/);
  // A second click does nothing.
  await assert.rejects(
    reviewIneligibleApplicant({ applicantId: 'chk2', decision: 'TERMINATE', note: 'Clicked twice by mistake', user: ghanaAdmin }),
    { statusCode: 409 }
  );
});
