// In-memory per-provider rate-limit state, shared across Next.js chunks via
// globalThis (same pattern as the proxy AsyncLocalStorage singleton).
// When an upstream returns 429 with a Retry-After header, the reset time is
// recorded here so the dashboard can show "limit resets at HH:MM".

const SCOPE = "__providerLimitState";

function store() {
  if (!globalThis[SCOPE]) globalThis[SCOPE] = new Map();
  return globalThis[SCOPE];
}

function parseRetryAfterSeconds(retryAfter) {
  if (retryAfter === undefined || retryAfter === null || retryAfter === "") return null;
  const asNumber = Number(retryAfter);
  if (Number.isFinite(asNumber) && asNumber > 0) return asNumber;
  // HTTP-date form: "Wed, 21 Oct 2026 07:28:00 GMT"
  const asDate = Date.parse(String(retryAfter));
  if (Number.isFinite(asDate)) {
    const seconds = (asDate - Date.now()) / 1000;
    return seconds > 0 ? seconds : 0;
  }
  return null;
}

export function recordProviderLimitReset(provider, retryAfter, { status = 429 } = {}) {
  if (!provider) return null;
  const seconds = parseRetryAfterSeconds(retryAfter);
  if (seconds === null) return null;
  const now = Date.now();
  const entry = {
    provider,
    limited: true,
    status: Number(status) || 429,
    retryAfterSeconds: Math.round(seconds),
    resetsAt: new Date(now + seconds * 1000).toISOString(),
    recordedAt: new Date(now).toISOString(),
  };
  store().set(provider, entry);
  return entry;
}

export function getProviderLimitState(provider) {
  if (!provider) return null;
  const entry = store().get(provider) || null;
  if (!entry) return null;
  const resetsAtMs = Date.parse(entry.resetsAt);
  if (Number.isFinite(resetsAtMs) && resetsAtMs <= Date.now()) {
    return { ...entry, limited: false, expired: true };
  }
  return entry;
}

export function clearProviderLimitState(provider) {
  if (!provider) return false;
  return store().delete(provider);
}

// Per-bridge-server rate-limit state for OpenCode Combo smart routing (auto-skip limited bridges).
const BRIDGE_SCOPE = "__bridgeLimitState";

function bridgeStore() {
  if (!globalThis[BRIDGE_SCOPE]) globalThis[BRIDGE_SCOPE] = new Map();
  return globalThis[BRIDGE_SCOPE];
}

export function recordBridgeLimit(serverId, retryAfter, { resetsAt = null } = {}) {
  if (!serverId) return null;
  const now = Date.now();
  let resetMs = resetsAt ? Date.parse(resetsAt) : NaN;
  if (!Number.isFinite(resetMs)) {
    const secs = parseRetryAfterSeconds(retryAfter);
    const effectiveSecs = secs !== null && secs > 0 ? secs : 60;
    resetMs = now + effectiveSecs * 1000;
  }
  if (resetMs <= now) {
    bridgeStore().delete(serverId);
    return null;
  }
  const entry = {
    serverId,
    limited: true,
    resetsAt: new Date(resetMs).toISOString(),
    remainingSeconds: Math.max(1, Math.ceil((resetMs - now) / 1000)),
    recordedAt: new Date(now).toISOString(),
  };
  bridgeStore().set(serverId, entry);
  return entry;
}

export function getBridgeLimitState(serverId) {
  if (!serverId) return null;
  const entry = bridgeStore().get(serverId) || null;
  if (!entry) return null;
  const resetMs = Date.parse(entry.resetsAt);
  if (!Number.isFinite(resetMs) || resetMs <= Date.now()) {
    bridgeStore().delete(serverId);
    return null;
  }
  return {
    ...entry,
    remainingSeconds: Math.max(1, Math.ceil((resetMs - Date.now()) / 1000)),
  };
}

export function isBridgeLimited(serverId) {
  return Boolean(getBridgeLimitState(serverId)?.limited);
}

export function clearBridgeLimit(serverId) {
  if (!serverId) return false;
  return bridgeStore().delete(serverId);
}
