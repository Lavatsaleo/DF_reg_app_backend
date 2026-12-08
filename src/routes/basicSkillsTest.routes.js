const express = require("express");
const { requireAuth, requireRoles } = require("../middleware/auth.middleware");
const { rateLimits } = require("../middleware/security.middleware");
const {
  getInvitationBasicSkillsTestQuestions,
  startBasicSkillsTest,
  pauseBasicSkillsTest,
  saveBasicSkillsTestAnswer,
  sendBasicSkillsTestInvitationForApplicant,
  listBasicSkillsTestInvitationDelivery,
  submitInvitationBasicSkillsTest,
  requestNewBasicSkillsTestInvitation,
  getBulkTestLinkStatus,
  startBulkTestLinkResend,
  stopBulkTestLinkResend,
} = require("../controllers/basicSkillsTest.controller");

const router = express.Router();

// Production applicant flow: applicant opens the private email invitation link.
router.get("/invite/:token/questions", rateLimits.skillsTest, getInvitationBasicSkillsTestQuestions);
router.post("/invite/:token/start", rateLimits.skillsTest, startBasicSkillsTest);
router.post("/invite/:token/pause", rateLimits.skillsTest, pauseBasicSkillsTest);
router.put("/invite/:token/answers", rateLimits.skillsTest, saveBasicSkillsTestAnswer);
router.post("/invite/:token/submit", rateLimits.skillsTest, submitInvitationBasicSkillsTest);

// Applicants who can't find their email ask for a new link; it goes only to the address on file.
router.post("/invitations/request-new-link", rateLimits.contactRequest, requestNewBasicSkillsTestInvitation);

// Only admins and country admins see applicant email addresses for troubleshooting.
router.get(
  "/invitations/delivery-report",
  requireAuth,
  requireRoles("ADMIN", "COUNTRY_ADMIN"),
  listBasicSkillsTestInvitationDelivery
);

// Send links to everyone waiting for one (runs in the background; poll the status for progress).
for (const [path, group] of [["/invitations/bulk-resend", "waiting"], ["/invitations/bulk-resend-unopened", "unopened"]]) {
  router.get(path, requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN"), getBulkTestLinkStatus(group));
  router.post(path, requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN"), startBulkTestLinkResend(group));
  router.post(`${path}/stop`, requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN"), stopBulkTestLinkResend(group));
}

// Admin/local helper: resend or create a new invitation after eligibility screening.
router.post(
  "/invitations/:reference/send",
  requireAuth,
  requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON"),
  sendBasicSkillsTestInvitationForApplicant
);


module.exports = router;
