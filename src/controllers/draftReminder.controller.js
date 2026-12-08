/*
 * "Finish your application" reminders for unfinished applications (see bulkDraftReminder.service).
 * Super admins: every country or one; country admins: their own country only.
 */
const {
  startDraftReminders,
  getDraftReminderStatus,
  stopDraftReminders,
} = require("../services/bulkDraftReminder.service");
const { isSuperAdmin, getRequestedCountry, getUserCountry } = require("../utils/countryAccess");

function getReminderCountry(req) {
  if (isSuperAdmin(req.user)) return { country: getRequestedCountry(req.user, req.query.country || req.body?.country) };
  const country = getUserCountry(req.user);
  if (!country) {
    throw Object.assign(new Error("Your account is not assigned to a country. Ask a super admin to correct it."), { statusCode: 403 });
  }
  return { country };
}

function sendError(res, error, fallback) {
  if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
  console.error(fallback, error);
  return res.status(500).json({ success: false, message: fallback });
}

async function getReminderStatus(req, res) {
  try {
    res.set("Cache-Control", "no-store");
    const { country } = getReminderCountry(req);
    return res.json({ success: true, ...(await getDraftReminderStatus({ user: req.user, country })) });
  } catch (error) {
    return sendError(res, error, "Unable to check who has an unfinished application.");
  }
}

async function startReminders(req, res) {
  try {
    const { country } = getReminderCountry(req);
    const job = await startDraftReminders({ user: req.user, country });
    return res.status(202).json({ success: true, job });
  } catch (error) {
    return sendError(res, error, "Unable to start sending reminders.");
  }
}

function stopReminders(req, res) {
  try {
    return res.json({ success: true, job: stopDraftReminders({ user: req.user }) });
  } catch (error) {
    return sendError(res, error, "Unable to stop sending.");
  }
}

module.exports = { getReminderStatus, startReminders, stopReminders };
