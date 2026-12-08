const prisma = require("../config/prisma");
const { getBulkResendStatus, startBulkResend, stopBulkResend } = require("../services/bulkSkillsTestResend.service");
const {
  BASIC_SKILLS_TEST_BLUEPRINT,
  BASIC_SKILLS_TEST_LENGTH,
  BASIC_SKILLS_TEST_PASS_MARK,
  BASIC_SKILLS_TEST_PASSING_PERCENTAGE,
  BASIC_SKILLS_TEST_REQUESTED_LINK_EXPIRY_HOURS,
  BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS,
  BASIC_SKILLS_TEST_VERSION,
  getAttemptPassMark,
} = require("../data/basicSkillsTestQuestions");
const session = require("../services/basicSkillsTestSession.service");
const { hashToken } = require("../utils/tokenUtils");
const {
  calculateAttemptResult,
  getOrCreateInProgressAttempt,
  toPublicQuestion,
} = require("../services/basicSkillsQuestionBank.service");
const {
  createAndSendBasicSkillsTestInvitation,
} = require("../services/basicSkillsTestInvitation.service");
const {
  assignApplicantToLeastLoadedMember,
} = require("../services/committeeAssignment.service");
const { canAccessCountry, getRequestedApplicantCountryFilter } = require("../utils/countryAccess");

const REVIEW_TERMINAL_STATUSES = [
  "APPROVED_FOR_ENROLLMENT",
  "REJECTED_BY_REVIEW_COMMITTEE",
  "ENROLLED_IN_DHIS2_PROGRAM",
];

function normalizeReference(value) {
  return String(value || "").trim().toUpperCase();
}

function getAttemptInclude() {
  return {
    answers: {
      orderBy: {
        questionCode: "asc",
      },
    },
    invitation: true,
    selectedQuestions: {
      orderBy: {
        questionNumber: "asc",
      },
    },
  };
}

function findSubmittedAttempt(applicant) {
  if (!Array.isArray(applicant?.skillsTestAttempts)) return null;

  return (
    applicant.skillsTestAttempts.find((attempt) => attempt.status === "SUBMITTED") ||
    null
  );
}

function summarizeAttempt(attempt) {
  if (!attempt) return null;

  return {
    id: attempt.id,
    invitationId: attempt.invitationId || null,
    attemptNumber: attempt.attemptNumber,
    status: attempt.status,
    score: attempt.score,
    maxScore: attempt.maxScore,
    percentage: attempt.percentage,
    passed: attempt.passed,
    passingPercentage: attempt.passingPercentage,
    passMark: getAttemptPassMark(attempt),
    submittedAt: attempt.submittedAt,
    durationSeconds: attempt.durationSeconds,
    timedOut: Boolean(attempt.timedOut),
    testVersion: attempt.testVersion || BASIC_SKILLS_TEST_VERSION,
  };
}

function summarizeInvitation(invitation) {
  if (!invitation) return null;

  return {
    id: invitation.id,
    status: invitation.status,
    emailTo: invitation.emailTo,
    sentAt: invitation.sentAt,
    openedAt: invitation.openedAt,
    usedAt: invitation.usedAt,
    expiresAt: invitation.expiresAt,
  };
}

function buildApplicantSummary(applicant) {
  return {
    applicantId: applicant.id,
    applicationReference: applicant.applicationReference,
    participantCode: applicant.participantCode,
    firstName: applicant.firstName,
    lastName: applicant.lastName,
    pathway: applicant.pathway,
    registrationMode: applicant.registrationMode,
    status: applicant.status,
    isEligible: applicant.isEligible,
  };
}

const TIME_LIMIT_MINUTES = Math.round(BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS / 60);

function getTestMetadata() {
  const parts = BASIC_SKILLS_TEST_BLUEPRINT.length;
  return {
    title: "Basic IT Skills Test",
    instructions:
      `There are ${BASIC_SKILLS_TEST_LENGTH} questions in ${parts} parts, and you have ${TIME_LIMIT_MINUTES} minutes in total. ` +
      "The timer starts when you press Start. After each part you can take a break: the timer stops until you continue. " +
      "When the time runs out, the test ends and the answers you have given are submitted.",
    totalQuestions: BASIC_SKILLS_TEST_LENGTH,
    maxScore: BASIC_SKILLS_TEST_LENGTH,
    partCount: parts,
    timeLimitSeconds: BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS,
    passingPercentage: BASIC_SKILLS_TEST_PASSING_PERCENTAGE,
    passMark: BASIC_SKILLS_TEST_PASS_MARK,
    testVersion: BASIC_SKILLS_TEST_VERSION,
    randomizationMode: "category-stratified-question-bank",
  };
}

/*
 * What the applicant's browser needs: timer state and remaining time (from the server clock),
 * progress by category, and, only while the timer runs, the questions of the categories reached so far.
 */
function buildSession(attempt, now = new Date()) {
  const selectedQuestions = attempt.selectedQuestions || [];
  const drafts = session.getDraftAnswers(attempt);
  const categories = session.getCategoryProgress(selectedQuestions, drafts);
  const state = session.getTimerState(attempt);
  const unlocked = session.getUnlockedQuestionCodes(categories);
  const visible = state === "RUNNING"
    ? selectedQuestions.filter((question) => unlocked.has(question.questionCode))
    : [];
  const allAnswered = session.allAnswered(categories);

  return {
    state,
    remainingSeconds: session.getRemainingSeconds(attempt, now),
    timeLimitSeconds: session.getTimeLimitSeconds(attempt),
    pauseCount: attempt.pauseCount || 0,
    canPause: state === "RUNNING" && session.canPauseNow(categories),
    allAnswered,
    answeredCount: categories.reduce((sum, category) => sum + category.answered, 0),
    currentPart: allAnswered ? categories.length : session.getUnlockedCategoryCount(categories),
    categories: categories.map(({ number, category, total, answered, complete }) => ({ number, category, total, answered, complete })),
    questions: visible.map(toPublicQuestion),
    answers: Object.fromEntries(visible.filter((question) => drafts[question.questionCode]).map((question) => [question.questionCode, drafts[question.questionCode]])),
  };
}

function validateApplicantCanTakeTest(applicant) {
  if (!applicant) {
    return {
      allowed: false,
      statusCode: 404,
      message: "No application was found with that reference number.",
    };
  }

  if (applicant.isEligible !== true || applicant.status === "INELIGIBLE") {
    return {
      allowed: false,
      statusCode: 403,
      message:
        "The Basic IT skills test is only available after an applicant has passed the initial eligibility check.",
    };
  }

  if (!["PHYSICAL_ACADEMY", "VIRTUAL_ACADEMY"].includes(applicant.pathway)) {
    return {
      allowed: false,
      statusCode: 403,
      message:
        "The Basic IT skills test is only required for Physical Academy and Virtual Academy applicants.",
    };
  }

  return { allowed: true };
}

async function findApplicantForSkillsTest(reference) {
  return prisma.applicant.findUnique({
    where: {
      applicationReference: normalizeReference(reference),
    },
    include: {
      skillsTestAttempts: {
        orderBy: [{ submittedAt: "desc" }, { createdAt: "desc" }],
        include: getAttemptInclude(),
      },
      skillsTestInvitations: {
        orderBy: {
          createdAt: "desc",
        },
      },
    },
  });
}

async function findInvitationForToken(rawToken) {
  const token = String(rawToken || "").trim();
  if (!token) return null;

  return prisma.basicSkillsTestInvitation.findUnique({
    where: {
      tokenHash: hashToken(token),
    },
    include: {
      applicant: {
        include: {
          skillsTestAttempts: {
            orderBy: [{ submittedAt: "desc" }, { createdAt: "desc" }],
            include: getAttemptInclude(),
          },
        },
      },
    },
  });
}

async function markInvitationExpired(invitation) {
  if (!invitation || invitation.status === "EXPIRED") return invitation;

  return prisma.basicSkillsTestInvitation.update({
    where: { id: invitation.id },
    data: { status: "EXPIRED" },
    include: {
      applicant: {
        include: {
          skillsTestAttempts: {
            orderBy: [{ submittedAt: "desc" }, { createdAt: "desc" }],
            include: getAttemptInclude(),
          },
        },
      },
    },
  });
}

async function validateInvitationToken(rawToken) {
  const invitation = await findInvitationForToken(rawToken);

  if (!invitation) {
    return {
      allowed: false,
      statusCode: 404,
      message: "This Basic IT skills test invitation link is invalid.",
    };
  }

  const applicantCheck = validateApplicantCanTakeTest(invitation.applicant);
  if (!applicantCheck.allowed) return applicantCheck;

  if (invitation.status === "CANCELLED") {
    return {
      allowed: false,
      statusCode: 403,
      message: "This Basic IT skills test invitation link has been cancelled.",
      invitation,
    };
  }

  // A test already under way may be finished on this (newest, not cancelled) link even if the link
  // expires meanwhile: the 45-minute timer, not the link, limits it. A paused test needs a valid link.
  const testUnderWay = (invitation.applicant?.skillsTestAttempts || []).some(
    (attempt) => attempt.status === "IN_PROGRESS" && attempt.timerRunningSince
  );

  if (new Date(invitation.expiresAt).getTime() < Date.now() && !testUnderWay) {
    const expiredInvitation = await markInvitationExpired(invitation);
    const alreadyAskedForNewLink = invitation.requestedByApplicant ||
      await prisma.basicSkillsTestInvitation.count({ where: { applicantId: invitation.applicantId, requestedByApplicant: true, sentAt: { not: null } } }) > 0;
    return {
      allowed: false,
      statusCode: 410,
      message: alreadyAskedForNewLink
        ? "This Basic IT skills test link has expired. You have already used your one request for a new link, so please contact the programme team in your country."
        : `This Basic IT skills test link has expired. You can ask for one new link from the application status page using your application reference. The new link works for ${BASIC_SKILLS_TEST_REQUESTED_LINK_EXPIRY_HOURS} hours, and you can only ask once.`,
      canRequestNewLink: !alreadyAskedForNewLink,
      invitation: expiredInvitation,
    };
  }

  return {
    allowed: true,
    invitation,
    applicant: invitation.applicant,
  };
}

async function prepareQuestionBankAttempt({ applicant, invitation = null }) {
  const submittedAttempt = findSubmittedAttempt(applicant);
  if (submittedAttempt) return { alreadySubmitted: true, attempt: submittedAttempt };

  const preparedAttempt = await getOrCreateInProgressAttempt({
    applicantId: applicant.id,
    invitationId: invitation?.id || null,
  });
  if (preparedAttempt.alreadySubmitted) return { alreadySubmitted: true, attempt: preparedAttempt.attempt };

  // Time ran out while the applicant was away: score what was saved.
  if (session.isOutOfTime(preparedAttempt.attempt)) {
    const finished = await finalizeAttempt({ applicant, attempt: preparedAttempt.attempt, invitationId: invitation?.id, timedOut: true });
    return { alreadySubmitted: true, attempt: finished.attempt, justTimedOut: true };
  }

  return { alreadySubmitted: false, attempt: preparedAttempt.attempt };
}

/*
 * Scores the attempt from the answers saved on the server and submits it. Unanswered questions score 0.
 * Of two calls at the same moment (e.g. the browser's submit and the timer running out), only one scores.
 */
async function finalizeAttempt({ applicant, attempt, invitationId = null, timedOut = false }) {
  const selectedQuestions = attempt.selectedQuestions || [];
  const nextStatus = REVIEW_TERMINAL_STATUSES.includes(applicant.status)
    ? applicant.status
    : "SKILLS_TEST_COMPLETED_PENDING_REVIEW";

  const transactionResult = await prisma.$transaction(async (tx) => {
    // Claim the attempt in one conditional update: of two submissions sent together, only one is scored.
    const claimed = await tx.basicSkillsTestAttempt.updateMany({
      where: { id: attempt.id, status: { not: "SUBMITTED" } },
      data: { status: "SUBMITTED" },
    });
    if (claimed.count !== 1) {
      const current = await tx.basicSkillsTestAttempt.findUnique({ where: { id: attempt.id }, include: getAttemptInclude() });
      return { duplicate: true, attempt: current, assignment: null };
    }

    // Read the saved answers and timer again now the attempt is claimed: an answer saved a moment
    // ago still counts, and none can be saved after this point.
    const claimedAttempt = await tx.basicSkillsTestAttempt.findUnique({ where: { id: attempt.id } });
    const drafts = session.getDraftAnswers(claimedAttempt);
    const result = calculateAttemptResult(selectedQuestions, drafts);
    // A score below the pass mark is flagged for committee follow-up; it never rejects the applicant automatically.
    const passed = result.score >= BASIC_SKILLS_TEST_PASS_MARK;
    const usedSeconds = Math.min(
      Math.round(session.getUsedSeconds(claimedAttempt)),
      session.getTimeLimitSeconds(claimedAttempt)
    );

    await tx.basicSkillsTestAnswer.deleteMany({ where: { attemptId: attempt.id } });

    const updatedAttempt = await tx.basicSkillsTestAttempt.update({
      where: { id: attempt.id },
      data: {
        score: result.score,
        maxScore: result.maxScore,
        percentage: result.percentage,
        passed,
        passingPercentage: BASIC_SKILLS_TEST_PASSING_PERCENTAGE,
        durationSeconds: usedSeconds,
        usedSeconds,
        timerRunningSince: null,
        timedOut,
        submittedAt: new Date(),
        testVersion: BASIC_SKILLS_TEST_VERSION,
        answers: { create: result.answerRecords },
      },
      include: getAttemptInclude(),
    });

    const linkedInvitationId = invitationId || updatedAttempt.invitationId;
    if (linkedInvitationId) {
      await tx.basicSkillsTestInvitation.update({
        where: { id: linkedInvitationId },
        data: { status: "USED", usedAt: new Date() },
      });
    }

    if (nextStatus !== applicant.status) {
      const answered = Object.values(drafts).filter(Boolean).length;
      await tx.applicant.update({ where: { id: applicant.id }, data: { status: nextStatus } });
      await tx.applicantStatusHistory.create({
        data: {
          applicantId: applicant.id,
          status: nextStatus,
          note:
            `Basic IT skills test ${timedOut ? "ended when the time ran out" : "completed"}. ` +
            `Score: ${result.score}/${result.maxScore} (${result.percentage}%); pass mark ${BASIC_SKILLS_TEST_PASS_MARK}/${result.maxScore}. ` +
            `${answered} of ${selectedQuestions.length} questions answered in ${Math.round(usedSeconds / 60)} minutes.`,
        },
      });
    }

    const assignment = nextStatus === "SKILLS_TEST_COMPLETED_PENDING_REVIEW"
      ? await assignApplicantToLeastLoadedMember({
          applicantId: applicant.id,
          tx,
          assignedByType: "SYSTEM",
          reason: "Automatically assigned after Basic IT skills test completion.",
        })
      : null;

    return { attempt: updatedAttempt, assignment, duplicate: false };
  });

  return transactionResult;
}

// Shared by every applicant test call: checks the link, loads the attempt, and replies.
async function withTestSession(req, res, failureMessage, action) {
  try {
    const tokenCheck = await validateInvitationToken(req.params.token);
    if (!tokenCheck.allowed) {
      return res.status(tokenCheck.statusCode).json({
        success: false,
        message: tokenCheck.message,
        canRequestNewLink: Boolean(tokenCheck.canRequestNewLink),
        invitation: summarizeInvitation(tokenCheck.invitation),
      });
    }

    const { applicant } = tokenCheck;
    const invitation = tokenCheck.invitation;
    const prepared = await prepareQuestionBankAttempt({ applicant, invitation });
    // Only the summary of the invitation is sent: never the raw record, which holds the token hash.
    const reply = ({ invitation: invitationRecord, ...extra } = {}) => res.json({
      success: true,
      accessMode: "invitation-token",
      applicant: buildApplicantSummary(applicant),
      test: getTestMetadata(),
      ...extra,
      invitation: summarizeInvitation(invitationRecord || invitation),
    });
    const replySubmitted = (attempt, extra = {}) => reply({
      alreadySubmitted: true,
      attempt: summarizeAttempt(attempt),
      session: null,
      ...extra,
    });

    if (prepared.alreadySubmitted) {
      return replySubmitted(prepared.attempt, prepared.justTimedOut
        ? { message: "Your time ran out, so your test was submitted with the answers you had given." }
        : {});
    }

    return await action({ applicant, invitation, attempt: prepared.attempt, reply, replySubmitted });
  } catch (error) {
    console.error(`${failureMessage}:`, error);
    if (error.code === "QUESTION_BANK_NOT_READY") {
      return res.status(503).json({
        success: false,
        message: "The Basic IT skills test is not ready yet. Please try again later, or contact the programme team in your country.",
      });
    }
    return res.status(500).json({ success: false, message: `${failureMessage}. Please try again.` });
  }
}

async function reloadAttempt(attemptId) {
  return prisma.basicSkillsTestAttempt.findUnique({ where: { id: attemptId }, include: getAttemptInclude() });
}

// GET: the test, the timer and progress. Questions are only sent while the timer runs.
async function getInvitationBasicSkillsTestQuestions(req, res) {
  return withTestSession(req, res, "Failed to load the Basic IT skills test invitation", async ({ invitation, attempt, reply }) => {
    let currentInvitation = invitation;
    if (!invitation.openedAt && ["PENDING", "SENT", "EMAIL_FAILED"].includes(invitation.status)) {
      currentInvitation = await prisma.basicSkillsTestInvitation.update({
        where: { id: invitation.id },
        data: { status: "OPENED", openedAt: new Date() },
      });
    }
    return reply({ alreadySubmitted: false, attempt: null, invitation: currentInvitation, session: buildSession(attempt) });
  });
}

// POST start: starts the timer the first time, or continues it after a break.
async function startBasicSkillsTest(req, res) {
  return withTestSession(req, res, "Failed to start the Basic IT skills test", async ({ attempt, reply }) => {
    if (!attempt.timerRunningSince) {
      const now = new Date();
      await prisma.basicSkillsTestAttempt.updateMany({
        where: { id: attempt.id, status: "IN_PROGRESS", timerRunningSince: null },
        data: attempt.startedAt
          ? { timerRunningSince: now }
          : { startedAt: now, timerRunningSince: now, usedSeconds: 0, timeLimitSeconds: BASIC_SKILLS_TEST_TIME_LIMIT_SECONDS },
      });
    }
    return reply({ alreadySubmitted: false, attempt: null, session: buildSession(await reloadAttempt(attempt.id)) });
  });
}

// POST pause: only between parts. The time used so far is banked and the timer stops.
async function pauseBasicSkillsTest(req, res) {
  return withTestSession(req, res, "Failed to pause the Basic IT skills test", async ({ attempt, reply }) => {
    const current = buildSession(attempt);
    if (current.state !== "RUNNING") {
      return reply({ alreadySubmitted: false, attempt: null, session: current });
    }
    if (!current.canPause) {
      return res.status(409).json({
        success: false,
        message: "You can take a break when you finish a part of the test. Please finish the questions in this part first.",
        session: current,
      });
    }

    await prisma.basicSkillsTestAttempt.updateMany({
      where: { id: attempt.id, status: "IN_PROGRESS", timerRunningSince: attempt.timerRunningSince },
      data: {
        usedSeconds: Math.min(Math.round(session.getUsedSeconds(attempt)), session.getTimeLimitSeconds(attempt)),
        timerRunningSince: null,
        pauseCount: { increment: 1 },
      },
    });
    return reply({ alreadySubmitted: false, attempt: null, session: buildSession(await reloadAttempt(attempt.id)) });
  });
}

// PUT answers: saves one answer. Only while the timer runs, and only for questions already shown.
async function saveBasicSkillsTestAnswer(req, res) {
  return withTestSession(req, res, "Failed to save your answer", async ({ applicant, invitation, attempt, reply, replySubmitted }) => {
    const questionCode = String(req.body?.questionCode || "").trim();
    const answer = String(req.body?.answer || "").trim().toUpperCase();

    if (session.getTimerState(attempt) !== "RUNNING") {
      return res.status(409).json({ success: false, message: "Press Continue to carry on with the test.", session: buildSession(attempt) });
    }
    if (session.isOutOfTime(attempt, new Date(), { withGrace: true })) {
      const finished = await finalizeAttempt({ applicant, attempt, invitationId: invitation.id, timedOut: true });
      return replySubmitted(finished.attempt, { message: "Your time ran out, so your test was submitted with the answers you had given." });
    }

    let current = attempt;
    let saved = false;
    for (let tries = 0; tries < 3 && !saved; tries += 1) {
      const categories = session.getCategoryProgress(current.selectedQuestions, session.getDraftAnswers(current));
      const question = current.selectedQuestions.find((item) => item.questionCode === questionCode);
      const validOption = question && Array.isArray(question.options) && question.options.some((option) => option.value === answer);
      if (!question || !session.getUnlockedQuestionCodes(categories).has(questionCode) || !validOption) {
        return res.status(400).json({ success: false, message: "That answer could not be saved. Please choose one of the options.", session: buildSession(current) });
      }

      // Saved only if nobody else changed the attempt since it was read; otherwise read it again.
      const result = await prisma.basicSkillsTestAttempt.updateMany({
        where: { id: current.id, status: "IN_PROGRESS", updatedAt: current.updatedAt },
        data: { draftAnswers: { ...session.getDraftAnswers(current), [questionCode]: answer } },
      });
      saved = result.count === 1;
      current = await reloadAttempt(current.id);
      if (!saved && current.status === "SUBMITTED") return replySubmitted(current);
    }

    if (!saved) {
      return res.status(503).json({ success: false, message: "Your answer could not be saved just now. It will be sent again when you continue." });
    }

    return reply({ alreadySubmitted: false, attempt: null, session: buildSession(current) });
  });
}

// POST submit: when every question is answered, or at any time once the time has run out.
async function submitInvitationBasicSkillsTest(req, res) {
  return withTestSession(req, res, "Failed to submit the Basic IT skills test", async ({ applicant, invitation, attempt, replySubmitted }) => {
    const current = buildSession(attempt);
    const timedOut = session.isOutOfTime(attempt);

    if (!timedOut && current.state !== "RUNNING") {
      return res.status(409).json({ success: false, message: "Press Continue to carry on with the test before submitting.", session: current });
    }
    if (!timedOut && !current.allAnswered) {
      const unanswered = BASIC_SKILLS_TEST_LENGTH - current.answeredCount;
      return res.status(400).json({
        success: false,
        message: `Please answer all questions before submitting. ${unanswered} ${unanswered === 1 ? "question is" : "questions are"} still unanswered.`,
        session: current,
      });
    }

    const finished = await finalizeAttempt({ applicant, attempt, invitationId: invitation.id, timedOut });
    return replySubmitted(finished.attempt, {
      message: timedOut
        ? "Your time ran out, so your test was submitted with the answers you had given."
        : "Basic IT skills test submitted successfully. Your application is now ready for committee review.",
    });
  });
}

/*
 * Tests whose time ran out while the applicant was away are scored with the answers saved, so the
 * result reaches the committee even if the applicant never opens the link again.
 */
async function finalizeExpiredAttempts() {
  const running = await prisma.basicSkillsTestAttempt.findMany({
    where: { status: "IN_PROGRESS", timerRunningSince: { not: null } },
    include: { ...getAttemptInclude(), applicant: true },
    take: 500,
  });

  let finalized = 0;
  for (const attempt of running) {
    if (!session.isOutOfTime(attempt, new Date(), { withGrace: true })) continue;
    if (!validateApplicantCanTakeTest(attempt.applicant).allowed) continue;
    try {
      const result = await finalizeAttempt({ applicant: attempt.applicant, attempt, invitationId: attempt.invitationId, timedOut: true });
      if (!result.duplicate) finalized += 1;
    } catch (error) {
      console.warn("[skills-test] Could not submit a timed-out test:", { attemptId: attempt.id, error: error.message });
    }
  }
  if (finalized) console.info(`[skills-test] Submitted ${finalized} test(s) whose time ran out.`);
  return finalized;
}

function scheduleExpiredTestFinalization() {
  const run = () => finalizeExpiredAttempts().catch((error) => console.warn("[skills-test] Timed-out test check failed:", error.message));
  run();
  setInterval(run, 60 * 1000).unref();
}

// Staff-only operational view: SMTP acceptance != arrival in the inbox.
// Show failed and unopened test invitations so admins can safely resend.
async function listBasicSkillsTestInvitationDelivery(req, res) {
  try {
    const countryFilter = getRequestedApplicantCountryFilter(req.user, req.query.country);

    const applicants = await prisma.applicant.findMany({
      // Everyone still waiting to take the test (people moved on, or out, are no longer listed).
      where: {
        ...countryFilter,
        pathway: { in: ["PHYSICAL_ACADEMY", "VIRTUAL_ACADEMY"] },
        status: "ELIGIBLE_PENDING_SKILLS_TEST",
      },
      select: {
        id: true,
        applicationReference: true,
        participantCode: true,
        pathway: true,
        country: true,
        email: true,
        contactNumber: true,
        alternativeContactNumber: true,
        createdAt: true,
        skillsTestAttempts: {
          where: { status: "SUBMITTED" },
          select: { id: true, submittedAt: true },
          orderBy: { submittedAt: "desc" },
          take: 1,
        },
        skillsTestInvitations: {
          select: {
            id: true,
            status: true,
            emailTo: true,
            sentAt: true,
            openedAt: true,
            expiresAt: true,
            emailError: true,
            createdAt: true,
          },
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
      orderBy: { createdAt: "desc" },
      take: 1000,
    });

    const records = applicants.map((applicant) => {
      const invitation = applicant.skillsTestInvitations[0] || null;
      const completed = applicant.skillsTestAttempts.length > 0;
      // Status only becomes EXPIRED when someone opens the link, so derive it from the date here.
      const expired =
        invitation &&
        !["USED", "CANCELLED"].includes(invitation.status) &&
        new Date(invitation.expiresAt).getTime() < Date.now();
      const status = completed
        ? "TEST_COMPLETED"
        : expired
          ? "EXPIRED"
          : invitation?.status || "NOT_CREATED";
      return {
        applicantId: applicant.id,
        applicationReference: applicant.applicationReference,
        participantCode: applicant.participantCode,
        pathway: applicant.pathway,
        country: applicant.country,
        emailTo: invitation?.emailTo || applicant.email || null,
        // The address on the application now (it may have been corrected since the link was sent).
        currentEmail: applicant.email || null,
        contactNumber: applicant.contactNumber || null,
        alternativeContactNumber: applicant.alternativeContactNumber || null,
        status,
        createdAt: invitation?.createdAt || applicant.createdAt,
        sentAt: invitation?.sentAt || null,
        openedAt: invitation?.openedAt || null,
        expiresAt: invitation?.expiresAt || null,
        emailError: invitation?.emailError || null,
        canResend: !completed,
      };
    });

    return res.json({
      success: true,
      records,
      totals: records.reduce((totals, item) => {
        totals[item.status] = (totals[item.status] || 0) + 1;
        return totals;
      }, {}),
      note: "SENT means accepted by SMTP, not confirmed inbox delivery. If not received, confirm the address and check spam, quarantine and sender limits.",
    });
  } catch (error) {
    console.error("List skills test delivery error:", error);
    return res.status(500).json({
      success: false,
      message: "Unable to load Basic IT Skills Test invitation delivery statuses.",
    });
  }
}

async function sendBasicSkillsTestInvitationForApplicant(req, res) {
  try {
    const reference = normalizeReference(req.params.reference);

    if (!reference) {
      return res.status(400).json({
        success: false,
        message: "Application reference is required.",
      });
    }

    const applicant = await findApplicantForSkillsTest(reference);

    if (applicant && !canAccessCountry(req.user, applicant.country)) {
      return res.status(404).json({
        success: false,
        message: "No application was found with that reference number.",
      });
    }

    const accessCheck = validateApplicantCanTakeTest(applicant);

    if (!accessCheck.allowed) {
      return res.status(accessCheck.statusCode).json({
        success: false,
        message: accessCheck.message,
      });
    }

    const submittedAttempt = findSubmittedAttempt(applicant);
    if (submittedAttempt) {
      return res.status(409).json({
        success: false,
        message: "This applicant has already submitted the Basic IT skills test.",
        attempt: summarizeAttempt(submittedAttempt),
      });
    }

    // An applicant who already had a link emailed to them gets a short apology in case it did not open.
    const hadSentLink = (applicant.skillsTestInvitations || []).some((invitation) => invitation.sentAt);
    const invitationResult = await createAndSendBasicSkillsTestInvitation(applicant, {}, { resentAfterProblem: hadSentLink });

    return res.status(201).json({
      success: true,
      message: invitationResult.emailResult?.sent
        ? "Basic IT skills test invitation email sent successfully."
        : "Basic IT skills test invitation created. Email was not sent because SMTP is not configured or failed.",
      applicant: buildApplicantSummary(applicant),
      invitation: summarizeInvitation(invitationResult.invitation),
      emailResult: invitationResult.emailResult,
    });
  } catch (error) {
    console.error("Send Basic IT skills test invitation error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to create or send the Basic IT skills test invitation.",
    });
  }
}

const NEW_LINK_COOLDOWN_MS = 10 * 60 * 1000;
const NEW_LINK_RESPONSE =
  `If this application is waiting for the Basic IT skills test and no new link has been asked for before, we have sent one to the email address on the application. ` +
  `It works for ${BASIC_SKILLS_TEST_REQUESTED_LINK_EXPIRY_HOURS} hours, and a new link can only be asked for once. It can take a few minutes to arrive. Please also check your spam or junk folder. ` +
  "If you have already asked for a new link, please contact the programme team in your country.";

/*
 * Applicants who cannot find their test email, or whose link expired, ask for a new link with their
 * application reference. Each applicant may do this once; the new link works for 24 hours. The link
 * only ever goes to the email address already on the application, and the reply is the same whether or
 * not the reference exists or a link was sent, so this cannot be used to look up applications.
 */
async function requestNewBasicSkillsTestInvitation(req, res) {
  const reference = normalizeReference(req.body?.reference);
  if (!reference || reference.length > 40) {
    return res.status(400).json({ success: false, message: "Enter your application reference, for example APP-DF-2026-AB12CD." });
  }

  try {
    const applicant = await findApplicantForSkillsTest(reference);
    const latest = applicant?.skillsTestInvitations?.[0];
    // Only a requested link that was actually emailed uses up the one request: if the email failed
    // (for example while SMTP was down), the applicant may ask again.
    const alreadyRequested = (applicant?.skillsTestInvitations || []).some((invitation) => invitation.requestedByApplicant && invitation.sentAt);
    const canSend =
      applicant?.email &&
      validateApplicantCanTakeTest(applicant).allowed &&
      !findSubmittedAttempt(applicant) &&
      !alreadyRequested &&
      // One new link per application every few minutes, so repeated requests can't flood the inbox.
      !(latest && Date.now() - new Date(latest.createdAt).getTime() < NEW_LINK_COOLDOWN_MS);

    if (canSend) {
      const result = await createAndSendBasicSkillsTestInvitation(applicant, { requestedByApplicant: true });
      if (!result.emailResult?.sent) {
        console.warn("[skills-test] applicant-requested link was created but not emailed", { applicantId: applicant.id });
      }
    }

    return res.status(202).json({ success: true, message: NEW_LINK_RESPONSE });
  } catch (error) {
    console.error("Request new Basic IT skills test link error:", error);
    return res.status(500).json({ success: false, message: "We could not send a new link just now. Please try again later." });
  }
}

// Bulk resend of test links to everyone waiting for one (admins: any or one country; country admins: their own).
function getBulkScope(req) {
  const countryFilter = getRequestedApplicantCountryFilter(req.user, req.query.country || req.body?.country);
  return { countryFilter, country: countryFilter.country || null };
}

// group: "waiting" (link never reached them or expired) or "unopened" (link sent but never opened).
function getBulkTestLinkStatus(group) {
  return async (req, res) => {
    try {
      const { countryFilter } = getBulkScope(req);
      return res.json({ success: true, ...(await getBulkResendStatus({ user: req.user, countryFilter, group })) });
    } catch (error) {
      console.error("Bulk test-link status error:", error);
      return res.status(500).json({ success: false, message: "Unable to check who is waiting for a test link." });
    }
  };
}

function startBulkTestLinkResend(group) {
  return async (req, res) => {
    try {
      const { countryFilter, country } = getBulkScope(req);
      const job = await startBulkResend({ user: req.user, countryFilter, country, group });
      return res.status(202).json({ success: true, job });
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message });
      console.error("Bulk test-link start error:", error);
      return res.status(500).json({ success: false, message: "Unable to start sending test links." });
    }
  };
}

function stopBulkTestLinkResend(group) {
  return (req, res) => {
    try {
      return res.json({ success: true, job: stopBulkResend({ user: req.user, group }) });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  };
}

module.exports = {
  getBulkTestLinkStatus,
  startBulkTestLinkResend,
  stopBulkTestLinkResend,
  finalizeExpiredAttempts,
  getInvitationBasicSkillsTestQuestions,
  listBasicSkillsTestInvitationDelivery,
  pauseBasicSkillsTest,
  requestNewBasicSkillsTestInvitation,
  saveBasicSkillsTestAnswer,
  scheduleExpiredTestFinalization,
  sendBasicSkillsTestInvitationForApplicant,
  startBasicSkillsTest,
  submitInvitationBasicSkillsTest,
};
