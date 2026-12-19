import crypto from "crypto";

const otpStore = globalThis.__vjOtpStore || (globalThis.__vjOtpStore = new Map());

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  if (!process.env.BREVO_API_KEY) {
    return res.status(500).json({ error: "BREVO_API_KEY is missing in Vercel environment variables" });
  }

  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address" });
  }

  const existing = otpStore.get(email);
  if (existing && existing.lastSentAt && Date.now() - existing.lastSentAt < 25000) {
    return res.status(429).json({ error: "Please wait a few seconds before requesting another OTP" });
  }

  const otp = String(Math.floor(100000 + Math.random() * 900000));
  const hash = crypto.createHash("sha256").update(`${email}:${otp}`).digest("hex");

  otpStore.set(email, {
    hash,
    expiresAt: Date.now() + 5 * 60 * 1000,
    attempts: 0,
    lastSentAt: Date.now()
  });

  const senderEmail = (process.env.BREVO_SENDER_EMAIL || "varungowdaj77@gmail.com").trim();

  try {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": process.env.BREVO_API_KEY.trim(),
        "content-type": "application/json",
        accept: "application/json"
      },
      body: JSON.stringify({
        sender: { name: "VJ PGs", email: senderEmail },
        to: [{ email }],
        subject: "Your VJ PGs Booking OTP",
        htmlContent: `
          <div style="font-family:Inter,Arial,sans-serif;padding:20px;border:1px solid #e5e7eb;border-radius:12px;">
            <h2 style="margin:0 0 8px;">VJ PGs Verification Code</h2>
            <p style="margin:0 0 12px;color:#374151;">Use this OTP to verify your email and complete your PG slot booking near CIT:</p>
            <div style="font-size:28px;font-weight:800;letter-spacing:6px;padding:12px 16px;background:#f3f4f6;border-radius:8px;display:inline-block;">${otp}</div>
            <p style="margin:12px 0 0;font-size:12px;color:#6b7280;">Expires in 5 minutes.</p>
          </div>
        `
      })
    });

    const rawText = await r.text();
    let parsed = null;
    try { parsed = JSON.parse(rawText); } catch {}

    if (!r.ok) {
      return res.status(502).json({
        error: parsed?.message || `Brevo rejected request (HTTP ${r.status})`,
        detail: rawText.slice(0, 300)
      });
    }

    return res.status(200).json({ sent: true });
  } catch (err) {
    return res.status(500).json({ error: `Outbound fetch failed: ${err?.message || "unknown"}` });
  }
}
