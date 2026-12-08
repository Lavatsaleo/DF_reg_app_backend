/*
 * "Tell me when applications open": people in a country that is not open yet (see
 * data/countryAvailability) leave an email address or phone number. Staff download the list to
 * contact them when applications open. Country admins see only their own country.
 */
const prisma = require("../config/prisma");
const { COUNTRIES } = require("../data/administrativeLocations");
const { getCountryAvailability, isCountryOpen } = require("../data/countryAvailability");
const { normalizeEmail, normalizeContactNumber } = require("../utils/normalizers");
const { getRequestedApplicantCountryFilter } = require("../utils/countryAccess");

const PATHWAYS = ["PHYSICAL_ACADEMY", "VIRTUAL_ACADEMY", "DIGITAL_ENTREPRENEURSHIP"];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const THANK_YOU =
  "Thank you. We will contact you when applications open in your country.";

function text(value, max) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function getCountryAvailabilityHandler(req, res) {
  res.set("Cache-Control", "no-store");
  return res.json({ success: true, ...getCountryAvailability() });
}

async function registerInterest(req, res) {
  try {
    const country = COUNTRIES.find((item) => item.toLowerCase() === text(req.body?.country, 60).toLowerCase());
    if (!country) {
      return res.status(400).json({ success: false, message: "Choose your country." });
    }
    if (isCountryOpen(country)) {
      return res.status(409).json({ success: false, message: `Applications for ${country} are open. You can apply now.` });
    }

    const email = text(req.body?.email, 254);
    const phone = text(req.body?.phone, 30);
    const fullName = text(req.body?.fullName, 120) || null;
    const pathway = PATHWAYS.includes(String(req.body?.pathway || "").toUpperCase())
      ? String(req.body.pathway).toUpperCase()
      : null;

    const errors = {};
    if (!email && !phone) errors.contact = "Enter an email address or a phone number.";
    if (email && !EMAIL_PATTERN.test(email)) errors.email = "Enter a valid email address, like name@example.com.";
    const phoneDigits = normalizeContactNumber(phone);
    if (phone && (!phoneDigits || phoneDigits.length < 9 || phoneDigits.length > 15)) {
      errors.phone = "Enter a valid phone number, for example 0971234567 or +260971234567.";
    }
    if (req.body?.consentToContact !== true) {
      errors.consent = "Tick the box to agree that we may contact you about Digital Futures.";
    }
    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: Object.values(errors)[0], errors });
    }

    const normalizedEmail = email ? normalizeEmail(email) : null;
    const normalizedPhone = phoneDigits || null;
    const data = {
      country,
      pathway,
      fullName,
      email: email || null,
      phone: phone || null,
      normalizedEmail,
      normalizedPhone,
      consentToContact: true,
    };

    // The same person leaving their details twice updates their entry instead of adding another.
    const existing = await prisma.applicationInterest.findFirst({
      where: {
        country,
        OR: [
          ...(normalizedEmail ? [{ normalizedEmail }] : []),
          ...(normalizedPhone ? [{ normalizedPhone }] : []),
        ],
      },
    });

    if (existing) {
      // Keep details already given if this time only one contact was entered.
      await prisma.applicationInterest.update({
        where: { id: existing.id },
        data: {
          ...data,
          fullName: fullName || existing.fullName,
          pathway: pathway || existing.pathway,
          email: data.email || existing.email,
          normalizedEmail: normalizedEmail || existing.normalizedEmail,
          phone: data.phone || existing.phone,
          normalizedPhone: normalizedPhone || existing.normalizedPhone,
        },
      }).catch(async (error) => {
        // The new email or phone already belongs to another entry: keep that one as it is.
        if (error.code !== "P2002") throw error;
      });
    } else {
      await prisma.applicationInterest.create({ data }).catch((error) => {
        // Sent twice at the same moment: the first one was saved.
        if (error.code !== "P2002") throw error;
      });
    }

    return res.status(201).json({ success: true, message: THANK_YOU });
  } catch (error) {
    console.error("Register interest failed:", error.message);
    return res.status(500).json({ success: false, message: "We could not save your details. Please try again." });
  }
}

// Staff: everyone waiting, newest first, limited to the user's country.
async function listInterest(req, res) {
  try {
    res.set("Cache-Control", "no-store");
    const where = getRequestedApplicantCountryFilter(req.user, req.query.country);
    const rows = await prisma.applicationInterest.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 5000,
      select: {
        id: true, country: true, pathway: true, fullName: true, email: true, phone: true,
        notifiedAt: true, createdAt: true,
      },
    });
    return res.json({
      success: true,
      count: rows.length,
      rows,
      ...getCountryAvailability(),
    });
  } catch (error) {
    if (error.statusCode || error.status) {
      return res.status(error.statusCode || error.status).json({ success: false, message: error.message });
    }
    console.error("List interest failed:", error.message);
    return res.status(500).json({ success: false, message: "Unable to load the waiting list." });
  }
}

module.exports = { getCountryAvailabilityHandler, registerInterest, listInterest };
