/*
 * Issue log for the country offices: problems with the live system (a page not working, emails not
 * arriving, wrong data, access problems) with a status, a priority and a history of updates.
 *
 * Who does what: country admins log issues for their own country and can add comments; the super
 * admin, who fixes them, sets the status (Not started, In progress, Fixed) and priority and comments.
 * Country admins see their own country only; the super admin sees every country.
 */
const prisma = require("../config/prisma");
const { COUNTRIES, isSuperAdmin, getUserCountry, normalizeCountry } = require("../utils/countryAccess");

const STATUSES = ["NOT_STARTED", "IN_PROGRESS", "FIXED"];
const PRIORITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];
const CATEGORIES = [
  "APPLICATION_FORM",
  "SKILLS_TEST",
  "EMAIL",
  "COMMITTEE_REVIEW",
  "PARTICIPANTS",
  "LOGIN_ACCESS",
  "DATA",
  "OTHER",
];
const DONE_STATUSES = ["FIXED"];
const LIST_LIMIT = 2000;

const LIMITS = { title: 200, description: 5000, note: 5000, applicationReference: 60 };

function issueError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function clean(value, max) {
  return String(value ?? "").replace(/\r\n/g, "\n").trim().slice(0, max);
}

function pick(value, allowed, fallback = null) {
  const upper = String(value ?? "").trim().toUpperCase();
  return allowed.includes(upper) ? upper : fallback;
}

function staffName(user) {
  return clean(user?.fullName || user?.email || "Staff", 191);
}

function formatIssueNumber(issueNumber) {
  return `ISS-${String(issueNumber).padStart(4, "0")}`;
}

/*
 * The countries the user may see: null means every country (super admins). Country admins without a
 * country on their account cannot use the log until a super admin sets one.
 */
function getScope(user) {
  if (isSuperAdmin(user)) return null;
  const country = getUserCountry(user);
  if (!country) throw issueError(403, "Your account is not assigned to a country. Ask a super admin to set it.");
  return country;
}

function assertInScope(user, issue) {
  const scope = getScope(user);
  // Same reply as "not found", so issues in other countries cannot be discovered.
  if (!issue || (scope && issue.country !== scope)) throw issueError(404, "That issue was not found.");
}

// The country a new issue is logged against: the country admin's own, or the one a super admin chose.
function resolveCountry(user, requested) {
  const scope = getScope(user);
  if (scope) return scope;
  const country = normalizeCountry(requested);
  if (!country || !COUNTRIES.includes(country)) throw issueError(400, "Choose the country this issue is about.");
  return country;
}

// Checks a new issue and returns the fields to save.
function validateNewIssue(body = {}) {
  const title = clean(body.title, LIMITS.title);
  const description = clean(body.description, LIMITS.description);
  if (title.length < 5) throw issueError(400, "Give the issue a short title (at least 5 characters).");
  if (description.length < 10) throw issueError(400, "Describe the issue: what happened, where, and who it affects (at least 10 characters).");
  return {
    title,
    description,
    category: pick(body.category, CATEGORIES, "OTHER"),
    priority: pick(body.priority, PRIORITIES, "MEDIUM"),
    applicationReference: clean(body.applicationReference, LIMITS.applicationReference).toUpperCase() || null,
  };
}

/*
 * Works out what an update changes. Returns { data, changes, note } where data is the Prisma update,
 * changes the history entries ({ field, from, to }) and note an optional comment.
 * Only the super admin changes status, priority or category; country admins add comments.
 */
function planIssueUpdate(issue, body = {}, user = { role: "ADMIN" }) {
  const changesFields = ["status", "priority", "category"].some((field) => body[field] !== undefined && body[field] !== issue[field]);
  if (changesFields && !isSuperAdmin(user)) {
    throw issueError(403, "Only the super admin changes the status or priority. Add a comment instead.");
  }
  const data = {};
  const changes = [];
  const note = clean(body.note, LIMITS.note);

  function change(field, value) {
    const from = issue[field] ?? null;
    const to = value === "" ? null : value;
    if (from === to) return;
    data[field] = to;
    changes.push({ field, from, to });
  }

  if (body.status !== undefined) {
    const status = pick(body.status, STATUSES);
    if (!status) throw issueError(400, "Choose a valid status.");
    change("status", status);
  }
  if (body.priority !== undefined) {
    const priority = pick(body.priority, PRIORITIES);
    if (!priority) throw issueError(400, "Choose a valid priority.");
    change("priority", priority);
  }
  if (body.category !== undefined) {
    const category = pick(body.category, CATEGORIES);
    if (!category) throw issueError(400, "Choose a valid category.");
    change("category", category);
  }
  if (data.status) {
    // Moving to Fixed records when; reopening clears it.
    if (DONE_STATUSES.includes(data.status) && !DONE_STATUSES.includes(issue.status)) data.resolvedAt = new Date();
    if (!DONE_STATUSES.includes(data.status)) data.resolvedAt = null;
  }

  if (!changes.length && !note) throw issueError(400, "Nothing to save: change the status or write a comment.");
  return { data, changes, note };
}

function summarizeIssue(issue) {
  return {
    id: issue.id,
    issueNumber: issue.issueNumber,
    reference: formatIssueNumber(issue.issueNumber),
    country: issue.country,
    title: issue.title,
    description: issue.description,
    category: issue.category,
    priority: issue.priority,
    status: issue.status,
    applicationReference: issue.applicationReference,
    reportedByName: issue.reportedByName,
    resolvedAt: issue.resolvedAt,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    updates: (issue.updates || []).map((update) => ({
      id: update.id,
      authorName: update.authorName,
      note: update.note,
      changes: Array.isArray(update.changes) ? update.changes : [],
      createdAt: update.createdAt,
    })),
  };
}

const WITH_UPDATES = { updates: { orderBy: { createdAt: "asc" } } };

// Issues the user may see, newest first. country: super admins may limit to one country.
async function listIssues(user, { country } = {}) {
  const scope = getScope(user);
  const chosen = scope || (COUNTRIES.includes(normalizeCountry(country)) ? normalizeCountry(country) : null);
  const issues = await prisma.issueReport.findMany({
    where: chosen ? { country: chosen } : {},
    include: WITH_UPDATES,
    orderBy: { createdAt: "desc" },
    take: LIST_LIMIT,
  });
  return { issues: issues.map(summarizeIssue), country: chosen, limit: LIST_LIMIT };
}

async function createIssue(user, body = {}) {
  const country = resolveCountry(user, body.country);
  const fields = validateNewIssue(body);
  const issue = await prisma.issueReport.create({
    data: {
      ...fields,
      country,
      reportedById: user?.id || null,
      reportedByName: staffName(user),
      status: "NOT_STARTED",
    },
    include: WITH_UPDATES,
  });
  console.info("[issues] logged", { issue: formatIssueNumber(issue.issueNumber), country, priority: issue.priority, by: user?.id });
  return summarizeIssue(issue);
}

async function updateIssue(user, issueId, body = {}) {
  const issue = await prisma.issueReport.findUnique({ where: { id: String(issueId || "") } });
  assertInScope(user, issue);
  const { data, changes, note } = planIssueUpdate(issue, body, user);

  const updated = await prisma.$transaction(async (tx) => {
    await tx.issueUpdate.create({
      data: {
        issueId: issue.id,
        authorId: user?.id || null,
        authorName: staffName(user),
        note: note || null,
        changes: changes.length ? changes : undefined,
      },
    });
    // Touch updatedAt even for a comment, so the list shows recent activity.
    return tx.issueReport.update({ where: { id: issue.id }, data: { ...data, updatedAt: new Date() }, include: WITH_UPDATES });
  });
  console.info("[issues] updated", { issue: formatIssueNumber(issue.issueNumber), changed: changes.map((item) => item.field), by: user?.id });
  return summarizeIssue(updated);
}

module.exports = {
  STATUSES,
  PRIORITIES,
  CATEGORIES,
  formatIssueNumber,
  validateNewIssue,
  planIssueUpdate,
  resolveCountry,
  listIssues,
  createIssue,
  updateIssue,
};
