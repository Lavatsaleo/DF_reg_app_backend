/*
 * The course and training centre an academy applicant chose, saved as one line of text by the
 * website, e.g. "Software Development – Digital Bridge Institute (Lagos campus, Cappa-Oshodi)".
 * Reports split it into course, institution and training location.
 */
const MAX_LENGTH = 300;
const ACADEMY_PATHWAYS = ["PHYSICAL_ACADEMY", "VIRTUAL_ACADEMY"];

function cleanCourseChoice(value, pathway) {
  if (!ACADEMY_PATHWAYS.includes(pathway)) return null;
  const text = String(Array.isArray(value) ? value[0] ?? "" : value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LENGTH);
  return text || null;
}

// "Course – Institution (Place)". The institution may itself contain brackets, e.g. "… (NITA)",
// so the place is the last bracketed part at the end.
function parseCourseChoice(value) {
  const text = String(value || "").trim();
  if (!text) return { course: null, institution: null, location: null };

  const dash = text.search(/\s[–—-]\s/);
  const course = dash >= 0 ? text.slice(0, dash).trim() : text;
  let rest = dash >= 0 ? text.slice(dash + 3).trim() : "";
  let location = null;

  const place = rest.match(/\s*\(([^()]*)\)\s*$/);
  if (place) {
    location = place[1].trim() || null;
    rest = rest.slice(0, place.index).trim();
  }

  return { course: course || null, institution: rest || null, location };
}

module.exports = { cleanCourseChoice, parseCourseChoice, ACADEMY_PATHWAYS };
