const test = require("node:test");
const assert = require("node:assert/strict");
const { buildSubmissionFromDraft } = require("../src/controllers/registration.controller");
const { buildSubmittedForYouEmail } = require("../src/services/staffSubmission.service");

test("a saved application is sent the way the form sends it: visible questions and consent only", () => {
  const submission = buildSubmissionFromDraft({
    pathway: "PHYSICAL_ACADEMY",
    documentType: null,
    answers: {
      COUNTRY: "Kenya",
      FIRST_NAME: "Amina",
      EDUCATION_LEVEL: "Bachelor's degree",
      // Left over from an earlier choice: its question is hidden now, so it is not sent.
      EDUCATION_LEVEL_OTHER: "old answer",
      CONSENT_VERSION: "v1",
      CONSENT_SIGNATURE_DATA: "Amina",
      CONSENT_ASSISTANT_NAME: "",
    },
  });
  const codes = submission.responses.map((response) => response.questionCode);
  assert.equal(submission.pathway, "PHYSICAL_ACADEMY");
  assert.equal(submission.registrationMode, "PHYSICAL");
  assert.equal(submission.documentType, "DISABILITY_DOCUMENT");
  assert.ok(codes.includes("FIRST_NAME"));
  assert.ok(codes.includes("LAST_NAME"), "unanswered visible questions are sent empty, as the form does");
  assert.equal(submission.responses.find((response) => response.questionCode === "LAST_NAME").answer, null);
  assert.ok(!codes.includes("EDUCATION_LEVEL_OTHER"));
  assert.ok(codes.includes("CONSENT_VERSION") && codes.includes("CONSENT_SIGNATURE_DATA"));
  assert.ok(!codes.includes("CONSENT_ASSISTANT_NAME"), "empty consent extras are left out");
  assert.equal(new Set(codes).size, codes.length, "each question once");
  assert.equal(buildSubmissionFromDraft({ pathway: "DIGITAL_ENTREPRENEURSHIP", answers: {} }).registrationMode, "VIRTUAL");
});

test("the 'submitted for you' email gives the reference and the right next step", () => {
  const base = { firstName: "Florian", applicationReference: "APP-DF-2026-AB12CD", pathway: "PHYSICAL_ACADEMY" };
  const testEmail = buildSubmittedForYouEmail({ ...base, status: "ELIGIBLE_PENDING_SKILLS_TEST" }, { testEmailSent: true, supportEmail: "team@example.org" });
  assert.match(testEmail.subject, /has been submitted/);
  assert.match(testEmail.text, /Dear Florian/);
  assert.match(testEmail.text, /APP-DF-2026-AB12CD/);
  assert.match(testEmail.text, /separate email with your personal link/);
  assert.match(testEmail.text, /team@example\.org/);
  assert.doesNotMatch(testEmail.text, /sorry/i);

  const committee = buildSubmittedForYouEmail({ ...base, pathway: "DIGITAL_ENTREPRENEURSHIP", status: "PENDING_REVIEW", screeningStatus: "ELIGIBLE" });
  assert.match(committee.text, /selection committee/);
  const check = buildSubmittedForYouEmail({ ...base, status: "PENDING_REVIEW", screeningStatus: "PENDING_REVIEW" });
  assert.match(check.text, /checking some of the details/);

  const escaped = buildSubmittedForYouEmail({ ...base, firstName: "<b>x</b>", status: "PENDING_REVIEW" });
  assert.ok(!escaped.html.includes("<b>x</b>"));
});
