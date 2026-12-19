import crypto from "crypto";
import PDFDocument from "pdfkit";
import path from "path";
import { fileURLToPath } from "url";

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
    const here = path.dirname(fileURLToPath(import.meta.url));
    const fontDir = path.join(here, "../node_modules/dejavu-fonts-ttf/ttf");
    const regularFont = path.join(fontDir, "DejaVuSans.ttf");
    const boldFont = path.join(fontDir, "DejaVuSans-Bold.ttf");
    const doc = new PDFDocument({ size: "A4", margin: 42, bufferPages: true });
    const chunks = [];
    doc.on("data", chunk => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    // Embedded TrueType fonts prevent missing characters in PDF viewers.
    doc.registerFont("VJ-Regular", regularFont);
    doc.registerFont("VJ-Bold", boldFont);

    const navy = "#123B5D", blue = "#0877C9", green = "#167344";
    const ink = "#17212B", muted = "#5B6875", pale = "#F3F7FA", gold = "#F4B323";
    const left = 42, right = 553, width = right - left;
    const safe = value => String(value ?? "—").replace(/[\r\n]+/g, " ").trim() || "—";
    const date = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric"
    }).format(new Date(booking.createdAt));

    doc.rect(0, 0, 595.28, 112).fill("#F4F8FB");
    doc.fillColor("#F59E0B").moveTo(left + 2, 68).lineTo(left + 14, 37).lineTo(left + 26, 68).closePath().fill();
    doc.fillColor("#E11D48").moveTo(left + 19, 68).lineTo(left + 31, 45).lineTo(left + 43, 68).closePath().fill();
    doc.fillColor("#0D9488").moveTo(left + 36, 68).lineTo(left + 48, 52).lineTo(left + 59, 68).closePath().fill();
    doc.font("VJ-Bold").fontSize(25).fillColor("#0F766E").text("VJ-PGs", left + 68, 39, { lineBreak: false });
    doc.font("VJ-Regular").fontSize(9).fillColor(muted).text("Student Housing & Brokerage", left + 68, 70);
    doc.font("VJ-Bold").fontSize(15).fillColor(navy).text("BOOKING CONFIRMATION", 315, 43, { width: 238, align: "right" });
    doc.font("VJ-Regular").fontSize(9).fillColor(muted).text("Official discount coupon", 315, 67, { width: 238, align: "right" });
    doc.moveTo(left, 112).lineTo(right, 112).lineWidth(3).strokeColor(blue).stroke();

    let y = 132;
    doc.font("VJ-Bold").fontSize(19).fillColor(ink).text("Your booking is confirmed", left, y, { width });
    y = doc.y + 7;
    doc.font("VJ-Regular").fontSize(10).fillColor(green)
      .text("You are eligible for Rs. 500 off your second month's rent only.", left, y, { width });
    y = doc.y + 18;

    doc.roundedRect(left, y, width, 76, 8).fill("#EAF4FB").stroke("#C7DFEF");
    doc.font("VJ-Bold").fontSize(8).fillColor(muted).text("YOUR UNIQUE COUPON CODE", left + 16, y + 13);
    doc.font("VJ-Bold").fontSize(23).fillColor(navy).text(safe(booking.couponCode), left + 16, y + 30, { width: width - 32 });
    doc.font("VJ-Regular").fontSize(8).fillColor(muted).text("Keep this code safe. It is valid only at the PG property booked below.", left + 16, y + 58, { width: width - 32 });
    y += 96;

    doc.font("VJ-Bold").fontSize(12).fillColor(ink).text("Booking details", left, y);
    y = doc.y + 9;
    const rows = [
      ["Booking ID", booking.bookingId], ["Booking date", date],
      ["Student name", booking.name], ["Phone number", booking.phone],
      ["Email address", booking.email], ["College name", booking.college],
      ["PG property", booking.pgName], ["Sharing type", booking.sharing],
      ["Discount", "Rs. 500 off second month's rent only"]
    ];
    const labelW = 142, valueW = width - labelW - 22;
    rows.forEach((row, index) => {
      doc.font("VJ-Bold").fontSize(8.5);
      const labelH = doc.heightOfString(row[0], { width: labelW - 16, lineGap: 1 });
      doc.font("VJ-Regular").fontSize(8.5);
      const valueH = doc.heightOfString(safe(row[1]), { width: valueW, lineGap: 1 });
      const rowH = Math.max(27, Math.max(labelH, valueH) + 14);
      doc.roundedRect(left, y, width, rowH, 2).fill(index % 2 === 0 ? pale : "#FFFFFF").stroke("#D5DEE6");
      doc.font("VJ-Bold").fontSize(8.5).fillColor(ink).text(row[0], left + 10, y + 8, { width: labelW - 16, lineGap: 1 });
      doc.font("VJ-Regular").fontSize(8.5).fillColor(index === 8 ? green : ink)
        .text(safe(row[1]), left + labelW, y + 8, { width: valueW, lineGap: 1 });
      y += rowH;
    });

    y += 17;
    doc.roundedRect(left, y, width, 68, 5).fill("#FFF7E5").stroke("#F2D69A");
    doc.rect(left, y, 5, 68).fill(gold);
    doc.font("VJ-Bold").fontSize(9).fillColor("#8B5410").text("HOW TO REDEEM YOUR COUPON", left + 15, y + 10);
    doc.font("VJ-Regular").fontSize(8.2).fillColor("#74521B")
      .text("Show or submit a printed copy of this coupon to the PG owner when paying your second month's rent. The Rs. 500 discount applies to that month only.", left + 15, y + 27, { width: width - 30, lineGap: 2 });
    y += 86;

    doc.font("VJ-Bold").fontSize(10).fillColor(ink).text("Terms and conditions", left, y);
    y = doc.y + 7;
    const terms = [
      "1. This coupon is valid only for bookings made through VJ-PGs; it is not valid for walk-ins.",
      "2. The Rs. 500 discount applies to the second month's rent only.",
      "3. This coupon is valid only at the PG property named here: " + safe(booking.pgName) + ".",
      "4. This coupon is unique to this booking, non-transferable, and may be redeemed once only.",
      "5. VJ-PGs may verify the booking and student's phone number. Invalid details make the coupon void."
    ];
    doc.font("VJ-Regular").fontSize(7.7).fillColor(muted);
    for (const term of terms) {
      const h = doc.heightOfString(term, { width, lineGap: 1 });
      if (y + h > 744) { doc.addPage(); y = 48; }
      doc.text(term, left, y, { width, lineGap: 1 });
      y = doc.y + 5;
    }

    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.moveTo(left, 765).lineTo(right, 765).lineWidth(0.6).strokeColor("#B8C3CC").stroke();
      doc.font("VJ-Regular").fontSize(7).fillColor(muted)
        .text("VJ-PGs  |  WhatsApp: 97410 10710  |  vjpgs.official@gmail.com", left, 774, { width, lineBreak: false });
    }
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
