const express = require("express");
const upload = require("../middleware/upload.middleware");
const { requireAuth, requireRoles } = require("../middleware/auth.middleware");
const { rateLimits } = require("../middleware/security.middleware");
const { requireApplicationConsent } = require("../middleware/consent.middleware");

const {
  submitRegistration,
  getApplicants,
  getApplicantById,
  getRegistrationFormQuestions,
  saveRegistrationDraft,
  discardRegistrationDraft,
  reportSubmitFailure,
  recordSubmitRefusals,
  requestApplicationAccessCode,
  verifyApplicationAccessCode,
} = require("../controllers/registration.controller");

const {
  getCountryAvailabilityHandler,
  registerInterest,
  listInterest,
} = require("../controllers/applicationInterest.controller");

const { getReminderStatus, startReminders, stopReminders, listIncomplete, remindOne } = require("../controllers/draftReminder.controller");

const router = express.Router();

router.get("/form/questions", getRegistrationFormQuestions);

router.post("/drafts", rateLimits.draftSave, saveRegistrationDraft);
router.post("/drafts/discard", rateLimits.draftSave, discardRegistrationDraft);
// The form reports a submission that failed before reaching the server (no connection, too large).
router.post("/drafts/submit-failed", rateLimits.draftSave, reportSubmitFailure);

// "Finish your application" reminder emails to people with an unfinished application (staff only).
router.get("/drafts/reminders", requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN"), getReminderStatus);
router.post("/drafts/reminders", requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN"), startReminders);
router.post("/drafts/reminders/stop", requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN"), stopReminders);
router.get("/drafts/incomplete", requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN"), listIncomplete);
router.post("/drafts/:draftReference/remind", requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN"), remindOne);

router.post(
  "/",
  rateLimits.applicationSubmit,
  upload.array("documents", 10),
  recordSubmitRefusals,
  requireApplicationConsent,
  submitRegistration
);

// Full applicant records: super admins only. Committee screens use the blind-review endpoints instead.
router.get("/", requireAuth, requireRoles("ADMIN"), getApplicants);

// Status checks and resuming a saved draft: a one-time code goes to the email on the application first.
// Must come before /:id so Express does not treat "status" as an applicant id.
router.post("/status/request-code", rateLimits.verificationCodeRequestByAddress, rateLimits.verificationCodeRequest, requestApplicationAccessCode);
router.post("/status/verify", rateLimits.verificationCodeVerifyByAddress, rateLimits.verificationCodeVerify, verifyApplicationAccessCode);

// Countries not open for applications yet, and the "tell me when applications open" list.
router.get("/country-availability", getCountryAvailabilityHandler);
router.post("/interest", rateLimits.interestSignup, registerInterest);
router.get("/interest", requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN"), listInterest);

router.get("/:id", requireAuth, requireRoles("ADMIN"), getApplicantById);

module.exports = router;
