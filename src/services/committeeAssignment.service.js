const prisma = require("../config/prisma");
const { normalizeCountry } = require("../utils/countryAccess");
const { ensureEligibleForCommittee } = require("./committeeEligibility.service");

const READY_FOR_COMMITTEE_STATUS = "SKILLS_TEST_COMPLETED_PENDING_REVIEW";
const PENDING_ASSIGNMENT_STATUSES = ["ASSIGNED", "IN_REVIEW"];

/*
 * Who is ready for a reviewer: academy applicants who finished the Basic IT Skills Test, and eligible
 * Digital Entrepreneurship applicants (that pathway has no test, so they are ready once they apply).
 * A Digital Entrepreneurship applicant who applied while no committee member was set up for their
 * country is picked up here later.
 */
const READY_FOR_COMMITTEE_WHERE = {
  OR: [
    { status: READY_FOR_COMMITTEE_STATUS },
    {
      status: "PENDING_REVIEW",
      pathway: "DIGITAL_ENTREPRENEURSHIP",
      OR: [{ screeningStatus: "ELIGIBLE" }, { eligibilityReviewDecision: "CONTINUE" }],
    },
  ],
};

// The "ready for a reviewer" filter combined with other conditions (country, no assignment yet ...).
function readyForCommitteeWhere(...conditions) {
  return { AND: [...conditions.filter((item) => item && Object.keys(item).length), READY_FOR_COMMITTEE_WHERE] };
}

function isReadyForCommittee(applicant) {
  if (!applicant) return false;
  if (applicant.status === READY_FOR_COMMITTEE_STATUS) return true;
  return (
    applicant.status === "PENDING_REVIEW" &&
    applicant.pathway === "DIGITAL_ENTREPRENEURSHIP" &&
    (applicant.screeningStatus === "ELIGIBLE" || applicant.eligibilityReviewDecision === "CONTINUE")
  );
}

function getDbClient(tx) {
  return tx || prisma;
}

function normalizeCommitteeRole(value) {
  const role = String(value || "MEMBER").trim().toUpperCase();
  return role === "CHAIRPERSON" ? "CHAIRPERSON" : "MEMBER";
}

function normalizeAssignmentStatus(value) {
  const status = String(value || "ASSIGNED").trim().toUpperCase();
  const allowed = ["ASSIGNED", "IN_REVIEW", "COMPLETED", "REASSIGNED"];
  return allowed.includes(status) ? status : "ASSIGNED";
}

function getCountryWhere(country) {
  const normalizedCountry = normalizeCountry(country);
  return normalizedCountry ? { country: normalizedCountry } : {};
}

async function getActiveReviewMembers(db = prisma, country = null) {
  return db.committeeMember.findMany({
    where: {
      isActive: true,
      role: "MEMBER",
      ...getCountryWhere(country),
    },
    orderBy: [
      { createdAt: "asc" },
      { fullName: "asc" },
    ],
  });
}

async function buildWorkloadMap(db, memberIds) {
  if (!memberIds.length) return new Map();

  const grouped = await db.committeeAssignment.groupBy({
    by: ["committeeMemberId"],
    where: {
      committeeMemberId: { in: memberIds },
      status: { in: PENDING_ASSIGNMENT_STATUSES },
    },
    _count: {
      committeeMemberId: true,
    },
  });

  return new Map(
    grouped.map((item) => [item.committeeMemberId, item._count.committeeMemberId])
  );
}

async function selectLeastLoadedMember(db = prisma, country = null) {
  const members = await getActiveReviewMembers(db, country);
  if (!members.length) return null;

  const workloadMap = await buildWorkloadMap(
    db,
    members.map((member) => member.id)
  );

  return members
    .map((member) => ({
      ...member,
      pendingAssignments: workloadMap.get(member.id) || 0,
    }))
    .sort((a, b) => {
      if (a.pendingAssignments !== b.pendingAssignments) {
        return a.pendingAssignments - b.pendingAssignments;
      }
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    })[0];
}

async function assignApplicantToLeastLoadedMember({
  applicantId,
  tx,
  assignedByType = "SYSTEM",
  assignedByMemberId = null,
  reason = "Automatically assigned after Basic IT skills test completion.",
  // Re-check eligibility against the current rules first. Off only where it was just checked.
  checkEligibility = true,
} = {}) {
  if (!applicantId) return null;

  const db = getDbClient(tx);

  const existingAssignment = await db.committeeAssignment.findUnique({
    where: { applicantId },
    include: { committeeMember: true, applicant: true },
  });

  if (existingAssignment) return existingAssignment;

  const applicant = await db.applicant.findUnique({
    where: { id: applicantId },
  });

  if (!applicant) return null;

  // Nobody who is not eligible reaches a reviewer; they are moved to the "Not eligible" list instead.
  if (checkEligibility) {
    const check = await ensureEligibleForCommittee(applicant, db);
    if (!check.eligible) return null;
  }

  const applicantCountry = normalizeCountry(applicant.country);
  const member = await selectLeastLoadedMember(db, applicantCountry);
  if (!member) return null;

  const assignment = await db.committeeAssignment.create({
    data: {
      applicantId,
      committeeMemberId: member.id,
      assignedByType,
      assignedByMemberId,
      status: "ASSIGNED",
      history: {
        create: {
          applicantId,
          toCommitteeMemberId: member.id,
          changedByMemberId: assignedByMemberId || null,
          changeType: assignedByType === "SYSTEM" ? "AUTO_ASSIGNED" : "ASSIGNED",
          reason,
        },
      },
    },
    include: {
      committeeMember: true,
      assignedByMember: true,
      applicant: true,
    },
  });

  return assignment;
}

async function assignReadyApplicants({ tx, country = null } = {}) {
  const db = getDbClient(tx);
  const countryWhere = getCountryWhere(country);

  const applicants = await db.applicant.findMany({
    where: readyForCommitteeWhere(countryWhere, { committeeAssignments: { none: {} } }),
    orderBy: {
      updatedAt: "asc",
    },
  });

  const results = [];

  for (const applicant of applicants) {
    const assignment = await assignApplicantToLeastLoadedMember({
      applicantId: applicant.id,
      tx: db,
      assignedByType: "SYSTEM",
      reason: applicant.pathway === "DIGITAL_ENTREPRENEURSHIP"
        ? "Digital Entrepreneurship application (no Basic IT Skills Test) assigned from the committee dashboard."
        : "Bulk automatic assignment from committee chairperson dashboard.",
    });

    results.push({
      applicantId: applicant.id,
      assigned: Boolean(assignment),
      assignment,
    });
  }

  return results;
}

module.exports = {
  READY_FOR_COMMITTEE_STATUS,
  READY_FOR_COMMITTEE_WHERE,
  readyForCommitteeWhere,
  isReadyForCommittee,
  PENDING_ASSIGNMENT_STATUSES,
  assignApplicantToLeastLoadedMember,
  assignReadyApplicants,
  normalizeCommitteeRole,
  normalizeAssignmentStatus,
};
