// Issue log for the country offices (see services/issueLog.service.js).
const { listIssues, createIssue, updateIssue, STATUSES, PRIORITIES, CATEGORIES } = require("../services/issueLog.service");

function sendError(res, error, fallback) {
  if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
  console.error(fallback, error);
  return res.status(500).json({ success: false, message: fallback });
}

async function getIssues(req, res) {
  try {
    res.set("Cache-Control", "no-store");
    const result = await listIssues(req.user, { country: req.query.country });
    return res.json({ success: true, ...result, options: { statuses: STATUSES, priorities: PRIORITIES, categories: CATEGORIES } });
  } catch (error) {
    return sendError(res, error, "Unable to load the issue log.");
  }
}

async function postIssue(req, res) {
  try {
    const issue = await createIssue(req.user, req.body || {});
    return res.status(201).json({ success: true, message: `Issue ${issue.reference} logged.`, issue });
  } catch (error) {
    return sendError(res, error, "Unable to log the issue.");
  }
}

async function patchIssue(req, res) {
  try {
    const issue = await updateIssue(req.user, req.params.issueId, req.body || {});
    return res.json({ success: true, message: `Issue ${issue.reference} updated.`, issue });
  } catch (error) {
    return sendError(res, error, "Unable to update the issue.");
  }
}

module.exports = { getIssues, postIssue, patchIssue };
