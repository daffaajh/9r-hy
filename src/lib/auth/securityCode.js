import crypto from "crypto";

const CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_VERIFY_ATTEMPTS = 5;

if (!globalThis._securityCodeChallenges) {
  globalThis._securityCodeChallenges = new Map();
}
const challenges = globalThis._securityCodeChallenges;

function cleanupExpired() {
  const now = Date.now();
  for (const [id, entry] of challenges.entries()) {
    if (entry.expiresAt <= now) challenges.delete(id);
  }
}

export function extractRequestIp(request) {
  const headers = request?.headers;
  if (!headers?.get) return "unknown";
  const cfIp = headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const xff = headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  const realIp = headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "127.0.0.1";
}

export function extractDeviceLog(request) {
  const ua = request?.headers?.get?.("user-agent") || "Unknown Device";
  const lang = request?.headers?.get?.("accept-language") || "";
  const host = request?.headers?.get?.("host") || "";
  return {
    userAgent: ua.slice(0, 300),
    acceptLanguage: lang.slice(0, 80),
    host: host.slice(0, 120),
  };
}

export function isValidDiscordWebhookUrl(url) {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    const allowedHosts = new Set([
      "discord.com",
      "ptb.discord.com",
      "canary.discord.com",
      "discordapp.com",
    ]);
    return allowedHosts.has(host) && parsed.pathname.startsWith("/api/webhooks/");
  } catch {
    return false;
  }
}

export function createSecurityChallenge({ ip, userAgent }) {
  cleanupExpired();
  const challengeId = crypto.randomBytes(24).toString("hex");
  const code = String(crypto.randomInt(100000, 1000000));
  const now = Date.now();
  challenges.set(challengeId, {
    code,
    ip,
    userAgent,
    attempts: 0,
    createdAt: now,
    expiresAt: now + CODE_TTL_MS,
  });
  return { challengeId, code, expiresInSec: Math.floor(CODE_TTL_MS / 1000) };
}

export function verifySecurityChallenge(challengeId, submittedCode) {
  cleanupExpired();
  if (!challengeId || !submittedCode) {
    return { ok: false, error: "Verification code is required" };
  }
  const entry = challenges.get(String(challengeId));
  if (!entry) {
    return { ok: false, error: "Verification code expired. Please sign in again." };
  }
  if (Date.now() > entry.expiresAt) {
    challenges.delete(challengeId);
    return { ok: false, error: "Verification code expired. Please sign in again." };
  }
  entry.attempts += 1;
  const cleanCode = String(submittedCode).trim();
  const a = Buffer.from(entry.code);
  const b = Buffer.from(cleanCode);
  const matched = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (matched) {
    challenges.delete(challengeId);
    return { ok: true };
  }
  if (entry.attempts >= MAX_VERIFY_ATTEMPTS) {
    challenges.delete(challengeId);
    return { ok: false, error: "Too many invalid attempts. Please sign in again." };
  }
  return {
    ok: false,
    error: `Invalid verification code (${MAX_VERIFY_ATTEMPTS - entry.attempts} attempt(s) left).`,
  };
}

export async function sendDiscordSecurityCode(webhookUrl, { code, ip, userAgent, host, isTest = false }) {
  if (!isValidDiscordWebhookUrl(webhookUrl)) {
    throw new Error("Invalid Discord Webhook URL (must start with https://discord.com/api/webhooks/)");
  }
  const nowStr = new Date().toISOString();
  const embed = {
    title: isTest ? "9Router Security Webhook Test" : "9Router Login Verification Code",
    color: isTest ? 0x22c55e : 0xf97316,
    fields: [
      {
        name: isTest ? "Test Code" : "Verification Code",
        value: `\`\`\`\n${code}\n\`\`\``,
        inline: false,
      },
      {
        name: "IP Address",
        value: `\`${ip || "unknown"}\``,
        inline: true,
      },
      {
        name: "Host",
        value: `\`${host || "unknown"}\``,
        inline: true,
      },
      {
        name: "Device / User-Agent Log",
        value: `\`${(userAgent || "Unknown Device").slice(0, 250)}\``,
        inline: false,
      },
    ],
    footer: {
      text: isTest
        ? "Webhook connection verified successfully."
        : "Valid for 5 minutes. Ignore if you did not attempt to sign in.",
    },
    timestamp: nowStr,
  };

  const res = await fetch(webhookUrl.trim(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "9Router Security",
      embeds: [embed],
    }),
    signal: AbortSignal.timeout(10000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Discord webhook failed (HTTP ${res.status})${errText ? `: ${errText.slice(0, 120)}` : ""}`);
  }
  return { ok: true };
}
