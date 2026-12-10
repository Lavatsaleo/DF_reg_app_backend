const test = require("node:test");
const assert = require("node:assert/strict");
const { checkDraftForSubmission } = require("../src/controllers/registration.controller");

test("an empty saved application lists the unanswered questions and missing consent", () => {
  const result = checkDraftForSubmission({ COUNTRY: "Kenya" }, "VIRTUAL_ACADEMY");
  assert.equal(result.countryOpen, true);
  const codes = result.problems.map((item) => item.questionCode);
  assert.ok(codes.includes("FIRST_NAME"));
  assert.ok(codes.includes("REGISTRATION_CONSENT"));
  assert.ok(result.problems.every((item) => item.message));
});

test("a too-short motivation is refused even when the question is answered", () => {
  const result = checkDraftForSubmission({ COUNTRY: "Kenya", MOTIVATION: "I want to learn." }, "VIRTUAL_ACADEMY");
  const motivation = result.problems.find((item) => item.questionCode === "MOTIVATION");
  assert.ok(motivation, "motivation should be listed");
  assert.match(motivation.message, /at least 50 words/);
});

test("a closed country is reported", () => {
  const result = checkDraftForSubmission({ COUNTRY: "Zambia" }, "PHYSICAL_ACADEMY");
  assert.equal(result.countryOpen, false);
});
