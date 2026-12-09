const prisma = require("../config/prisma");
const { isIdentifyingQuestionCode, redactNarrative } = require("../utils/identityProtection");
const { RELEASE_ACTIVE_IDENTITY } = require("../utils/applicationIdentity");
const {
  NOT_SELECTED_REASONS,
  validateNotSelectedReason,
  sendApplicationOutcome,
} = require("../services/applicationOutcome.service");
const {
  readyForCommitteeWhere,
  isReadyForCommittee,
  PENDING_ASSIGNMENT_STATUSES,
  assignApplicantToLeastLoadedMember,
  assignReadyApplicants,
  normalizeCommitteeRole,
  normalizeAssignmentStatus,
} = require("../services/committeeAssignment.service");
const { normalizeEmail, normalizeContactNumber } = require("../utils/normalizers");
const { parseCourseChoice } = require("../utils/courseChoice");
const { QUESTION_SETS } = require("../data/applicationFormQuestions");
const {
  describeIneligibilityReasons,
  describeReasonsForList,
  removeIneligibleFromCommittee,
  needsCheckWhere,
  isAwaitingEligibilityCheck,
} = require("../services/committeeEligibility.service");
const { reviewIneligibleApplicant } = require("../services/eligibilityReview.service");
const { getAttemptPassMark } = require("../data/basicSkillsTestQuestions");
const { hashPassword, getNewPasswordProblem } = require("../utils/passwordUtils");
const { sendPasswordResetLink } = require("../services/passwordReset.service");
const {
  pathwaySupportsParticipantRegistration,
  createParticipantRegistrationInvitation,
  sendParticipantRegistrationInvitation,
} = require("../services/participantRegistrationInvitation.service");
const {
  COUNTRIES,
  normalizeCountry,
  isSuperAdmin,
  getUserCountry,
  getRequestedCountry,
  getRequestedApplicantCountryFilter,
  getRequestedCommitteeMemberCountryFilter,
  canAccessCountry,
  resolveCountryForManagedRecord,
} = require("../utils/countryAccess");

const REVIEW_DECISION_LABELS = {
  SELECTED: "Selected",
  NOT_SELECTED: "Not selected",
  WAITLISTED: "Waitlisted",
  PENDING_VERIFICATION: "Pending additional verification",
};

const DECISION_TO_APPLICANT_STATUS = {
  SELECTED: "APPROVED_FOR_ENROLLMENT",
  NOT_SELECTED: "REJECTED_BY_REVIEW_COMMITTEE",
  WAITLISTED: "UNDER_REVIEW",
  PENDING_VERIFICATION: "UNDER_REVIEW",
};

function toSafeString(value) {
  return String(value || "").trim();
}

function isCommitteeMemberUser(req) {
  return req.user?.role === "COMMITTEE_MEMBER";
}

function getUserCommitteeMemberId(req) {
  return req.user?.committeeMemberId || null;
}

function canUserAccessAssignment(req, assignment) {
  if (!isCommitteeMemberUser(req)) return true;
  return assignment?.committeeMemberId && assignment.committeeMemberId === getUserCommitteeMemberId(req);
}

// Committee screens may only create, change or reset logins that are committee logins. Any other staff
// account (an admin, a country admin, a dashboard viewer) is managed on the Staff users screen by a
// super admin, so a committee profile can never be used to take one over.
const COMMITTEE_LOGIN_ROLES = ["COMMITTEE_CHAIRPERSON", "COMMITTEE_MEMBER"];

function isCommitteeLogin(user) {
  return COMMITTEE_LOGIN_ROLES.includes(user?.role);
}

function forbidden(message) {
  const err = new Error(message);
  err.statusCode = 403;
  return err;
}

function requireLinkedCommitteeMember(req, res) {
  if (!isCommitteeMemberUser(req)) return true;

  if (!getUserCommitteeMemberId(req)) {
    res.status(403).json({
      success: false,
      message: "Your staff account is not linked to a committee member profile. Please contact the administrator.",
    });
    return false;
  }

  return true;
}

function normalizeDecision(value) {
  const decision = toSafeString(value).toUpperCase().replace(/[\s-]+/g, "_");
  if (Object.prototype.hasOwnProperty.call(REVIEW_DECISION_LABELS, decision)) {
    return decision;
  }
  return null;
}

function formatApplicantName(applicant) {
  return [applicant?.firstName, applicant?.lastName].filter(Boolean).join(" ").trim();
}

function summarizeLinkedStaffUser(user) {
  if (!user) return null;

  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    authProvider: user.authProvider || "LOCAL",
    country: user.country || user.committeeMember?.country || null,
    lastLoginAt: user.lastLoginAt,
  };
}

function summarizeMember(member, workload = {}) {
  if (!member) return null;

  const linkedStaffUsers = Array.isArray(member.staffUsers)
    ? member.staffUsers.map(summarizeLinkedStaffUser).filter(Boolean)
    : [];

  return {
    id: member.id,
    fullName: member.fullName,
    email: member.email,
    phone: member.phone,
    country: member.country,
    role: member.role,
    isActive: member.isActive,
    notes: member.notes,
    createdAt: member.createdAt,
    updatedAt: member.updatedAt,
    hasLogin: linkedStaffUsers.some((user) => user.isActive),
    linkedStaffUsers,
    workload: {
      pending: workload.pending || 0,
      completed: workload.completed || 0,
      total: workload.total || 0,
    },
  };
}

function summarizeSkillsTest(applicant) {
  const attempt = applicant?.skillsTestAttempts?.find?.((item) => item.status === "SUBMITTED") || applicant?.skillsTestAttempts?.[0];
  if (!attempt || attempt.status !== "SUBMITTED") return null;

  return {
    id: attempt.id,
    score: attempt.score,
    maxScore: attempt.maxScore,
    percentage: attempt.percentage,
    passed: attempt.passed,
    passingPercentage: attempt.passingPercentage,
    passMark: getAttemptPassMark(attempt),
    submittedAt: attempt.submittedAt,
    testVersion: attempt.testVersion,
  };
}

function canSeeFullApplicantDetails(user, context = "review") {
  if (isSuperAdmin(user)) return true;

  // Chairpersons coordinate verification only after selection. Their full access is restricted
  // to the selected participants report for their own country, not the blind review workspace.
  // Country admins can open the same report, locked to their own country.
  return context === "selected-report" && ["COMMITTEE_CHAIRPERSON", "COUNTRY_ADMIN"].includes(user?.role);
}

function getAnonymousApplicantReference(applicant) {
  return (
    applicant?.applicationReference ||
    applicant?.participantCode ||
    (applicant?.id ? `DF-${String(applicant.id).slice(0, 8).toUpperCase()}` : "Anonymous")
  );
}

function getAnonymousApplicantLabel(applicant) {
  return `Applicant ${getAnonymousApplicantReference(applicant)}`;
}

function summarizeApplicant(applicant, user = null, options = {}) {
  if (!applicant) return null;

  const showFullDetails = canSeeFullApplicantDetails(user, options.context || "review");

  if (!showFullDetails) {
    return {
      id: applicant.id,
      isAnonymized: true,
      fullName: getAnonymousApplicantLabel(applicant),
      anonymousLabel: getAnonymousApplicantLabel(applicant),
      participantCode: applicant.participantCode,
      applicationReference: applicant.applicationReference,
      pathway: applicant.pathway,
      preferredCourse: applicant.preferredCourse || null,
      country: applicant.country,
      ageAtApplication: applicant.ageAtApplication,
      educationLevel: applicant.educationLevel,
      employmentStatus: applicant.employmentStatus,
      hasDisability: applicant.hasDisability,
      disabilityType: applicant.disabilityType,
      screeningStatus: applicant.screeningStatus,
      status: applicant.status,
      createdAt: applicant.createdAt,
      updatedAt: applicant.updatedAt,
      skillsTest: summarizeSkillsTest(applicant),
    };
  }

  return {
    id: applicant.id,
    isAnonymized: false,
    fullName: formatApplicantName(applicant),
    firstName: applicant.firstName,
    lastName: applicant.lastName,
    email: applicant.email,
    contactNumber: applicant.contactNumber,
    alternativeContactNumber: applicant.alternativeContactNumber,
    participantCode: applicant.participantCode,
    applicationReference: applicant.applicationReference,
    pathway: applicant.pathway,
    preferredCourse: applicant.preferredCourse || null,
    country: applicant.country,
    county: applicant.county,
    subCounty: applicant.subCounty,
    state: applicant.state,
    region: applicant.region,
    district: applicant.district,
    town: applicant.town,
    dateOfBirth: applicant.dateOfBirth,
    sex: applicant.sex,
    ageAtApplication: applicant.ageAtApplication,
    educationLevel: applicant.educationLevel,
    employmentStatus: applicant.employmentStatus,
    hasDisability: applicant.hasDisability,
    disabilityType: applicant.disabilityType,
    otherDisabilityType: applicant.otherDisabilityType,
    accessibilityNeeds: applicant.accessibilityNeeds,
    screeningStatus: applicant.screeningStatus,
    status: applicant.status,
    createdAt: applicant.createdAt,
    updatedAt: applicant.updatedAt,
    skillsTest: summarizeSkillsTest(applicant),
  };
}

function getSearchTextForAssignment(assignment, user) {
  const applicant = assignment.applicant || {};
  const includeDirectIdentifiers = canSeeFullApplicantDetails(user);
  const values = [
    applicant.applicationReference,
    applicant.participantCode,
    applicant.country,
    applicant.pathway,
    applicant.status,
    assignment.committeeMember?.fullName,
  ];

  if (includeDirectIdentifiers) {
    values.push(
      applicant.firstName,
      applicant.lastName,
      applicant.contactNumber,
      applicant.email,
      applicant.alternativeContactNumber
    );
  }

  return values.filter(Boolean).join(" ").toLowerCase();
}

function summarizeAssignment(assignment, user = null, options = {}) {
  if (!assignment) return null;

  return {
    id: assignment.id,
    status: assignment.status,
    assignedByType: assignment.assignedByType,
    assignedAt: assignment.assignedAt,
    startedAt: assignment.startedAt,
    completedAt: assignment.completedAt,
    updatedAt: assignment.updatedAt,
    applicant: summarizeApplicant(assignment.applicant, user, options),
    committeeMember: summarizeMember(assignment.committeeMember),
    assignedByMember: summarizeMember(assignment.assignedByMember),
    review: assignment.review
      ? {
          id: assignment.review.id,
          decision: assignment.review.decision,
          decisionLabel: REVIEW_DECISION_LABELS[assignment.review.decision] || assignment.review.decision,
          comments: assignment.review.comments,
          reviewedAt: assignment.review.reviewedAt,
        }
      : null,
    history: (assignment.history || []).map((item) => ({
      id: item.id,
      changeType: item.changeType,
      reason: item.reason,
      createdAt: item.createdAt,
      fromCommitteeMember: summarizeMember(item.fromCommitteeMember),
      toCommitteeMember: summarizeMember(item.toCommitteeMember),
      changedByMember: summarizeMember(item.changedByMember),
    })),
  };
}

function getMostRelevantSelectionReview(applicant) {
  const reviews = applicant?.committeeReviews || [];
  return reviews.find((review) => review.decision === "SELECTED") || reviews[0] || null;
}

function summarizeSelectedParticipantReportRow(applicant, user) {
  if (!canSeeFullApplicantDetails(user, "selected-report")) return null;

  const review = getMostRelevantSelectionReview(applicant);
  const assignment = applicant?.committeeAssignments?.[0] || null;
  const participantRegistrationInvitation =
    applicant?.participantRegistrationInvitations?.[0] || null;
  const districtLevel = applicant.district || applicant.subCounty || null;
  const firstAdminLevel = applicant.county || applicant.state || applicant.region || null;

  return {
    id: applicant.id,
    participantCode: applicant.participantCode,
    applicationReference: applicant.applicationReference,
    fullName: formatApplicantName(applicant),
    firstName: applicant.firstName,
    lastName: applicant.lastName,
    email: applicant.email,
    contactNumber: applicant.contactNumber,
    alternativeContactNumber: applicant.alternativeContactNumber,
    country: applicant.country,
    county: applicant.county,
    subCounty: applicant.subCounty,
    state: applicant.state,
    region: applicant.region,
    district: applicant.district,
    town: applicant.town,
    firstAdminLevel,
    districtLevel,
    pathway: applicant.pathway,
    // The course and training centre chosen, for the selection committee and the training institutes.
    preferredCourse: applicant.preferredCourse || null,
    training: parseCourseChoice(applicant.preferredCourse),
    ageAtApplication: applicant.ageAtApplication,
    sex: applicant.sex,
    educationLevel: applicant.educationLevel,
    employmentStatus: applicant.employmentStatus,
    hasDisability: applicant.hasDisability,
    disabilityType: applicant.disabilityType,
    otherDisabilityType: applicant.otherDisabilityType,
    accessibilityNeeds: applicant.accessibilityNeeds,
    preferredContactMethod: applicant.preferredContactMethod,
    nextOfKinName: applicant.nextOfKinName,
    nextOfKinPhone: applicant.nextOfKinPhone,
    nextOfKinRelationship: applicant.nextOfKinRelationship,
    status: applicant.status,
    reviewDecision: applicant.reviewDecision,
    reviewedAt: applicant.reviewedAt || review?.reviewedAt || null,
    reviewedBy: review?.committeeMember
      ? {
          id: review.committeeMember.id,
          fullName: review.committeeMember.fullName,
          email: review.committeeMember.email,
          role: review.committeeMember.role,
          country: review.committeeMember.country,
        }
      : null,
    committeeAssignment: assignment
      ? {
          id: assignment.id,
          status: assignment.status,
          assignedAt: assignment.assignedAt,
          completedAt: assignment.completedAt,
          committeeMember: summarizeMember(assignment.committeeMember),
        }
      : null,
    skillsTest: summarizeSkillsTest(applicant),
    participantRegistration:
      pathwaySupportsParticipantRegistration(applicant.pathway)
        ? {
            applicable: true,
            status:
              applicant.status === "PARTICIPANT_REGISTRATION_COMPLETED_PENDING_VERIFICATION"
                ? "SUBMITTED"
                : participantRegistrationInvitation?.status || "NOT_SENT",
            sentAt: participantRegistrationInvitation?.sentAt || null,
            emailError: participantRegistrationInvitation?.emailError || null,
            openedAt: participantRegistrationInvitation?.openedAt || null,
            submittedAt: participantRegistrationInvitation?.submittedAt || null,
            expiresAt: participantRegistrationInvitation?.expiresAt || null,
            formVersion: participantRegistrationInvitation?.formVersion || null,
          }
        : {
            applicable: false,
            status: "NOT_APPLICABLE",
          },
    verificationStatus:
      applicant.status === "PARTICIPANT_REGISTRATION_COMPLETED_PENDING_VERIFICATION"
        ? "Registration submitted - pending verification"
        : pathwaySupportsParticipantRegistration(applicant.pathway)
          ? "Awaiting participant registration"
          : "Pending verification",
    createdAt: applicant.createdAt,
    updatedAt: applicant.updatedAt,
  };
}

async function getWorkloadByMemberId(user, requestedCountry) {
  const country = getRequestedCountry(user, requestedCountry);
  const where = country ? { applicant: { country } } : {};

  const grouped = await prisma.committeeAssignment.groupBy({
    by: ["committeeMemberId", "status"],
    where,
    _count: {
      status: true,
    },
  });

  const map = new Map();

  for (const item of grouped) {
    const current = map.get(item.committeeMemberId) || {
      pending: 0,
      completed: 0,
      total: 0,
    };

    const count = item._count.status;
    current.total += count;

    if (PENDING_ASSIGNMENT_STATUSES.includes(item.status)) {
      current.pending += count;
    }

    if (item.status === "COMPLETED") {
      current.completed += count;
    }

    map.set(item.committeeMemberId, current);
  }

  return map;
}

function getAssignmentInclude() {
  return {
    applicant: {
      include: {
        skillsTestAttempts: {
          orderBy: { submittedAt: "desc" },
          take: 1,
        },
      },
    },
    committeeMember: true,
    assignedByMember: true,
    review: true,
    history: {
      orderBy: { createdAt: "desc" },
      include: {
        fromCommitteeMember: true,
        toCommitteeMember: true,
        changedByMember: true,
      },
    },
  };
}

async function listCommitteeMembers(req, res) {
  try {
    const includeInactive = String(req.query.includeInactive || "false") === "true";
    const memberCountryFilter = getRequestedCommitteeMemberCountryFilter(req.user, req.query.country);
    const where = {
      ...memberCountryFilter,
      ...(includeInactive ? {} : { isActive: true }),
    };
    const workloadMap = await getWorkloadByMemberId(req.user, req.query.country);
    const members = await prisma.committeeMember.findMany({
      where,
      orderBy: [{ country: "asc" }, { role: "asc" }, { fullName: "asc" }],
      include: { staffUsers: true },
    });

    return res.json({
      success: true,
      countries: COUNTRIES,
      currentUserCountry: getUserCountry(req.user),
      members: members.map((member) => summarizeMember(member, workloadMap.get(member.id))),
    });
  } catch (error) {
    console.error("List committee members error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load committee members.",
    });
  }
}

async function createCommitteeMember(req, res) {
  try {
    const fullName = toSafeString(req.body.fullName);
    const email = normalizeEmail(req.body.email);
    const phone = toSafeString(req.body.phone);
    const role = normalizeCommitteeRole(req.body.role);
    const notes = toSafeString(req.body.notes) || null;
    const country = resolveCountryForManagedRecord(req.user, req.body.country);

    if (!fullName || !email) {
      return res.status(400).json({
        success: false,
        message: "Committee member name and email are required.",
      });
    }

    if (!country) {
      return res.status(400).json({
        success: false,
        message: "Country is required when adding a committee member.",
      });
    }

    if (!canAccessCountry(req.user, country)) {
      return res.status(403).json({
        success: false,
        message: "You can only add committee members for your assigned country.",
      });
    }

    const createLogin = Boolean(req.body.createLogin);
    const password = toSafeString(req.body.password);

    const passwordProblem = createLogin
      ? getNewPasswordProblem(password, req.body.confirmPassword, { email: req.body.email, fullName: req.body.fullName })
      : "";
    if (passwordProblem) {
      return res.status(400).json({
        success: false,
        message: passwordProblem,
      });
    }

    const result = await prisma.$transaction(async (tx) => {
      const member = await tx.committeeMember.create({
        data: {
          fullName,
          email,
          phone: phone || null,
          country,
          role,
          isActive: req.body.isActive === undefined ? true : Boolean(req.body.isActive),
          notes,
        },
      });

      let staffUser = null;
      if (createLogin) {
        staffUser = await tx.staffUser.create({
          data: {
            fullName,
            email,
            passwordHash: hashPassword(password),
            role: role === "CHAIRPERSON" ? "COMMITTEE_CHAIRPERSON" : "COMMITTEE_MEMBER",
            country,
            committeeMemberId: member.id,
            isActive: true,
          },
        });
      }

      return { member, staffUser };
    });

    return res.status(201).json({
      success: true,
      message: result.staffUser
        ? "Committee member and staff login added successfully."
        : "Committee member added successfully.",
      member: summarizeMember(result.member),
      staffUser: result.staffUser
        ? {
            id: result.staffUser.id,
            fullName: result.staffUser.fullName,
            email: result.staffUser.email,
            role: result.staffUser.role,
            country: result.staffUser.country,
            isActive: result.staffUser.isActive,
          }
        : null,
    });
  } catch (error) {
    console.error("Create committee member error:", error);

    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "A committee member with this email address already exists.",
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to add committee member.",
    });
  }
}

async function createCommitteeMemberLogin(req, res) {
  try {
    const memberId = req.params.memberId;
    const password = toSafeString(req.body.password);

    const result = await prisma.$transaction(async (tx) => {
      const member = await tx.committeeMember.findUnique({
        where: { id: memberId },
        include: { staffUsers: true },
      });

      if (!member) {
        const err = new Error("Committee member not found.");
        err.statusCode = 404;
        throw err;
      }

      if (!canAccessCountry(req.user, member.country)) {
        const err = new Error("You can only manage committee logins for your assigned country.");
        err.statusCode = 403;
        throw err;
      }

      const passwordProblem = getNewPasswordProblem(password, req.body.confirmPassword, member);
      if (passwordProblem) {
        const err = new Error(passwordProblem);
        err.statusCode = 400;
        throw err;
      }

      const role = member.role === "CHAIRPERSON" ? "COMMITTEE_CHAIRPERSON" : "COMMITTEE_MEMBER";
      const existingLinkedUser = member.staffUsers.find((user) => user.isActive);

      if (existingLinkedUser && !isCommitteeLogin(existingLinkedUser)) {
        throw forbidden("This person already has a staff account that is not a committee login. A super admin can manage it on the Staff users screen.");
      }

      if (existingLinkedUser) {
        const updatedUser = await tx.staffUser.update({
          where: { id: existingLinkedUser.id },
          data: {
            fullName: member.fullName,
            email: member.email,
            role,
            country: member.country || null,
            passwordHash: hashPassword(password),
            authProvider: "LOCAL",
            isActive: true,
            lastPasswordResetAt: new Date(),
            tokenVersion: { increment: 1 },
          },
          include: { committeeMember: true },
        });

        return { member, staffUser: updatedUser, mode: "updated" };
      }

      const existingUserByEmail = await tx.staffUser.findUnique({
        where: { email: member.email },
      });

      // An existing account with the same email is only linked when it is an unlinked committee login
      // in the same country; anything else would hand its password to whoever typed the email.
      if (existingUserByEmail) {
        const sameCountry = normalizeCountry(existingUserByEmail.country) === normalizeCountry(member.country);
        const linkedElsewhere = existingUserByEmail.committeeMemberId && existingUserByEmail.committeeMemberId !== member.id;
        if (!isCommitteeLogin(existingUserByEmail) || linkedElsewhere || !sameCountry) {
          throw forbidden("A staff account with this email address already exists. A super admin can link or manage it on the Staff users screen.");
        }
      }

      if (existingUserByEmail) {
        const updatedUser = await tx.staffUser.update({
          where: { id: existingUserByEmail.id },
          data: {
            fullName: member.fullName,
            role,
            country: member.country || null,
            committeeMemberId: member.id,
            passwordHash: hashPassword(password),
            authProvider: "LOCAL",
            isActive: true,
            lastPasswordResetAt: new Date(),
            tokenVersion: { increment: 1 },
          },
          include: { committeeMember: true },
        });

        return { member, staffUser: updatedUser, mode: "linked" };
      }

      const staffUser = await tx.staffUser.create({
        data: {
          fullName: member.fullName,
          email: member.email,
          passwordHash: hashPassword(password),
          role,
          country: member.country || null,
          committeeMemberId: member.id,
          authProvider: "LOCAL",
          isActive: true,
        },
        include: { committeeMember: true },
      });

      return { member, staffUser, mode: "created" };
    });

    return res.status(result.mode === "created" ? 201 : 200).json({
      success: true,
      message: result.mode === "created"
        ? "Committee member login created successfully."
        : "Committee member login updated successfully.",
      staffUser: summarizeLinkedStaffUser(result.staffUser),
    });
  } catch (error) {
    console.error("Create committee member login error:", error);

    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : "Failed to create committee member login.",
    });
  }
}

// Emails the member a single-use link to choose their own password.
async function sendCommitteeMemberPasswordReset(req, res) {
  try {
    const member = await prisma.committeeMember.findUnique({
      where: { id: req.params.memberId },
      include: { staffUsers: true },
    });

    if (!member) {
      return res.status(404).json({ success: false, message: "Committee member not found." });
    }

    if (!canAccessCountry(req.user, member.country)) {
      return res.status(403).json({
        success: false,
        message: "You can only manage committee logins for your assigned country.",
      });
    }

    const staffUser = member.staffUsers.find((user) => user.isActive);
    if (staffUser && !isCommitteeLogin(staffUser)) {
      return res.status(403).json({
        success: false,
        message: "This person's staff account is not a committee login. A super admin can send a reset link from the Staff users screen.",
      });
    }
    if (!staffUser) {
      return res.status(400).json({
        success: false,
        message: "This member does not have a login yet. Create a login for them first.",
      });
    }

    if ((staffUser.authProvider || "LOCAL") === "SSO") {
      return res.status(400).json({
        success: false,
        message: "This member signs in with organisation single sign-on, so their password is managed there.",
      });
    }

    const result = await sendPasswordResetLink(staffUser, {
      requestedIp: req.ip || null,
      requestedByAdmin: true,
    });

    if (!result.sent) {
      const response = {
        success: false,
        message: "The reset email could not be sent. Check the email settings and try again.",
      };
      if (process.env.NODE_ENV === "development") response.localResetUrl = result.resetUrl;
      return res.status(502).json(response);
    }

    return res.json({
      success: true,
      message: `A password reset link has been emailed to ${staffUser.email}. It works once and expires soon.`,
    });
  } catch (error) {
    console.error("Send committee member password reset error:", error);
    return res.status(500).json({ success: false, message: "Failed to send the password reset link." });
  }
}

async function updateCommitteeMember(req, res) {
  try {
    const memberId = req.params.memberId;
    const existingMember = await prisma.committeeMember.findUnique({
      where: { id: memberId },
      include: { staffUsers: true },
    });

    if (!existingMember) {
      return res.status(404).json({
        success: false,
        message: "Committee member not found.",
      });
    }

    if (!canAccessCountry(req.user, existingMember.country)) {
      return res.status(403).json({
        success: false,
        message: "You can only update committee members for your assigned country.",
      });
    }

    const data = {};

    if (req.body.fullName !== undefined) data.fullName = toSafeString(req.body.fullName);
    if (req.body.email !== undefined) data.email = normalizeEmail(req.body.email);
    if (req.body.phone !== undefined) data.phone = toSafeString(req.body.phone) || null;
    if (req.body.role !== undefined) data.role = normalizeCommitteeRole(req.body.role);
    if (req.body.isActive !== undefined) data.isActive = Boolean(req.body.isActive);
    if (req.body.notes !== undefined) data.notes = toSafeString(req.body.notes) || null;

    if (req.body.country !== undefined) {
      if (!isSuperAdmin(req.user)) {
        data.country = getUserCountry(req.user);
      } else {
        data.country = normalizeCountry(req.body.country) || null;
      }
    }

    if (data.fullName === "" || data.email === "") {
      return res.status(400).json({
        success: false,
        message: "Committee member name and email cannot be blank.",
      });
    }

    if (data.country === null) {
      return res.status(400).json({
        success: false,
        message: "Country cannot be blank for a committee member.",
      });
    }

    const member = await prisma.$transaction(async (tx) => {
      const updatedMember = await tx.committeeMember.update({
        where: { id: memberId },
        data,
        include: { staffUsers: true },
      });

      const linkedRole = updatedMember.role === "CHAIRPERSON" ? "COMMITTEE_CHAIRPERSON" : "COMMITTEE_MEMBER";
      if (updatedMember.staffUsers?.length) {
        // Only committee logins follow the profile; other staff accounts keep their role and country.
        // A changed role or country also signs the person out, so the new access applies at once.
        await tx.staffUser.updateMany({
          where: { committeeMemberId: updatedMember.id, role: { in: COMMITTEE_LOGIN_ROLES } },
          data: {
            fullName: updatedMember.fullName,
            role: linkedRole,
            country: updatedMember.country || null,
            // A member who is made inactive can no longer sign in.
            ...(data.isActive === false ? { isActive: false } : {}),
            ...(data.role !== undefined || data.country !== undefined || data.isActive === false
              ? { tokenVersion: { increment: 1 } }
              : {}),
          },
        });
      }

      return updatedMember;
    });

    return res.json({
      success: true,
      message: "Committee member updated successfully.",
      member: summarizeMember(member),
    });
  } catch (error) {
    console.error("Update committee member error:", error);

    if (error.code === "P2025") {
      return res.status(404).json({
        success: false,
        message: "Committee member not found.",
      });
    }

    if (error.code === "P2002") {
      return res.status(409).json({
        success: false,
        message: "Another committee member already uses this email address.",
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to update committee member.",
    });
  }
}

async function getCommitteeOverview(req, res) {
  try {
    await removeIneligibleFromCommittee({ country: getRequestedCountry(req.user, req.query.country) });
    const applicantCountryFilter = getRequestedApplicantCountryFilter(req.user, req.query.country);
    const memberCountryFilter = getRequestedCommitteeMemberCountryFilter(req.user, req.query.country);
    const assignmentWhere = Object.keys(applicantCountryFilter).length
      ? { applicant: applicantCountryFilter }
      : {};

    const [members, readyCount, unassignedReadyCount, assignmentCounts] = await Promise.all([
      prisma.committeeMember.findMany({
        where: memberCountryFilter,
        orderBy: [{ country: "asc" }, { role: "asc" }, { fullName: "asc" }],
        include: { staffUsers: true },
      }),
      prisma.applicant.count({
        where: readyForCommitteeWhere(applicantCountryFilter),
      }),
      prisma.applicant.count({
        where: readyForCommitteeWhere(applicantCountryFilter, { committeeAssignments: { none: {} } }),
      }),
      prisma.committeeAssignment.groupBy({
        by: ["status"],
        where: assignmentWhere,
        _count: { status: true },
      }),
    ]);

    const byStatus = assignmentCounts.reduce((acc, item) => {
      acc[item.status] = item._count.status;
      return acc;
    }, {});

    const workloadMap = await getWorkloadByMemberId(req.user, req.query.country);

    return res.json({
      success: true,
      countries: COUNTRIES,
      currentUserCountry: getUserCountry(req.user),
      canFilterByCountry: isSuperAdmin(req.user),
      overview: {
        activeMembers: members.filter((member) => member.isActive).length,
        allMembers: members.length,
        readyForReview: readyCount,
        unassignedReadyForReview: unassignedReadyCount,
        assignedPending: PENDING_ASSIGNMENT_STATUSES.reduce(
          (sum, status) => sum + (byStatus[status] || 0),
          0
        ),
        completedReviews: byStatus.COMPLETED || 0,
        byAssignmentStatus: byStatus,
      },
      members: members.map((member) => summarizeMember(member, workloadMap.get(member.id))),
    });
  } catch (error) {
    console.error("Committee overview error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load committee overview.",
    });
  }
}

// The selection committee receives the complete non-identifying application answers.
// Names, contacts, identity documents and signatures belong only in verification.
// The rules are shared with the Participants pages (src/utils/identityProtection.js).
const redactReviewNarrative = redactNarrative;

function getBlindReviewResponseValue(response, applicant) {
  let value = response.valueJson;
  if (value === null || value === undefined) value = response.valueText;
  if ((value === null || value === undefined || value === "") &&
      response.valueNumber !== null) {
    value = response.valueNumber;
  }
  if ((value === null || value === undefined || value === "") &&
      response.valueBoolean !== null) {
    value = response.valueBoolean ? "Yes" : "No";
  }
  if ((value === null || value === undefined || value === "") && response.valueDate) {
    value = response.valueDate.toISOString().slice(0, 10);
  }

  return Array.isArray(value)
    ? value.map((item) => redactReviewNarrative(item, applicant))
    : redactReviewNarrative(value, applicant);
}

async function getBlindReviewApplication(req, res) {
  try {
    if (!requireLinkedCommitteeMember(req, res)) return null;

    const assignment = await prisma.committeeAssignment.findUnique({
      where: { id: req.params.assignmentId },
      include: { applicant: true },
    });

    if (!assignment) {
      return res.status(404).json({ success: false, message: "Assignment not found." });
    }

    if (!canAccessCountry(req.user, assignment.applicant?.country) ||
        !canUserAccessAssignment(req, assignment)) {
      return res.status(403).json({
        success: false,
        message: "You do not have access to this assigned application.",
      });
    }

    const [responses, documentCount] = await Promise.all([
      prisma.registrationResponse.findMany({
        where: {
          applicantId: assignment.applicantId,
          OR: [{ formContext: "APPLICATION" }, { formContext: null }],
        },
        orderBy: [{ questionNumber: "asc" }, { createdAt: "asc" }],
      }),
      prisma.applicantDocument.count({ where: { applicantId: assignment.applicantId } }),
    ]);

    const allAnswers = responses
      .filter((response) => {
        return !isIdentifyingQuestionCode(response.questionCode);
      })
      .map((response) => ({
        questionCode: response.questionCode,
        questionText: response.questionText,
        section: response.section || "Other application questions",
        answer: getBlindReviewResponseValue(response, assignment.applicant),
      }));

    return res.json({
      success: true,
      applicationReference: assignment.applicant.applicationReference,
      pathway: assignment.applicant.pathway,
      country: assignment.applicant.country,
      ageAtApplication: assignment.applicant.ageAtApplication,
      isAnonymized: true,
      documentCount,
      questions: allAnswers,
      note: "Identity fields and documents are hidden during committee review. Free text is redacted where possible; reviewers should flag any remaining identifying information supplied in narrative answers.",
    });
  } catch (error) {
    console.error("Load blind review application error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to load the application for committee review.",
    });
  }
}

/*
 * Review and ranking: a spreadsheet-style table of a reviewer's assigned applicants, one row per
 * applicant and one column per application question, with the reviewer's ranking in the last
 * column. Rows are anonymous: identifying questions are left out and free text is redacted, as in
 * the single-application review. Committee members see only their own assignments.
 */
const RANKING_PATHWAYS = ["PHYSICAL_ACADEMY", "VIRTUAL_ACADEMY", "DIGITAL_ENTREPRENEURSHIP"];

function getReviewTableColumns(pathway) {
  const seen = new Set();
  return (QUESTION_SETS[pathway] || [])
    .filter((question) => (!question.hiddenFromApplicant || question.metadata?.showToReviewers) && !isIdentifyingQuestionCode(question.questionCode))
    .filter((question) => {
      if (seen.has(question.questionCode)) return false;
      seen.add(question.questionCode);
      return true;
    })
    .map((question) => ({
      code: question.questionCode,
      number: question.questionNumber || null,
      label: question.questionText,
      section: question.section || "",
    }));
}

function formatTableAnswer(value) {
  if (Array.isArray(value)) return value.filter((item) => item !== null && item !== "").join("; ");
  if (value === null || value === undefined) return "";
  return String(value);
}

// Committee members rank their own assignments; everyone else in scope can look but not rank.
function getReviewTableAssignmentWhere(req, pathway) {
  const where = { applicant: { ...getRequestedApplicantCountryFilter(req.user, req.query.country) } };
  if (pathway) where.applicant.pathway = pathway;
  if (isCommitteeMemberUser(req)) where.committeeMemberId = getUserCommitteeMemberId(req);
  return where;
}

async function getReviewTable(req, res) {
  try {
    if (!requireLinkedCommitteeMember(req, res)) return null;

    await removeIneligibleFromCommittee({ country: getRequestedCountry(req.user, req.query.country) });

    const memberId = toSafeString(req.query.memberId);
    const baseWhere = getReviewTableAssignmentWhere(req, null);
    if (!isCommitteeMemberUser(req) && memberId) {
      const member = await prisma.committeeMember.findUnique({ where: { id: memberId } });
      if (!member || !canAccessCountry(req.user, member.country)) {
        return res.status(403).json({ success: false, message: "You can only view committee members from your assigned country." });
      }
      baseWhere.committeeMemberId = memberId;
    }

    const pathwayCounts = await prisma.committeeAssignment.findMany({
      where: baseWhere,
      select: { applicant: { select: { pathway: true } } },
    });
    const counts = RANKING_PATHWAYS.reduce((acc, item) => ({ ...acc, [item]: 0 }), {});
    for (const row of pathwayCounts) {
      if (counts[row.applicant?.pathway] !== undefined) counts[row.applicant.pathway] += 1;
    }

    const requestedPathway = toSafeString(req.query.pathway).toUpperCase();
    const pathway = RANKING_PATHWAYS.includes(requestedPathway)
      ? requestedPathway
      : RANKING_PATHWAYS.find((item) => counts[item] > 0) || RANKING_PATHWAYS[0];

    const assignments = await prisma.committeeAssignment.findMany({
      where: { ...baseWhere, applicant: { ...baseWhere.applicant, pathway } },
      include: {
        applicant: {
          include: { skillsTestAttempts: { orderBy: { submittedAt: "desc" }, take: 1 } },
        },
        committeeMember: true,
        review: true,
      },
      orderBy: { assignedAt: "asc" },
      take: 1000,
    });
    // Ranked applicants first, in rank order; then unranked ones in the order they were assigned.
    assignments.sort((a, b) => (a.reviewerRank ?? Infinity) - (b.reviewerRank ?? Infinity));

    const columns = getReviewTableColumns(pathway);
    const columnCodes = new Set(columns.map((column) => column.code));
    const responses = assignments.length
      ? await prisma.registrationResponse.findMany({
          where: {
            applicantId: { in: assignments.map((assignment) => assignment.applicantId) },
            questionCode: { in: [...columnCodes] },
            OR: [{ formContext: "APPLICATION" }, { formContext: null }],
          },
        })
      : [];
    const applicantsById = new Map(assignments.map((assignment) => [assignment.applicantId, assignment.applicant]));
    const answersByApplicant = new Map();
    for (const response of responses) {
      if (!answersByApplicant.has(response.applicantId)) answersByApplicant.set(response.applicantId, {});
      answersByApplicant.get(response.applicantId)[response.questionCode] = formatTableAnswer(
        getBlindReviewResponseValue(response, applicantsById.get(response.applicantId))
      );
    }

    const userMemberId = getUserCommitteeMemberId(req);
    const rows = assignments.map((assignment) => {
      const applicant = assignment.applicant;
      return {
        assignmentId: assignment.id,
        reference: getAnonymousApplicantReference(applicant),
        status: assignment.status,
        decision: assignment.review?.decision || null,
        decisionLabel: assignment.review ? REVIEW_DECISION_LABELS[assignment.review.decision] || assignment.review.decision : null,
        ageAtApplication: applicant.ageAtApplication,
        skillsTest: summarizeSkillsTest(applicant),
        reviewer: isCommitteeMemberUser(req) ? null : assignment.committeeMember?.fullName || null,
        rank: assignment.reviewerRank,
        rankedAt: assignment.rankedAt,
        canRank: Boolean(userMemberId) && assignment.committeeMemberId === userMemberId,
        answers: answersByApplicant.get(applicant.id) || {},
      };
    });

    return res.json({
      success: true,
      pathway,
      pathwayCounts: counts,
      columns,
      rows,
      canRank: rows.some((row) => row.canRank),
      note: "Names, contacts, ID numbers, date of birth and exact location are hidden. Free text is redacted where possible.",
    });
  } catch (error) {
    console.error("Load review table error:", error);
    return res.status(500).json({ success: false, message: "Unable to load the review and ranking table." });
  }
}

/*
 * Saves a reviewer's ranking of their assigned applicants in one pathway. Body:
 * { pathway, ranks: [{ assignmentId, rank }] } where rank is 1..N (N = their applicants in that
 * pathway) or null to clear it. Each rank can be used once.
 */
async function saveReviewRanks(req, res) {
  try {
    const memberId = getUserCommitteeMemberId(req);
    if (!memberId) {
      return res.status(403).json({ success: false, message: "Only committee members can rank the applicants assigned to them." });
    }

    const pathway = toSafeString(req.body?.pathway).toUpperCase();
    const submitted = Array.isArray(req.body?.ranks) ? req.body.ranks : null;
    if (!RANKING_PATHWAYS.includes(pathway) || !submitted || submitted.length > 1000) {
      return res.status(400).json({ success: false, message: "Send the pathway and the list of rankings to save." });
    }

    const own = await prisma.committeeAssignment.findMany({
      where: { committeeMemberId: memberId, applicant: { pathway } },
      select: { id: true, reviewerRank: true, applicant: { select: { country: true } } },
    });
    const ownById = new Map(own.map((assignment) => [assignment.id, assignment]));
    const nextRanks = new Map(own.map((assignment) => [assignment.id, assignment.reviewerRank]));

    for (const item of submitted) {
      const assignment = ownById.get(toSafeString(item?.assignmentId));
      if (!assignment || !canAccessCountry(req.user, assignment.applicant?.country)) {
        return res.status(403).json({ success: false, message: "You can only rank applicants assigned to you." });
      }
      const rank = item.rank === null || item.rank === "" || item.rank === undefined ? null : Number(item.rank);
      if (rank !== null && (!Number.isInteger(rank) || rank < 1 || rank > own.length)) {
        return res.status(400).json({ success: false, message: `Each ranking must be a whole number from 1 to ${own.length}.` });
      }
      nextRanks.set(assignment.id, rank);
    }

    const used = new Map();
    for (const [, rank] of nextRanks) {
      if (rank === null || rank === undefined) continue;
      used.set(rank, (used.get(rank) || 0) + 1);
    }
    const duplicates = [...used].filter(([, count]) => count > 1).map(([rank]) => rank).sort((a, b) => a - b);
    if (duplicates.length) {
      return res.status(400).json({
        success: false,
        message: `Each ranking can be given to one applicant only. Used more than once: ${duplicates.join(", ")}.`,
        duplicateRanks: duplicates,
      });
    }

    const changed = own.filter((assignment) => (nextRanks.get(assignment.id) ?? null) !== (assignment.reviewerRank ?? null));
    const now = new Date();
    await prisma.$transaction(
      changed.map((assignment) =>
        prisma.committeeAssignment.update({
          where: { id: assignment.id },
          data: { reviewerRank: nextRanks.get(assignment.id) ?? null, rankedAt: nextRanks.get(assignment.id) ? now : null },
        })
      )
    );

    const ranked = [...nextRanks.values()].filter((rank) => rank !== null && rank !== undefined).length;
    return res.json({
      success: true,
      message: changed.length
        ? `Ranking saved. ${ranked} of ${own.length} applicant${own.length === 1 ? "" : "s"} ranked.`
        : "No changes to save.",
      ranks: [...nextRanks].map(([assignmentId, rank]) => ({ assignmentId, rank: rank ?? null })),
    });
  } catch (error) {
    console.error("Save review ranks error:", error);
    return res.status(500).json({ success: false, message: "Unable to save the ranking." });
  }
}

/*
 * Applicants who are not eligible, with every reason in point form. Covers people found not eligible
 * when they applied and people moved out of committee review by the eligibility re-check.
 */
async function listIneligibleApplicants(req, res) {
  try {
    await removeIneligibleFromCommittee({ country: getRequestedCountry(req.user, req.query.country) });

    const applicantCountryFilter = getRequestedApplicantCountryFilter(req.user, req.query.country);
    const pathway = toSafeString(req.query.pathway).toUpperCase();
    // Not eligible now, applications waiting for a manual eligibility check, and those staff reviewed
    // and continued (kept so the decision stays visible).
    const applicants = await prisma.applicant.findMany({
      where: {
        AND: [
          applicantCountryFilter,
          RANKING_PATHWAYS.includes(pathway) ? { pathway } : {},
          { OR: [{ status: "INELIGIBLE" }, { eligibilityReviewDecision: "CONTINUE" }, needsCheckWhere()] },
        ],
      },
      orderBy: { updatedAt: "desc" },
      take: 1000,
    });
    const reasonsById = await describeReasonsForList(applicants);

    // What applicants who chose education "Other" wrote, so staff can judge it without opening the profile.
    const educationOtherRows = applicants.length
      ? await prisma.registrationResponse.findMany({
          where: {
            applicantId: { in: applicants.map((applicant) => applicant.id) },
            questionCode: "EDUCATION_LEVEL_OTHER",
            OR: [{ formContext: "APPLICATION" }, { formContext: null }],
          },
          select: { applicantId: true, valueText: true },
        })
      : [];
    const educationOtherById = new Map(
      educationOtherRows
        .filter((row) => String(row.valueText || "").trim())
        .map((row) => [row.applicantId, String(row.valueText).trim().slice(0, 500)])
    );

    return res.json({
      success: true,
      applicants: applicants.map((applicant) => {
        const removed = applicant.eligibilityDetails?.removedFromCommittee || null;
        const needsCheck = isAwaitingEligibilityCheck(applicant);
        let source = removed ? "REMOVED_FROM_COMMITTEE" : "AT_APPLICATION";
        let sourceLabel = removed
          ? removed.hadOpenReview ? "Removed from committee review" : "Found when re-checked against the current rules"
          : "Not eligible when they applied";
        if (needsCheck || applicant.eligibilityDetails?.neededCheck) {
          source = "NEEDS_CHECK";
          sourceLabel = "Needs a check: some answers could not be checked automatically";
        }
        return {
          ...summarizeApplicant(applicant, req.user),
          reasons: reasonsById.get(applicant.id) || describeIneligibilityReasons(applicant),
          educationOther: applicant.educationLevel === "Other" || educationOtherById.has(applicant.id)
            ? educationOtherById.get(applicant.id) || ""
            : null,
          needsCheck,
          source,
          sourceLabel,
          decidedAt: removed?.at || applicant.screenedAt || applicant.createdAt,
          emailStatus: needsCheck ? "NOT_SENT" : applicant.rejectionEmailStatus || null,
          currentStatus: applicant.status,
          review: applicant.eligibilityReviewDecision
            ? {
              decision: applicant.eligibilityReviewDecision,
              note: applicant.eligibilityReviewNote,
              reviewedAt: applicant.eligibilityReviewedAt,
              reviewedByName: applicant.eligibilityReviewedByName,
            }
            : null,
        };
      }),
    });
  } catch (error) {
    console.error("List ineligible applicants error:", error);
    return res.status(500).json({ success: false, message: "Unable to load applicants who are not eligible." });
  }
}

// Continue or terminate an application the system found not eligible (admins and country admins).
async function reviewIneligibleApplication(req, res) {
  try {
    const result = await reviewIneligibleApplicant({
      applicantId: req.params.applicantId,
      decision: req.body?.decision,
      note: req.body?.note,
      user: req.user,
    });
    const message = result.decision === "CONTINUE"
      ? result.emailSent
        ? result.testLinkSent
          ? "Application continued. The applicant was emailed that they are eligible, with their Basic IT Skills Test link."
          : "Application continued. The applicant was emailed that they are eligible and their application goes to committee review."
        : "Application continued, but the email could not be sent. Resend it from Test invitations or the participant profile."
      : result.alreadyTold
        ? "Application terminated. The applicant had already been emailed the reasons."
        : result.emailSent
          ? "Application terminated. The applicant was emailed the reasons."
          : "Application terminated, but the reasons email could not be sent. Resend it from the participant profile.";
    return res.json({ success: true, message, ...result });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ success: false, message: error.message, code: error.code || null });
    }
    console.error("Eligibility review error:", error);
    return res.status(500).json({ success: false, message: "Unable to save this decision. Please try again." });
  }
}

async function listCommitteeAssignments(req, res) {
  try {
    await removeIneligibleFromCommittee({ country: getRequestedCountry(req.user, req.query.country) });

    const status = req.query.status ? normalizeAssignmentStatus(req.query.status) : null;
    const memberId = toSafeString(req.query.memberId);
    const search = toSafeString(req.query.search).toLowerCase();
    const applicantCountryFilter = getRequestedApplicantCountryFilter(req.user, req.query.country);

    const where = {};
    if (status) where.status = status;
    if (Object.keys(applicantCountryFilter).length) where.applicant = applicantCountryFilter;

    if (isCommitteeMemberUser(req)) {
      if (!requireLinkedCommitteeMember(req, res)) return null;
      where.committeeMemberId = getUserCommitteeMemberId(req);
    } else if (memberId) {
      const member = await prisma.committeeMember.findUnique({ where: { id: memberId } });
      if (!member || !canAccessCountry(req.user, member.country)) {
        return res.status(403).json({
          success: false,
          message: "You can only filter by committee members from your assigned country.",
        });
      }
      where.committeeMemberId = memberId;
    }

    const assignments = await prisma.committeeAssignment.findMany({
      where,
      orderBy: [{ status: "asc" }, { assignedAt: "desc" }],
      include: getAssignmentInclude(),
      take: 200,
    });

    const filtered = search
      ? assignments.filter((assignment) => {
          const applicant = assignment.applicant || {};
          const searchText = getSearchTextForAssignment(assignment, req.user);
          return searchText.includes(search);
        })
      : assignments;

    return res.json({
      success: true,
      assignments: filtered.map((assignment) => summarizeAssignment(assignment, req.user)),
    });
  } catch (error) {
    console.error("List committee assignments error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load committee assignments.",
    });
  }
}

async function listUnassignedReadyApplicants(req, res) {
  try {
    await removeIneligibleFromCommittee({ country: getRequestedCountry(req.user, req.query.country) });
    const applicantCountryFilter = getRequestedApplicantCountryFilter(req.user, req.query.country);
    const applicants = await prisma.applicant.findMany({
      where: readyForCommitteeWhere(applicantCountryFilter, { committeeAssignments: { none: {} } }),
      orderBy: { updatedAt: "asc" },
      include: {
        skillsTestAttempts: {
          orderBy: { submittedAt: "desc" },
          take: 1,
        },
      },
      take: 200,
    });

    return res.json({
      success: true,
      applicants: applicants.map((applicant) => summarizeApplicant(applicant, req.user)),
    });
  } catch (error) {
    console.error("List unassigned ready applicants error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load unassigned applicants ready for review.",
    });
  }
}

async function autoAssignReadyApplicants(req, res) {
  try {
    const country = getRequestedCountry(req.user, req.body?.country || req.query.country);

    if (!isSuperAdmin(req.user) && !country) {
      return res.status(403).json({
        success: false,
        message: "Your account is not assigned to a country.",
      });
    }

    const results = await assignReadyApplicants({ country });
    const assigned = results.filter((result) => result.assigned).length;

    return res.status(201).json({
      success: true,
      message: assigned > 0
        ? `${assigned} applicant${assigned === 1 ? "" : "s"} assigned to committee members${country ? ` in ${country}` : ""}.`
        : `No applicants were assigned. Confirm there are active committee members${country ? ` in ${country}` : ""} and unassigned applicants ready for review.`,
      assigned,
      totalChecked: results.length,
      results: results.map((result) => ({
        applicantId: result.applicantId,
        assigned: result.assigned,
        assignment: summarizeAssignment(result.assignment, req.user),
      })),
    });
  } catch (error) {
    console.error("Auto assign ready applicants error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to run automatic assignment.",
    });
  }
}

async function assignSingleApplicant(req, res) {
  try {
    const applicantId = req.params.applicantId;
    const applicant = await prisma.applicant.findUnique({ where: { id: applicantId } });

    if (!applicant) {
      return res.status(404).json({
        success: false,
        message: "Applicant not found.",
      });
    }

    if (!canAccessCountry(req.user, applicant.country)) {
      return res.status(403).json({
        success: false,
        message: "You can only assign applicants from your assigned country.",
      });
    }

    if (!isReadyForCommittee(applicant)) {
      return res.status(409).json({
        success: false,
        message: "This applicant is not ready for committee review yet. Refresh the list.",
      });
    }

    const assignment = await assignApplicantToLeastLoadedMember({
      applicantId,
      assignedByType: "SYSTEM",
      reason: "Manual system assignment triggered from committee dashboard.",
    });

    if (!assignment) {
      const current = await prisma.applicant.findUnique({ where: { id: applicantId } });
      if (current?.status === "INELIGIBLE") {
        return res.status(409).json({
          success: false,
          message: "This applicant is not eligible under the current pathway rules, so they were moved to the Not eligible list instead of being assigned.",
          reasons: describeIneligibilityReasons(current),
        });
      }
      return res.status(409).json({
        success: false,
        message: `No active committee member is available for ${applicant.country || "this applicant's country"}.`,
      });
    }

    return res.status(201).json({
      success: true,
      message: "Applicant assigned successfully.",
      assignment: summarizeAssignment(assignment, req.user),
    });
  } catch (error) {
    console.error("Assign single applicant error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to assign applicant.",
    });
  }
}

async function reassignApplicant(req, res) {
  try {
    const assignmentId = req.params.assignmentId;
    const toCommitteeMemberId = toSafeString(req.body.toCommitteeMemberId);
    const changedByMemberId = getUserCommitteeMemberId(req) || toSafeString(req.body.changedByMemberId) || null;
    const reason = toSafeString(req.body.reason) || "Reassigned by committee chairperson.";

    if (!toCommitteeMemberId) {
      return res.status(400).json({
        success: false,
        message: "Please select the committee member who should receive this applicant.",
      });
    }

    const result = await prisma.$transaction(async (tx) => {
      const assignment = await tx.committeeAssignment.findUnique({
        where: { id: assignmentId },
        include: getAssignmentInclude(),
      });

      if (!assignment) {
        const err = new Error("Committee assignment not found.");
        err.statusCode = 404;
        throw err;
      }

      if (!canAccessCountry(req.user, assignment.applicant?.country)) {
        const err = new Error("You can only reassign applicants from your assigned country.");
        err.statusCode = 403;
        throw err;
      }

      const newMember = await tx.committeeMember.findUnique({ where: { id: toCommitteeMemberId } });
      if (!newMember || !newMember.isActive) {
        const err = new Error("Selected committee member is not active or does not exist.");
        err.statusCode = 400;
        throw err;
      }

      if (!canAccessCountry(req.user, newMember.country)) {
        const err = new Error("You can only reassign to committee members from your assigned country.");
        err.statusCode = 403;
        throw err;
      }

      const applicantCountry = normalizeCountry(assignment.applicant?.country);
      const memberCountry = normalizeCountry(newMember.country);
      if (applicantCountry && memberCountry && applicantCountry !== memberCountry) {
        const err = new Error("Applicants can only be assigned to committee members from the same country.");
        err.statusCode = 400;
        throw err;
      }

      if (assignment.committeeMemberId === toCommitteeMemberId) {
        const err = new Error("This applicant is already assigned to the selected committee member.");
        err.statusCode = 409;
        throw err;
      }

      if (assignment.status === "COMPLETED") {
        const err = new Error("Completed reviews cannot be reassigned.");
        err.statusCode = 409;
        throw err;
      }

      const updated = await tx.committeeAssignment.update({
        where: { id: assignmentId },
        data: {
          committeeMemberId: toCommitteeMemberId,
          assignedByType: "CHAIRPERSON",
          assignedByMemberId: changedByMemberId,
          status: "ASSIGNED",
          assignedAt: new Date(),
          startedAt: null,
        },
        include: getAssignmentInclude(),
      });

      await tx.committeeAssignmentHistory.create({
        data: {
          assignmentId,
          applicantId: assignment.applicantId,
          fromCommitteeMemberId: assignment.committeeMemberId,
          toCommitteeMemberId,
          changedByMemberId,
          changeType: "REASSIGNED",
          reason,
        },
      });

      return updated;
    });

    return res.json({
      success: true,
      message: "Applicant reassigned successfully.",
      assignment: summarizeAssignment(result, req.user),
    });
  } catch (error) {
    console.error("Reassign applicant error:", error);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : "Failed to reassign applicant.",
    });
  }
}

async function startReview(req, res) {
  try {
    const assignmentId = req.params.assignmentId;

    if (!requireLinkedCommitteeMember(req, res)) return null;

    const existingAssignment = await prisma.committeeAssignment.findUnique({
      where: { id: assignmentId },
      include: { applicant: true },
    });

    if (!existingAssignment) {
      return res.status(404).json({
        success: false,
        message: "Committee assignment not found.",
      });
    }

    if (!canAccessCountry(req.user, existingAssignment.applicant?.country)) {
      return res.status(403).json({
        success: false,
        message: "You can only review applicants from your assigned country.",
      });
    }

    if (!canUserAccessAssignment(req, existingAssignment)) {
      return res.status(403).json({
        success: false,
        message: "You can only review applicants assigned to you.",
      });
    }

    const assignment = await prisma.committeeAssignment.update({
      where: { id: assignmentId },
      data: {
        status: "IN_REVIEW",
        startedAt: new Date(),
      },
      include: getAssignmentInclude(),
    });

    return res.json({
      success: true,
      message: "Review started.",
      assignment: summarizeAssignment(assignment, req.user),
    });
  } catch (error) {
    console.error("Start review error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to start review.",
    });
  }
}

// The reasons a committee can give when an applicant is not selected (shown in the decision form).
function listNotSelectedReasons(req, res) {
  return res.json({
    success: true,
    reasons: NOT_SELECTED_REASONS.map(({ code, label, text }) => ({ code, label, text })),
  });
}

async function submitCommitteeReview(req, res) {
  try {
    const assignmentId = req.params.assignmentId;
    const decision = normalizeDecision(req.body.decision);
    const comments = toSafeString(req.body.comments) || null;

    if (!decision) {
      return res.status(400).json({
        success: false,
        message: "Please select a valid committee decision.",
      });
    }

    // "Not selected" needs a reason for the applicant; it is emailed to them.
    let notSelected = null;
    if (decision === "NOT_SELECTED") {
      notSelected = validateNotSelectedReason(req.body.notSelectedReason, req.body.applicantMessage);
      if (notSelected.error) {
        return res.status(400).json({ success: false, message: notSelected.error });
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      const assignment = await tx.committeeAssignment.findUnique({
        where: { id: assignmentId },
        include: {
          applicant: true,
          review: true,
        },
      });

      if (!assignment) {
        const err = new Error("Committee assignment not found.");
        err.statusCode = 404;
        throw err;
      }

      if (!canAccessCountry(req.user, assignment.applicant?.country)) {
        const err = new Error("You can only submit decisions for applicants from your assigned country.");
        err.statusCode = 403;
        throw err;
      }

      if (!canUserAccessAssignment(req, assignment)) {
        const err = new Error("You can only submit decisions for applicants assigned to you.");
        err.statusCode = 403;
        throw err;
      }

      if (assignment.review) {
        const err = new Error("A review decision has already been submitted for this assignment.");
        err.statusCode = 409;
        throw err;
      }

      let applicantStatus = DECISION_TO_APPLICANT_STATUS[decision] || "UNDER_REVIEW";

      if (
        decision === "SELECTED" &&
        pathwaySupportsParticipantRegistration(assignment.applicant.pathway)
      ) {
        applicantStatus = "PARTICIPANT_REGISTRATION_PENDING";
      }

      const review = await tx.committeeReview.create({
        data: {
          assignmentId: assignment.id,
          applicantId: assignment.applicantId,
          committeeMemberId: assignment.committeeMemberId,
          decision,
          comments,
          notSelectedReasonCode: notSelected?.reasonCode || null,
          applicantMessage: notSelected?.applicantMessage || null,
        },
      });

      await tx.committeeAssignment.update({
        where: { id: assignment.id },
        data: {
          status: "COMPLETED",
          completedAt: new Date(),
        },
      });

      await tx.applicant.update({
        where: { id: assignment.applicantId },
        data: {
          status: applicantStatus,
          reviewDecision: decision === "SELECTED" ? "APPROVED" : decision === "NOT_SELECTED" ? "REJECTED" : "NEEDS_MORE_INFORMATION",
          reviewComments: comments,
          reviewedAt: new Date(),
          reviewedBy: assignment.committeeMemberId,
          // Not selected ends the application, so the person may apply again.
          ...(decision === "NOT_SELECTED" ? RELEASE_ACTIVE_IDENTITY : {}),
        },
      });

      await tx.applicantStatusHistory.create({
        data: {
          applicantId: assignment.applicantId,
          status: applicantStatus,
          note: `Committee decision recorded: ${REVIEW_DECISION_LABELS[decision] || decision}.`,
        },
      });

      let participantRegistrationInvitationData = null;

      if (
        decision === "SELECTED" &&
        pathwaySupportsParticipantRegistration(assignment.applicant.pathway) &&
        assignment.applicant.email
      ) {
        participantRegistrationInvitationData =
          await createParticipantRegistrationInvitation(tx, assignment.applicant);

        await tx.applicantStatusHistory.create({
          data: {
            applicantId: assignment.applicantId,
            status: "PARTICIPANT_REGISTRATION_PENDING",
            note: "Participant Registration & Baseline Survey invitation created for email delivery.",
          },
        });
      }

      return {
        review,
        applicant: assignment.applicant,
        participantRegistrationInvitationData,
      };
    });

    let participantRegistrationEmailResult = null;
    let outcomeEmailResult = null;

    if (decision === "NOT_SELECTED") {
      outcomeEmailResult = await sendApplicationOutcome(result.applicant, {
        kind: "NOT_SELECTED",
        reasonCode: notSelected.reasonCode,
        reasons: notSelected.reasonText,
      });
    }

    if (result.participantRegistrationInvitationData?.invitation) {
      try {
        participantRegistrationEmailResult = await sendParticipantRegistrationInvitation(
          result.applicant,
          result.participantRegistrationInvitationData.invitation,
          result.participantRegistrationInvitationData.invitationUrl
        );
      } catch (deliveryError) {
        // The committee decision is committed already: SMTP or follow-up DB errors
        // must never lead staff to think the selection itself was rolled back.
        console.error("Selected participant registration invitation delivery error:", {
          applicationReference: result.applicant.applicationReference,
          code: deliveryError.code || null,
          message: deliveryError.message,
        });
        participantRegistrationEmailResult = {
          sent: false,
          status: "EMAIL_FAILED",
          reason: "Invitation delivery needs administrator follow-up.",
        };
        try {
          await prisma.participantRegistrationInvitation.update({
            where: { id: result.participantRegistrationInvitationData.invitation.id },
            data: {
              status: "EMAIL_FAILED",
              emailError: deliveryError.message,
            },
          });
        } catch (statusError) {
          console.error("Unable to record participant registration email failure:", statusError);
        }
      }
    }

    const updatedAssignment = await prisma.committeeAssignment.findUnique({
      where: { id: assignmentId },
      include: getAssignmentInclude(),
    });

    return res.status(201).json({
      success: true,
      message:
        result.participantRegistrationInvitationData?.invitation
          ? participantRegistrationEmailResult?.sent
            ? "Committee review decision saved. The participant registration invitation was sent by email."
            : "Committee review decision saved. The participant registration invitation was created, but email delivery needs follow-up."
          : decision === "SELECTED" &&
              pathwaySupportsParticipantRegistration(result.applicant.pathway) &&
              !result.applicant.email
            ? "Committee decision saved. No email address is available for this selected participant. Please contact an administrator to correct their application email before an invitation can be sent."
            : decision === "NOT_SELECTED"
              ? outcomeEmailResult?.sent
                ? "Decision saved. The applicant has been emailed the reason they were not selected."
                : "Decision saved, but the email with the reason could not be sent. An administrator can resend it from the participant's profile."
              : "Committee review decision saved successfully.",
      review: result.review,
      participantRegistrationInvitation:
        result.participantRegistrationInvitationData?.invitation
          ? {
              status:
                participantRegistrationEmailResult?.status ||
                result.participantRegistrationInvitationData.invitation.status,
              expiresAt:
                result.participantRegistrationInvitationData.invitation.expiresAt,
              emailSent: Boolean(participantRegistrationEmailResult?.sent),
            }
          : null,
      assignment: summarizeAssignment(updatedAssignment, req.user),
    });
  } catch (error) {
    console.error("Submit committee review error:", error);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : "Failed to submit committee review.",
    });
  }
}

async function listSelectedParticipantsReport(req, res) {
  try {
    if (!canSeeFullApplicantDetails(req.user, "selected-report")) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to view the selected participants report.",
      });
    }

    const requestedCountry = normalizeCountry(req.query.country);
    let countryFilter = {};

    if (isSuperAdmin(req.user)) {
      if (requestedCountry) countryFilter.country = requestedCountry;
    } else {
      const country = getUserCountry(req.user);
      if (!country) {
        return res.status(403).json({
          success: false,
          message: "Your account is not assigned to a country, so the verification report cannot be opened.",
        });
      }

      countryFilter.country = country;
    }

    const applicants = await prisma.applicant.findMany({
      where: {
        ...countryFilter,
        OR: [
          { status: "APPROVED_FOR_ENROLLMENT" },
          { reviewDecision: "APPROVED" },
          { committeeReviews: { some: { decision: "SELECTED" } } },
        ],
      },
      orderBy: [{ country: "asc" }, { reviewedAt: "desc" }, { updatedAt: "desc" }],
      include: {
        skillsTestAttempts: {
          orderBy: { submittedAt: "desc" },
          take: 1,
        },
        committeeReviews: {
          orderBy: { reviewedAt: "desc" },
          include: { committeeMember: true },
        },
        committeeAssignments: {
          orderBy: { updatedAt: "desc" },
          include: {
            committeeMember: true,
            review: true,
          },
          take: 1,
        },
        participantRegistrationInvitations: {
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
      take: 500,
    });

    return res.json({
      success: true,
      reportScope: isSuperAdmin(req.user) ? requestedCountry || "ALL_COUNTRIES" : getUserCountry(req.user),
      generatedAt: new Date(),
      rows: applicants.map((applicant) => summarizeSelectedParticipantReportRow(applicant, req.user)).filter(Boolean),
    });
  } catch (error) {
    console.error("Selected participants report error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load the selected participants report.",
    });
  }
}

module.exports = {
  listNotSelectedReasons,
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
  listSelectedParticipantsReport,
  getReviewTable,
  saveReviewRanks,
  listIneligibleApplicants,
  reviewIneligibleApplication,
};
