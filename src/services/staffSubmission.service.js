/*
 * The email sent when staff submit an application for someone whose own attempts to submit failed:
 * it confirms the application was received, gives the reference, and says what happens next.
 * (A person found not eligible gets the eligibility result email instead.)
 */
const { sendEmail } = require("./email.service");
const { escapeHtml } = require("../utils/html");

const PATHWAY_TITLES = {
  PHYSICAL_ACADEMY: "Physical Academy",
  VIRTUAL_ACADEMY: "Virtual Academy",
  DIGITAL_ENTREPRENEURSHIP: "Digital Entrepreneurship",
};

function getNextStep(applicant, { testEmailSent }) {
  if (applicant.status === "ELIGIBLE_PENDING_SKILLS_TEST") {
    return testEmailSent
      ? "Your next step is the Basic IT Skills Test. We have sent you a separate email with your personal link to the test. Please complete it before the link expires. If you cannot find the email, check your spam or junk folder."
      : "Your next step is the Basic IT Skills Test. We will email you your personal link to the test shortly. If it has not arrived within a day, check your spam or junk folder, then contact us.";
  }
  if (applicant.pathway === "DIGITAL_ENTREPRENEURSHIP" && applicant.screeningStatus === "ELIGIBLE") {
    return "Your application has gone to the selection committee for review. We will contact you by email with the result.";
  }
  return "Our team is checking some of the details in your application. We will contact you by email about the next step.";
}

function buildSubmittedForYouEmail(applicant, { testEmailSent = false, supportEmail = null } = {}) {
  const name = applicant.firstName || "Applicant";
  const pathway = PATHWAY_TITLES[applicant.pathway] || "Digital Futures";
  const reference = applicant.applicationReference;
  const intro = `We could see that your Digital Futures ${pathway} application could not be sent from your device when you pressed Submit. Our team has now submitted it for you, using the answers and consent you saved. You do not need to fill in the form again or start a new application.`;
  const referenceLine = reference ? `Your application reference is ${reference}. Keep it to check your application status.` : "";
  const nextStep = getNextStep(applicant, { testEmailSent });
  const contactLine = supportEmail
    ? `If any of your details are wrong, or you have questions, email ${supportEmail}.`
    : "If any of your details are wrong, or you have questions, reply to this email.";

  const text = [
    `Dear ${name},`,
    "",
    intro,
    ...(referenceLine ? ["", referenceLine] : []),
    "",
    nextStep,
    "",
    contactLine,
    "",
    "The Digital Futures team",
  ].join("\n");

  const html = [
    `<p>Dear ${escapeHtml(name)},</p>`,
    `<p>${escapeHtml(intro)}</p>`,
    reference ? `<p>Your application reference is <strong>${escapeHtml(reference)}</strong>. Keep it to check your application status.</p>` : "",
    `<p>${escapeHtml(nextStep)}</p>`,
    `<p>${escapeHtml(contactLine)}</p>`,
    "<p>The Digital Futures team</p>",
  ].join("");

  return { subject: "Your Digital Futures application has been submitted", text, html };
}

// Never throws: the application is already submitted; the result is shown to staff.
async function sendSubmittedForYouEmail(applicant, options = {}) {
  if (!applicant?.email) return { sent: false, status: "NO_EMAIL", reason: "There is no email address on the application." };
  try {
    const result = await sendEmail({ to: applicant.email, ...buildSubmittedForYouEmail(applicant, options) });
    if (result?.sent) return { sent: true, status: "SENT" };
    return { sent: false, status: "FAILED", reason: result?.reason || "The email was not sent." };
  } catch (error) {
    return { sent: false, status: "FAILED", reason: error.message || "The email could not be sent." };
  }
}

module.exports = { buildSubmittedForYouEmail, sendSubmittedForYouEmail };
