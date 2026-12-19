import crypto from "crypto";
import PDFDocument from "pdfkit";

const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

async function redisCommand(command, ...args) {
  if (!redisUrl || !redisToken) throw new Error("Upstash Redis credentials are missing in Vercel.");
  const path = [command, ...args].map((part) => encodeURIComponent(String(part))).join("/");
  const response = await fetch(`${redisUrl}/${path}`, {
    headers: { Authorization: `Bearer ${redisToken}` }
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || "Redis request failed");
  return data.result;
}

const GOOGLE_FORM_RESPONSE_URL = "https://docs.google.com/forms/d/e/1FAIpQLSd1WftndEA-bPzA48jZDusycsYDLkg7r691c3EEkYEEbxzpZw/formResponse";

async function submitBookingToGoogleForm(booking) {
  const formPageUrl = GOOGLE_FORM_RESPONSE_URL.replace(/formResponse$/, "viewform");
  const pageResponse = await fetch(formPageUrl, {
    headers: {
      "user-agent": "Mozilla/5.0 (compatible; VJ-PGs-Booking/1.0)",
      "accept": "text/html"
    },
    redirect: "follow"
  });
  const formHtml = await pageResponse.text();
  if (!pageResponse.ok) {
    throw new Error(`Could not load Google Form: HTTP ${pageResponse.status}. ${formHtml.slice(0, 250)}`);
  }

  // Google Forms includes a per-session fbzx token in the live form page.
  // Fetching it before POSTing is more reliable than sending entry IDs alone.
  const fbzxMatch = formHtml.match(/name=["']fbzx["'][^>]*value=["']([^"']+)["']/i)
    || formHtml.match(/value=["']([^"']+)["'][^>]*name=["']fbzx["']/i);
  if (!fbzxMatch) {
    throw new Error("Google Form did not provide its fbzx session token. Check that the form accepts public responses.");
  }

  const fields = new URLSearchParams({
    "entry.2101421614": booking.bookingId,
    "entry.1448534006": booking.name,
    "entry.717248523": booking.phone,
    "entry.1770871971": booking.email,
    "entry.1884871056": booking.college,
    "entry.1206204842": booking.pgName,
    "entry.1751234549": booking.sharing,
    "entry.414264091": booking.couponCode,
    "entry.311621225": String(booking.discountAmount),
    "fvv": "1",
    "fbzx": fbzxMatch[1],
    "pageHistory": "0"
  });

  const response = await fetch(GOOGLE_FORM_RESPONSE_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "origin": "https://docs.google.com",
      "referer": formPageUrl,
      "user-agent": "Mozilla/5.0 (compatible; VJ-PGs-Booking/1.0)"
    },
    body: fields.toString(),
    redirect: "follow"
  });
  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`Google Form submission failed: HTTP ${response.status}. ${responseText.slice(0, 350)}`);
  }
  if (/formResponse|viewform/i.test(response.url) && /formResponse/i.test(response.url)) {
    return { submitted: true, httpStatus: response.status, finalUrl: response.url };
  }
  if (/Google Forms|Your response has been recorded|Submit another response/i.test(responseText)) {
    return { submitted: true, httpStatus: response.status, finalUrl: response.url };
  }
  return {
    submitted: false,
    error: `Google Forms returned HTTP ${response.status}, but the response page could not be verified (final URL: ${response.url}).`
  };
}

function createPdf(booking) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48, bufferPages: true });
    const chunks = [];
    doc.on("data", chunk => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const navy = "#174A78";
    const blue = "#0877C9";
    const green = "#15803D";
    const ink = "#17212B";
    const muted = "#64748B";
    const pale = "#F3F6FA";
    const gold = "#F4B323";
    const left = 48;
    const right = 547;
    const width = right - left;

    const safe = (value) => String(value ?? "—").replace(/[\\r\\n]+/g, " ").trim() || "—";
    const date = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric"
    }).format(new Date(booking.createdAt));

    // Header wordmark and company descriptor
    doc.save();
    doc.fillColor("#F59E0B").moveTo(left + 4, 64).lineTo(left + 15, 35).lineTo(left + 25, 64).closePath().fill();
    doc.fillColor("#E11D48").moveTo(left + 18, 64).lineTo(left + 29, 43).lineTo(left + 39, 64).closePath().fill();
    doc.fillColor("#0D9488").moveTo(left + 31, 64).lineTo(left + 42, 51).lineTo(left + 51, 64).closePath().fill();
    doc.font("Helvetica-Bold").fontSize(25).fillColor("#0F766E").text("VJ-PGs", left + 60, 43, { lineBreak: false });
    doc.font("Helvetica").fontSize(9).fillColor(muted).text("Student Housing & Brokerage", left + 60, 70);
    doc.font("Helvetica-Bold").fontSize(17).fillColor(navy).text("VJ-PGs", 390, 40, { width: 157, align: "right" });
    doc.font("Helvetica").fontSize(9).fillColor(muted).text("Student Housing & Brokerage", 360, 61, { width: 187, align: "right" });
    doc.restore();
    doc.moveTo(0, 100).lineTo(595, 100).lineWidth(4).strokeColor(blue).stroke();

    doc.font("Helvetica-Bold").fontSize(23).fillColor(ink).text("DISCOUNT TOKEN", left, 124);
    doc.font("Helvetica").fontSize(11).fillColor(green)
      .text("Flat Rs. 500 OFF on your SECOND MONTH only", left, 154);

    // Booking details table
    const rows = [
      ["TOKEN ID:", booking.couponCode],
      ["ISSUED DATE:", date],
      ["STUDENT NAME:", booking.name],
      ["PHONE NUMBER:", booking.phone],
      ["EMAIL ADDRESS:", booking.email],
      ["COLLEGE NAME:", booking.college],
      ["PG PROPERTY NAME:", booking.pgName],
      ["SHARING TYPE:", booking.sharing],
      ["DISCOUNT:", "Rs. 500 off the second month's rent only"]
    ];
    let y = 190;
    const rowH = 31;
    const labelW = 185;
    rows.forEach((row, index) => {
      doc.rect(left, y, width, rowH)
        .fillAndStroke(index % 2 === 0 ? pale : "#FFFFFF", "#AAB3BD");
      doc.moveTo(left + labelW, y).lineTo(left + labelW, y + rowH).lineWidth(0.8).strokeColor("#AAB3BD").stroke();
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor(ink)
        .text(row[0], left + 10, y + 10, { width: labelW - 18, lineBreak: false });
      doc.font(index === 8 ? "Helvetica-Bold" : "Helvetica-Bold").fontSize(index === 8 ? 9.5 : 9)
        .fillColor(index === 8 ? green : ink)
        .text(safe(row[1]), left + labelW + 10, y + 9, { width: width - labelW - 18, height: rowH - 10, ellipsis: true });
      y += rowH;
    });

    // Action required callout
    y += 28;
    doc.roundedRect(left, y, width, 67, 2).fill("#FFF8E1");
    doc.rect(left, y, 5, 67).fill(gold);
    doc.font("Helvetica-Bold").fontSize(10).fillColor("#A85B13")
      .text("ACTION REQUIRED", left + 17, y + 12);
    doc.font("Helvetica").fontSize(9).fillColor("#8A5A16")
      .text("To claim your discount, take a physical printout of this token and submit it to the PG Owner when paying the second month's rent.", left + 17, y + 30, { width: width - 34, lineGap: 2 });

    y += 94;
    doc.font("Helvetica-Bold").fontSize(10).fillColor(ink).text("Terms & Conditions", left, y);
    y += 17;
    const terms = [
      "1. This token is valid only for bookings made through VJ-PGs; it is not valid for walk-ins.",
      "2. The Rs. 500 discount applies to the second month's rent only.",
      `3. This coupon is valid only at the PG property named above: ${safe(booking.pgName)}.`,
      "4. This token is unique to this booking, non-transferable, and can be redeemed once only.",
      "5. VJ-PGs may verify the booking and student's phone number. Invalid details void the discount."
    ];
    doc.font("Helvetica").fontSize(8.3).fillColor(muted);
    terms.forEach((term) => {
      doc.text(term, left, y, { width, lineGap: 2 });
      y = doc.y + 5;
    });

    // Footer
    doc.moveTo(left, 760).lineTo(right, 760).lineWidth(0.8).strokeColor("#9CA3AF").stroke();
    doc.font("Helvetica").fontSize(8).fillColor(muted)
      .text("VJ-PGs | WhatsApp: 97410 10710 | vjpgs.official@gmail.com", left, 770, { width, align: "left" });

    doc.end();
  });
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!process.env.BREVO_API_KEY) return res.status(500).json({ error: "BREVO_API_KEY is missing in Vercel." });

  const body = req.body || {};
  const email = String(body.email || "").trim().toLowerCase();
  const token = String(body.verificationToken || "");
  const name = String(body.name || "").trim();
  const phone = String(body.phone || "").trim();
  const college = String(body.college || "").trim();
  const pgName = String(body.pgName || "").trim();
  const sharing = String(body.sharing || "").trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^[0-9]{10}$/.test(phone) ||
      !name || !college || !pgName || !sharing || !/^[a-f0-9]{64}$/.test(token)) {
    return res.status(400).json({ error: "Please complete all booking fields and verify your email." });
  }

  try {
    const tokenKey = `vj:verified:${crypto.createHash("sha256").update(token).digest("hex")}`;
    const verifiedEmail = await redisCommand("GET", tokenKey);
    if (verifiedEmail !== email) return res.status(401).json({ error: "Email verification expired. Please verify your email again." });

    const bookingId = `VJ-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    let couponCode = "";
    let couponKey = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      couponCode = `VJ-${Array.from({ length: 6 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[crypto.randomInt(32)]).join("")}`;
      couponKey = `vj:coupon:${couponCode}`;
      const created = await redisCommand("SET", couponKey, "pending", "NX");
      if (created === "OK") break;
      couponCode = "";
    }
    if (!couponCode) throw new Error("Could not generate a unique coupon. Please retry.");

    const booking = {
      bookingId, couponCode, name, phone, college, email, pgName, sharing,
      discountAmount: 500, discountMonth: 2, validOnlyAtBookedPg: true,
      status: "confirmed", redeemed: false, createdAt: new Date().toISOString()
    };

    await redisCommand("SET", couponKey, JSON.stringify(booking));
    await redisCommand("SET", `vj:booking:${bookingId}`, JSON.stringify(booking));
    await redisCommand("DEL", tokenKey);

    // Submit the confirmed booking and generated coupon to the linked Google Form.
    // Coupon month and status are not form questions, so they are not included in this sheet row.
    let googleSheetsResult = { submitted: false, error: "Google Form submission was not attempted." };
    try {
      googleSheetsResult = await submitBookingToGoogleForm(booking);
      console.log("Google Forms booking submission result:", googleSheetsResult);
    } catch (formError) {
      googleSheetsResult = { submitted: false, error: formError?.message || String(formError) };
      console.error("Google Forms booking submission failed:", googleSheetsResult.error);
    }

    const pdf = await createPdf(booking);
    const senderEmail = (process.env.BREVO_SENDER_EMAIL || "varungowdaj77@gmail.com").trim();
    const mailResponse = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": process.env.BREVO_API_KEY.trim(),
        "content-type": "application/json",
        accept: "application/json"
      },
      body: JSON.stringify({
        sender: { name: "VJ PGs", email: senderEmail },
        to: [{ email, name }],
        subject: "Your VJ PGs booking confirmation and ₹500 coupon",
        htmlContent: `<div style="font-family:Arial,sans-serif;line-height:1.6"><h2>Booking confirmed!</h2><p>Hello ${name.replace(/[&<>"]/g, "")},</p><p>Your booking at <strong>${pgName.replace(/[&<>"]/g, "")}</strong> is confirmed.</p><p>Your unique coupon: <strong>${couponCode}</strong></p><p>Get ₹500 off the <strong>second month's rent only</strong>. This coupon is valid only at the PG you booked and can be used once. Your PDF confirmation is attached.</p></div>`,
        attachment: [{ name: `VJ-PGs-${bookingId}.pdf`, content: pdf.toString("base64") }]
      })
    });
    const mailText = await mailResponse.text();
    if (!mailResponse.ok) {
      return res.status(502).json({ error: "Booking was saved, but the confirmation email could not be sent. Contact VJ PGs with your booking ID.", bookingId, detail: mailText.slice(0, 250) });
    }
    return res.status(200).json({
      confirmed: true,
      bookingId,
      couponCode,
      emailSent: true,
      googleSheetsSubmitted: Boolean(googleSheetsResult.submitted),
      googleSheetsError: googleSheetsResult.submitted ? undefined : googleSheetsResult.error
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Unable to create booking." });
  }
}
