/*
 * Countries where applications have not opened yet. People who choose one of them are told when
 * applications open and can leave an email or phone number to be told (see applicationInterest).
 * The application form, saved drafts and submissions are refused for these countries.
 *
 * Set APPLICATIONS_CLOSED_COUNTRIES on the server to change the list without a code change:
 *   APPLICATIONS_CLOSED_COUNTRIES=Zambia      (the default)
 *   APPLICATIONS_CLOSED_COUNTRIES=none        (every country open)
 * The website reads the list from GET /api/registrations/country-availability.
 */
const { COUNTRIES } = require("./administrativeLocations");

const DEFAULT_CLOSED = "Zambia";
// What applicants are told about when each country opens.
const OPENS_TEXT = {
  Zambia: "early 2027",
};

function getClosedCountries() {
  const raw = process.env.APPLICATIONS_CLOSED_COUNTRIES ?? DEFAULT_CLOSED;
  if (String(raw).trim().toLowerCase() === "none") return [];
  const requested = String(raw).split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  return COUNTRIES.filter((country) => requested.includes(country.toLowerCase()));
}

function isCountryOpen(country) {
  if (!country) return true;
  const key = String(country).trim().toLowerCase();
  return !getClosedCountries().some((item) => item.toLowerCase() === key);
}

function getCountryAvailability() {
  return {
    closedCountries: getClosedCountries().map((country) => ({
      country,
      opensText: OPENS_TEXT[country] || "later",
    })),
  };
}

function buildClosedCountryMessage(country) {
  const opens = OPENS_TEXT[country] || "later";
  return `Applications for ${country} are not open yet. They are expected to open in ${opens}. You can leave your email or phone number on the website and we will tell you when they open.`;
}

module.exports = { getClosedCountries, isCountryOpen, getCountryAvailability, buildClosedCountryMessage };
