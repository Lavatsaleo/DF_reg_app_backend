const test = require('node:test');
const assert = require('node:assert/strict');
const { sexName, disabilityTypes, sourceName, ageBand, regionName, getDashboardFilters, summarizeApplications } = require('../src/services/applicationDashboard.service');
const admin = { role: 'ADMIN' };
test('roles and country scopes are enforced', () => {
  for (const role of ['COMMITTEE_MEMBER', 'COMMITTEE_CHAIRPERSON', undefined]) assert.throws(() => getDashboardFilters({ role }), { status: 403 });
  // Country admins see only their own country and must have one.
  const countryAdmin = { role: 'COUNTRY_ADMIN', country: 'Ghana' };
  assert.equal(getDashboardFilters(countryAdmin).country, 'Ghana');
  assert.deepEqual(getDashboardFilters(countryAdmin).countries, ['Ghana']);
  assert.throws(() => getDashboardFilters(countryAdmin, { country: 'Kenya' }), { status: 403 });
  assert.throws(() => getDashboardFilters({ role: 'COUNTRY_ADMIN' }), { status: 403 });
  const mixed = [{ country: 'Ghana', createdAt: '2026-10-01T00:00:00Z' }, { country: 'Kenya', createdAt: '2026-10-01T00:00:00Z' }];
  assert.equal(summarizeApplications(mixed, getDashboardFilters(countryAdmin)).totals.applications, 1);
  const viewer = { role: 'VIEWER', country: 'Kenya' };
  assert.equal(getDashboardFilters(viewer).country, 'Kenya');
  assert.throws(() => getDashboardFilters(viewer, { country: 'Ghana' }), { status: 403 });
  assert.throws(() => getDashboardFilters({ role: 'VIEWER', country: 'Invalid' }), { status: 403 });
  assert.throws(() => getDashboardFilters(admin, { month: '2026-13' }), { status: 400 });
});
test('age boundaries and missing values do not lose applications', () => {
  assert.deepEqual([17,18,24,25,29,30,35,36,45,46,null,-1,121].map(ageBand), ['Under 18','18–24','18–24','25–29','25–29','30–35','30–35','36–45','36–45','46+','Not recorded','Not recorded','Not recorded']);
});
test('UTC month filtering, missing geography and submitted-test metrics', () => {
  const rows = [
    { country: 'Kenya', county: 'Nairobi', ageAtApplication: 24, createdAt: '2026-09-30T23:30:00-01:00', isEligible: true, status: 'APPROVED_FOR_ENROLLMENT', skillsTestAttempts: [{ percentage: 80 }], email: 'must-not-leak@example.test' },
    { country: 'Kenya', ageAtApplication: null, createdAt: '2026-10-02T00:00:00Z' },
    { country: 'Ghana', ageAtApplication: 30, createdAt: '2026-10-02T00:00:00Z' },
    { country: 'Kenya', ageAtApplication: 40, createdAt: '2026-09-01T00:00:00Z' },
  ];
  const result = summarizeApplications(rows, getDashboardFilters({ role:'VIEWER', country:'Kenya' }, { month:'2026-10' }));
  assert.equal(result.totals.applications, 2);
  assert.equal(result.totals.skillsTestCompleted, 1);
  assert.equal(result.totals.averageTestScore, 80);
  assert.equal(result.totals.shortlisted, 1);
  assert.equal(result.regions.find(r => r.name === 'Not recorded').count, 1);
  assert.equal(result.ages.reduce((n,r)=>n+r.count,0), 2);
  assert.ok(!JSON.stringify(result).includes('must-not-leak'));
});
test('region names are matched to the official list', () => {
  assert.equal(regionName({country:'Nigeria',state:'FCT'}), 'Abuja Federal Capital Territory');
});
test('gender filter and disaggregation keep every application counted once', () => {
  assert.deepEqual(['Female', ' male ', 'F', 'm', '', null, 'Other', 'Prefer not to say'].map(sexName), ['Female', 'Male', 'Female', 'Male', 'Not stated', 'Not stated', 'Not stated', 'Not stated']);
  assert.throws(() => getDashboardFilters(admin, { sex: 'Unknown' }), { status: 400 });
  const rows = [
    { country: 'Kenya', sex: 'Female', ageAtApplication: 22, pathway: 'VIRTUAL_ACADEMY', createdAt: '2026-10-01T00:00:00Z', isEligible: true, status: 'APPROVED_FOR_ENROLLMENT', skillsTestAttempts: [{ percentage: 90 }] },
    { country: 'Kenya', sex: 'female', ageAtApplication: 26, pathway: 'VIRTUAL_ACADEMY', createdAt: '2026-10-02T00:00:00Z', isEligible: true },
    { country: 'Ghana', sex: 'Male', ageAtApplication: 22, pathway: 'PHYSICAL_ACADEMY', createdAt: '2026-10-03T00:00:00Z', isEligible: false },
    { country: 'Ghana', sex: null, ageAtApplication: 31, pathway: 'PHYSICAL_ACADEMY', createdAt: '2026-10-03T00:00:00Z', isEligible: true },
  ];
  const all = summarizeApplications(rows, getDashboardFilters(admin));
  assert.deepEqual(all.genders.map(g => [g.name, g.count]), [['Female', 2], ['Male', 1], ['Not stated', 1]]);
  for (const list of [all.ages, all.countries, all.pathways, all.monthly, all.regions, all.genders]) {
    for (const item of list) assert.equal(Object.values(item.bySex).reduce((n, v) => n + v, 0), item.count);
  }
  assert.deepEqual(all.ages.find(a => a.name === '18–24').bySex, { Female: 1, Male: 1, 'Not stated': 0 });
  assert.deepEqual(all.genderFunnel.map(s => [s.name, s.bySex.Female, s.bySex.Male]), [['Applied', 2, 1], ['Initially eligible', 2, 0], ['ICT test completed', 1, 0], ['Shortlisted / enrolled', 1, 0]]);
  const women = summarizeApplications(rows, getDashboardFilters(admin, { sex: 'Female' }));
  assert.equal(women.totals.applications, 2);
  assert.equal(women.totals.shortlisted, 1);
  assert.equal(women.countries.find(c => c.name === 'Ghana').count, 0);
  assert.equal(summarizeApplications(rows, getDashboardFilters(admin, { sex: 'Not stated' })).totals.applications, 1);
});
test('disability types and awareness sources map both form wordings onto one list', () => {
  assert.deepEqual(disabilityTypes({ disabilityType: 'Physical disability (mobility impairments, short stature, cerebral palsy, spina bifida), Person who is blind' }), ['Physical disability', 'Blind']);
  assert.deepEqual(disabilityTypes({ disabilityType: 'Deaf-blindness' }), ['Deaf-blindness']);
  assert.deepEqual(disabilityTypes({ disabilityType: 'Deaf, Low vision' }), ['Low vision', 'Deaf']);
  assert.deepEqual(disabilityTypes({ disabilityType: '' }), ['Type not recorded']);
  assert.deepEqual(['TV', 'Television', 'Social Media', 'Friend / family', 'Friends / Relatives', 'Organisation of persons with disabilities (OPD)', 'Employer / BDN', 'Something else', ''].map(sourceName),
    ['TV', 'TV', 'Social media', 'Friends or family', 'Friends or family', 'Organisation of persons with disabilities', 'Employer or BDN', 'Other', 'Not recorded']);
  const rows = [
    { country: 'Kenya', sex: 'Female', createdAt: '2026-10-01T00:00:00Z', hasDisability: true, disabilityType: 'Albinism, Low vision', heardAboutProject: 'Radio' },
    { country: 'Kenya', sex: 'Male', createdAt: '2026-10-01T00:00:00Z', hasDisability: true, disabilityType: 'Low vision', heardAboutProject: 'Radio' },
    { country: 'Kenya', sex: 'Male', createdAt: '2026-10-01T00:00:00Z', hasDisability: false, heardAboutProject: '' },
  ];
  const result = summarizeApplications(rows, getDashboardFilters(admin));
  assert.equal(result.disability.count, 2);
  assert.deepEqual(result.disability.bySex, { Female: 1, Male: 1, 'Not stated': 0 });
  assert.equal(result.disability.types.find(t => t.name === 'Low vision').count, 2);
  assert.equal(result.disability.types.find(t => t.name === 'Albinism').count, 1);
  assert.equal(result.sources.find(t => t.name === 'Radio').count, 2);
  assert.equal(result.sources.find(t => t.name === 'Not recorded').count, 1);
});
test('controller limits the query to scope and selects no identities', async () => {
  const prismaPath = require.resolve('../src/config/prisma');
  let queries = [];
  require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { applicant: { findMany: async query => { queries.push(query); return []; } } } };
  const { getApplicationDashboard } = require('../src/controllers/applicationDashboard.controller');
  const response = () => ({ code: 200, set() { return this; }, status(n) { this.code=n; return this; }, json(data) { this.data=data; return this; } });
  const user = { role:'VIEWER', country:'Kenya' };
  const live = response();
  await getApplicationDashboard({ user, query:{} }, live);
  assert.equal(live.code,200);
  assert.deepEqual(queries[0].where, {country:'Kenya'});
  assert.equal(queries[0].select.email, undefined);
  assert.equal(queries[0].select.sex, true);
  assert.equal(queries[0].select.disabilityType, true);
  assert.equal(queries[0].select.heardAboutProject, true);
  assert.deepEqual(queries[0].select.skillsTestAttempts.where, {status:'SUBMITTED'});
  const denied = response();
  await getApplicationDashboard({ user, query:{country:'Ghana'} }, denied);
  assert.equal(denied.code,403);
  // Showcase data is gone: an old "mode=demo" link still reads live data.
  await getApplicationDashboard({ user, query:{mode:'demo'} }, response());
  assert.equal(queries.length,2);
});
test('each region carries its own month, pathway, disability and outcome counts for the map profile', () => {
  const rows = [
    { country: 'Kenya', county: 'Nairobi', sex: 'Female', pathway: 'PHYSICAL_ACADEMY', hasDisability: true, isEligible: true, status: 'ENROLLED_IN_DHIS2_PROGRAM', createdAt: '2026-09-03T00:00:00Z' },
    { country: 'Kenya', county: 'Nairobi', sex: 'Male', pathway: 'VIRTUAL_ACADEMY', isEligible: false, createdAt: '2026-10-03T00:00:00Z' },
    { country: 'Kenya', county: 'Mombasa', sex: 'Male', pathway: 'VIRTUAL_ACADEMY', createdAt: '2026-10-04T00:00:00Z' },
  ];
  const nairobi = summarizeApplications(rows, getDashboardFilters(admin)).regions.find(r => r.name === 'Nairobi');
  assert.equal(nairobi.count, 2);
  assert.deepEqual(nairobi.byMonth, { '2026-09': 1, '2026-10': 1 });
  assert.deepEqual(nairobi.byPathway, { PHYSICAL_ACADEMY: 1, VIRTUAL_ACADEMY: 1, DIGITAL_ENTREPRENEURSHIP: 0 });
  assert.equal(nairobi.withDisability, 1);
  assert.equal(nairobi.eligible, 1);
  assert.equal(nairobi.shortlisted, 1);
});
