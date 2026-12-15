import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { keyAccessFromColumns, keyAccessToColumns } from "@/shared/utils/keyAccess.js";
import { KEY_ACCESS_UNRESTRICTED } from "@/shared/constants/keyAccess.js";
import { isKeyExpired, limitPeriodBounds } from "@/shared/utils/keyLimits.js";

function limitFromColumns(row) {
  if (!row.limitType || !(row.limitValue > 0)) return null;
  return { type: row.limitType, value: row.limitValue, reset: row.limitReset || "never" };
}

function limitToColumns(limit) {
  return limit ? [limit.type, limit.value, limit.reset] : [null, null, null];
}

function rowToKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    note: row.note || null,
    machineId: row.machineId,
    isActive: row.isActive === 1 || row.isActive === true,
    createdAt: row.createdAt,
    access: keyAccessFromColumns(row.accessRestricted, row.accessAllow),
    limit: limitFromColumns(row),
    expiresAt: row.expiresAt || null,
  };
}

export async function getApiKeys() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM apiKeys ORDER BY createdAt ASC`);
  return rows.map(rowToKey);
}

export async function getApiKeyById(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
  return rowToKey(row);
}

// Used by the /v1 handlers to read the presented key's access settings.
export async function getApiKeyByKey(key) {
  if (!key) return null;
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE key = ?`, [key]);
  return rowToKey(row);
}

export async function createApiKey(name, machineId, limits = {}, access = null) {
  if (!machineId) throw new Error("machineId is required");
  const db = await getAdapter();
  const { generateApiKeyWithMachine } = await import("@/shared/utils/apiKey");
  const result = generateApiKeyWithMachine(machineId);
  const resolvedAccess = access && typeof access === "object"
    ? { restricted: !!access.restricted, allow: Array.isArray(access.allow) ? access.allow : [] }
    : KEY_ACCESS_UNRESTRICTED;
  const apiKey = {
    id: uuidv4(),
    name,
    note: null,
    key: result.key,
    machineId,
    isActive: true,
    createdAt: new Date().toISOString(),
    access: resolvedAccess,
    limit: limits.limit || null,
    expiresAt: limits.expiresAt || null,
  };
  const cols = keyAccessToColumns(resolvedAccess);
  db.run(
    `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow, note, limitType, limitValue, limitReset, expiresAt) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [apiKey.id, apiKey.key, apiKey.name, apiKey.machineId, 1, apiKey.createdAt, cols.accessRestricted, cols.accessAllow, apiKey.note,
      ...limitToColumns(apiKey.limit), apiKey.expiresAt]
  );
  return apiKey;
}

export async function updateApiKey(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToKey(row), ...data };
    const cols = keyAccessToColumns(merged.access);
    db.run(
      `UPDATE apiKeys SET key = ?, name = ?, machineId = ?, isActive = ?, accessRestricted = ?, accessAllow = ?, note = ?, limitType = ?, limitValue = ?, limitReset = ?, expiresAt = ? WHERE id = ?`,
      [merged.key, merged.name, merged.machineId, merged.isActive ? 1 : 0, cols.accessRestricted, cols.accessAllow, merged.note || null,
        ...limitToColumns(merged.limit), merged.expiresAt || null, id]
    );
    result = rowToKey(db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]));
  });
  return result;
}

export async function deleteApiKey(id) {
  const db = await getAdapter();
  const res = db.run(`DELETE FROM apiKeys WHERE id = ?`, [id]);
  return (res?.changes ?? 0) > 0;
}

export async function validateApiKey(key) {
  const db = await getAdapter();
  const row = db.get(`SELECT isActive, expiresAt FROM apiKeys WHERE key = ?`, [key]);
  if (!row || isKeyExpired(row)) return false;
  return row.isActive === 1 || row.isActive === true;
}

/** Spend of `key` in its limit's current reset period: { cost, tokens, requests }. */
export async function getApiKeyPeriodUsage(key, reset, now = new Date()) {
  const db = await getAdapter();
  const { start } = limitPeriodBounds(reset, now);
  const row = db.get(
    `SELECT COUNT(*) AS requests, COALESCE(SUM(cost), 0) AS cost, COALESCE(SUM(promptTokens + completionTokens), 0) AS tokens
     FROM usageHistory WHERE apiKey = ?${start ? " AND timestamp >= ?" : ""}`,
    start ? [key, start.toISOString()] : [key]
  );
  return { requests: Number(row?.requests) || 0, cost: row?.cost || 0, tokens: row?.tokens || 0 };
}

const KEY_STATS_CACHE_TTL_MS = 15 * 1000;

/** Aggregate all-time request count and input/output token usage grouped by API key (15s cached). */
export async function getAllApiKeysUsageStats() {
  const cached = globalThis._apiKeyUsageStatsCache;
  if (cached && Date.now() - cached.ts < KEY_STATS_CACHE_TTL_MS) return cached.map;
  const db = await getAdapter();
  const rows = db.all(
    `SELECT apiKey,
            COUNT(*) AS requests,
            COALESCE(SUM(promptTokens), 0) AS promptTokens,
            COALESCE(SUM(completionTokens), 0) AS completionTokens
     FROM usageHistory
     WHERE apiKey IS NOT NULL AND apiKey != ''
     GROUP BY apiKey`
  );
  const map = new Map();
  for (const row of rows) {
    map.set(row.apiKey, {
      requests: Number(row.requests) || 0,
      promptTokens: Number(row.promptTokens) || 0,
      completionTokens: Number(row.completionTokens) || 0,
    });
  }
  globalThis._apiKeyUsageStatsCache = { ts: Date.now(), map };
  return map;
}

const SPAM_WINDOW_MS = 60 * 1000;
const SPAM_RPM_THRESHOLD = 25;

if (!globalThis._apiKeyIpRateWindow) {
  globalThis._apiKeyIpRateWindow = new Map(); // `${apiKeyId}|${ip}` -> number[] timestamps
}

function trackIpRate(apiKeyId, ip, count = 1) {
  if (!apiKeyId || !ip || count <= 0) return;
  const key = `${apiKeyId}|${ip}`;
  const now = Date.now();
  const cutoff = now - SPAM_WINDOW_MS;
  const arr = (globalThis._apiKeyIpRateWindow.get(key) || []).filter((ts) => ts >= cutoff);
  for (let i = 0; i < Math.min(count, 10); i++) arr.push(now);
  globalThis._apiKeyIpRateWindow.set(key, arr);
  if (arr.length >= SPAM_RPM_THRESHOLD) {
    import("@/lib/alerts/alertManager.js")
      .then(({ recordAndDispatchAlert }) =>
        recordAndDispatchAlert({
          type: "spam",
          severity: "warning",
          title: "API Key Spam Detected",
          message: `IP ${ip} reached ${arr.length} req/min on API key ${apiKeyId}.`,
          dedupeKey: `spam:${apiKeyId}:${ip}`,
          meta: { IP: ip, RPM: `${arr.length}/min`, KeyID: apiKeyId },
        })
      )
      .catch(() => {});
  }
}

/** Get live 60s RPM & spam status for an API key (and per IP). */
export function getApiKeySpamSummary(apiKeyId) {
  const now = Date.now();
  const cutoff = now - SPAM_WINDOW_MS;
  const prefix = `${apiKeyId}|`;
  const ipRpmMap = {};
  const spamIps = [];
  let maxRpm = 0;

  for (const [k, timestamps] of globalThis._apiKeyIpRateWindow.entries()) {
    if (!k.startsWith(prefix)) continue;
    const active = timestamps.filter((ts) => ts >= cutoff);
    if (active.length === 0) {
      globalThis._apiKeyIpRateWindow.delete(k);
      continue;
    }
    globalThis._apiKeyIpRateWindow.set(k, active);
    const ip = k.slice(prefix.length);
    const rpm = active.length;
    ipRpmMap[ip] = rpm;
    if (rpm > maxRpm) maxRpm = rpm;
    if (rpm >= SPAM_RPM_THRESHOLD) spamIps.push(ip);
  }

  return {
    ipRpmMap,
    maxRpm,
    spamIps,
    isSpam: spamIps.length > 0,
    threshold: SPAM_RPM_THRESHOLD,
  };
}

/** Batch summary of recorded & blocked IP counts per apiKeyId (fast single query). */
export async function getAllApiKeysIpSummary() {
  const db = await getAdapter();
  const rows = db.all(
    `SELECT apiKeyId,
            COUNT(*) AS ipCount,
            SUM(CASE WHEN isBlocked = 1 THEN 1 ELSE 0 END) AS blockedCount
     FROM apiKeyIpActivity
     GROUP BY apiKeyId`
  );
  const map = new Map();
  for (const r of rows) {
    map.set(r.apiKeyId, {
      ipCount: Number(r.ipCount) || 0,
      blockedIpCount: Number(r.blockedCount) || 0,
    });
  }
  return map;
}

/** Batch daily spend (cost & tokens & requests today) grouped by API key (15s cached). */
export async function getAllApiKeysDailySpend(now = new Date()) {
  const cached = globalThis._apiKeyDailySpendCache;
  if (cached && Date.now() - cached.ts < KEY_STATS_CACHE_TTL_MS) return cached.map;
  const db = await getAdapter();
  const { start } = limitPeriodBounds("daily", now);
  const rows = db.all(
    `SELECT apiKey,
            COUNT(*) AS requests,
            COALESCE(SUM(cost), 0) AS cost,
            COALESCE(SUM(promptTokens + completionTokens), 0) AS tokens
     FROM usageHistory
     WHERE apiKey IS NOT NULL AND apiKey != '' AND timestamp >= ?
     GROUP BY apiKey`,
    [start.toISOString()]
  );
  const map = new Map();
  for (const r of rows) {
    map.set(r.apiKey, {
      requests: Number(r.requests) || 0,
      cost: Number(r.cost) || 0,
      tokens: Number(r.tokens) || 0,
    });
  }
  globalThis._apiKeyDailySpendCache = { ts: Date.now(), map };
  return map;
}

/** Check whether a specific IP is blocked for the given API key ID. */
export async function isIpBlockedForKey(apiKeyId, ip) {
  if (!apiKeyId || !ip) return false;
  const db = await getAdapter();
  const row = db.get(
    `SELECT isBlocked FROM apiKeyIpActivity WHERE apiKeyId = ? AND ip = ?`,
    [apiKeyId, String(ip).trim()]
  );
  return row?.isBlocked === 1 || row?.isBlocked === true;
}

/** Record/increment IP activity (requests, tokens, model, userAgent) for an API key. */
export async function recordApiKeyIpActivity({
  apiKeyId,
  ip,
  requestsDelta = 1,
  promptTokens = 0,
  completionTokens = 0,
  model = null,
  userAgent = null,
}) {
  if (!apiKeyId || !ip) return;
  const cleanIp = String(ip).trim();
  if (!cleanIp) return;
  if (requestsDelta > 0) trackIpRate(apiKeyId, cleanIp, Number(requestsDelta) || 1);
  const db = await getAdapter();
  const now = new Date().toISOString();
  const ua = userAgent ? String(userAgent).slice(0, 300) : null;
  const mdl = model ? String(model).slice(0, 160) : null;
  db.run(
    `INSERT INTO apiKeyIpActivity(apiKeyId, ip, requests, promptTokens, completionTokens, lastModel, lastUserAgent, lastSeenAt, isBlocked)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(apiKeyId, ip) DO UPDATE SET
       requests = apiKeyIpActivity.requests + excluded.requests,
       promptTokens = apiKeyIpActivity.promptTokens + excluded.promptTokens,
       completionTokens = apiKeyIpActivity.completionTokens + excluded.completionTokens,
       lastModel = COALESCE(excluded.lastModel, apiKeyIpActivity.lastModel),
       lastUserAgent = COALESCE(excluded.lastUserAgent, apiKeyIpActivity.lastUserAgent),
       lastSeenAt = excluded.lastSeenAt`,
    [
      apiKeyId,
      cleanIp,
      Math.max(0, Number(requestsDelta) || 0),
      Math.max(0, Number(promptTokens) || 0),
      Math.max(0, Number(completionTokens) || 0),
      mdl,
      ua,
      now,
    ]
  );
}

/** Add token usage to an IP activity row by raw API key string. */
export async function recordApiKeyIpTokensByKey({ apiKey, ip, promptTokens = 0, completionTokens = 0, model = null, userAgent = null }) {
  if (!apiKey || !ip) return;
  const rec = await getApiKeyByKey(apiKey);
  if (!rec) return;
  await recordApiKeyIpActivity({
    apiKeyId: rec.id,
    ip,
    requestsDelta: 0,
    promptTokens,
    completionTokens,
    model,
    userAgent,
  });
}

/** List all recorded/blocked IPs for an API key, newest first. */
export async function getApiKeyIpActivities(apiKeyId) {
  if (!apiKeyId) return [];
  const db = await getAdapter();
  const rows = db.all(
    `SELECT apiKeyId, ip, requests, promptTokens, completionTokens, lastModel, lastUserAgent, lastSeenAt, isBlocked, blockedAt
     FROM apiKeyIpActivity
     WHERE apiKeyId = ?
     ORDER BY isBlocked DESC, lastSeenAt DESC`,
    [apiKeyId]
  );
  return rows.map((r) => ({
    ip: r.ip,
    requests: Number(r.requests) || 0,
    promptTokens: Number(r.promptTokens) || 0,
    completionTokens: Number(r.completionTokens) || 0,
    lastModel: r.lastModel || null,
    lastUserAgent: r.lastUserAgent || null,
    lastSeenAt: r.lastSeenAt || null,
    isBlocked: r.isBlocked === 1 || r.isBlocked === true,
    blockedAt: r.blockedAt || null,
  }));
}

/** Block or unblock an IP for an API key (creates row if IP hasn't been seen yet). */
export async function setApiKeyIpBlocked(apiKeyId, ip, blocked) {
  if (!apiKeyId || !ip) return null;
  const cleanIp = String(ip).trim();
  if (!cleanIp) return null;
  const db = await getAdapter();
  const isBlocked = blocked ? 1 : 0;
  const blockedAt = blocked ? new Date().toISOString() : null;
  db.run(
    `INSERT INTO apiKeyIpActivity(apiKeyId, ip, requests, promptTokens, completionTokens, lastSeenAt, isBlocked, blockedAt)
     VALUES(?, ?, 0, 0, 0, NULL, ?, ?)
     ON CONFLICT(apiKeyId, ip) DO UPDATE SET
       isBlocked = excluded.isBlocked,
       blockedAt = excluded.blockedAt`,
    [apiKeyId, cleanIp, isBlocked, blockedAt]
  );
  return getApiKeyIpActivities(apiKeyId);
}

/** Delete an IP activity row for an API key. */
export async function deleteApiKeyIpActivity(apiKeyId, ip) {
  if (!apiKeyId || !ip) return false;
  const db = await getAdapter();
  const res = db.run(
    `DELETE FROM apiKeyIpActivity WHERE apiKeyId = ? AND ip = ?`,
    [apiKeyId, String(ip).trim()]
  );
  return (res?.changes ?? 0) > 0;
}
