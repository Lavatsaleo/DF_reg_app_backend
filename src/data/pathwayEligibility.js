/*
 * Eligibility rules per pathway and country, taken from the country page content supplied by the
 * programme managers (November 2026). A country without its own entry uses the pathway default.
 *
 * Age at the time of application, in every country (programme decision, December 2026): Physical
 * Academy 18–33, Virtual Academy 18–34, Digital Entrepreneurship 18–40. Until 4 December 2026 it was
 * 18–33 for both academies and 18–45 for Digital Entrepreneurship (see PREVIOUS_RULES).
 * maxAgeAt is still supported but no pathway uses it.
 * Education: the completed levels that meet the requirement; null means no education requirement.
 * Location: Kenya Digital Entrepreneurship is for applicants in Nairobi and its environs; other
 * counties are flagged for programme review rather than rejected.
 *
 * When a rule changes, applicants who applied before the change keep the rule they applied under:
 * PREVIOUS_RULES holds what the older rule differed in and the date the new one took effect.
 */

const SENIOR_SECONDARY = "Senior Secondary";
const CERTIFICATE = "Certificate / Vocational / TVET";
const DIPLOMA = "Diploma /Ordinary National Diploma (OND)";
const HND = "Highter National Diploma (HND)";
const BACHELOR = "Bachelor's degree";
const POSTGRADUATE = "Postgraduate";

const BACHELOR_OR_HIGHER = [BACHELOR, POSTGRADUATE];
const HND_OR_HIGHER = [HND, ...BACHELOR_OR_HIGHER];
const DIPLOMA_OR_HIGHER = [DIPLOMA, ...HND_OR_HIGHER];
const SENIOR_SECONDARY_OR_HIGHER = [SENIOR_SECONDARY, CERTIFICATE, ...DIPLOMA_OR_HIGHER];
// Junior High School (JHS) in Ghana.
const JUNIOR_SECONDARY_OR_HIGHER = ["Junior Secondary", ...SENIOR_SECONDARY_OR_HIGHER];

const PATHWAY_ELIGIBILITY = {
  PHYSICAL_ACADEMY: {
    default: { minAge: 18, maxAge: 33, education: BACHELOR_OR_HIGHER },
    Ghana: { minAge: 18, maxAge: 33, education: BACHELOR_OR_HIGHER },
    Kenya: { minAge: 18, maxAge: 33, education: BACHELOR_OR_HIGHER },
    Nigeria: { minAge: 18, maxAge: 33, education: HND_OR_HIGHER },
    Zambia: { minAge: 18, maxAge: 33, education: BACHELOR_OR_HIGHER },
  },
  VIRTUAL_ACADEMY: {
    default: { minAge: 18, maxAge: 34, education: DIPLOMA_OR_HIGHER },
    Ghana: { minAge: 18, maxAge: 34, education: DIPLOMA_OR_HIGHER },
    Kenya: { minAge: 18, maxAge: 34, education: DIPLOMA_OR_HIGHER },
    Nigeria: { minAge: 18, maxAge: 34, education: DIPLOMA_OR_HIGHER },
    Zambia: { minAge: 18, maxAge: 34, education: DIPLOMA_OR_HIGHER },
  },
  DIGITAL_ENTREPRENEURSHIP: {
    default: { minAge: 18, maxAge: 40, education: null },
    // Senior High School in Ghana (Web page information - Ghana, updated December 2026).
    Ghana: { minAge: 18, maxAge: 40, education: SENIOR_SECONDARY_OR_HIGHER },
    Kenya: {
      minAge: 18,
      maxAge: 40,
      education: null,
      locationQuestionCode: "COUNTY",
      locations: ["Nairobi", "Kiambu", "Kajiado", "Machakos"],
      locationLabel: "Nairobi and its environs",
    },
    Nigeria: { minAge: 18, maxAge: 40, education: SENIOR_SECONDARY_OR_HIGHER },
    // A diploma is the minimum in Zambia (Web page prompts for Zambia, November 2026).
    Zambia: { minAge: 18, maxAge: 40, education: DIPLOMA_OR_HIGHER },
  },
};

// Earlier rules, for applicants who applied before a change: what the earlier rule differed in, and
// `until`, the date the current rule took effect. country "*" means every country.
const DECEMBER_2026_CHANGE = "2026-12-04";
const PREVIOUS_RULES = [
  { pathway: "VIRTUAL_ACADEMY", country: "*", until: DECEMBER_2026_CHANGE, changes: { maxAge: 33 } },
  { pathway: "DIGITAL_ENTREPRENEURSHIP", country: "*", until: DECEMBER_2026_CHANGE, changes: { maxAge: 45 } },
  // Junior High School was the minimum for Ghana Digital Entrepreneurship before the change.
  {
    pathway: "DIGITAL_ENTREPRENEURSHIP",
    country: "Ghana",
    until: DECEMBER_2026_CHANGE,
    changes: { education: JUNIOR_SECONDARY_OR_HIGHER },
  },
];

function toTime(value) {
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

// The rules for a pathway and country. With an application date, the rules in force on that date.
function getEligibilityRules(pathway, country, applicationDate = null) {
  const byCountry = PATHWAY_ELIGIBILITY[pathway];
  if (!byCountry) return null;
  const current = byCountry[country] || byCountry.default;

  const appliedAt = applicationDate ? toTime(applicationDate) : null;
  if (appliedAt === null) return current;

  // Apply the changes still in force on the application date, latest change first, so the
  // earliest rule wins; within one date, every-country changes before country-specific ones.
  const earlier = PREVIOUS_RULES
    .filter((entry) => entry.pathway === pathway && (entry.country === "*" || entry.country === country))
    .filter((entry) => appliedAt < toTime(`${entry.until}T00:00:00Z`))
    .sort((a, b) => toTime(b.until) - toTime(a.until) || (a.country === "*" ? -1 : 1) - (b.country === "*" ? -1 : 1));

  return earlier.reduce((rules, entry) => ({ ...rules, ...entry.changes }), current);
}

module.exports = { PATHWAY_ELIGIBILITY, PREVIOUS_RULES, getEligibilityRules };
