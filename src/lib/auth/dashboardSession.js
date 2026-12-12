import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DATA_DIR } from "@/lib/dataDir";
import { getSettings } from "@/lib/localDb";

const DEFAULT_PASSWORD = "123456";
const DEFAULT_SESSION_MAX_AGE_SEC = 7 * 24 * 60 * 60; // 7 days
const parsedSessionMaxAge = Number(process.env.SESSION_MAX_AGE_SEC);
const SESSION_MAX_AGE_SEC = Number.isFinite(parsedSessionMaxAge) && parsedSessionMaxAge >= 60
  ? Math.floor(parsedSessionMaxAge)
  : DEFAULT_SESSION_MAX_AGE_SEC;
const SLIDING_REFRESH_THRESHOLD_SEC = Math.floor(SESSION_MAX_AGE_SEC / 2);

function loadJwtSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const file = path.join(DATA_DIR, "jwt-secret");
  try {
    const existing = fs.readFileSync(file, "utf8").trim();
    if (existing) return existing;
  } catch {}
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const generated = crypto.randomBytes(32).toString("hex");
  try {
    // Exclusive create prevents concurrent Next.js bundles from overwriting each other's secret.
    fs.writeFileSync(file, generated, { mode: 0o600, flag: "wx" });
    return generated;
  } catch (e) {
    if (e?.code === "EEXIST") {
      return fs.readFileSync(file, "utf8").trim();
    }
    throw e;
  }
}

function getSecretKey() {
  if (!globalThis._dashboardJwtSecret) {
    globalThis._dashboardJwtSecret = new TextEncoder().encode(loadJwtSecret());
  }
  return globalThis._dashboardJwtSecret;
}

export function shouldUseSecureCookie(request) {
  const forceSecureCookie = process.env.AUTH_COOKIE_SECURE === "true";
  const forwardedProto = request?.headers?.get?.("x-forwarded-proto");
  const firstProto = forwardedProto ? String(forwardedProto).split(",")[0].trim().toLowerCase() : "";
  const isHttpsRequest = firstProto === "https";
  return forceSecureCookie || isHttpsRequest;
}

export async function createDashboardAuthToken(claims = {}) {
  return new SignJWT({ authenticated: true, ...claims })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SEC}s`)
    .sign(getSecretKey());
}

export async function verifyDashboardAuthToken(token) {
  if (!token) return false;
  try {
    await jwtVerify(token, getSecretKey());
    return true;
  } catch {
    return false;
  }
}

export async function getDashboardAuthSession(token) {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getSecretKey());
    return payload;
  } catch {
    return null;
  }
}

export async function refreshDashboardAuthCookieIfNeeded(response, token, request) {
  if (!token || !response?.cookies?.set) return;
  const payload = await getDashboardAuthSession(token);
  if (!payload || typeof payload.exp !== "number") return;
  const remainingSec = payload.exp - Math.floor(Date.now() / 1000);
  if (remainingSec > SLIDING_REFRESH_THRESHOLD_SEC) return;

  const { iat: _iat, exp: _exp, nbf: _nbf, jti: _jti, ...claims } = payload;
  const freshToken = await createDashboardAuthToken(claims);
  response.cookies.set("auth_token", freshToken, {
    httpOnly: true,
    secure: shouldUseSecureCookie(request),
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC,
  });
}

export async function setDashboardAuthCookie(cookieStore, request, claims = {}) {
  const token = await createDashboardAuthToken(claims);
  cookieStore.set("auth_token", token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(request),
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC,
  });
}

export function clearDashboardAuthCookie(cookieStore) {
  cookieStore.delete("auth_token");
}

// Verify the current dashboard password (re-auth for sensitive actions).
export async function verifyDashboardPassword(password) {
  if (typeof password !== "string" || !password) return false;
  const settings = await getSettings();
  const storedHash = settings?.password;
  if (storedHash) return bcrypt.compare(password, storedHash);
  const initialPassword = process.env.INITIAL_PASSWORD || DEFAULT_PASSWORD;
  return password === initialPassword;
}
