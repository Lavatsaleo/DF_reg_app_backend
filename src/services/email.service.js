// SMTP acceptance is not the same as delivery into a participant's inbox.
// Store invitation status as SENT only when the SMTP server explicitly accepts it.
function getEmailFromAddress() {
  const fromName = process.env.SMTP_FROM_NAME || "Digital Futures Registration Portal";
  const fromEmail = process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER || "noreply@example.org";
  return `"${fromName}" <${fromEmail}>`;
}

function isSmtpConfigured() {
  return Boolean(process.env.SMTP_HOST && (process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER));
}

// Microsoft 365 OAuth2 (client credentials): the app signs in as itself with a client ID and
// secret, gets a short-lived token and presents it to SMTP as XOAUTH2. No user password, no MFA.
function isOAuth2Configured() {
  return String(process.env.SMTP_AUTH_TYPE || "").toLowerCase() === "oauth2";
}

let cachedToken = null; // { accessToken, expiresAt }

async function getOAuth2AccessToken() {
  if (cachedToken && cachedToken.expiresAt - Date.now() > 5 * 60 * 1000) {
    return cachedToken.accessToken;
  }

  const tenantId = process.env.SMTP_OAUTH_TENANT_ID;
  const clientId = process.env.SMTP_OAUTH_CLIENT_ID;
  const clientSecret = process.env.SMTP_OAUTH_CLIENT_SECRET;
  if (!tenantId || !clientId || !clientSecret) {
    throw Object.assign(
      new Error("SMTP OAuth2 needs SMTP_OAUTH_TENANT_ID, SMTP_OAUTH_CLIENT_ID and SMTP_OAUTH_CLIENT_SECRET."),
      { code: "EOAUTHCONFIG" }
    );
  }

  const response = await fetch(
    `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: clientSecret,
        scope: process.env.SMTP_OAUTH_SCOPE || "https://outlook.office365.com/.default",
      }),
      signal: AbortSignal.timeout(15000),
    }
  );
  const body = await response.json().catch(() => ({}));

  if (!response.ok || !body.access_token) {
    // Log the error code only: never the secret or the token.
    console.warn("[DIGITAL FUTURES EMAIL] OAuth2 token request failed", {
      status: response.status,
      error: body.error || null,
    });
    throw Object.assign(new Error("Could not get an OAuth2 token for SMTP."), {
      code: response.status >= 500 ? "ECONNECTION" : "EOAUTH",
    });
  }

  cachedToken = {
    accessToken: body.access_token,
    expiresAt: Date.now() + Number(body.expires_in || 3600) * 1000,
  };
  return cachedToken.accessToken;
}

async function buildAuth() {
  const user = process.env.SMTP_USER;
  if (isOAuth2Configured()) {
    if (!user) {
      throw Object.assign(new Error("SMTP OAuth2 needs SMTP_USER (the mailbox address)."), { code: "EOAUTHCONFIG" });
    }
    return { type: "OAuth2", user, accessToken: await getOAuth2AccessToken() };
  }
  return user ? { user, pass: process.env.SMTP_PASS } : undefined;
}

function isTransientSmtpFailure(error) {
  const responseCode = Number(error?.responseCode);
  if ([421, 450, 451, 452].includes(responseCode)) return true;

  return ["ECONNECTION", "ETIMEDOUT", "ESOCKET", "EAI_AGAIN"].includes(
    String(error?.code || "").toUpperCase()
  );
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function sendEmail({ to, subject, text, html }) {
  const recipient = String(to || "").trim();

  if (!recipient) {
    return {
      sent: false,
      skipped: true,
      reason: "No recipient email address was provided.",
    };
  }

  if (!isSmtpConfigured()) {
    console.warn("[DIGITAL FUTURES EMAIL] SMTP not configured; invitation was not sent.");
    // Do not log the email body: it contains a private one-time invitation URL.
    return {
      sent: false,
      skipped: true,
      reason: "SMTP is not configured. Set SMTP_HOST and SMTP_FROM_EMAIL (or SMTP_USER).",
    };
  }

  const nodemailer = require("nodemailer");
  const secure = String(process.env.SMTP_SECURE || "false").toLowerCase() === "true";
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure,
    // On port 587, refuse to send unless the server upgrades the connection to TLS (STARTTLS).
    // Set SMTP_REQUIRE_TLS=false only for a local test server without TLS.
    requireTLS: !secure && String(process.env.SMTP_REQUIRE_TLS || "true").toLowerCase() !== "false",
    tls: { minVersion: "TLSv1.2" },
    auth: await buildAuth(),
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000,
  });

  try {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const result = await transporter.sendMail({
          from: getEmailFromAddress(),
          to: recipient,
          subject,
          text,
          html,
        });
        const accepted = Array.isArray(result.accepted) ? result.accepted : [];
        const rejected = Array.isArray(result.rejected) ? result.rejected : [];

        // A message may have been processed without acceptance of its recipient.
        const recipientAccepted = accepted.some(
          (address) => String(address).toLowerCase() === recipient.toLowerCase()
        );

        if (!recipientAccepted || rejected.length > 0) {
          const reason = "The SMTP server did not accept the recipient address.";
          console.warn("[DIGITAL FUTURES EMAIL] SMTP recipient rejected", {
            messageId: result.messageId || null,
            acceptedCount: accepted.length,
            rejectedCount: rejected.length,
          });
          return { sent: false, skipped: false, reason };
        }

        console.info("[DIGITAL FUTURES EMAIL] SMTP accepted", {
          messageId: result.messageId || null,
          subject,
          recipientCount: accepted.length,
          attempts: attempt,
        });

        return {
          sent: true,
          skipped: false,
          reason: null,
          messageId: result.messageId || null,
        };
      } catch (error) {
        // A rejected token (535) should not be reused on the next email.
        if (Number(error?.responseCode) === 535) cachedToken = null;
        const transient = isTransientSmtpFailure(error);
        console.warn("[DIGITAL FUTURES EMAIL] SMTP sending error", {
          code: error.code || null,
          responseCode: error.responseCode || null,
          attempt,
          retrying: transient && attempt < 3,
        });

        if (!transient || attempt === 3) {
          throw error;
        }

        await sleep(attempt * 1500);
      }
    }

    return { sent: false, skipped: false, reason: "SMTP sending did not complete." };
  } finally {
    transporter.close();
  }
}

module.exports = { sendEmail, isSmtpConfigured };
