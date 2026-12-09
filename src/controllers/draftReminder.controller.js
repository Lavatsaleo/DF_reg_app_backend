/*
 * "Finish your application" reminders for unfinished applications (see bulkDraftReminder.service).
 * Super admins: every country or one; country admins: their own country only.
 */
const {
  startDraftReminders,
  getDraftReminderStatus,
  stopDraftReminders,
  listIncompleteApplications,
  sendReminderNow,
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

// The list of unfinished applications, with contact details so staff can follow up.
async function listIncomplete(req, res) {
  try {
    res.set("Cache-Control", "no-store");
    const { country } = getReminderCountry(req);
    return res.json({ success: true, ...(await listIncompleteApplications(country)) });
  } catch (error) {
    return sendError(res, error, "Unable to load the unfinished applications.");
  }
}

// Sends one person the "finish your application" email now.
async function remindOne(req, res) {
  try {
    // Country admins only reach their own country; super admins any.
    const country = isSuperAdmin(req.user) ? null : getReminderCountry(req).country;
    const result = await sendReminderNow({ draftReference: req.params.draftReference, country });
    console.info("[draft-reminders] single reminder", { draftReference: req.params.draftReference, by: req.user?.id, sent: result.sent });
    return res.status(result.sent ? 200 : 502).json({
      success: result.sent,
      message: result.sent
        ? `The link to finish the application was emailed to ${result.email}.`
        : `The email to ${result.email} could not be sent. ${result.reason}`,
    });
  } catch (error) {
    return sendError(res, error, "Unable to send the reminder.");
  }
}

module.exports = { getReminderStatus, startReminders, stopReminders, listIncomplete, remindOne };
