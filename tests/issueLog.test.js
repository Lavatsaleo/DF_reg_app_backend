const test = require('node:test');
const assert = require('node:assert/strict');

// In-memory stand-in for the database.
const state = { issues: [], updates: [], next: 1 };
const withUpdates = (issue) => ({ ...issue, updates: state.updates.filter((u) => u.issueId === issue.id) });
const fakePrisma = {
  issueReport: {
    findMany: async ({ where }) => state.issues.filter((i) => !where.country || i.country === where.country).map(withUpdates),
    findUnique: async ({ where }) => state.issues.find((i) => i.id === where.id) || null,
    create: async ({ data }) => {
      const issue = { id: `i${state.next}`, issueNumber: state.next, resolvedAt: null, createdAt: new Date(), updatedAt: new Date(), ...data };
      state.next += 1; state.issues.push(issue); return withUpdates(issue);
    },
    update: async ({ where, data }) => withUpdates(Object.assign(state.issues.find((i) => i.id === where.id), data)),
  },
  issueUpdate: { create: async ({ data }) => { state.updates.push({ id: `u${state.updates.length + 1}`, createdAt: new Date(), ...data }); } },
  $transaction: async (fn) => fn(fakePrisma),
};
const prismaPath = require.resolve('../src/config/prisma');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: fakePrisma };

const issues = require('../src/services/issueLog.service');

const admin = { id: 'a1', role: 'ADMIN', fullName: 'Super Admin' };
const kenya = { id: 'k1', role: 'COUNTRY_ADMIN', country: 'Kenya', fullName: 'Kenya Admin' };
const ghana = { id: 'g1', role: 'COUNTRY_ADMIN', country: 'Ghana', fullName: 'Ghana Admin' };
const goodIssue = { title: 'Test link not opening', description: 'Applicants see an error when they open the test link.', priority: 'critical', category: 'SKILLS_TEST' };

test('country admins log issues for their own country only, whatever country they send', async () => {
  state.issues = []; state.updates = []; state.next = 1;
  const issue = await issues.createIssue(kenya, { ...goodIssue, country: 'Ghana' });
  assert.equal(issue.country, 'Kenya');
  assert.equal(issue.reference, 'ISS-0001');
  assert.equal(issue.priority, 'CRITICAL');
  assert.equal(issue.reportedByName, 'Kenya Admin');
  assert.equal(issue.status, 'NOT_STARTED');
  await assert.rejects(issues.createIssue(admin, goodIssue), { statusCode: 400 }, 'super admins must choose a country');
  assert.equal((await issues.createIssue(admin, { ...goodIssue, country: 'ghana' })).country, 'Ghana');
  await assert.rejects(issues.createIssue({ role: 'COUNTRY_ADMIN' }, goodIssue), { statusCode: 403 });
});

test('each country sees only its own issues; super admins see all or one country', async () => {
  assert.deepEqual((await issues.listIssues(kenya)).issues.map((i) => i.country), ['Kenya']);
  assert.deepEqual((await issues.listIssues(ghana, { country: 'Kenya' })).issues.map((i) => i.country), ['Ghana']);
  assert.equal((await issues.listIssues(admin)).issues.length, 2);
  assert.equal((await issues.listIssues(admin, { country: 'Kenya' })).issues.length, 1);
});

test('another country cannot update an issue, and changes are kept as history', async () => {
  await assert.rejects(issues.updateIssue(ghana, 'i1', { note: 'Same here.' }), { statusCode: 404 });
  const updated = await issues.updateIssue(admin, 'i1', { status: 'in_progress', priority: 'HIGH', note: 'Looking at the server logs.' });
  assert.equal(updated.status, 'IN_PROGRESS');
  assert.equal(updated.updates.length, 1);
  assert.deepEqual(updated.updates[0].changes.map((c) => c.field).sort(), ['priority', 'status']);
  assert.equal(updated.updates[0].note, 'Looking at the server logs.');
});

test('country admins comment; only the super admin sets the status or priority', async () => {
  await assert.rejects(issues.updateIssue(kenya, 'i1', { status: 'FIXED' }), { statusCode: 403 });
  await assert.rejects(issues.updateIssue(kenya, 'i1', { priority: 'LOW' }), { statusCode: 403 });
  const commented = await issues.updateIssue(kenya, 'i1', { note: 'Two more applicants called today.' });
  assert.equal(commented.updates.at(-1).authorName, 'Kenya Admin');
  // Sending the current values back is not a change, so a country admin's comment form still works.
  assert.ok(await issues.updateIssue(kenya, 'i1', { status: 'IN_PROGRESS', note: 'Still happening.' }));
});

test('Fixed records the date, reopening clears it, and an empty update is refused', async () => {
  assert.equal(state.issues[0].status, 'IN_PROGRESS');
  const fixed = await issues.updateIssue(admin, 'i1', { status: 'FIXED', note: 'Question bank loaded on the server.' });
  assert.ok(fixed.resolvedAt);
  const reopened = await issues.updateIssue(admin, 'i1', { status: 'NOT_STARTED', note: 'Happening again for one applicant.' });
  assert.equal(reopened.resolvedAt, null);
  await assert.rejects(issues.updateIssue(admin, 'i1', {}), /Nothing to save/);
  await assert.rejects(issues.updateIssue(admin, 'i1', { status: 'CLOSED' }), /valid status/);
});

test('new issues need a title and a description; unknown values are refused or defaulted', () => {
  assert.throws(() => issues.validateNewIssue({ title: 'Bug', description: 'Something is broken here.' }), /short title/);
  assert.throws(() => issues.validateNewIssue({ title: 'Upload fails', description: 'broken' }), /Describe the issue/);
  const fields = issues.validateNewIssue({ ...goodIssue, priority: 'urgent!!', category: 'nope', applicationReference: ' app-df-2026-abc ' });
  assert.equal(fields.priority, 'MEDIUM');
  assert.equal(fields.category, 'OTHER');
  assert.equal(fields.applicationReference, 'APP-DF-2026-ABC');
  assert.throws(() => issues.planIssueUpdate({ status: 'NOT_STARTED' }, { priority: 'URGENT' }), /valid priority/);
});
