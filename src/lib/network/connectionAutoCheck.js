import { getProviderConnections, updateProviderConnection } from "@/lib/localDb";
import { testSingleConnection } from "@/app/api/providers/[id]/test/testUtils.js";
import { isStrictProxyFailure, healDeadProxyForConnection } from "@/lib/network/autoHttpProxy.js";

const BOOT_CHECK_DELAY_MS = 25 * 1000; // 25s after server startup
const AUTO_CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

const PERMANENT_AUTH_PATTERNS = [
  "access_denied",
  "access denied",
  "invalid_grant",
  "invalid_api_key",
  "invalid api key",
  "invalid key",
  "unauthorized",
  "forbidden",
  "rejected",
  "revoked",
  "suspended",
  "banned",
  "re-authenticate",
  "re-authorize",
  "reauthorize",
  "token expired",
  "refresh token",
  "account disabled",
  "not authorized",
  "permission denied",
  "authentication failed",
  "api key not valid",
  "expired",
  "401",
  "403",
];

const TRANSIENT_PATTERNS = [
  "429",
  "rate limit",
  "too many requests",
  "timeout",
  "timed out",
  "etimedout",
  "econnreset",
  "econnrefused",
  "enotfound",
  "502",
  "503",
  "504",
  "fetch failed",
  "[proxyfetch]",
  "strictproxy",
];

/**
 * Determine whether a failed connection test indicates a dead/rejected OAuth or API key
 * that should be auto-disabled (vs a transient rate-limit / network / proxy error).
 */
export function isPermanentAccountFailure(error) {
  const msg = String(error || "").toLowerCase();
  if (!msg) return false;
  if (isStrictProxyFailure(502, msg)) return false;
  // Permanent auth failures take precedence unless it's clearly a transient network/429 error
  const hasPermanent = PERMANENT_AUTH_PATTERNS.some((p) => msg.includes(p));
  if (hasPermanent) return true;
  if (TRANSIENT_PATTERNS.some((p) => msg.includes(p))) return false;
  return false;
}

export function getConnectionAutoCheckStatus() {
  return (
    globalThis._connAutoCheckStatus || {
      running: false,
      lastRunAt: null,
      lastSummary: null,
    }
  );
}

/**
 * Run health check across all active connections (or a single provider).
 * - If a connection fails due to a dead proxy (`502 ProxyFetch`), heals the proxy first and re-tests.
 * - If a connection fails with a permanent auth/token/rejected error, automatically disables it (`isActive: false`).
 */
export async function runConnectionAutoCheck({ provider = null, concurrency = 3 } = {}) {
  if (globalThis._connAutoCheckInFlight) {
    return globalThis._connAutoCheckInFlight;
  }

  const task = (async () => {
    const startedAt = Date.now();
    globalThis._connAutoCheckStatus = {
      ...(globalThis._connAutoCheckStatus || {}),
      running: true,
      startedAt,
    };

    try {
      const allConns = await getProviderConnections(provider ? { provider } : {}).catch(() => []);
      const activeConns = allConns.filter((c) => c.isActive !== false);

      let checked = 0;
      let healthy = 0;
      let disabled = 0;
      let healedProxies = 0;
      let skippedTransient = 0;
      const disabledConnections = [];

      let cursor = 0;
      const worker = async () => {
        while (cursor < activeConns.length) {
          const conn = activeConns[cursor++];
          if (!conn) break;

          let res = await testSingleConnection(conn.id).catch((err) => ({
            valid: false,
            error: err?.message || "Test failed",
          }));

          // Self-heal dead proxy first so a dead proxy never falsely disables a healthy account
          if (!res.valid && isStrictProxyFailure(502, res.error)) {
            const healed = await healDeadProxyForConnection(conn.id, { reason: res.error }).catch(() => null);
            if (healed?.replaced) {
              healedProxies += 1;
              res = await testSingleConnection(conn.id).catch((err) => ({
                valid: false,
                error: err?.message || "Test failed",
              }));
            }
          }

          checked += 1;
          if (res.valid) {
            healthy += 1;
            continue;
          }

          if (isPermanentAccountFailure(res.error) || conn.testStatus === "unavailable") {
            const reason = String(res.error || "Account unavailable").slice(0, 240);
            await updateProviderConnection(conn.id, {
              isActive: false,
              testStatus: "unavailable",
              lastError: reason,
            }).catch(() => {});
            disabled += 1;
            disabledConnections.push({
              id: conn.id,
              provider: conn.provider,
              name: conn.name || conn.email || conn.id.slice(0, 8),
              error: reason,
            });
            console.warn(
              `[AutoCheck] Auto-disabled dead connection: ${conn.provider} (${conn.name || conn.email || conn.id.slice(0, 8)}) — ${reason}`
            );
          } else {
            skippedTransient += 1;
          }
        }
      };

      const workerCount = Math.min(Math.max(1, concurrency), Math.max(1, activeConns.length));
      await Promise.all(Array.from({ length: workerCount }, worker));

      const summary = {
        ok: true,
        checked,
        healthy,
        disabled,
        healedProxies,
        skippedTransient,
        elapsedMs: Date.now() - startedAt,
        disabledConnections,
      };
      globalThis._connAutoCheckStatus = {
        running: false,
        lastRunAt: new Date().toISOString(),
        lastSummary: summary,
      };
      if (checked > 0) {
        console.log(
          `[AutoCheck] Finished checking ${checked} active connection(s): healthy=${healthy}, auto-disabled=${disabled}, proxy-healed=${healedProxies}, transient=${skippedTransient} (${summary.elapsedMs}ms)`
        );
      }
      return summary;
    } catch (err) {
      globalThis._connAutoCheckStatus = {
        running: false,
        lastRunAt: new Date().toISOString(),
        lastSummary: { ok: false, error: err?.message || "Auto-check failed" },
      };
      throw err;
    }
  })();

  globalThis._connAutoCheckInFlight = task;
  try {
    return await task;
  } finally {
    globalThis._connAutoCheckInFlight = null;
  }
}

/**
 * Starts the automatic connection health checker:
 * - Runs once shortly after server startup (25s delay).
 * - Runs every 1 hour thereafter to auto-disable dead/revoked OAuth & API keys.
 */
export function startConnectionAutoCheckScheduler() {
  if (globalThis._connAutoCheckTimer) return;

  const runSafe = () => {
    runConnectionAutoCheck().catch((err) => {
      console.warn("[AutoCheck] Scheduled run failed:", err?.message || err);
    });
  };

  const bootTimer = setTimeout(runSafe, BOOT_CHECK_DELAY_MS);
  if (bootTimer.unref) bootTimer.unref();

  globalThis._connAutoCheckTimer = setInterval(runSafe, AUTO_CHECK_INTERVAL_MS);
  if (globalThis._connAutoCheckTimer.unref) globalThis._connAutoCheckTimer.unref();
}
