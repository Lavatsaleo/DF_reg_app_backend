/*
 * Email address checks shared with the website (frontend/src/utils/emailCheck.js: keep the two in
 * step). The server refuses addresses that are not real email addresses; the "did you mean
 * gmail.com?" suggestion is only offered on the website, because the applicant may confirm an
 * unusual address is correct.
 */
// Providers applicants commonly use. An address at one of these is never "corrected".
const COMMON_DOMAINS = [
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "ymail.com", "rocketmail.com",
  "hotmail.com", "hotmail.co.uk", "outlook.com", "live.com", "msn.com", "icloud.com", "me.com",
  "aol.com", "mail.com", "gmx.com", "protonmail.com", "proton.me", "zoho.com", "yandex.com",
];
const PROVIDER_NAMES = ["gmail", "yahoo", "hotmail", "outlook", "icloud", "ymail", "live", "aol"];
const EXAMPLE_DOMAINS = ["example.com", "example.org", "example.net"];

const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

function cleanEmail(value) {
  return String(value ?? "").trim();
}

// A sentence saying what is wrong with the address, or "" when it is a valid email address.
function getEmailProblem(value) {
  const email = cleanEmail(value);
  if (!email) return "Enter your email address.";
  if (email.length > 254) return "This email address is too long. Check it and try again.";
  if (/\s/.test(email)) return "Remove the spaces from your email address.";
  if (email.includes(",")) return "Email addresses use a full stop (.), not a comma (,).";
  const atCount = (email.match(/@/g) || []).length;
  if (atCount === 0) return "Your email address needs an @ sign, like name@gmail.com.";
  if (atCount > 1) return "Your email address can only have one @ sign.";

  const [local, domain] = email.split("@");
  if (!local) return "Enter the part of your email address before the @ sign.";
  if (!domain) return "Enter the part of your email address after the @ sign, like gmail.com.";
  if (local.length > 64) return "The part before the @ sign is too long. Check your email address.";
  if (local.includes("..") || domain.includes("..")) return "Your email address has two full stops together (..). Remove one.";
  if (local.startsWith(".") || local.endsWith(".")) return "The part before the @ sign cannot start or end with a full stop.";
  if (!LOCAL_PART.test(local)) return "The part before the @ sign has a character that email addresses cannot use.";
  if (!domain.includes(".")) {
    return PROVIDER_NAMES.includes(domain.toLowerCase())
      ? `Add the end of your email address, for example @${domain.toLowerCase()}.com.`
      : "The part after the @ sign must end with something like .com, .co.ke or .org.";
  }
  const labels = domain.split(".");
  if (labels.some((label) => !DOMAIN_LABEL.test(label))) return "The part after the @ sign is not written correctly. Check it, for example gmail.com.";
  if (!/^[A-Za-z]{2,}$/.test(labels[labels.length - 1])) return "The part after the @ sign must end with something like .com, .co.ke or .org.";
  if (EXAMPLE_DOMAINS.includes(domain.toLowerCase())) return "That is the example address. Enter your own email address.";
  return "";
}

function isValidEmailAddress(value) {
  return !getEmailProblem(value);
}

// Letters added, removed, changed or swapped to turn one word into the other ("gmial" -> "gmail" is 1).
function editDistance(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
      }
    }
  }
  return rows[a.length][b.length];
}

// The corrected address when the domain looks like a typing mistake for a common provider, else null.
function suggestEmailFix(value) {
  const email = cleanEmail(value);
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1).toLowerCase();
  if (!domain || COMMON_DOMAINS.includes(domain)) return null;

  // "name@gmail" -> "name@gmail.com"
  if (PROVIDER_NAMES.includes(domain)) return `${local}@${domain}.com`;

  let best = null;
  let bestDistance = Infinity;
  for (const known of COMMON_DOMAINS) {
    const distance = editDistance(domain, known);
    if (distance < bestDistance) {
      best = known;
      bestDistance = distance;
    }
  }
  // Short domains only allow one slip, so real domains like "aon.com" are not "corrected" too eagerly.
  const allowed = domain.length <= 8 ? 1 : 2;
  if (best && bestDistance > 0 && bestDistance <= allowed) return `${local}@${best}`;

  // A common provider with a mistyped ending: "gmail.con", "yahoo.cm", "outlook.comm".
  const [name, ...rest] = domain.split(".");
  const ending = rest.join(".");
  if (PROVIDER_NAMES.includes(name) && ["con", "cm", "om", "co", "cmo", "comm", "vom", "xom", "c", "cpm", "coom"].includes(ending)) {
    return `${local}@${name}.com`;
  }
  return null;
}

module.exports = { cleanEmail, getEmailProblem, isValidEmailAddress, suggestEmailFix };
