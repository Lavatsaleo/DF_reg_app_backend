const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateEligibility } = require('../src/controllers/registration.controller');

// Ages at the time of application, every country, from 4 December 2026: Physical 18–33, Virtual 18–34,
// Digital Entrepreneurship 18–40. Before then: 18–33 for both academies and 18–45 for Digital Entrepreneurship.
const APPLIED_ON = new Date('2026-11-11T09:00:00Z');

function birthDateForAge(age) {
  // A birthday well before the application date, so the age is exactly `age`.
  return `${APPLIED_ON.getUTCFullYear() - age}-01-15`;
}

function ageReasons(pathway, country, age) {
  const responses = [
    { questionCode: 'COUNTRY', answer: country },
    { questionCode: 'DATE_OF_BIRTH', answer: birthDateForAge(age) },
  ];
  const result = calculateEligibility(responses, APPLIED_ON, pathway);
  return result.reasonCodes.filter((code) => /AGE/.test(code));
}

// Ages per pathway and country, for applications made after the December 2026 change.
const AFTER_CHANGE = new Date('2026-12-10T09:00:00Z');
const AGE_LIMITS = {
  PHYSICAL_ACADEMY: { Kenya: 33, Ghana: 33, Nigeria: 33, Zambia: 33 },
  VIRTUAL_ACADEMY: { Kenya: 34, Ghana: 34, Nigeria: 34, Zambia: 34 },
  DIGITAL_ENTREPRENEURSHIP: { Kenya: 40, Ghana: 40, Nigeria: 40, Zambia: 40 },
};

function ageReasonsOn(appliedOn, pathway, country, age) {
  const responses = [
    { questionCode: 'COUNTRY', answer: country },
    { questionCode: 'DATE_OF_BIRTH', answer: `${appliedOn.getUTCFullYear() - age}-01-15` },
  ];
  return calculateEligibility(responses, appliedOn, pathway).reasonCodes.filter((code) => /AGE/.test(code));
}

for (const [pathway, byCountry] of Object.entries(AGE_LIMITS)) {
  const reason = pathway === 'DIGITAL_ENTREPRENEURSHIP' ? 'AGE_OUTSIDE_REVIEW_RANGE' : 'ACADEMY_AGE_OUTSIDE_RANGE';
  for (const [country, maxAge] of Object.entries(byCountry)) {
    test(`${pathway} in ${country}: 18 and ${maxAge} pass, 17 and ${maxAge + 1} do not`, () => {
      assert.deepEqual(ageReasonsOn(AFTER_CHANGE, pathway, country, 18), []);
      assert.deepEqual(ageReasonsOn(AFTER_CHANGE, pathway, country, maxAge), []);
      assert.deepEqual(ageReasonsOn(AFTER_CHANGE, pathway, country, 17), [reason]);
      assert.deepEqual(ageReasonsOn(AFTER_CHANGE, pathway, country, maxAge + 1), [reason]);
    });
  }
}

for (const country of ['Kenya', 'Ghana', 'Nigeria', 'Zambia']) {
  test(`${country} applicants who applied before the December 2026 change keep the earlier age limits`, () => {
    assert.deepEqual(ageReasons('VIRTUAL_ACADEMY', country, 33), []);
    assert.deepEqual(ageReasons('VIRTUAL_ACADEMY', country, 34), ['ACADEMY_AGE_OUTSIDE_RANGE']);
    assert.deepEqual(ageReasons('DIGITAL_ENTREPRENEURSHIP', country, 45), []);
    assert.deepEqual(ageReasons('DIGITAL_ENTREPRENEURSHIP', country, 46), ['AGE_OUTSIDE_REVIEW_RANGE']);
  });
}

test('the earlier rules change only the age limit: Kenya keeps its location check and Nigeria its education minimum', () => {
  const { getEligibilityRules } = require('../src/data/pathwayEligibility');
  const kenya = getEligibilityRules('DIGITAL_ENTREPRENEURSHIP', 'Kenya', APPLIED_ON);
  assert.equal(kenya.maxAge, 45);
  assert.equal(kenya.locationQuestionCode, 'COUNTY');
  assert.equal(getEligibilityRules('DIGITAL_ENTREPRENEURSHIP', 'Nigeria', AFTER_CHANGE).maxAge, 40);
  assert.ok(getEligibilityRules('DIGITAL_ENTREPRENEURSHIP', 'Nigeria', APPLIED_ON).education.includes('Senior Secondary'));
});

function educationReasons(appliedOn, country, educationLevel) {
  const responses = [
    { questionCode: 'COUNTRY', answer: country },
    { questionCode: 'DATE_OF_BIRTH', answer: `${appliedOn.getUTCFullYear() - 30}-01-15` },
    { questionCode: 'EDUCATION_LEVEL', answer: educationLevel },
    { questionCode: 'TRAINING_AVAILABILITY', answer: 'Yes' },
  ];
  return calculateEligibility(responses, appliedOn, 'DIGITAL_ENTREPRENEURSHIP').reasonCodes.filter((code) => /EDUCATION/.test(code));
}

test('Ghana Digital Entrepreneurship needs Senior High School from December 2026', () => {
  assert.deepEqual(educationReasons(AFTER_CHANGE, 'Ghana', 'Senior Secondary'), []);
  assert.deepEqual(educationReasons(AFTER_CHANGE, 'Ghana', 'Junior Secondary'), ['EDUCATION_BELOW_MINIMUM']);
  assert.deepEqual(educationReasons(AFTER_CHANGE, 'Nigeria', 'Junior Secondary'), ['EDUCATION_BELOW_MINIMUM']);
});

test('Ghana Digital Entrepreneurship applicants from before December 2026 keep the Junior High School minimum', () => {
  assert.deepEqual(educationReasons(APPLIED_ON, 'Ghana', 'Junior Secondary'), []);
  assert.deepEqual(educationReasons(APPLIED_ON, 'Ghana', 'Primary'), ['EDUCATION_BELOW_MINIMUM']);
});
