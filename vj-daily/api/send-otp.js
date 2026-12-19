import crypto from "crypto";

const redisUrl = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, "");
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

async function redisCommand(command, ...args) {
  if (!redisUrl || !redisToken) {
    throw new Error("Upstash Redis is not configured. Add UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN in Vercel.");
  }
  const path = [command, ...args].map((part) => encodeURIComponent(String(part))).join("/");
  const response = await fetch(`${redisUrl}/${path}`, {
    headers: { Authorization: `Bearer ${redisToken}` }
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || "Redis request failed");
  return data.result;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  if (!process.env.BREVO_API_KEY) {
    return res.status(500).json({ error: "BREVO_API_KEY is missing in Vercel environment variables" });
  }

  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address" });
  }

  const key = `vj:otp:${email}`;

  try {
    const existingRaw = await redisCommand("GET", key);
    if (existingRaw) {
      const existing = JSON.parse(existingRaw);
      if (existing.lastSentAt && Date.now() - existing.lastSentAt < 25000) {
        return res.status(429).json({ error: "Please wait a few seconds before requesting another OTP" });
      }
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    const hash = crypto.createHash("sha256").update(`${email}:${otp}`).digest("hex");
    const now = Date.now();

    const senderEmail = (process.env.BREVO_SENDER_EMAIL || "varungowdaj77@gmail.com").trim();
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

    await redisCommand("SET", key, JSON.stringify({
      hash,
      expiresAt: now + 5 * 60 * 1000,
      attempts: 0,
      lastSentAt: now
    }), "EX", 300);

    return res.status(200).json({ sent: true });
  } catch (err) {
    return res.status(500).json({ error: err?.message || "Unable to send OTP" });
  }
}
