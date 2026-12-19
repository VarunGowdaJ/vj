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

function createPdf(booking) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 52 });
    const chunks = [];
    doc.on("data", chunk => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.fontSize(22).text("VJ PGs - Booking Confirmation", { align: "center" });
    doc.moveDown();
    doc.fontSize(12).text("Your booking has been recorded. Keep this confirmation for your reference.");
    doc.moveDown();
    doc.fontSize(13).text("Booking details", { underline: true });
    doc.moveDown(0.5);
    for (const [label, value] of [
      ["Booking ID", booking.bookingId],
      ["Student", booking.name],
      ["Phone", booking.phone],
      ["Email", booking.email],
      ["College", booking.college],
      ["PG booked", booking.pgName],
      ["Sharing", booking.sharing],
      ["Booking date", booking.createdAt]
    ]) doc.fontSize(11).text(`${label}: ${value}`);
    doc.moveDown();
    doc.fontSize(15).fillColor("#15803d").text("Your VJ PGs coupon");
    doc.fontSize(20).fillColor("#111827").text(booking.couponCode);
    doc.moveDown(0.5);
    doc.fontSize(12).fillColor("#111827")
      .text("Discount: ₹500 off the SECOND MONTH'S RENT ONLY.")
      .text(`Validity: This coupon is valid only at the PG booked: ${booking.pgName}.`)
      .text("The coupon is unique to this booking, non-transferable, and can be redeemed once. Show this PDF to the PG owner when paying the second month's rent.");
    doc.moveDown();
    doc.fontSize(9).fillColor("#6b7280").text("VJ PGs | Booking confirmation", { align: "center" });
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
      couponCode = `VJ500-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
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
    return res.status(200).json({ confirmed: true, bookingId, couponCode });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Unable to create booking." });
  }
}
