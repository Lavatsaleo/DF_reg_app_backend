const express = require("express");
const { requireAuth, requireRoles } = require("../middleware/auth.middleware");
const { getIssues, postIssue, patchIssue } = require("../controllers/issueLog.controller");

const router = express.Router();

// Country admins (their own country) and super admins (every country) only.
router.use(requireAuth, requireRoles("ADMIN", "COUNTRY_ADMIN"));
router.get("/", getIssues);
router.post("/", postIssue);
router.patch("/:issueId", patchIssue);

module.exports = router;
