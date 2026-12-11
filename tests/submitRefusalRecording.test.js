const test = require("node:test");
const assert = require("node:assert/strict");
const { recordSubmitRefusals } = require("../src/controllers/registration.controller");

function fakeResponse() {
  const res = { statusCode: 200, sent: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.sent = body; return res; };
  return res;
}

function run(req) {
  const res = fakeResponse();
  let nextCalled = false;
  recordSubmitRefusals(req, res, () => { nextCalled = true; });
  return { res, nextCalled };
}

test("refusals after the upload (e.g. consent) are marked so the form does not report them again", async () => {
  // No saved application reference: nothing to record, but the reply still says whether it was recorded.
  const { res, nextCalled } = run({ body: {} });
  assert.equal(nextCalled, true);
  await res.status(400).json({ success: false, message: "Consent is required before the application can be submitted." });
  assert.equal(res.sent.failureRecorded, false);
  assert.equal(res.sent.message, "Consent is required before the application can be submitted.");
});

test("an 'already applied' reply and a success are passed through unchanged", async () => {
  const duplicate = run({ body: {} }).res;
  duplicate.status(409).json({ success: false, duplicate: true, message: "Already applied" });
  assert.equal(Object.hasOwn(duplicate.sent, "failureRecorded"), false);

  const created = run({ body: {} }).res;
  created.status(201).json({ success: true });
  assert.deepEqual(created.sent, { success: true });
});
