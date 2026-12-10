const {
  COUNTRIES,
  COUNTRY_DIAL_CODES,
  KENYA_COUNTIES,
  GHANA_REGIONS,
  STATE_OPTIONS_BY_COUNTRY,
  DISTRICT_OPTIONS_BY_COUNTRY_AND_PARENT,
  LOCATION_HIERARCHY,
} = require("./administrativeLocations");
const { PATHWAY_ELIGIBILITY } = require("./pathwayEligibility");

/*
 * Digital Futures application forms — FINAL V4
 * Source files received 29 September 2026:
 *  - Physical Academy V4-reviewed
 *  - Virtual Academy V4-reviewed
 *  - Digital Entrepreneurship V4 (replaced by the revised V4, Form DF-03, received 26 November 2026)
 *
 * Applicant-facing wording follows the supplied forms. Where the source's
 * skip-logic references conflict with its option numbering, the condition is
 * implemented against the named answer ("Yes" / "Other") so the intended
 * conditional field works.
 */

const FORM_VERSIONS = {
  PHYSICAL_ACADEMY: "DF-01-PHYSICAL-ACADEMY-V4-2026-09-29",
  VIRTUAL_ACADEMY: "DF-01-VIRTUAL-ACADEMY-V4-2026-09-29",
  DIGITAL_ENTREPRENEURSHIP: "DF-03-DIGITAL-ENTREPRENEURSHIP-V4-2026-11-26",
};

const PATHWAY_TITLES = {
  PHYSICAL_ACADEMY: "Physical Academy",
  VIRTUAL_ACADEMY: "Virtual Academy",
  DIGITAL_ENTREPRENEURSHIP: "Digital Entrepreneurship",
};

const EDUCATION_OPTIONS = [
  "No Education",
  "Pre-Primary",
  "Primary",
  "Junior Secondary",
  "Senior Secondary",
  "Certificate / Vocational / TVET",
  "Diploma /Ordinary National Diploma (OND)",
  "Highter National Diploma (HND)",
  "Bachelor's degree",
  "Postgraduate",
  "Other",
];

const EDUCATION_COURSE_LEVELS = [
  "Certificate / Vocational / TVET",
  "Diploma /Ordinary National Diploma (OND)",
  "Highter National Diploma (HND)",
  "Bachelor's degree",
  "Postgraduate",
];

const DISABILITY_OPTIONS = [
  "Physical disability (mobility impairments, short stature, cerebral palsy, spina bifida)",
  "Blind",
  "Low vision",
  "Deaf",
  "Hard of hearing",
  "Deaf-blindness",
  "Speech or communication disability",
  "Intellectual disability (incl. Down Syndrome)",
  "Neurodiverse (incl. Autism, ADHD, dyslexia, epilepsy, learning disabilities)",
  "Psychosocial disability",
  "Albinism",
  "Other",
];

const ACCESSIBILITY_OPTIONS = [
  "Sign language interpreter",
  "Video captions",
  "Screen reader",
  "Large print",
  "Soft copy material (e.g. slides sent before a presentation)",
  "Braille materials",
  "Firm and non-slip floors",
  "Proper lighting",
  "Wheelchair-accessible environment (adequate spacing, accessible washrooms)",
  "Support person (additional support to understand learning material)",
  "Additional time",
  "Flexible time",
  "Other",
];

const PREVIOUS_TRAINING_OPTIONS = [
  "Sightsavers project Accenture/Fundaula Skills to Succeed (S2S) employability soft skills training online",
  "Instructor led (in person) employability soft skills training through Sightsavers project",
  "Sightsavers IT Bridge Academy CCNA",
  "Sightsavers IT Bridge Academy CCST",
  "Entrepreneurship training (in person) through Sightsavers project",
  "Mentoring through Sightsavers project",
  "Internship/work experience placement facilitated through Sightsavers project",
  "Other",
];

const ENTREPRENEURSHIP_PREVIOUS_TRAINING_OPTIONS = [
  ...PREVIOUS_TRAINING_OPTIONS.slice(0, 7),
  "Other (allow free text response for the detail)",
];

const CONTACT_METHOD_OPTIONS = [
  "Voice call",
  "SMS",
  "WhatsApp text",
  "WhatsApp video",
  "WhatsApp call",
  "Email",
  "Other",
];

const PHONE_HELP =
  "Kenya: 10 digits starting 01 or 07, or +254 followed by 9 digits. Nigeria: 11 digits starting 070, 080, 081, 090 or 091, or +234 followed by 10 digits. Zambia: 10 digits starting 09, or +260 followed by 9 digits. Ghana: 10 digits starting 02, 05 or 03, or +233 followed by 9 digits.";

const PHONE_PATTERNS = {
  Kenya: "^(?:0?(?:1|7)\\d{8})$",
  Nigeria: "^(?:0?(?:70|80|81|90|91)\\d{8})$",
  Zambia: "^(?:0?9\\d{8})$",
  Ghana: "^(?:0?(?:2|3|5)\\d{8})$",
};

const NATIONAL_ID_HELP =
  "Kenya: National ID (8 digits) or passport number. Nigeria: NIN (11 digits). Ghana: Ghana Card (15 characters beginning GHA-). Zambia: NRC or passport number (allow slashes/letters).";

// Ghana and Nigeria applicants choose an ID type first; each country sees only its own national ID.
const NATIONAL_ID_OPTION_BY_COUNTRY = {
  Ghana: "Ghana Card",
  Nigeria: "National Identification Number (NIN)",
};
// The NHIS card is not accepted as identification (Nigeria review, November 2026).
const OTHER_ID_OPTIONS = ["Voter’s ID Card", "Driver’s Licence", "Passport"];
const ID_TYPE_OPTIONS = [...Object.values(NATIONAL_ID_OPTION_BY_COUNTRY), ...OTHER_ID_OPTIONS];

function setupQuestions(pathway) {
  return [
    {
      questionNumber: null,
      questionCode: "APPLICATION_FORM_VERSION",
      questionText: "Application form version",
      section: "Application Setup",
      responseType: "TEXT",
      required: false,
      hiddenFromApplicant: true,
      options: [],
    },
    {
      questionNumber: null,
      questionCode: "COURSE_APPLIED_FOR",
      questionText: "Digital Futures pathway",
      section: "Application Setup",
      responseType: "SINGLE_SELECT",
      required: false,
      hiddenFromApplicant: true,
      options: [PATHWAY_TITLES[pathway]],
    },
    // Academies: the course and training centre the applicant chose with the "Apply for …" buttons on
    // the country page, e.g. "Cisco Networking – University of Zambia (Lusaka)". Shown to staff and reviewers.
    ...(["PHYSICAL_ACADEMY", "VIRTUAL_ACADEMY"].includes(pathway)
      ? [{
          questionNumber: null,
          questionCode: "PREFERRED_COURSE",
          questionText: "Course and training centre chosen",
          section: "Application Setup",
          responseType: "TEXT",
          required: false,
          hiddenFromApplicant: true,
          options: [],
          metadata: { showToReviewers: true },
        }]
      : []),
    {
      questionNumber: null,
      questionCode: "REGISTRATION_CONSENT",
      questionText: "Do you consent to the collection and use of your information as described above?",
      section: "Consent",
      responseType: "SINGLE_SELECT",
      required: false,
      hiddenFromApplicant: true,
      options: ["Yes, I consent", "No, I do NOT consent"],
    },
  ];
}

// Nigerian applicants distinguish a current residential address from their place of origin.
const RESIDENCE_HELP = "Give your current residential address (where you live now), not your place of origin.";

function locationQuestions({ countryNumber, levelOneNumber, levelTwoNumber, townNumber, section, countryHelp }) {
  return [
    {
      questionNumber: countryNumber,
      questionCode: "COUNTRY",
      questionText: "Country",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: COUNTRIES,
      helpText: countryHelp || "",
      metadata: { dialCodes: COUNTRY_DIAL_CODES, locationHierarchy: LOCATION_HIERARCHY },
    },
    // Each country sees its own administrative names (e.g. Nigeria: State and LGA; Zambia: Province and District).
    {
      questionNumber: levelOneNumber,
      questionCode: "COUNTY",
      questionText: "County",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: KENYA_COUNTIES,
      helpText: RESIDENCE_HELP,
      showIf: { questionCode: "COUNTRY", operator: "equals", value: "Kenya" },
    },
    {
      questionNumber: levelOneNumber,
      questionCode: "STATE",
      questionText: "State / Province",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: [],
      helpText: RESIDENCE_HELP,
      metadata: {
        optionsByCountry: STATE_OPTIONS_BY_COUNTRY,
        labelByCountry: { Nigeria: "State", Zambia: "Province" },
      },
      showIf: { questionCode: "COUNTRY", operator: "in", value: ["Nigeria", "Zambia"] },
    },
    {
      questionNumber: levelOneNumber,
      questionCode: "REGION",
      questionText: "Region",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: GHANA_REGIONS,
      helpText: RESIDENCE_HELP,
      showIf: { questionCode: "COUNTRY", operator: "equals", value: "Ghana" },
    },
    {
      questionNumber: levelTwoNumber,
      questionCode: "SUB_COUNTY",
      questionText: "Sub-county",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: [],
      metadata: {
        parentQuestionCode: "COUNTY",
        optionsByParent: LOCATION_HIERARCHY.Kenya.children,
        emptyOptionLabel: "Select County first",
      },
      showIf: { questionCode: "COUNTRY", operator: "equals", value: "Kenya" },
    },
    {
      questionNumber: levelTwoNumber,
      questionCode: "DISTRICT",
      questionText: "District / LGA",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: [],
      metadata: {
        optionsByCountryAndParent: DISTRICT_OPTIONS_BY_COUNTRY_AND_PARENT,
        labelByCountry: { Nigeria: "Local Government Area (LGA)", Ghana: "District", Zambia: "District" },
        emptyOptionLabelByCountry: {
          Nigeria: "Select State first",
          Ghana: "Select Region first",
          Zambia: "Select Province first",
        },
      },
      showIf: { questionCode: "COUNTRY", operator: "in", value: ["Nigeria", "Ghana", "Zambia"] },
    },
    {
      questionNumber: townNumber,
      questionCode: "TOWN",
      questionText: "Town",
      section,
      responseType: "TEXT",
      required: true,
      helpText: "The town or city where you currently live.",
    },
  ];
}

function identityQuestions({
  firstNameNumber,
  middleNameNumber,
  lastNameNumber,
  sexNumber,
  dobNumber,
  nationalIdNumber,
  idTypeNumber,
  cardNumber,
  phoneNumber,
  alternativePhoneNumber,
  emailNumber,
  contactMethodNumber,
  contactOtherNumber,
  section,
  ageMax,
}) {
  return [
    {
      questionNumber: firstNameNumber,
      questionCode: "FIRST_NAME",
      questionText: "First Name",
      section,
      responseType: "TEXT",
      required: true,
      validationType: "PERSON_NAME",
      helpText: `Q${firstNameNumber}–Q${lastNameNumber}: enter exactly as shown on the national ID or birth certificate.`,
    },
    {
      questionNumber: middleNameNumber,
      questionCode: "MIDDLE_NAME",
      questionText: "Middle Name",
      section,
      responseType: "TEXT",
      required: false,
      validationType: "PERSON_NAME",
    },
    {
      questionNumber: lastNameNumber,
      questionCode: "LAST_NAME",
      questionText: "Last / Surname",
      section,
      responseType: "TEXT",
      required: true,
      validationType: "PERSON_NAME",
    },
    {
      questionNumber: sexNumber,
      questionCode: "SEX",
      questionText: "Sex",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: ["Female", "Male", "Prefer not to say"],
    },
    {
      questionNumber: dobNumber,
      questionCode: "DATE_OF_BIRTH",
      questionText: "Date of birth",
      section,
      responseType: "DATE",
      required: true,
      isEligibilityQuestion: true,
      metadata: {
        minEligibleAge: 18,
        maxEligibleAge: ageMax,
        ageOutOfRangeAction: "review",
      },
      helpText: ageMax === 40
        ? "Age range for Digital Entrepreneurship: 18–40 years at the time of application."
        : "Age range: Physical Academy 18–33 years, Virtual Academy 18–34 years, at the time of application.",
    },
    {
      questionNumber: idTypeNumber,
      questionCode: "NATIONAL_ID_TYPE",
      questionText: "Type of national identification provided",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: ID_TYPE_OPTIONS,
      metadata: {
        optionsByCountry: Object.fromEntries(
          Object.entries(NATIONAL_ID_OPTION_BY_COUNTRY).map(([country, option]) => [country, [option, ...OTHER_ID_OPTIONS]])
        ),
      },
      showIf: { questionCode: "COUNTRY", operator: "in", value: ["Ghana", "Nigeria"] },
    },
    {
      // Kenya and Zambia always give a national ID number; Ghana and Nigeria only when they chose their national ID.
      questionNumber: nationalIdNumber,
      questionCode: "NATIONAL_ID_NUMBER",
      questionText: "National ID number",
      section,
      responseType: "TEXT",
      required: true,
      validationType: "NATIONAL_ID",
      helpText: NATIONAL_ID_HELP,
      metadata: {
        labelByCountry: { Nigeria: "National Identification Number (NIN)", Ghana: "Ghana Card number" },
      },
      showIf: [
        { questionCode: "COUNTRY", operator: "in", value: ["Kenya", "Zambia"] },
        { questionCode: "NATIONAL_ID_TYPE", operator: "in", value: Object.values(NATIONAL_ID_OPTION_BY_COUNTRY) },
      ],
    },
    {
      questionNumber: cardNumber,
      questionCode: "NATIONAL_ID_CARD_NUMBER",
      questionText: "Identification document number",
      section,
      responseType: "TEXT",
      required: true,
      validationType: "CARD_IDENTIFICATION",
      helpText: "Enter the number exactly as printed on your identification document.",
      metadata: { idTypeQuestionCode: "NATIONAL_ID_TYPE" },
      showIf: { questionCode: "NATIONAL_ID_TYPE", operator: "in", value: OTHER_ID_OPTIONS },
    },
    {
      questionNumber: phoneNumber,
      questionCode: "CONTACT_NUMBER",
      questionText: "Primary phone number",
      section,
      responseType: "PHONE",
      required: true,
      validationType: "COUNTRY_PHONE",
      helpText: PHONE_HELP,
      metadata: { phonePatternsByCountry: PHONE_PATTERNS },
    },
    {
      questionNumber: alternativePhoneNumber,
      questionCode: "ALTERNATIVE_CONTACT_NUMBER",
      questionText: "Emergency contact phone number (for example a spouse, parent or sibling)",
      section,
      responseType: "PHONE",
      required: false,
      validationType: "COUNTRY_PHONE",
      helpText: `The phone number of someone we can contact if we cannot reach you. ${PHONE_HELP}`,
      metadata: { phonePatternsByCountry: PHONE_PATTERNS },
    },
    {
      questionNumber: emailNumber,
      questionCode: "EMAIL",
      questionText: "Email address",
      section,
      responseType: "EMAIL",
      required: true,
    },
    {
      questionNumber: contactMethodNumber,
      questionCode: "PREFERRED_CONTACT_METHOD",
      questionText: "Preferred contact method / communication accommodation",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: CONTACT_METHOD_OPTIONS,
    },
    {
      questionNumber: contactOtherNumber,
      questionCode: "PREFERRED_CONTACT_METHOD_OTHER",
      questionText: "If Other, please specify",
      section,
      responseType: "TEXT",
      required: true,
      showIf: { questionCode: "PREFERRED_CONTACT_METHOD", operator: "equals", value: "Other" },
    },
  ];
}

function educationQuestions({ educationNumber, otherNumber, courseNumber, section, markEligibility = true }) {
  return [
    {
      questionNumber: educationNumber,
      questionCode: "EDUCATION_LEVEL",
      questionText: "What is the highest level of education you have completed?",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      isEligibilityQuestion: markEligibility,
      options: EDUCATION_OPTIONS,
      helpText: '"Certificate" = post-secondary/vocational (e.g. TVET). Coding a primary-level certificate is pending team discussion. NIGERIA – Selection starts from HND, BSC & Postgraduate',
    },
    {
      questionNumber: otherNumber,
      questionCode: "EDUCATION_LEVEL_OTHER",
      questionText: "If Other, please specify",
      section,
      responseType: "TEXT",
      required: true,
      showIf: { questionCode: "EDUCATION_LEVEL", operator: "equals", value: "Other" },
    },
    {
      questionNumber: courseNumber,
      questionCode: "COURSE_STUDIED",
      questionText: 'What course did you study in university/college? (State the full qualification title exactly as on your certificate/transcript, e.g. "BA in History".)',
      section,
      responseType: "TEXT",
      required: true,
      showIf: { questionCode: "EDUCATION_LEVEL", operator: "in", value: EDUCATION_COURSE_LEVELS },
    },
  ];
}

function disabilityQuestions({ disabilityNumber, typeNumber, otherTypeNumber, accessibilityNumber, accessibilityOtherNumber, section }) {
  return [
    {
      questionNumber: disabilityNumber,
      questionCode: "HAS_DISABILITY",
      questionText: "Do you consider yourself to have a disability?",
      section,
      responseType: "BOOLEAN",
      required: true,
      isEligibilityQuestion: true,
      options: ["Yes", "No"],
    },
    {
      questionNumber: typeNumber,
      questionCode: "DISABILITY_TYPE",
      questionText: "Sightsavers aims to ensure that diverse people with disabilities are represented in our programmes. Please state your disability type (you can choose multiple).",
      section,
      responseType: "MULTI_SELECT",
      required: true,
      options: DISABILITY_OPTIONS,
      showIf: { questionCode: "HAS_DISABILITY", operator: "equals", value: "Yes" },
    },
    {
      questionNumber: otherTypeNumber,
      questionCode: "OTHER_DISABILITY_TYPE",
      questionText: "If Other, please specify",
      section,
      responseType: "TEXT",
      required: true,
      showIf: { questionCode: "DISABILITY_TYPE", operator: "contains", value: "Other" },
    },
    {
      questionNumber: accessibilityNumber,
      questionCode: "ACCESSIBILITY_NEEDS",
      questionText: "Sightsavers aims to ensure that people with diverse disabilities are supported to complete the programme equitably. Do you have any accessibility requirements for which you require additional support?",
      section,
      responseType: "MULTI_SELECT",
      required: false,
      options: ACCESSIBILITY_OPTIONS,
      helpText: "This question does not inform selection it is for understanding support needs and planning reasonable adjustments.",
    },
    {
      questionNumber: accessibilityOtherNumber,
      questionCode: "ACCESSIBILITY_NEEDS_OTHER",
      questionText: "If Other, please specify",
      section,
      responseType: "TEXT",
      required: true,
      showIf: { questionCode: "ACCESSIBILITY_NEEDS", operator: "contains", value: "Other" },
    },
  ];
}

function priorEngagementQuestions({ participatedNumber, trainingNumber, otherNumber, section, entrepreneurship = false }) {
  const otherOption = entrepreneurship ? "Other (allow free text response for the detail)" : "Other";

  return [
    {
      questionNumber: participatedNumber,
      questionCode: "PREVIOUS_SIGHTSAVERS_TRAINING",
      questionText: "Have you participated in any Sightsavers' trainings?",
      section,
      responseType: "BOOLEAN",
      required: true,
      options: ["Yes", "No"],
    },
    {
      questionNumber: trainingNumber,
      questionCode: "PREVIOUS_SIGHTSAVERS_TRAINING_TYPES",
      questionText: "If yes, what trainings have you participated in? (select all that apply)",
      section,
      responseType: "MULTI_SELECT",
      required: true,
      options: entrepreneurship ? ENTREPRENEURSHIP_PREVIOUS_TRAINING_OPTIONS : PREVIOUS_TRAINING_OPTIONS,
      showIf: { questionCode: "PREVIOUS_SIGHTSAVERS_TRAINING", operator: "equals", value: "Yes" },
    },
    {
      questionNumber: otherNumber,
      questionCode: "PREVIOUS_SIGHTSAVERS_TRAINING_OTHER",
      questionText: "If Other, please specify",
      section,
      responseType: "TEXT",
      required: true,
      showIf: { questionCode: "PREVIOUS_SIGHTSAVERS_TRAINING_TYPES", operator: "contains", value: otherOption },
    },
  ];
}

const OPD_OPTION = "Organisation of Persons with Disabilities (OPD)";
const HEARD_ABOUT_OPTIONS = [
  "Television",
  "Radio",
  "Social Media",
  "Friends / Relatives",
  OPD_OPTION,
  "Flyer/Poster/Banner",
  "Other",
];
// Nigeria's OPD mobilisation partners.
const NIGERIA_OPD_PARTNERS = ["Inclusive Friends Association (IFA)", "FAECARE", "Others"];

const PHYSICAL_SECTION_1 = "Section 1: Training pathway selection";
const PERSONAL_SECTION = "Section 2: Personal & contact details";
const EDUCATION_SECTION = "Section 3: Education";
const DISABILITY_SECTION = "Section 4: Disability, accessibility & health";
const PRIOR_SECTION = "Section 5: Prior engagement with Sightsavers.";
const MOTIVATION_SECTION = "Section 6: Motivation & training readiness";
const VIRTUAL_ACCESS_SECTION = "Section 6: Access to device, internet and electricity";
const VIRTUAL_MOTIVATION_SECTION = "Section 7: Motivation & training readiness";

const ACADEMY_AVAILABILITY = {
  PHYSICAL_ACADEMY: {
    questionText: "Are you available to participate in a nine-month residential training programme?",
    helpText: "Please note that you will be required to attend in-person classes at the training institute for the full nine months.",
    // Zambia's physical academy runs for about eight months.
    labelByCountry: {
      Zambia: "Are you available to take part in full-time, in-person training from mid-April to mid-December 2027?",
    },
    helpTextByCountry: {
      Zambia: "Please note that you will be required to attend in-person classes at the training institute for the full training period.",
    },
  },
  VIRTUAL_ACADEMY: {
    questionText: "Are you available to participate in a four-month virtual training programme?",
    helpText: "Please note that you will be required to attend online classes for the full four months.",
  },
};

// Device, internet and electricity questions. The Virtual Academy and Digital Entrepreneurship (largely
// online in Nigeria) both ask them; options let several devices be chosen.
function digitalAccessQuestions(next, section, { studyNote, studyHours }) {
  return [
    {
      questionNumber: next(),
      questionCode: "DEVICE_ACCESS",
      questionText: "Which devices do you have access to? Select all that apply.",
      section,
      responseType: "MULTI_SELECT",
      required: true,
      options: ["Tablet", "Smartphone", "Laptop", "Desktop Computer", "None of the above"],
      helpText: studyNote,
      metadata: {
        exclusiveOptions: ["None of the above"],
        sectionIntro: "The next questions ask about your access to a device, internet, and electricity to help us understand whether you have the resources needed to participate in training and identify any support that may be required to enable your participation.",
      },
    },
    {
      questionNumber: next(),
      questionCode: "DEVICE_ACCESS_HOURS",
      questionText: "On average, how many hours a day do you have access to your main device?",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: ["Less than 1 hour", "1-3 hours", "4-6 hours", "7 hours or more"],
    },
    {
      questionNumber: next(),
      questionCode: "INTERNET_ACCESS",
      questionText: "Do you have internet connection/access?",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: ["Yes", "No", "Maybe"],
    },
    {
      questionNumber: next(),
      questionCode: "INTERNET_RELIABILITY",
      questionText: `How reliable is your internet for ${studyHours}?`,
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: ["Reliable", "On and Off", "Rare/None"],
      showIf: { questionCode: "INTERNET_ACCESS", operator: "equals", value: "Yes" },
    },
    {
      questionNumber: next(),
      questionCode: "POWER_SUPPLY_RELIABILITY",
      questionText: "Is your power supply consistent enough to support a fixed daily virtual training schedule?",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: ["Yes, reliably", "Sometimes – it varies by day", "Rarely – it is unpredictable", "No"],
    },
    {
      questionNumber: next(),
      questionCode: "WEEKDAY_POWER_HOURS",
      questionText: "How many hours of total power (grid + generator + solar combined) do you typically have access to on a weekday",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: ["Less than 2 hours", "2-6 hours", "6-12 hours", "12-18 hours", "18-24 hours"],
    },
    {
      questionNumber: next(),
      questionCode: "ALTERNATIVE_POWER_LOCATION",
      questionText: "Is there a location outside your home where you can reliably access power for training? (e.g. business centre, library, co-working space)",
      section,
      responseType: "SINGLE_SELECT",
      required: true,
      options: ["Yes – within walking distance", "Yes – but it requires transport", "No"],
    },
  ];
}

// The Physical and Virtual Academy forms share most questions. The Virtual Academy has no residential
// accommodation question and asks about digital access before motivation. Questions are numbered in order.
function academyQuestions(pathway) {
  const isVirtual = pathway === "VIRTUAL_ACADEMY";
  const motivationSection = isVirtual ? VIRTUAL_MOTIVATION_SECTION : MOTIVATION_SECTION;
  let number = 0;
  const next = () => ++number;

  const opening = [
    {
      questionNumber: next(),
      questionCode: "TRAINING_AVAILABILITY",
      questionText: ACADEMY_AVAILABILITY[pathway].questionText,
      helpText: ACADEMY_AVAILABILITY[pathway].helpText,
      section: PHYSICAL_SECTION_1,
      responseType: "BOOLEAN",
      required: true,
      isEligibilityQuestion: true,
      options: ["Yes", "No"],
      metadata: {
        // Applicants must be available for the whole course (Nigeria review, November 2026).
        blockingAnswer: "No",
        labelByCountry: ACADEMY_AVAILABILITY[pathway].labelByCountry,
        helpTextByCountry: ACADEMY_AVAILABILITY[pathway].helpTextByCountry,
        sectionIntro: "The questions in this section ask about the training programme you would like to join and your availability to participate",
      },
    },
  ];
  if (!isVirtual) {
    opening.push({
      questionNumber: next(),
      questionCode: "ACCOMMODATION_REQUIRED",
      questionText: "Do you require accommodation at the training institute?",
      section: PHYSICAL_SECTION_1,
      responseType: "BOOLEAN",
      required: true,
      options: ["Yes", "No"],
    });
  }

  const shared = [
    ...identityQuestions({
      firstNameNumber: next(),
      middleNameNumber: next(),
      lastNameNumber: next(),
      sexNumber: next(),
      dobNumber: next(),
      idTypeNumber: next(),
      nationalIdNumber: next(),
      cardNumber: next(),
      phoneNumber: next(),
      alternativePhoneNumber: next(),
      emailNumber: next(),
      contactMethodNumber: next(),
      contactOtherNumber: next(),
      section: PERSONAL_SECTION,
      ageMax: 33,
    }),
    ...locationQuestions({
      countryNumber: next(),
      levelOneNumber: next(),
      levelTwoNumber: next(),
      townNumber: next(),
      section: PERSONAL_SECTION,
      countryHelp: "Ask all. Drives the country-specific formats used at Qs 12 - 16.",
    }).map((question, index) => ({
      ...question,
      metadata: {
        ...(question.metadata || {}),
        ...(index === 0 ? {
          sectionIntro: "The questions in this section ask about who you are, where you live and how we can contact you about your application and the programme",
          sectionNotice: "You will be required to submit supporting documents during the verification process. The specific documents required will depend on the selected pathway, country requirements, and eligibility checks.",
        } : {}),
      },
    })),
    ...educationQuestions({
      educationNumber: next(),
      otherNumber: next(),
      courseNumber: next(),
      section: EDUCATION_SECTION,
    }).map((question, index) => ({
      ...question,
      metadata: {
        ...(question.metadata || {}),
        ...(index === 0 ? {
          sectionIntro: "The questions in this section ask about your educational background and any qualifications you have completed",
        } : {}),
      },
    })),
    ...disabilityQuestions({
      disabilityNumber: next(),
      typeNumber: next(),
      otherTypeNumber: next(),
      accessibilityNumber: next(),
      accessibilityOtherNumber: next(),
      section: DISABILITY_SECTION,
    }).map((question, index) => ({
      ...question,
      metadata: {
        ...(question.metadata || {}),
        ...(index === 0 ? {
          sectionIntro: "The questions in this section ask about disability, accessibility and support requirements so that we can better understand participants' needs and make the programme as accessible as possible",
        } : {}),
      },
    })),
    ...priorEngagementQuestions({
      participatedNumber: next(),
      trainingNumber: next(),
      otherNumber: next(),
      section: PRIOR_SECTION,
    }).map((question, index) => ({
      ...question,
      metadata: {
        ...(question.metadata || {}),
        ...(index === 0 ? {
          sectionIntro: "The questions in this section ask about any previous training, activities or support you may have received through Sightsavers programmes.",
        } : {}),
      },
    })),
  ];

  const motivation = () => [
    {
      questionNumber: next(),
      questionCode: "MOTIVATION",
      questionText: "Why have you applied for this training programme, and how do you expect it to help you achieve your future employment goals? Please tell us about your motivation, what you hope to learn, and how you plan to use these skills after completing the training. (50 to 200 words)",
      section: motivationSection,
      responseType: "LONG_TEXT",
      required: true,
      helpText: "Write between 50 and 200 words.",
      metadata: {
        minWords: 50,
        maxWords: 200,
        sectionIntro: "The questions in this section ask about your interest in the programme, your goals, your current skills and your readiness to participate in the training.",
      },
    },
    {
      questionNumber: next(),
      questionCode: "TRAINING_START_READINESS",
      questionText: "How soon are you ready and available to start the training programme if selected?",
      section: motivationSection,
      responseType: "SINGLE_SELECT",
      required: true,
      options: ["Immediately", "Within 1 month", "In 1–3 months", "More than 3 months from now"],
      helpText: "Purpose: informs pipeline timing and cohort scheduling for successful applicants.",
    },
    {
      questionNumber: next(),
      questionCode: "HEARD_ABOUT_PROJECT",
      questionText: "How did you hear about the project?",
      section: motivationSection,
      responseType: "SINGLE_SELECT",
      required: true,
      options: HEARD_ABOUT_OPTIONS,
    },
    {
      questionNumber: next(),
      questionCode: "HEARD_ABOUT_PROJECT_OTHER",
      questionText: "If Other, please specify",
      section: motivationSection,
      responseType: "TEXT",
      required: true,
      showIf: { questionCode: "HEARD_ABOUT_PROJECT", operator: "equals", value: "Other" },
    },
    {
      questionNumber: next(),
      questionCode: "HEARD_ABOUT_PROJECT_OPD",
      questionText: "Which Organisation of Persons with Disabilities (OPD)?",
      section: motivationSection,
      responseType: "SINGLE_SELECT",
      required: true,
      options: NIGERIA_OPD_PARTNERS,
      // Nigeria only, to track mobilisation partners (Nigeria review, November 2026).
      showIf: { all: [
        { questionCode: "HEARD_ABOUT_PROJECT", operator: "equals", value: OPD_OPTION },
        { questionCode: "COUNTRY", operator: "equals", value: "Nigeria" },
      ] },
    },
    {
      questionNumber: next(),
      questionCode: "HEARD_ABOUT_PROJECT_OPD_OTHER",
      questionText: "Which other OPD?",
      section: motivationSection,
      responseType: "TEXT",
      required: true,
      showIf: { all: [
        { questionCode: "HEARD_ABOUT_PROJECT_OPD", operator: "equals", value: "Others" },
        { questionCode: "COUNTRY", operator: "equals", value: "Nigeria" },
      ] },
    },
    {
      questionNumber: next(),
      questionCode: "DIGITAL_SKILLS_LEVEL",
      questionText: "How would you describe your current digital skills? These are skills in using basic computer applications such as Google Chrome, Microsoft Edge, Microsoft Word, Excel, PowerPoint or google docs.",
      section: motivationSection,
      responseType: "SINGLE_SELECT",
      required: true,
      options: [
        "Beginner (I need a lot of help using these applications)",
        "Basic (I can do simple things using these applications)",
        "Intermediate (I can do most basic tasks alone)",
        "Advanced (I can work without help)",
      ],
    },
  ];

  const digitalAccess = () => digitalAccessQuestions(next, VIRTUAL_ACCESS_SECTION, {
    studyNote: "(Studies in this course will be conducted across all days of the week)",
    studyHours: "~10–15 hours of study per week",
  });

  return [
    ...setupQuestions(pathway),
    ...opening,
    ...shared,
    ...(isVirtual ? [...digitalAccess(), ...motivation()] : motivation()),
  ];
}

const physicalQuestions = academyQuestions("PHYSICAL_ACADEMY");
const virtualQuestions = academyQuestions("VIRTUAL_ACADEMY");

const ENTREPRENEUR_ELIGIBILITY_SECTION = "Section 1: Eligibility Criteria";
const ENTREPRENEUR_PERSONAL_SECTION = "Section 2: Personal & contact details";
const ENTREPRENEUR_PRIOR_SECTION = "Section 3: Prior Engagement with Sightsavers";
const ENTREPRENEUR_MOTIVATION_SECTION = "Section 4: Motivation & Training Readiness";
const ENTREPRENEUR_ACCESS_SECTION = "Section 5: Access to device, internet and electricity";

const entrepreneurshipBaseQuestions = [
  ...setupQuestions("DIGITAL_ENTREPRENEURSHIP"),
  {
    questionNumber: 1,
    questionCode: "TRAINING_AVAILABILITY",
    questionText: "Are you available to commit an average of 5 hours per week for at least 3 months to study?",
    section: ENTREPRENEUR_ELIGIBILITY_SECTION,
    responseType: "BOOLEAN",
    required: true,
    isEligibilityQuestion: true,
    options: ["Yes", "No"],
    helpText: "Mandatory. If ‘No’ – applicant does not meet this eligibility requirement; do not continue with the application.",
    metadata: {
      blockingAnswer: "No",
      // Kenya's programme runs for about six months with in-person workshops in Nairobi.
      labelByCountry: {
        Kenya: "Are you available to take part in the six-month programme, including in-person workshops in Nairobi?",
      },
      helpTextByCountry: {
        Kenya: "Training combines in-person workshops at Strathmore University, Nairobi, with online learning.",
      },
    },
  },
  ...educationQuestions({
    educationNumber: 2,
    otherNumber: 3,
    courseNumber: 4,
    section: ENTREPRENEUR_ELIGIBILITY_SECTION,
  }),
  ...disabilityQuestions({
    disabilityNumber: 5,
    typeNumber: 6,
    otherTypeNumber: 7,
    accessibilityNumber: 8,
    accessibilityOtherNumber: 9,
    section: ENTREPRENEUR_ELIGIBILITY_SECTION,
  }),
  ...locationQuestions({
    countryNumber: 10,
    levelOneNumber: 11,
    levelTwoNumber: 12,
    townNumber: 13,
    section: ENTREPRENEUR_PERSONAL_SECTION,
    countryHelp: "Ask all. Drives the country-specific formats used for ID and phone questions.",
  }).map((question, index) => ({
    ...question,
    metadata: {
      ...(question.metadata || {}),
      ...(index === 0 ? {
        sectionNotice: "You will be required to submit supporting documents during the verification process. The specific documents required will depend on the selected pathway, country requirements, and eligibility checks.",
      } : {}),
    },
  })),
  ...identityQuestions({
    firstNameNumber: 14,
    middleNameNumber: 15,
    lastNameNumber: 16,
    sexNumber: 17,
    dobNumber: 18,
    idTypeNumber: 19,
    nationalIdNumber: 20,
    cardNumber: 21,
    phoneNumber: 22,
    alternativePhoneNumber: 23,
    emailNumber: 24,
    contactMethodNumber: 25,
    contactOtherNumber: 26,
    section: ENTREPRENEUR_PERSONAL_SECTION,
    ageMax: 40,
  }),
  ...priorEngagementQuestions({
    participatedNumber: 27,
    trainingNumber: 28,
    otherNumber: 29,
    section: ENTREPRENEUR_PRIOR_SECTION,
    entrepreneurship: true,
  }),
];

// Section 4 (Q30–Q38 in the V4 form received 26 November 2026). Three answers end the application:
// no business or idea yet (Q30), not an owner or co-owner (Q31), and not wanting to use digital tools (Q35).
// Each such question carries its rule in metadata, so the form and the server apply the same check.
const BUSINESS_STAGE_NONE = "I do not have a business or a business idea yet.";
const BUSINESS_STAGE_OPTIONS = [
  "I have a business idea, but I have not started the business yet.",
  "I have started setting up my business, but I have not made any sales yet.",
  "I have started my business and have made some sales.",
  "I have an established business with regular customers or sales.",
  BUSINESS_STAGE_NONE,
];
const BUSINESS_ROLE_WITH_OTHERS = "I am starting or running this business with one or more other people.";
const BUSINESS_ROLE_NOT_OWNER = [
  "I am an employee of the business but do not own or co-own it.",
  "I am applying on behalf of a business or organisation that I do not own or co-own.",
  "None of these.",
];
const BUSINESS_TYPE_OTHER = "Other type of business. Please specify";
const DIGITAL_TOOLS_NOT_WANTED = "I do not want to use digital tools in my business.";

const entrepreneurshipMotivationQuestions = [
  {
    questionCode: "BUSINESS_STAGE",
    questionText: "Which best describes where you are with your business?",
    section: ENTREPRENEUR_MOTIVATION_SECTION,
    responseType: "SINGLE_SELECT",
    required: true,
    options: BUSINESS_STAGE_OPTIONS,
    metadata: {
      ineligibleAnswers: [BUSINESS_STAGE_NONE],
      ineligibleReasonCode: "ENTREPRENEURSHIP_BUSINESS_IDEA_REQUIRED",
      ineligibleFeedback: {
        title: "You need a business or a business idea for this pathway.",
        message:
          "Digital Entrepreneurship helps people start or grow their own business. To apply, you need at least a business idea. You can change your answer if it was not right. When you have an idea, you are welcome to apply.",
      },
    },
  },
  {
    questionCode: "BUSINESS_ROLE",
    questionText: "Which best describes your role in this business or business idea?",
    section: ENTREPRENEUR_MOTIVATION_SECTION,
    responseType: "SINGLE_SELECT",
    required: true,
    options: [
      "I am starting or running this business by myself.",
      BUSINESS_ROLE_WITH_OTHERS,
      ...BUSINESS_ROLE_NOT_OWNER,
    ],
    metadata: {
      ineligibleAnswers: BUSINESS_ROLE_NOT_OWNER,
      ineligibleReasonCode: "ENTREPRENEURSHIP_OWNERSHIP_REQUIRED",
      ineligibleFeedback: {
        title: "This pathway is for people who own the business.",
        message:
          "You must be starting or running the business yourself, alone or with other people. You can change your answer if it was not right.",
      },
    },
  },
  {
    questionCode: "BUSINESS_OWNER_COUNT",
    questionText: "How many people are starting or running the business as owners?",
    section: ENTREPRENEUR_MOTIVATION_SECTION,
    responseType: "SINGLE_SELECT",
    required: true,
    options: ["Just me.", "Me and one other person.", "Me and two or more other people."],
    showIf: { questionCode: "BUSINESS_ROLE", operator: "equals", value: BUSINESS_ROLE_WITH_OTHERS },
  },
  {
    questionCode: "BUSINESS_TYPE",
    questionText: "Which best describes your business or business idea?",
    section: ENTREPRENEUR_MOTIVATION_SECTION,
    responseType: "SINGLE_SELECT",
    required: true,
    options: [
      "Selling goods or products.",
      "Making or manufacturing goods or products.",
      "Providing services to people or businesses.",
      "Creating content or working as a content creator or influencer.",
      "Providing technology or digital services.",
      BUSINESS_TYPE_OTHER,
    ],
  },
  {
    questionCode: "BUSINESS_TYPE_OTHER",
    questionText: "If Other, please specify",
    section: ENTREPRENEUR_MOTIVATION_SECTION,
    responseType: "TEXT",
    required: true,
    showIf: { questionCode: "BUSINESS_TYPE", operator: "equals", value: BUSINESS_TYPE_OTHER },
  },
  {
    questionCode: "CURRENT_DIGITAL_TOOL_USE",
    questionText: "How do you currently use digital tools in your business? Select all that apply.",
    section: ENTREPRENEUR_MOTIVATION_SECTION,
    responseType: "MULTI_SELECT",
    required: true,
    options: [
      "Advertising or promoting my business online or on social media.",
      "Communicating with customers or taking orders/bookings digitally.",
      "Selling products or services online.",
      "Receiving or making digital payments.",
      "Keeping records of sales, expenses, customers, stock or bookings.",
      "Creating online content.",
      "Creating or providing a digital product or service.",
      "Using digital tools to manage or run my business.",
      "I do not currently use digital tools in my business.",
      "I have not started my business yet.",
    ],
    metadata: {
      exclusiveOptions: ["I do not currently use digital tools in my business.", "I have not started my business yet."],
    },
    // Only for applicants who have started setting up or running a business (Q30 options 2–4).
    showIf: { questionCode: "BUSINESS_STAGE", operator: "in", value: BUSINESS_STAGE_OPTIONS.slice(1, 4) },
  },
  {
    questionCode: "DESIRED_DIGITAL_TOOL_USE",
    questionText: "How would you like to use digital tools in your business? Select all that apply.",
    section: ENTREPRENEUR_MOTIVATION_SECTION,
    responseType: "MULTI_SELECT",
    required: true,
    options: [
      "Advertise my business and reach more customers.",
      "Communicate with customers and manage orders or bookings.",
      "Sell products or services online.",
      "Receive or make digital payments.",
      "Keep better business and financial records.",
      "Manage stock, orders, appointments or other business activities.",
      "Create online content or grow an audience online.",
      "Create or improve a digital product or service.",
      "Use AI or other digital tools to help me run my business.",
      "Research customers, markets or competitors.",
      "Protect my business and customer information online.",
      "I am not sure yet, but I want to learn how digital tools could help my business.",
      DIGITAL_TOOLS_NOT_WANTED,
    ],
    metadata: {
      // Chosen on its own (it cannot be combined with another option), it ends the application.
      exclusiveOptions: [DIGITAL_TOOLS_NOT_WANTED],
      ineligibleAnswers: [DIGITAL_TOOLS_NOT_WANTED],
      ineligibleReasonCode: "ENTREPRENEURSHIP_DIGITAL_TOOLS_REQUIRED",
      ineligibleFeedback: {
        title: "This pathway teaches you to use digital tools in your business.",
        message:
          "Digital Entrepreneurship is about using your phone or computer to start or grow a business. If you do not want to use digital tools, this pathway is not right for you. You can change your answer if it was not right.",
      },
    },
  },
  {
    questionCode: "TRAINING_GOALS",
    questionText: "What would you most like this training to help you with? Select all that apply.",
    section: ENTREPRENEUR_MOTIVATION_SECTION,
    responseType: "MULTI_SELECT",
    required: true,
    options: [
      "Develop and test my business idea.",
      "Start my business.",
      "Understand my customers and market.",
      "Find and reach more customers.",
      "Market or promote my business online.",
      "Sell products or services online.",
      "Improve how I manage money, pricing, sales and expenses.",
      "Use digital tools to manage my business.",
      "Create or grow online content or an online audience.",
      "Develop a digital product or service.",
      "Use AI and other digital tools in my business.",
      "Improve how I work with and retain customers.",
      "Protect my business and customers when working online.",
      "Grow my existing business.",
      "Prepare my business for funding or investment.",
      "None of these.",
    ],
    metadata: { exclusiveOptions: ["None of these."] },
  },
  {
    questionCode: "BUSINESS_DESCRIPTION",
    questionText:
      "Briefly describe your business idea or existing business. What product or service do you offer or plan to offer? What problem does it solve, and how do you use or plan to use digital technology?",
    section: ENTREPRENEUR_MOTIVATION_SECTION,
    responseType: "LONG_TEXT",
    required: true,
    helpText: "Write between 50 and 200 words.",
    metadata: { minWords: 50, maxWords: 200 },
  },
  {
    questionCode: "MOTIVATION",
    questionText:
      "Why do you want to join this training? Describe what you hope to learn and how the training will help you develop your business idea or grow your business.",
    section: ENTREPRENEUR_MOTIVATION_SECTION,
    responseType: "LONG_TEXT",
    required: true,
    helpText: "Write between 50 and 200 words.",
    metadata: { minWords: 50, maxWords: 200 },
  },
];

// V4 order: eligibility (Q1–Q9), personal details (Q10–Q26), prior engagement (Q27–Q29), motivation
// (Q30–Q38), then device, internet and electricity. "How did you hear" is kept at the end of motivation.
function buildEntrepreneurshipQuestions() {
  let number = 29;
  const next = () => ++number;
  const motivationSection = ENTREPRENEUR_MOTIVATION_SECTION;
  const motivation = entrepreneurshipMotivationQuestions.map((question) => ({ ...question, questionNumber: next() }));
  const heardAbout = [
    {
      questionNumber: next(),
      questionCode: "HEARD_ABOUT_PROJECT",
      questionText: "How did you hear about the project?",
      section: motivationSection,
      responseType: "SINGLE_SELECT",
      required: true,
      options: HEARD_ABOUT_OPTIONS,
    },
    {
      questionNumber: next(),
      questionCode: "HEARD_ABOUT_PROJECT_OTHER",
      questionText: "If Other, please specify",
      section: motivationSection,
      responseType: "TEXT",
      required: true,
      showIf: { questionCode: "HEARD_ABOUT_PROJECT", operator: "equals", value: "Other" },
    },
    {
      questionNumber: next(),
      questionCode: "HEARD_ABOUT_PROJECT_OPD",
      questionText: "Which Organisation of Persons with Disabilities (OPD)?",
      section: motivationSection,
      responseType: "SINGLE_SELECT",
      required: true,
      options: NIGERIA_OPD_PARTNERS,
      // Nigeria only, to track mobilisation partners (Nigeria review, November 2026).
      showIf: { all: [
        { questionCode: "HEARD_ABOUT_PROJECT", operator: "equals", value: OPD_OPTION },
        { questionCode: "COUNTRY", operator: "equals", value: "Nigeria" },
      ] },
    },
    {
      questionNumber: next(),
      questionCode: "HEARD_ABOUT_PROJECT_OPD_OTHER",
      questionText: "Which other OPD?",
      section: motivationSection,
      responseType: "TEXT",
      required: true,
      showIf: { all: [
        { questionCode: "HEARD_ABOUT_PROJECT_OPD", operator: "equals", value: "Others" },
        { questionCode: "COUNTRY", operator: "equals", value: "Nigeria" },
      ] },
    },
  ];
  const access = digitalAccessQuestions(next, ENTREPRENEUR_ACCESS_SECTION, {
    studyNote: "Studies in this course will take place across all days of the week.",
    studyHours: "about 5 hours of study per week",
  });
  return [...entrepreneurshipBaseQuestions, ...motivation, ...heardAbout, ...access];
}

const digitalEntrepreneurshipQuestions = buildEntrepreneurshipQuestions();

// The form checks age and education as the applicant answers, using the same rules as the server.
function withEligibilityRules(questions, pathway) {
  return questions.map((question) => {
    if (!["DATE_OF_BIRTH", "EDUCATION_LEVEL"].includes(question.questionCode)) return question;
    const metadata = { ...(question.metadata || {}), eligibilityByCountry: PATHWAY_ELIGIBILITY[pathway] };
    if (question.questionCode === "EDUCATION_LEVEL") {
      // Same stored answer, shown with the name used in each country's school system.
      metadata.optionLabelsByCountry = {
        Ghana: {
          "Junior Secondary": "Junior High School (JHS)",
          "Senior Secondary": "Senior High School (SHS)",
        },
      };
    }
    if (question.questionCode === "EDUCATION_LEVEL" && pathway === "VIRTUAL_ACADEMY") {
      metadata.helpTextByCountry = {
        Nigeria: "If your highest qualification is an NCE, choose Other and enter NCE. The programme team will check it.",
      };
    }
    return { ...question, metadata };
  });
}

const QUESTION_SETS = {
  PHYSICAL_ACADEMY: withEligibilityRules(physicalQuestions, "PHYSICAL_ACADEMY"),
  VIRTUAL_ACADEMY: withEligibilityRules(virtualQuestions, "VIRTUAL_ACADEMY"),
  DIGITAL_ENTREPRENEURSHIP: withEligibilityRules(digitalEntrepreneurshipQuestions, "DIGITAL_ENTREPRENEURSHIP"),
};

function normalizePathway(value) {
  return String(value || "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");
}

function getApplicationQuestionsForPathway(pathway) {
  const normalized = normalizePathway(pathway);
  return QUESTION_SETS[normalized] || QUESTION_SETS.PHYSICAL_ACADEMY;
}

function getApplicationFormVersion(pathway) {
  const normalized = normalizePathway(pathway);
  return FORM_VERSIONS[normalized] || FORM_VERSIONS.PHYSICAL_ACADEMY;
}

// Preserve the legacy array export while exposing pathway-aware helpers.
const exportedQuestions = physicalQuestions;
exportedQuestions.getApplicationQuestionsForPathway = getApplicationQuestionsForPathway;
exportedQuestions.getApplicationFormVersion = getApplicationFormVersion;
exportedQuestions.FORM_VERSIONS = FORM_VERSIONS;
exportedQuestions.QUESTION_SETS = QUESTION_SETS;

module.exports = exportedQuestions;
