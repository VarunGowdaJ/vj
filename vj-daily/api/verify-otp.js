import crypto from "crypto";

const otpStore = globalThis.__vjOtpStore || (globalThis.__vjOtpStore = new Map());

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const email = String(req.body?.email || "").trim().toLowerCase();
  const code = String(req.body?.code || "").trim();

  if (!email || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ verified: false, error: "Enter a valid 6-digit OTP" });
  }

  const record = otpStore.get(email);
  if (!record || Date.now() > record.expiresAt) {
    otpStore.delete(email);
    return res.status(400).json({ verified: false, error: "OTP expired. Request a new one." });
  }

  if (record.attempts >= 5) {
    otpStore.delete(email);
    return res.status(429).json({ verified: false, error: "Too many attempts. Request a new OTP." });
  }

  const candidate = crypto.createHash("sha256").update(`${email}:${code}`).digest("hex");
  const a = Buffer.from(candidate, "utf8");
  const b = Buffer.from(record.hash, "utf8");
  const matches = a.length === b.length && crypto.timingSafeEqual(a, b);

  if (!matches) {
    record.attempts += 1;
    return res.status(400).json({ verified: false, error: "Incorrect OTP" });
  }

  otpStore.delete(email);
  return res.status(200).json({ verified: true });
}
