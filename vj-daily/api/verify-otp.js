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

  const email = String(req.body?.email || "").trim().toLowerCase();
  const code = String(req.body?.code || "").trim();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ verified: false, error: "Enter a valid email and 6-digit OTP" });
  }

  const key = `vj:otp:${email}`;

  try {
    const raw = await redisCommand("GET", key);
    if (!raw) {
      return res.status(400).json({ verified: false, error: "OTP expired. Request a new one." });
    }

    const record = JSON.parse(raw);
    const now = Date.now();

    if (!record.expiresAt || now > record.expiresAt) {
      await redisCommand("DEL", key);
      return res.status(400).json({ verified: false, error: "OTP expired. Request a new one." });
    }

    if (record.attempts >= 5) {
      await redisCommand("DEL", key);
      return res.status(429).json({ verified: false, error: "Too many attempts. Request a new OTP." });
    }

    const candidate = crypto.createHash("sha256").update(`${email}:${code}`).digest("hex");
    const a = Buffer.from(candidate, "utf8");
    const b = Buffer.from(record.hash, "utf8");
    const matches = a.length === b.length && crypto.timingSafeEqual(a, b);

    if (!matches) {
      record.attempts += 1;
      const ttlSeconds = Math.max(1, Math.ceil((record.expiresAt - now) / 1000));
      await redisCommand("SET", key, JSON.stringify(record), "EX", ttlSeconds);
      return res.status(400).json({ verified: false, error: "Incorrect OTP" });
    }

    await redisCommand("DEL", key);
    const verificationToken = crypto.randomBytes(32).toString("hex");
    await redisCommand("SET", `vj:verified:${crypto.createHash("sha256").update(verificationToken).digest("hex")}`, email, "EX", 900);
    return res.status(200).json({ verified: true, verificationToken });
  } catch (err) {
    return res.status(500).json({ verified: false, error: err?.message || "Unable to verify OTP" });
  }
}
