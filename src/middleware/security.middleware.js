/*
 * HTTP hardening shared by every route: security headers, request rate limits,
 * log redaction for private links, and error responses that never expose internals.
 */

const isProduction = () => process.env.NODE_ENV === "production";

// The API only returns JSON, so it never needs to run scripts, load resources or be framed.
function securityHeaders(req, res, next) {
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-site");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  // Responses carry personal data and session details, so browsers and proxies must not keep them.
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  if (isProduction()) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
}

/*
 * Fixed-window rate limiter kept in memory. Enough for a single API instance; with several
 * instances behind a load balancer each keeps its own count, so limits become per instance.
 */
// A private address means the visitor's own address was not passed on by the proxy in front, so every
// visitor would share one set of rate limits (and one person could block codes for everyone).
const PRIVATE_ADDRESS = /^(?:::ffff:)?(?:10\.|127\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)|^(?:::1$|f[cd])/i;
let warnedAboutPrivateAddress = false;
function warnIfClientAddressMissing(req) {
  if (warnedAboutPrivateAddress || !isProduction() || !PRIVATE_ADDRESS.test(String(req.ip || ""))) return;
  warnedAboutPrivateAddress = true;
  console.warn("[rate-limit] Requests arrive from a private address, so visitors' own addresses are not reaching the API and they all share the same rate limits. Make the proxy in front of the site send X-Forwarded-For, or set TRUST_PROXY to the number of proxies.", { ip: req.ip });
}

function createRateLimiter({ name, windowMs, max, key = () => "", message }) {
  const hits = new Map();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [entryKey, entry] of hits) {
      if (entry.resetAt <= now) hits.delete(entryKey);
    }
  }, Math.min(windowMs, 60 * 1000));
  sweep.unref?.();

  function limiter(req, res, next) {
    // Local load testing only; limits always apply in production.
    if (process.env.DISABLE_RATE_LIMITS === "true" && !isProduction()) return next();
    warnIfClientAddressMissing(req);

    const now = Date.now();
    const entryKey = `${req.ip}|${key(req)}`;
    let entry = hits.get(entryKey);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(entryKey, entry);
    }
    entry.count += 1;

    if (entry.count > max) {
      const retryAfterSeconds = Math.ceil((entry.resetAt - now) / 1000);
      res.setHeader("Retry-After", String(retryAfterSeconds));
      console.warn(`[rate-limit] ${name} blocked`, { ip: req.ip });
      return res.status(429).json({
        success: false,
        message: message || "Too many requests. Please wait a few minutes and try again.",
      });
    }
    return next();
  }

  // Lets a handler clear the count, e.g. after a successful sign in.
  limiter.reset = (req) => hits.delete(`${req.ip}|${key(req)}`);
  return limiter;
}

const MINUTE = 60 * 1000;
const lowerCaseEmail = (req) => String(req.body?.email || "").trim().toLowerCase();
// What a code is for: the private invitation link, or the reference, phone or email typed in.
const codeSubject = (req) => String(req.params?.token || req.body?.identifier || "").trim().toLowerCase().slice(0, 200);

const rateLimits = {
  // Broad ceiling for any API call from one address.
  api: createRateLimiter({ name: "api", windowMs: 15 * MINUTE, max: 1500 }),
  // Per address and account, so one attacker can't guess passwords for a single staff member.
  login: createRateLimiter({
    name: "login",
    windowMs: 15 * MINUTE,
    max: 8,
    key: lowerCaseEmail,
    message: "Too many sign-in attempts. Please wait 15 minutes, or reset your password.",
  }),
  loginByAddress: createRateLimiter({ name: "login-ip", windowMs: 15 * MINUTE, max: 40 }),
  passwordReset: createRateLimiter({ name: "password-reset", windowMs: 60 * MINUTE, max: 6 }),
  // Admins sending set-password links to the people they manage.
  adminPasswordReset: createRateLimiter({ name: "admin-password-reset", windowMs: 60 * MINUTE, max: 40 }),
  bootstrap: createRateLimiter({ name: "bootstrap", windowMs: 60 * MINUTE, max: 5 }),
  // Public lookups by reference or phone number: limits guessing other people's details.
  publicLookup: createRateLimiter({
    name: "public-lookup",
    windowMs: 15 * MINUTE,
    max: 30,
    message: "Too many lookups. Please wait 15 minutes and try again.",
  }),
  // Codes are counted per person (address and details typed in), because many people share one
  // address on mobile networks and in cyber cafes. The code service also limits each application to
  // one code a minute and 5 an hour, and each code locks after 5 wrong guesses. The per-address
  // ceilings stop one connection trying many people's details.
  verificationCodeRequest: createRateLimiter({
    name: "verification-code-request",
    windowMs: 15 * MINUTE,
    max: 8,
    key: codeSubject,
    message: "Too many code requests. Please wait 15 minutes and try again.",
  }),
  verificationCodeRequestByAddress: createRateLimiter({
    name: "verification-code-request-ip",
    windowMs: 15 * MINUTE,
    max: 100,
    message: "Too many code requests from this internet connection. Please wait 15 minutes and try again.",
  }),
  verificationCodeVerify: createRateLimiter({
    name: "verification-code-verify",
    windowMs: 15 * MINUTE,
    max: 30,
    key: codeSubject,
    message: "Too many attempts. Please wait 15 minutes and try again.",
  }),
  verificationCodeVerifyByAddress: createRateLimiter({
    name: "verification-code-verify-ip",
    windowMs: 15 * MINUTE,
    max: 300,
    message: "Too many attempts from this internet connection. Please wait 15 minutes and try again.",
  }),
  draftSave: createRateLimiter({ name: "draft-save", windowMs: 15 * MINUTE, max: 300 }),
  // Country offices and cyber cafes submit for many applicants from one internet connection.
  applicationSubmit: createRateLimiter({
    name: "application-submit",
    windowMs: 60 * MINUTE,
    max: 40,
    message: "Too many applications have been sent from this internet connection in the last hour. Your answers are saved. Please wait a while and press Submit again.",
  }),
  contactRequest: createRateLimiter({ name: "contact-request", windowMs: 60 * MINUTE, max: 10 }),
  // "Tell me when applications open": one IP may be a training centre or cybercafe used by many people.
  interestSignup: createRateLimiter({ name: "interest-signup", windowMs: 60 * MINUTE, max: 30 }),
  // Private invitation links: generous enough for autosave, low enough to stop token guessing at scale.
  invitation: createRateLimiter({ name: "invitation", windowMs: 15 * MINUTE, max: 600 }),
  // The timed skills test saves each answer as it is given. Counted per test link, so candidates
  // sharing one internet connection (e.g. at a training centre) do not use up each other's limit.
  skillsTest: createRateLimiter({
    name: "skills-test",
    windowMs: 15 * MINUTE,
    max: 300,
    key: (req) => String(req.params?.token || "").slice(0, 128),
  }),
  upload: createRateLimiter({ name: "upload", windowMs: 60 * MINUTE, max: 40 }),
  // Read-only data API (R / RStudio): each page is up to 5,000 rows, so this allows large pulls.
  dataApi: createRateLimiter({
    name: "data-api",
    windowMs: 15 * MINUTE,
    max: 300,
    message: "Too many data requests. Please wait 15 minutes and try again.",
  }),
};

// Invitation and reset links carry secrets in the path; never write them to the logs.
function redactUrl(url) {
  return String(url || "")
    .replace(/(\/invite\/)[^/?#]+/g, "$1[redacted]")
    .replace(/(\/reset-password\/)[^/?#]+/g, "$1[redacted]")
    .replace(/([?&](?:token|code|state)=)[^&#]+/g, "$1[redacted]");
}

function notFound(req, res) {
  res.status(404).json({ success: false, message: "Route not found." });
}

// Last error handler: malformed JSON, oversized bodies and anything unexpected get a safe message.
// eslint-disable-next-line no-unused-vars
function errorHandler(error, req, res, next) {
  if (error?.type === "entity.parse.failed") {
    return res.status(400).json({ success: false, message: "The request body is not valid JSON." });
  }
  if (error?.type === "entity.too.large") {
    return res.status(413).json({ success: false, message: "The request is too large." });
  }
  if (error?.name === "MulterError") {
    return res.status(400).json({
      success: false,
      message: error.code === "LIMIT_FILE_SIZE"
        ? "A file is larger than 10 MB. Please upload a smaller file."
        : "The uploaded files could not be accepted.",
    });
  }
  if (error?.statusCode === 400 && error.expose) {
    return res.status(400).json({ success: false, message: error.message });
  }
  // Other client errors raised by Express itself (e.g. a malformed URL) stay 4xx, with a generic message.
  const clientStatus = Number(error?.status || error?.statusCode);
  if (clientStatus >= 400 && clientStatus < 500) {
    return res.status(clientStatus).json({ success: false, message: "The request could not be processed." });
  }

  console.error("Unhandled request error:", { method: req.method, url: redactUrl(req.originalUrl), error });
  return res.status(500).json({ success: false, message: "Something went wrong. Please try again." });
}

module.exports = {
  securityHeaders,
  createRateLimiter,
  rateLimits,
  redactUrl,
  notFound,
  errorHandler,
};
