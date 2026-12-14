/*
 * Participant directory and profiles for programme staff.
 *
 * Super admins see every country; country admins see only their own. Committee members and
 * chairpersons do not use these endpoints: they review applications blind, without names.
 *
 * Country admins see people by participant code only (no names, contacts, identity numbers,
 * signatures or documents) until the committee has selected them; see utils/identityProtection.
 * Every profile view and document download is logged, because profiles carry personal data.
 */
const { GetObjectCommand } = require("@aws-sdk/client-s3");
const prisma = require("../config/prisma");
const { storageClient } = require("../config/storage");
const {
  getApplicantCountryFilter,
  getRequestedCountry,
  isSuperAdmin,
  canAccessCountry,
  getUserCountry,
} = require("../utils/countryAccess");
const {
  IDENTITY_REVEALED_STATUSES,
  canSeeIdentity,
  isIdentifyingQuestionCode,
  redactNarrative,
} = require("../utils/identityProtection");

const { isApplicationEnded, isActiveIdentityConflict } = require("../utils/applicationIdentity");
const { normalizeEmail } = require("../utils/normalizers");
const { getEmailProblem } = require("../utils/emailCheck");
const { getIncompleteDraft } = require("../services/bulkDraftReminder.service");
const { getApplicationQuestionsForPathway } = require("../data/applicationFormQuestions");
const { getNotSelectedReason, resendApplicationOutcome } = require("../services/applicationOutcome.service");
const {
  needsCheckWhere,
  notNeedsCheckWhere,
  isAwaitingEligibilityCheck,
  removeIneligibleFromCommittee,
  describeReasonsForList,
} = require("../services/committeeEligibility.service");

const IDENTITY_HIDDEN_MESSAGE =
  "Name, contact details, identity numbers and documents stay hidden until the selection committee selects this person.";

/* ----------------------------------------------------------------------------
 * Stages: one plain-language step of the participant journey per status
 * ------------------------------------------------------------------------- */

/*
 * Someone is eligible or not. "Not eligible" covers both those the rules found not eligible and those
 * held because an answer could not be checked automatically (education "Other", an unusual age): each
 * shows the reasons, and staff decide whether to terminate the application or let it continue. This
 * is the same group as the committee workspace's Not eligible list, less anyone already continued
 * (they are eligible again and back in their stage).
 */
const STAGES = [
  // Applications held for a manual eligibility check are counted under "Not eligible" instead.
  { key: "review", label: "Awaiting review", statuses: ["SUBMITTED", "PENDING_REVIEW", "SKILLS_TEST_COMPLETED_PENDING_REVIEW", "ELIGIBLE_PENDING_DHIS2_SYNC", "SYNCED_TO_DHIS2_PENDING_REVIEW", "UNDER_REVIEW", "SYNC_FAILED"], extraWhere: () => notNeedsCheckWhere() },
  { key: "skills-test", label: "Skills test", statuses: ["ELIGIBLE_PENDING_SKILLS_TEST"] },
  { key: "selected", label: "Selected", statuses: ["APPROVED_FOR_ENROLLMENT", "PARTICIPANT_REGISTRATION_PENDING"] },
  { key: "verification", label: "Verification", statuses: ["PARTICIPANT_REGISTRATION_COMPLETED_PENDING_VERIFICATION"] },
  { key: "enrolled", label: "Enrolled", statuses: ["ENROLLED_IN_DHIS2_PROGRAM"] },
  { key: "not-eligible", label: "Not eligible", statuses: ["INELIGIBLE"], where: () => ({ OR: [{ status: "INELIGIBLE" }, needsCheckWhere()] }) },
  { key: "not-selected", label: "Not selected", statuses: ["REJECTED_BY_REVIEW_COMMITTEE"] },
];

// The first stage listing a status wins; a held application is "Not eligible", decided per record (stageOf).
const STAGE_BY_STATUS = STAGES.reduce((map, stage) => {
  stage.statuses.forEach((status) => { if (!map[status]) map[status] = stage.key; });
  return map;
}, {});

function stageOf(record) {
  if (isAwaitingEligibilityCheck(record)) return "not-eligible";
  return STAGE_BY_STATUS[record.status] || "review";
}

function stageWhere(stage) {
  if (stage.where) return stage.where();
  return stage.extraWhere ? { AND: [{ status: { in: stage.statuses } }, stage.extraWhere()] } : { status: { in: stage.statuses } };
}
const PATHWAYS = ["PHYSICAL_ACADEMY", "VIRTUAL_ACADEMY", "DIGITAL_ENTREPRENEURSHIP"];
const SORTS = {
  newest: [{ createdAt: "desc" }, { id: "asc" }],
  oldest: [{ createdAt: "asc" }, { id: "asc" }],
  updated: [{ updatedAt: "desc" }, { id: "asc" }],
  name: [{ firstName: "asc" }, { lastName: "asc" }, { id: "asc" }],
  code: [{ participantCode: "asc" }, { id: "asc" }],
};

// Answers kept for audit that mean nothing on screen (the consent version, contact snapshots).
const HIDDEN_ANSWER_CODES = new Set(["CONSENT_VERSION", "CONSENT_CONTACTS_AT_SIGNING", "CONSENT_CONTACT_CONTEXT", "PR_CONSENT_VERSION"]);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function fullName(applicant) {
  return [applicant.firstName, applicant.lastName].filter(Boolean).join(" ").trim() || "Name not given";
}

function regionOf(applicant) {
  return applicant.county || applicant.state || applicant.region || applicant.district || null;
}

function ageOf(applicant) {
  return applicant.ageAtApplication ?? applicant.approximateAge ?? null;
}

function latestDecision(applicant) {
  const reviews = applicant.committeeReviews || [];
  return reviews[0]?.decision || null;
}

/* ----------------------------------------------------------------------------
 * Directory
 * ------------------------------------------------------------------------- */

const NAME_SEARCH_FIELDS = ["firstName", "lastName", "email", "contactNumber", "applicationReference"];

function buildDirectoryWhere(user, query) {
  const and = [];

  // Country: country admins are always locked to their own; super admins may narrow.
  const requestedCountry = isSuperAdmin(user) ? getRequestedCountry(user, query.country) : null;
  and.push(requestedCountry ? { country: requestedCountry } : getApplicantCountryFilter(user));

  const pathway = String(query.pathway || "").toUpperCase();
  if (PATHWAYS.includes(pathway)) and.push({ pathway });

  // The course and training centre chosen ("none" = applications with no course recorded).
  const course = String(query.course || "").trim().slice(0, 300);
  if (course === "none") and.push({ preferredCourse: null });
  else if (course) and.push({ preferredCourse: course });

  if (["Female", "Male", "Prefer not to say"].includes(query.sex)) and.push({ sex: query.sex });
  if (query.disability === "yes") and.push({ hasDisability: true });
  if (query.disability === "no") and.push({ hasDisability: false });

  // Every word must match a name, contact or reference, so "Jane Wanjiru" finds that person.
  const words = String(query.search || "").trim().split(/\s+/).filter(Boolean).slice(0, 5);
  // Country admins can only find people they may not yet name by their participant code.
  for (const word of words) {
    const term = word.slice(0, 80);
    const byName = NAME_SEARCH_FIELDS.map((field) => ({ [field]: { contains: term } }));
    and.push({
      OR: [
        { participantCode: { contains: term } },
        isSuperAdmin(user)
          ? { OR: byName }
          : { AND: [{ status: { in: IDENTITY_REVEALED_STATUSES } }, { OR: byName }] },
      ],
    });
  }

  return { AND: and };
}

async function listParticipants(req, res) {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(6, Number.parseInt(req.query.pageSize, 10) || 24));
    // Sorting by name would hint at hidden names, so country admins sort by participant code instead.
    const sortKey = req.query.sort === "name" && !isSuperAdmin(req.user) ? "code" : req.query.sort;
    const orderBy = SORTS[sortKey] || SORTS.newest;
    const baseWhere = buildDirectoryWhere(req.user, req.query);

    // Anyone not eligible under the current rules is moved to "Not eligible" before counting.
    await removeIneligibleFromCommittee({ country: getRequestedCountry(req.user, req.query.country) });

    const stage = STAGES.find((item) => item.key === req.query.stage);
    const where = stage ? { AND: [...baseWhere.AND, stageWhere(stage)] } : baseWhere;

    // Courses chosen in this country, for the course filter (without the course filter itself applied).
    const courseScope = buildDirectoryWhere(req.user, { ...req.query, course: "" });

    const [total, statusCounts, records, courseCounts, needsCheckCount] = await Promise.all([
      prisma.applicant.count({ where }),
      prisma.applicant.groupBy({ by: ["status"], where: baseWhere, _count: { _all: true } }),
      prisma.applicant.findMany({
        where,
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, participantCode: true, applicationReference: true,
          firstName: true, lastName: true, email: true, contactNumber: true,
          country: true, county: true, state: true, region: true, district: true,
          sex: true, ageAtApplication: true, approximateAge: true, hasDisability: true,
          pathway: true, preferredCourse: true, status: true, createdAt: true, updatedAt: true,
          screeningStatus: true, eligibilityReviewDecision: true,
          skillsTestAttempts: { orderBy: { attemptNumber: "desc" }, take: 1, select: { percentage: true, passed: true, status: true } },
          committeeReviews: { orderBy: { reviewedAt: "desc" }, take: 1, select: { decision: true } },
        },
      }),
      prisma.applicant.groupBy({
        by: ["preferredCourse"],
        where: { AND: [...courseScope.AND, { preferredCourse: { not: null } }] },
        _count: { _all: true },
      }),
      prisma.applicant.count({ where: { AND: [...baseWhere.AND, needsCheckWhere()] } }),
    ]);
    const unfinishedCount = await countUnfinishedApplications(req.user, req.query);

    const stageCounts = Object.fromEntries(STAGES.map((item) => [item.key, 0]));
    let allCount = 0;
    for (const row of statusCounts) {
      allCount += row._count._all;
      const key = STAGE_BY_STATUS[row.status];
      if (key) stageCounts[key] += row._count._all;
    }
    // Held for a manual check: counted by status under "Awaiting review" above, moved to "Not eligible".
    stageCounts["not-eligible"] += needsCheckCount;
    stageCounts.review = Math.max(0, stageCounts.review - needsCheckCount);

    return res.json({
      success: true,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      stages: STAGES.map(({ key, label }) => ({ key, label, count: stageCounts[key] })),
      allCount,
      // Started an application and not submitted it yet (listed from saved applications, not here).
      unfinishedCount,
      country: isSuperAdmin(req.user) ? null : req.user.country,
      courses: courseCounts
        .map((row) => ({ value: row.preferredCourse, count: row._count._all }))
        .sort((a, b) => a.value.localeCompare(b.value)),
      participants: records.map((record) => {
        const identityVisible = canSeeIdentity(req.user, record);
        return {
        id: record.id,
        identityHidden: !identityVisible,
        name: identityVisible ? fullName(record) : null,
        participantCode: record.participantCode,
        applicationReference: identityVisible ? record.applicationReference : null,
        email: identityVisible ? record.email : null,
        contactNumber: identityVisible ? record.contactNumber : null,
        country: record.country,
        region: regionOf(record),
        sex: record.sex,
        age: ageOf(record),
        hasDisability: record.hasDisability,
        pathway: record.pathway,
        preferredCourse: record.preferredCourse,
        status: record.status,
        stage: stageOf(record),
        // Not eligible: whether staff still have to decide (terminate or continue) or have terminated it.
        eligibilityDecision: stageOf(record) === "not-eligible"
          ? record.eligibilityReviewDecision === "TERMINATE" ? "terminated" : "decision-needed"
          : null,
        skillsTest: record.skillsTestAttempts[0] || null,
        committeeDecision: latestDecision(record),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        };
      }),
    });
  } catch (error) {
    console.error("List participants failed:", error);
    return res.status(500).json({ success: false, message: "We could not load participants. Please try again." });
  }
}

/* ----------------------------------------------------------------------------
 * Profile
 * ------------------------------------------------------------------------- */

function answerValue(response) {
  if (response.valueJson !== null && response.valueJson !== undefined) return response.valueJson;
  if (response.valueBoolean !== null && response.valueBoolean !== undefined) return response.valueBoolean;
  if (response.valueDate) return response.valueDate;
  if (response.valueNumber !== null && response.valueNumber !== undefined) return response.valueNumber;
  return response.valueText;
}

function isSignature(code, value) {
  return /SIGNATURE_DATA$/.test(code) || (typeof value === "string" && value.startsWith("data:image/"));
}

// Groups answers into the sections the participant saw, in the order they answered them.
function buildFormSections(responses) {
  const ordered = [...responses].sort((a, b) => {
    const an = a.questionNumber ?? Number.MAX_SAFE_INTEGER;
    const bn = b.questionNumber ?? Number.MAX_SAFE_INTEGER;
    if (an !== bn) return an - bn;
    return new Date(a.createdAt) - new Date(b.createdAt);
  });

  const sections = [];
  const byTitle = new Map();
  for (const response of ordered) {
    if (HIDDEN_ANSWER_CODES.has(response.questionCode)) continue;
    const value = answerValue(response);
    if (value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) continue;

    const title = response.section || "Other answers";
    if (!byTitle.has(title)) {
      const section = { title, answers: [] };
      byTitle.set(title, section);
      sections.push(section);
    }
    byTitle.get(title).answers.push({
      code: response.questionCode,
      question: response.questionText,
      type: isSignature(response.questionCode, value) ? "SIGNATURE" : response.responseType,
      value,
    });
  }
  return sections;
}

function responsesFor(responses, contexts) {
  return responses.filter((response) => contexts.includes(response.formContext || "APPLICATION"));
}

// The steps of the journey, with where this participant has got to.
function buildJourney(applicant) {
  const status = applicant.status;
  const history = applicant.statusHistory || [];
  const firstDate = (...statuses) => history.find((item) => statuses.includes(item.status))?.createdAt || null;
  const needsTest = applicant.pathway !== "DIGITAL_ENTREPRENEURSHIP";
  const attempt = applicant.skillsTestAttempts?.[0];
  const review = applicant.committeeReviews?.[0];
  const registrationSubmitted = applicant.participantRegistrationInvitations?.find((item) => item.submittedAt);

  const stageIndex = {
    INELIGIBLE: 1,
    ELIGIBLE_PENDING_SKILLS_TEST: 2,
    REJECTED_BY_REVIEW_COMMITTEE: 3,
    APPROVED_FOR_ENROLLMENT: 4,
    PARTICIPANT_REGISTRATION_PENDING: 4,
    PARTICIPANT_REGISTRATION_COMPLETED_PENDING_VERIFICATION: 5,
    ENROLLED_IN_DHIS2_PROGRAM: 6,
  }[status] ?? 3;
  // Held because an answer could not be checked automatically: not eligible until staff decide.
  const heldForCheck = isAwaitingEligibilityCheck(applicant);

  const steps = [
    { key: "applied", label: "Applied", date: applicant.createdAt },
    { key: "eligibility", label: "Eligibility", date: applicant.screenedAt || applicant.createdAt },
    { key: "skills-test", label: "Basic IT skills test", date: attempt?.submittedAt || null, skipped: !needsTest },
    { key: "review", label: "Committee review", date: review?.reviewedAt || null },
    { key: "registration", label: "Participant registration", date: registrationSubmitted?.submittedAt || firstDate("PARTICIPANT_REGISTRATION_COMPLETED_PENDING_VERIFICATION") },
    { key: "verification", label: "Verification", date: firstDate("ENROLLED_IN_DHIS2_PROGRAM") },
    { key: "enrolled", label: "Enrolled", date: firstDate("ENROLLED_IN_DHIS2_PROGRAM") },
  ];

  return steps.map((step, index) => {
    let state = index < stageIndex ? "done" : index === stageIndex ? "current" : "upcoming";
    if (step.skipped) state = "skipped";
    if (heldForCheck) state = index === 0 ? "done" : index === 1 ? "failed" : step.skipped ? "skipped" : "upcoming";
    if (status === "INELIGIBLE" && index === 1) state = "failed";
    if (status === "REJECTED_BY_REVIEW_COMMITTEE" && index === 3) state = "failed";
    if (status === "ENROLLED_IN_DHIS2_PROGRAM") state = step.skipped ? "skipped" : "done";
    return { key: step.key, label: step.label, state, date: state === "upcoming" ? null : step.date };
  });
}

async function loadAccessibleApplicant(req, include) {
  const applicant = await prisma.applicant.findUnique({ where: { id: String(req.params.participantId || "") }, include });
  if (!applicant) throw new RequestError(404, "Participant not found.");
  if (!canAccessCountry(req.user, applicant.country)) {
    throw new RequestError(403, "You can only view participants from your assigned country.");
  }
  return applicant;
}

async function getParticipantProfile(req, res) {
  try {
    const applicant = await loadAccessibleApplicant(req, {
      responses: true,
      documents: { orderBy: { createdAt: "asc" }, select: { id: true, documentType: true, originalName: true, mimeType: true, sizeBytes: true, createdAt: true } },
      statusHistory: { orderBy: { createdAt: "asc" } },
      syncLogs: { orderBy: { createdAt: "desc" }, select: { id: true, action: true, status: true, errorMessage: true, createdAt: true } },
      skillsTestAttempts: {
        orderBy: { attemptNumber: "desc" },
        include: { answers: { orderBy: { questionCode: "asc" }, select: { questionCode: true, questionText: true, category: true, selectedAnswer: true, correctAnswer: true, isCorrect: true } } },
      },
      skillsTestInvitations: { orderBy: { createdAt: "desc" }, select: { id: true, status: true, emailTo: true, sentAt: true, openedAt: true, usedAt: true, expiresAt: true, emailError: true, createdAt: true } },
      participantRegistrationInvitations: { orderBy: { createdAt: "desc" }, select: { id: true, status: true, emailTo: true, formVersion: true, sentAt: true, openedAt: true, submittedAt: true, expiresAt: true, draftSavedAt: true, emailError: true, createdAt: true } },
      committeeAssignments: { include: { committeeMember: { select: { fullName: true, role: true } } } },
      committeeReviews: { orderBy: { reviewedAt: "desc" }, include: { committeeMember: { select: { fullName: true, role: true } } } },
      committeeAssignmentHistory: {
        orderBy: { createdAt: "asc" },
        include: {
          fromCommitteeMember: { select: { fullName: true } },
          toCommitteeMember: { select: { fullName: true } },
          changedByMember: { select: { fullName: true } },
        },
      },
    });

    const identityVisible = canSeeIdentity(req.user, applicant);
    // Every eligibility reason in words. Before selection a country admin does not see the exact location.
    const eligibilityReasons = ((await describeReasonsForList([applicant])).get(applicant.id) || [])
      .map((reason) => (!identityVisible && reason.startsWith("To check – location")
        ? "To check – location: the location given is outside the programme area."
        : reason));
    console.info(`[participants] profile viewed applicant=${applicant.id} by=${req.user.id} role=${req.user.role} identity=${identityVisible ? "shown" : "hidden"}`);

    // Before selection, a country admin gets the answers with identifying questions removed and
    // names, emails and numbers scrubbed from free text.
    const hide = (value) => (identityVisible ? value : null);
    const scrub = (value) => (identityVisible || value === null || value === undefined ? value : redactNarrative(value, applicant));
    const visibleResponses = identityVisible
      ? applicant.responses
      : applicant.responses
        .filter((response) => !isIdentifyingQuestionCode(response.questionCode))
        .map((response) => ({
          ...response,
          valueText: scrub(response.valueText),
          valueJson: Array.isArray(response.valueJson) ? response.valueJson.map((item) => scrub(item)) : response.valueJson,
        }));

    const applicationResponses = responsesFor(visibleResponses, ["APPLICATION"]);
    const registrationResponses = responsesFor(visibleResponses, ["PARTICIPANT_REGISTRATION"]);
    const supportResponses = responsesFor(visibleResponses, ["PARTICIPANT_REGISTRATION_SUPPORT_REQUEST"]);
    const registrationInvite = applicant.participantRegistrationInvitations.find((item) => item.submittedAt) || applicant.participantRegistrationInvitations[0];

    const forms = [
      { key: "application", title: "Application form", formVersion: applicant.formVersion, submittedAt: applicant.createdAt, sections: buildFormSections(applicationResponses) },
    ];
    if (registrationResponses.length) {
      forms.push({ key: "registration", title: "Participant registration & baseline", formVersion: registrationInvite?.formVersion || null, submittedAt: registrationInvite?.submittedAt || null, sections: buildFormSections(registrationResponses) });
    }
    if (supportResponses.length) {
      forms.push({ key: "support", title: "Registration support request", formVersion: null, submittedAt: supportResponses[0].createdAt, sections: buildFormSections(supportResponses) });
    }

    const assignment = applicant.committeeAssignments[0] || null;

    // Consent and the start of the application, for the participant's activity timeline.
    const answerOf = (code) => {
      const response = applicant.responses.find((item) => item.questionCode === code);
      return response ? response.valueText ?? (Array.isArray(response.valueJson) ? response.valueJson.join(", ") : null) : null;
    };
    const startedDraft = await prisma.registrationDraft.findFirst({
      where: { submittedApplicantId: applicant.id },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true },
    });
    const registrationConsentDecision = answerOf("PR_CONSENT_DECISION");
    const tracking = {
      applicationStartedAt: startedDraft?.createdAt || null,
      applicationConsent: applicant.consentedAt
        ? {
            signedAt: applicant.consentedAt,
            version: answerOf("CONSENT_VERSION"),
            signatureMethod: answerOf("CONSENT_SIGNATURE_METHOD"),
            assisted: answerOf("CONSENT_COMPLETED_SELF") === "No",
          }
        : null,
      registrationConsent: registrationConsentDecision
        ? {
            decision: registrationConsentDecision,
            signedAt: registrationInvite?.submittedAt || answerOf("PR_CONSENT_SIGNED_DATE"),
            version: answerOf("PR_CONSENT_VERSION"),
            assisted: answerOf("PR_CONSENT_COMPLETED_SELF") === "No",
          }
        : null,
    };

    return res.json({
      tracking,
      success: true,
      identity: identityVisible ? { hidden: false } : { hidden: true, message: IDENTITY_HIDDEN_MESSAGE, documentCount: applicant.documents.length },
      participant: {
        id: applicant.id,
        identityHidden: !identityVisible,
        name: hide(fullName(applicant)),
        firstName: hide(applicant.firstName),
        lastName: hide(applicant.lastName),
        participantCode: applicant.participantCode,
        applicationReference: hide(applicant.applicationReference),
        email: hide(applicant.email),
        contactNumber: hide(applicant.contactNumber),
        alternativeContactNumber: hide(applicant.alternativeContactNumber),
        preferredContactMethod: applicant.preferredContactMethod,
        country: applicant.country,
        region: regionOf(applicant),
        county: applicant.county,
        subCounty: hide(applicant.subCounty),
        state: applicant.state,
        district: applicant.district,
        town: hide(applicant.town),
        dateOfBirth: hide(applicant.dateOfBirth),
        yearOfBirth: hide(applicant.yearOfBirth),
        age: ageOf(applicant),
        sex: applicant.sex,
        householdSize: applicant.householdSize,
        educationLevel: applicant.educationLevel,
        courseStudied: applicant.courseStudied,
        currentEducationStatus: applicant.currentEducationStatus,
        employmentStatus: applicant.employmentStatus,
        monthlyIncomeRange: applicant.monthlyIncomeRange,
        preferredSector: applicant.preferredSector,
        hasDisability: applicant.hasDisability,
        disabilityType: applicant.disabilityType,
        otherDisabilityType: applicant.otherDisabilityType,
        accessibilityNeeds: scrub(applicant.accessibilityNeeds),
        canParticipateOnline: applicant.canParticipateOnline,
        hasDeviceAccess: applicant.hasDeviceAccess,
        nextOfKinName: hide(applicant.nextOfKinName),
        nextOfKinPhone: hide(applicant.nextOfKinPhone),
        nextOfKinRelationship: hide(applicant.nextOfKinRelationship),
        pathway: applicant.pathway,
        preferredCourse: applicant.preferredCourse,
        registrationMode: applicant.registrationMode,
        status: applicant.status,
        stage: stageOf(applicant),
        createdAt: applicant.createdAt,
        updatedAt: applicant.updatedAt,
        consentedAt: applicant.consentedAt,
      },
      journey: buildJourney(applicant),
      // Why the application ended, as emailed to the applicant, and whether the email arrived.
      outcome: isApplicationEnded(applicant.status)
        ? {
            kind: applicant.status === "INELIGIBLE" ? "NOT_ELIGIBLE" : "NOT_SELECTED",
            reasonCode: applicant.rejectionReasonCode,
            reasonLabel: getNotSelectedReason(applicant.rejectionReasonCode)?.label || null,
            reason: scrub(applicant.rejectionReason),
            emailStatus: applicant.rejectionEmailStatus,
            emailSentAt: applicant.rejectionEmailSentAt,
            emailError: applicant.rejectionEmailError,
            canResend: Boolean(applicant.rejectionReason && applicant.email),
          }
        : null,
      eligibility: {
        isEligible: applicant.isEligible,
        screeningStatus: applicant.screeningStatus,
        screenedAt: applicant.screenedAt,
        reason: scrub(applicant.eligibilityReason),
        reasonCodes: Array.isArray(applicant.eligibilityReasonCodes) ? applicant.eligibilityReasonCodes : [],
        reasons: eligibilityReasons.map((reason) => scrub(reason)),
        needsCheck: isAwaitingEligibilityCheck(applicant),
        staffReview: applicant.eligibilityReviewDecision
          ? {
              decision: applicant.eligibilityReviewDecision,
              note: scrub(applicant.eligibilityReviewNote),
              reviewedAt: applicant.eligibilityReviewedAt,
              reviewedByName: applicant.eligibilityReviewedByName,
            }
          : null,
        duplicateCheckStatus: applicant.duplicateCheckStatus,
      },
      forms,
      documents: identityVisible ? applicant.documents : [],
      skillsTest: {
        attempts: applicant.skillsTestAttempts.map((attempt) => ({
          id: attempt.id,
          attemptNumber: attempt.attemptNumber,
          status: attempt.status,
          score: attempt.score,
          maxScore: attempt.maxScore,
          percentage: attempt.percentage,
          passed: attempt.passed,
          passingPercentage: attempt.passingPercentage,
          submittedAt: attempt.submittedAt,
          durationSeconds: attempt.durationSeconds,
          answers: attempt.answers,
        })),
        invitations: applicant.skillsTestInvitations.map((invite) => ({ ...invite, emailTo: hide(invite.emailTo) })),
      },
      committee: {
        assignment: assignment && {
          memberName: assignment.committeeMember?.fullName || null,
          memberRole: assignment.committeeMember?.role || null,
          status: assignment.status,
          assignedAt: assignment.assignedAt,
          completedAt: assignment.completedAt,
        },
        reviews: applicant.committeeReviews.map((review) => ({
          id: review.id,
          decision: review.decision,
          comments: scrub(review.comments),
          notSelectedReason: getNotSelectedReason(review.notSelectedReasonCode)?.label || null,
          applicantMessage: scrub(review.applicantMessage),
          reviewedAt: review.reviewedAt,
          memberName: review.committeeMember?.fullName || null,
        })),
        history: applicant.committeeAssignmentHistory.map((item) => ({
          id: item.id,
          changeType: item.changeType,
          reason: scrub(item.reason),
          from: item.fromCommitteeMember?.fullName || null,
          to: item.toCommitteeMember?.fullName || null,
          by: item.changedByMember?.fullName || null,
          createdAt: item.createdAt,
        })),
      },
      registration: { invitations: applicant.participantRegistrationInvitations.map((invite) => ({ ...invite, emailTo: hide(invite.emailTo) })) },
      statusHistory: applicant.statusHistory.map((item) => ({ id: item.id, status: item.status, note: scrub(item.note), createdAt: item.createdAt })),
      dhis2: {
        trackedEntityId: hide(applicant.dhis2TrackedEntityId),
        enrollmentId: hide(applicant.dhis2EnrollmentId),
        syncLogs: applicant.syncLogs.map((log) => ({ ...log, errorMessage: scrub(log.errorMessage) })),
      },
    });
  } catch (error) {
    if (error instanceof RequestError) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Get participant profile failed:", error);
    return res.status(500).json({ success: false, message: "We could not load this profile. Please try again." });
  }
}

/* ----------------------------------------------------------------------------
 * Documents
 * ------------------------------------------------------------------------- */

async function downloadParticipantDocument(req, res) {
  try {
    const applicant = await loadAccessibleApplicant(req, {
      documents: { where: { id: String(req.params.documentId || "") } },
    });
    if (!canSeeIdentity(req.user, applicant)) {
      return res.status(403).json({ success: false, message: IDENTITY_HIDDEN_MESSAGE });
    }
    const document = applicant.documents[0];
    if (!document) return res.status(404).json({ success: false, message: "Document not found." });

    const object = await storageClient.send(new GetObjectCommand({ Bucket: document.storageBucket, Key: document.storageKey }));
    console.info(`[participants] document downloaded applicant=${applicant.id} document=${document.id} by=${req.user.id}`);

    const safeName = String(document.originalName || document.fileName).replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "document";
    res.setHeader("Content-Type", document.mimeType || "application/octet-stream");
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
    if (object.ContentLength) res.setHeader("Content-Length", String(object.ContentLength));
    object.Body.on("error", (streamError) => {
      console.error("Document stream failed:", streamError);
      res.destroy(streamError);
    });
    return object.Body.pipe(res);
  } catch (error) {
    if (error instanceof RequestError) return res.status(error.status).json({ success: false, message: error.message });
    if (error?.name === "NoSuchKey" || error?.$metadata?.httpStatusCode === 404) {
      return res.status(404).json({ success: false, message: "The file is missing from storage." });
    }
    console.error("Download participant document failed:", error);
    return res.status(502).json({ success: false, message: "We could not fetch this document from storage. Please try again." });
  }
}

// Sends the stored rejection reason to the applicant again (e.g. after an email failure).
async function resendOutcomeEmail(req, res) {
  try {
    const applicant = await loadAccessibleApplicant(req, {});
    if (!isApplicationEnded(applicant.status) || !applicant.rejectionReason) {
      return res.status(400).json({ success: false, message: "There is no rejection reason to send for this application." });
    }
    if (!applicant.email) {
      return res.status(400).json({ success: false, message: "This application has no email address." });
    }
    const result = await resendApplicationOutcome(applicant);
    console.info(`[participants] outcome email resent applicant=${applicant.id} by=${req.user.id} status=${result.status}`);
    if (!result.sent) {
      return res.status(502).json({ success: false, message: "The email could not be sent. Check the email settings and try again.", status: result.status });
    }
    return res.json({ success: true, message: "The reason has been emailed to the applicant again.", sentAt: new Date() });
  } catch (error) {
    if (error instanceof RequestError) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Resend outcome email failed:", error);
    return res.status(500).json({ success: false, message: "We could not resend the email. Please try again." });
  }
}

// "jane.doe@example.com" -> "ja***@example.com", for the status history.
function maskEmail(email) {
  const [name, domain] = String(email || "").split("@");
  if (!domain) return "none";
  return `${name.slice(0, 2)}***@${domain}`;
}

/*
 * Corrects the email address on an application, for example when a test link bounced because the
 * address was misspelled. Only the email changes. The application form answer and the "one live
 * application per person" key are updated too; the old address is kept (masked) in the history.
 * Body: { email }. Admins and country admins (their own country).
 */
async function updateParticipantEmail(req, res) {
  try {
    const applicant = await loadAccessibleApplicant(req, {});
    const email = String(req.body?.email || "").trim();
    const emailProblem = getEmailProblem(email);
    if (emailProblem) {
      return res.status(400).json({ success: false, message: emailProblem });
    }
    const normalizedEmail = normalizeEmail(email);
    if (normalizedEmail === applicant.normalizedEmail && email === applicant.email) {
      return res.status(400).json({ success: false, message: "That is already the email address on this application." });
    }

    const live = !isApplicationEnded(applicant.status);
    if (live) {
      const other = await prisma.applicant.findFirst({
        where: { activeEmailKey: normalizedEmail, id: { not: applicant.id } },
        select: { id: true },
      });
      if (other) {
        return res.status(409).json({ success: false, message: "Another open application already uses this email address. Check the address with the applicant." });
      }
    }

    const staffName = String(req.user?.fullName || req.user?.email || "Staff").slice(0, 120);
    await prisma.$transaction(async (tx) => {
      await tx.applicant.update({
        where: { id: applicant.id },
        data: { email, normalizedEmail, ...(live ? { activeEmailKey: normalizedEmail } : {}) },
      });
      await tx.registrationResponse.updateMany({
        where: { applicantId: applicant.id, questionCode: "EMAIL", OR: [{ formContext: "APPLICATION" }, { formContext: null }] },
        data: { valueText: email },
      });
      await tx.applicantStatusHistory.create({
        data: {
          applicantId: applicant.id,
          status: applicant.status,
          note: `Email address corrected by ${staffName} (was ${maskEmail(applicant.email)}).`,
        },
      });
    });
    console.info(`[participants] email corrected applicant=${applicant.id} by=${req.user.id}`);

    return res.json({
      success: true,
      message: "Email address updated.",
      email,
      // The test link can be sent again straight away to people still waiting for the test.
      canResendTestLink: applicant.status === "ELIGIBLE_PENDING_SKILLS_TEST",
    });
  } catch (error) {
    if (error instanceof RequestError) return res.status(error.status).json({ success: false, message: error.message });
    if (isActiveIdentityConflict(error)) {
      return res.status(409).json({ success: false, message: "Another open application already uses this email address. Check the address with the applicant." });
    }
    console.error("Update participant email failed:", error);
    return res.status(500).json({ success: false, message: "We could not update the email address. Please try again." });
  }
}

/* ----------------------------------------------------------------------------
 * Unfinished applications (saved, not submitted)
 * ------------------------------------------------------------------------- */

// The country whose unfinished applications the user may see: null = every country (super admins).
function getUnfinishedScope(user, requested) {
  if (isSuperAdmin(user)) return getRequestedCountry(user, requested) || null;
  const country = getUserCountry(user);
  if (!country) throw new RequestError(403, "Your account is not assigned to a country. Ask a super admin to correct it.");
  return country;
}

async function countUnfinishedApplications(user, query = {}) {
  try {
    const country = getUnfinishedScope(user, query.country);
    const pathway = String(query.pathway || "").toUpperCase();
    return await prisma.registrationDraft.count({
      where: {
        status: "INCOMPLETE",
        ...(PATHWAYS.includes(pathway) ? { pathway } : {}),
        ...(country ? { answers: { path: "$.COUNTRY", equals: country } } : {}),
      },
    });
  } catch (error) {
    if (!(error instanceof RequestError)) console.error("Count unfinished applications failed:", error);
    return 0;
  }
}

function isEmptyAnswer(value) {
  return value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
}

// Codes kept from a country admin in a saved application: identity numbers, signatures and the like.
// Name, email and phone stay visible, as in the unfinished applications list, so staff can follow up.
const DRAFT_CONTACT_CODES = new Set(["FIRST_NAME", "MIDDLE_NAME", "LAST_NAME", "EMAIL", "CONTACT_NUMBER"]);

// The saved answers grouped by the sections of the form, in form order, with the question wording.
function buildDraftSections(answers, pathway, { hideIdentity }) {
  const sections = [];
  const byTitle = new Map();
  const seen = new Set();
  const add = (title, answer) => {
    if (!byTitle.has(title)) {
      const section = { title, answers: [] };
      byTitle.set(title, section);
      sections.push(section);
    }
    byTitle.get(title).answers.push(answer);
  };

  for (const question of getApplicationQuestionsForPathway(pathway)) {
    const code = question.questionCode;
    seen.add(code);
    if (question.hiddenFromApplicant || HIDDEN_ANSWER_CODES.has(code)) continue;
    const value = answers[code];
    if (isEmptyAnswer(value)) continue;
    const signature = isSignature(code, value);
    const hidden = hideIdentity && !DRAFT_CONTACT_CODES.has(code) && isIdentifyingQuestionCode(code);
    add(question.section || "Other answers", {
      code,
      question: question.questionText,
      type: signature ? "SIGNATURE" : question.responseType,
      hidden,
      value: hidden ? null : value,
    });
  }
  return sections;
}

// GET /api/participants/drafts/:draftReference: one unfinished application, for following up.
async function getUnfinishedApplication(req, res) {
  try {
    res.set("Cache-Control", "no-store");
    const country = isSuperAdmin(req.user) ? null : getUnfinishedScope(req.user);
    const draft = await getIncompleteDraft(req.params.draftReference, country);
    if (!draft) throw new RequestError(404, "That unfinished application was not found. It may have been submitted or deleted.");

    const answers = draft.answers && typeof draft.answers === "object" ? draft.answers : {};
    const hideIdentity = !isSuperAdmin(req.user);
    // Same answer checks as Submit (loaded here to avoid a circular require at start-up).
    const { checkDraftForSubmission } = require("./registration.controller");
    const check = checkDraftForSubmission(answers, draft.pathway);

    console.info("[participants] unfinished application viewed", { draftReference: draft.draftReference, by: req.user?.id });
    return res.json({
      success: true,
      draft: {
        draftReference: draft.draftReference,
        name: [answers.FIRST_NAME, answers.MIDDLE_NAME, answers.LAST_NAME].map((part) => String(part || "").trim()).filter(Boolean).join(" ") || null,
        email: draft.email || String(answers.EMAIL || "").trim() || null,
        contactNumber: draft.contactNumber || String(answers.CONTACT_NUMBER || "").trim() || null,
        country: draft.country || null,
        pathway: draft.pathway,
        completionPercent: draft.completionPercent || 0,
        startedAt: draft.createdAt,
        lastSavedAt: draft.lastSavedAt,
        reminderSentAt: draft.reminderSentAt,
        reminderState: draft.reminderState,
        reminderStateLabel: draft.reminderStateLabel,
        canRemind: draft.canRemind,
        alreadyApplied: draft.alreadyApplied,
        submitFailure: draft.submitFailureCount > 0
          ? { at: draft.submitFailedAt, reason: draft.submitFailureReason, count: draft.submitFailureCount }
          : null,
        // Staff may submit it for the person once their own Submit has failed and the answers pass.
        canSubmitForApplicant: draft.submitFailureCount > 0 && check.countryOpen && check.problems.length === 0 && !draft.alreadyApplied,
        submitCheck: {
          countryOpen: check.countryOpen,
          problems: check.problems.slice(0, 50).map((item) => ({
            code: item.questionCode,
            question: item.questionText,
            // Drop the question wording repeated at the start of the message.
            message: String(item.message || "").startsWith(`${item.questionText}`)
              ? String(item.message).slice(String(item.questionText).length).replace(/^[\s:]+/, "").replace(/^./, (c) => c.toUpperCase())
              : item.message,
          })),
        },
        sections: buildDraftSections(answers, draft.pathway, { hideIdentity }),
      },
    });
  } catch (error) {
    if (error instanceof RequestError) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Unfinished application failed:", error);
    return res.status(500).json({ success: false, message: "We could not load this unfinished application. Please try again." });
  }
}

// POST /api/participants/drafts/:draftReference/submit: staff submit a saved application whose owner's
// own Submit keeps failing. The answers and consent are theirs; see submitSavedApplicationForApplicant.
async function submitUnfinishedApplication(req, res) {
  try {
    const country = isSuperAdmin(req.user) ? null : getUnfinishedScope(req.user);
    const { submitSavedApplicationForApplicant } = require("./registration.controller");
    const result = await submitSavedApplicationForApplicant(req.params.draftReference, { staffUser: req.user, country });
    return res.status(201).json({ success: true, ...result });
  } catch (error) {
    const status = error instanceof RequestError ? error.status : error.statusCode;
    if (status && status < 500) return res.status(status).json({ success: false, message: error.message });
    console.error("Submitting an unfinished application for the applicant failed:", error);
    return res.status(500).json({ success: false, message: error.statusCode ? error.message : "The application could not be submitted. Please try again." });
  }
}

module.exports = {
  STAGES,
  submitUnfinishedApplication,
  updateParticipantEmail,
  resendOutcomeEmail,
  listParticipants,
  getParticipantProfile,
  getUnfinishedApplication,
  downloadParticipantDocument,
};
