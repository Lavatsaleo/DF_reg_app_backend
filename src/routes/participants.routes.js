const express = require("express");
const { requireAuth, requireRoles } = require("../middleware/auth.middleware");
const { rateLimits } = require("../middleware/security.middleware");
const {
  listParticipants,
  getParticipantProfile,
  getUnfinishedApplication,
  submitUnfinishedApplication,
  downloadParticipantDocument,
  resendOutcomeEmail,
  updateParticipantEmail,
} = require("../controllers/participants.controller");

// Mounted at /api/participants. Super admins (all countries) and country admins (their own).
const router = express.Router();

router.use(requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN"));
router.get("/", listParticipants);
// An application someone started and has not submitted (before /:participantId).
router.get("/drafts/:draftReference", getUnfinishedApplication);
// Submit it for the person when their own Submit keeps failing (the answers and consent are theirs).
router.post("/drafts/:draftReference/submit", rateLimits.adminPasswordReset, submitUnfinishedApplication);
router.get("/:participantId", getParticipantProfile);
router.get("/:participantId/documents/:documentId", downloadParticipantDocument);
router.post("/:participantId/outcome-email", rateLimits.adminPasswordReset, resendOutcomeEmail);
// Correct a misspelled email address (only the email can be changed here).
router.patch("/:participantId/email", updateParticipantEmail);

module.exports = router;
