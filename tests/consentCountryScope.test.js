const test = require('node:test');
const assert = require('node:assert/strict');

// Replace the Prisma client before the controllers load, so no database is needed.
const calls = [];
const applicants = [
  { id: 'gh1', country: 'Ghana', pathway: 'PHYSICAL_ACADEMY', createdAt: new Date(), responses: [] },
  { id: 'ke1', country: 'Kenya', pathway: 'PHYSICAL_ACADEMY', createdAt: new Date(), responses: [] },
];
const fakePrisma = {
  applicant: {
    findMany: async (query) => { calls.push(['applicant.findMany', query]); return []; },
    findFirst: async (query) => { calls.push(['applicant.findFirst', query]); return applicants.find((a) => a.id === query.where.id) || null; },
  },
  consentSupportRequest: {
    findMany: async (query) => { calls.push(['support.findMany', query]); return []; },
    updateMany: async (query) => { calls.push(['support.updateMany', query]); return { count: 1 }; },
  },
};
const prismaPath = require.resolve('../src/config/prisma');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: fakePrisma };

const { getConsentRecords, getConsentRecord } = require('../src/controllers/consent.controller');
const { markSupportRequestContacted } = require('../src/controllers/consentSupport.controller');

function fakeRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

const ghanaAdmin = { id: 'u1', role: 'COUNTRY_ADMIN', country: 'Ghana' };
const superAdmin = { id: 'u0', role: 'ADMIN' };

test('country admins only list consents and explanation requests from their own country', async () => {
  calls.length = 0;
  const res = fakeRes();
  await getConsentRecords({ user: ghanaAdmin, query: { country: 'Kenya' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.countries, ['Ghana']);
  assert.equal(res.body.countryLocked, true);
  assert.equal(calls.find(([name]) => name === 'applicant.findMany')[1].where.country, 'Ghana');
  assert.equal(calls.find(([name]) => name === 'support.findMany')[1].where.country, 'Ghana');
});

test('super admins can still choose any country or see all of them', async () => {
  calls.length = 0;
  const res = fakeRes();
  await getConsentRecords({ user: superAdmin, query: {} }, res);
  assert.equal(res.body.countryLocked, false);
  assert.equal(res.body.countries.length > 1, true);
  assert.equal(calls.find(([name]) => name === 'applicant.findMany')[1].where.country, undefined);
});

test('a country admin without a country sees nothing', async () => {
  const res = fakeRes();
  await getConsentRecords({ user: { role: 'COUNTRY_ADMIN' }, query: {} }, res);
  assert.equal(res.statusCode, 403);
  const mark = fakeRes();
  await markSupportRequestContacted({ user: { role: 'COUNTRY_ADMIN' }, params: { id: 'r1' } }, mark);
  assert.equal(mark.statusCode, 403);
});

test('a consent record from another country is reported as not found', async () => {
  const other = fakeRes();
  await getConsentRecord({ user: ghanaAdmin, params: { applicantId: 'ke1' } }, other);
  assert.equal(other.statusCode, 404);
  const own = fakeRes();
  await getConsentRecord({ user: ghanaAdmin, params: { applicantId: 'gh1' } }, own);
  assert.equal(own.statusCode, 200);
});

test('country admins can only mark requests from their own country as contacted', async () => {
  calls.length = 0;
  await markSupportRequestContacted({ user: ghanaAdmin, params: { id: 'r1' } }, fakeRes());
  assert.equal(calls[0][1].where.country, 'Ghana');
  calls.length = 0;
  await markSupportRequestContacted({ user: superAdmin, params: { id: 'r1' } }, fakeRes());
  assert.equal(calls[0][1].where.country, undefined);
});
