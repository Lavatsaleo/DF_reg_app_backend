const express = require("express");
const {
  listCommitteeMembers,
  createCommitteeMember,
  createCommitteeMemberLogin,
  sendCommitteeMemberPasswordReset,
  updateCommitteeMember,
  getCommitteeOverview,
  listCommitteeAssignments,
  getBlindReviewApplication,
  listUnassignedReadyApplicants,
  autoAssignReadyApplicants,
  assignSingleApplicant,
  reassignApplicant,
  startReview,
  submitCommitteeReview,
  listNotSelectedReasons,
  listSelectedParticipantsReport,
  getReviewTable,
  saveReviewRanks,
  listIneligibleApplicants,
  reviewIneligibleApplication,
} = require("../controllers/committee.controller");
const { requireAuth, requireRoles } = require("../middleware/auth.middleware");
const { rateLimits } = require("../middleware/security.middleware");

const router = express.Router();

router.use(requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON", "COMMITTEE_MEMBER"));

router.get("/overview", getCommitteeOverview);
router.get("/members", listCommitteeMembers);
router.post("/members", requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON"), createCommitteeMember);
router.patch("/members/:memberId", requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON"), updateCommitteeMember);
router.post("/members/:memberId/login", requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON"), createCommitteeMemberLogin);
router.post("/members/:memberId/password-reset", rateLimits.adminPasswordReset, requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON"), sendCommitteeMemberPasswordReset);

router.get("/not-selected-reasons", listNotSelectedReasons);
router.get("/assignments", listCommitteeAssignments);
router.get("/review-table", getReviewTable);
router.put("/review-table/ranks", saveReviewRanks);
router.get("/ineligible", requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON"), listIneligibleApplicants);
router.post("/ineligible/:applicantId/review", requireRoles("ADMIN", "COUNTRY_ADMIN"), reviewIneligibleApplication);
router.get("/assignments/:assignmentId/application", getBlindReviewApplication);
router.get("/selected-report", requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON"), listSelectedParticipantsReport);
router.get("/unassigned-ready", requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON"), listUnassignedReadyApplicants);
router.post("/auto-assign", requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON"), autoAssignReadyApplicants);
router.post("/applicants/:applicantId/assign", requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON"), assignSingleApplicant);
router.patch("/assignments/:assignmentId/reassign", requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON"), reassignApplicant);
router.patch("/assignments/:assignmentId/start", requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON", "COMMITTEE_MEMBER"), startReview);
router.post("/assignments/:assignmentId/review", requireRoles("ADMIN", "COUNTRY_ADMIN", "COMMITTEE_CHAIRPERSON", "COMMITTEE_MEMBER"), submitCommitteeReview);

module.exports = router;
