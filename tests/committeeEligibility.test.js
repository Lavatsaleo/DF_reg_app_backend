const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateEligibility } = require('../src/controllers/registration.controller');
const {
  responsesToAnswers,
  describeIneligibilityReasons,
} = require('../src/services/committeeEligibility.service');

const APPLIED_ON = new Date('2026-11-11T09:00:00Z');

// Saved answers as they are stored in RegistrationResponse.
function saved(code, fields) {
  return { questionCode: code, valueText: null, valueJson: null, valueNumber: null, valueBoolean: null, valueDate: null, ...fields };
}

test('saved answers are read back in the shape the eligibility rules use', () => {
  const answers = responsesToAnswers([
    saved('COUNTRY', { valueText: 'Kenya' }),
    saved('DISABILITY_TYPE', { valueText: 'Blind, Deaf', valueJson: ['Blind', 'Deaf'] }),
    saved('HAS_DISABILITY', { valueBoolean: true }),
    saved('DATE_OF_BIRTH', { valueDate: new Date('1990-01-15T00:00:00Z') }),
  ]);
  assert.deepEqual(answers, [
    { questionCode: 'COUNTRY', answer: 'Kenya' },
    { questionCode: 'DISABILITY_TYPE', answer: ['Blind', 'Deaf'] },
    { questionCode: 'HAS_DISABILITY', answer: 'Yes' },
    { questionCode: 'DATE_OF_BIRTH', answer: '1990-01-15' },
  ]);
});

test('an applicant failing several rules gets every reason, one point each', () => {
  const answers = responsesToAnswers([
    saved('COUNTRY', { valueText: 'Kenya' }),
    saved('DATE_OF_BIRTH', { valueText: '1985-01-15' }),
    saved('HAS_DISABILITY', { valueText: 'No', valueBoolean: false }),
    saved('EDUCATION_LEVEL', { valueText: 'Senior Secondary' }),
    saved('TRAINING_AVAILABILITY', { valueText: 'No', valueBoolean: false }),
  ]);
  const result = calculateEligibility(answers, APPLIED_ON, 'PHYSICAL_ACADEMY');
  assert.equal(result.screeningStatus, 'NOT_ELIGIBLE');

  const reasons = describeIneligibilityReasons({
    pathway: 'PHYSICAL_ACADEMY',
    country: 'Kenya',
    status: 'INELIGIBLE',
    eligibilityReasonCodes: result.reasonCodes,
    eligibilityDetails: result.criterionResults,
  });
  assert.equal(reasons.length, 4);
  assert.match(reasons[0], /^Age: 41 at application\. Physical Academy accepts applicants aged 18–33 years at the time of application\.$/);
  assert.ok(reasons.some((reason) => /^Disability: answered "No"/.test(reason)));
  assert.ok(reasons.some((reason) => /^Education: highest completed level is "Senior Secondary"\. Physical Academy in Kenya requires Bachelor's degree or Postgraduate\.$/.test(reason)));
  assert.ok(reasons.some((reason) => /^Availability:/.test(reason)));
});

test('manual-check reasons are not listed as reasons for being not eligible', () => {
  const reasons = describeIneligibilityReasons({
    pathway: 'DIGITAL_ENTREPRENEURSHIP',
    country: 'Kenya',
    status: 'INELIGIBLE',
    eligibilityReasonCodes: ['LOCATION_OUTSIDE_AREA_REVIEW', 'ENTREPRENEURSHIP_AVAILABILITY_REQUIRED'],
    eligibilityDetails: {},
  });
  assert.deepEqual(reasons, ['Availability: did not confirm they can give about 5 hours a week for at least 3 months.']);
});

test('Digital Entrepreneurship answer rules name the question and the answer given', () => {
  const reasons = describeIneligibilityReasons({
    pathway: 'DIGITAL_ENTREPRENEURSHIP',
    status: 'INELIGIBLE',
    eligibilityReasonCodes: ['ENTREPRENEURSHIP_BUSINESS_IDEA_REQUIRED'],
    eligibilityDetails: { answerRules: [{ reasonCode: 'ENTREPRENEURSHIP_BUSINESS_IDEA_REQUIRED', answer: 'I do not have a business or an idea' }] },
  });
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /Answered "I do not have a business or an idea"\./);
});

test('older records without reason codes fall back to the reasons emailed to the applicant', () => {
  const reasons = describeIneligibilityReasons({
    status: 'INELIGIBLE',
    eligibilityReasonCodes: [],
    rejectionReason: 'Applicants for this pathway must be aged 18–33. Unfortunately, you do not meet the age requirement. This academy requires you to be available.',
  });
  assert.equal(reasons.length, 3);
});

test('an eligible applicant stays with the committee', () => {
  const answers = responsesToAnswers([
    saved('COUNTRY', { valueText: 'Kenya' }),
    saved('DATE_OF_BIRTH', { valueText: '2000-01-15' }),
    saved('HAS_DISABILITY', { valueText: 'Yes', valueBoolean: true }),
    saved('EDUCATION_LEVEL', { valueText: "Bachelor's degree" }),
    saved('TRAINING_AVAILABILITY', { valueText: 'Yes', valueBoolean: true }),
  ]);
  assert.equal(calculateEligibility(answers, APPLIED_ON, 'PHYSICAL_ACADEMY').screeningStatus, 'ELIGIBLE');
});
