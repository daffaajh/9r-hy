import {
  getProviderConnectionById,
  getProviderConnections,
  updateProviderConnection,
  updateProxyPool,
} from "@/lib/localDb";
import { testSingleConnection } from "@/app/api/providers/[id]/test/testUtils.js";
import { isStrictProxyFailure, healDeadProxyForConnection } from "@/lib/network/autoHttpProxy.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { getKiroUsage } from "open-sse/services/usage/kiro.js";
import { guardKiroZeroCredit } from "@/lib/network/kiroCreditGuard.js";
import { isRefreshBackedOff } from "@/sse/services/tokenRefresh.js";

const BOOT_CHECK_DELAY_MS = 5 * 60 * 1000; // 5 min after server startup so boot & live requests stay fast
const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours (prevents 1-vCPU storm on 80+ accounts)

// Only unambiguous, permanently dead auth/account errors should auto-disable a connection.
// Never include generic 403/401/expired/rejected because proxy/WAF blocks and normal token refreshes
// can emit those on completely healthy accounts.
const PERMANENT_AUTH_PATTERNS = [
  "access_denied",
  "invalid_grant",
  "invalid_api_key",
  "invalid api key",
  "api key not valid",
  "account disabled",
  "account suspended",
  "account has been suspended",
  "account banned",
  "token has been revoked",
  "revoked",
  "re-authenticate",
  "re-authorize",
  "this refresh token was already rejected",
  "rejected the current token",
  "kiro quota api rejected",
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

const REQUIRED_DEAD_STRIKES = 2;

/**
 * Reset consecutive dead-account strikes when a connection succeeds.
 */
export async function resetDeadAccountStrikes(connOrId) {
  const conn = typeof connOrId === "string"
    ? await getProviderConnectionById(connOrId).catch(() => null)
    : connOrId;
  if (!conn) return;
  const curStrikes = Number(conn?.providerSpecificData?.deadStrikeCount || 0);
  if (curStrikes <= 0) return;
  const nextSpecific = { ...(conn.providerSpecificData || {}) };
  delete nextSpecific.deadStrikeCount;
  delete nextSpecific.lastDeadStrikeAt;
  await updateProviderConnection(conn.id, { providerSpecificData: nextSpecific }).catch(() => {});
}

/**
 * 2-Strike Auto-Disable:
 * - Strike 1/2: records strike in DB without disabling the account (waits for next check).
 * - Strike 2/2 (consecutive): disables the account and releases its proxy back to Unused.
 */
export async function recordDeadAccountStrike(connOrId, reason = "Account unavailable") {
  const conn = typeof connOrId === "string"
    ? await getProviderConnectionById(connOrId).catch(() => null)
    : connOrId;
  if (!conn) return { disabled: false, strikes: 0, releasedProxyPoolId: null };

  const prevStrikes = Number(conn?.providerSpecificData?.deadStrikeCount || 0);
  const nextStrikes = prevStrikes + 1;

  if (nextStrikes < REQUIRED_DEAD_STRIKES) {
    const nextSpecific = {
      ...(conn.providerSpecificData || {}),
      deadStrikeCount: nextStrikes,
      lastDeadStrikeAt: new Date().toISOString(),
    };
    await updateProviderConnection(conn.id, {
      lastError: String(reason || "Account check failed").slice(0, 240),
      lastErrorAt: new Date().toISOString(),
      providerSpecificData: nextSpecific,
    }).catch(() => {});
    console.warn(
      `[AutoCheck] Strike ${nextStrikes}/${REQUIRED_DEAD_STRIKES} for ${conn.provider} (${conn.name || conn.email || conn.id.slice(0, 8)}) — keeping active until next check confirms failure: ${String(reason).slice(0, 120)}`
    );
    return { disabled: false, strikes: nextStrikes, releasedProxyPoolId: null };
  }

  const res = await disableDeadConnectionAndReleaseProxy(conn, reason);
  return { ...res, strikes: nextStrikes };
}

/**
 * Disable a permanently dead connection AND release its bound proxy pool back to
 * the Unused / standby list so healthy active connections can reuse it.
 */
export async function disableDeadConnectionAndReleaseProxy(connOrId, reason = "Account unavailable") {
  const conn = typeof connOrId === "string"
    ? await getProviderConnectionById(connOrId).catch(() => null)
    : connOrId;
  if (!conn) return { disabled: false, releasedProxyPoolId: null };

  const boundPoolId = conn?.providerSpecificData?.proxyPoolId || null;
  const nextSpecific = { ...(conn.providerSpecificData || {}) };
  delete nextSpecific.deadStrikeCount;
  delete nextSpecific.lastDeadStrikeAt;
  let releasedProxyPoolId = null;

  if (boundPoolId && boundPoolId !== "__none__") {
    delete nextSpecific.proxyPoolId;
    releasedProxyPoolId = boundPoolId;
  }

  await updateProviderConnection(conn.id, {
    isActive: false,
    testStatus: "unavailable",
    lastError: String(reason || "Account unavailable").slice(0, 240),
    providerSpecificData: nextSpecific,
  }).catch(() => {});

  if (releasedProxyPoolId) {
    // Only mark pool as unused if no other active connection references it
    const allConns = await getProviderConnections().catch(() => []);
    const stillUsedElsewhere = allConns.some(
      (c) => c.id !== conn.id && c.isActive !== false && c?.providerSpecificData?.proxyPoolId === releasedProxyPoolId
    );
    if (!stillUsedElsewhere) {
      await updateProxyPool(releasedProxyPoolId, {
        usageState: "unused",
        boundConnectionId: null,
        boundConnectionLabel: null,
        isActive: true,
      }).catch(() => {});
    }
  }

  return { disabled: true, releasedProxyPoolId };
}

/**
 * Run health check across all active connections (or a single provider).
 * - If a connection fails due to a dead proxy (`502 ProxyFetch`), heals the proxy first and re-tests.
 * - If a connection fails with a permanent auth/token/rejected error, automatically disables it (`isActive: false`).
 */
export async function runConnectionAutoCheck({ provider = null, concurrency = 1 } = {}) {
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

      // Sweep any ALREADY-disabled connections that still have a proxy bound,
      // releasing their proxy back to Unused standby so no proxy is wasted on dead/disabled accounts.
      let releasedFromDisabled = 0;
      for (const conn of allConns) {
        if (conn.isActive !== false) continue;
        const pid = conn?.providerSpecificData?.proxyPoolId;
        if (!pid || pid === "__none__") continue;
        const { releasedProxyPoolId } = await disableDeadConnectionAndReleaseProxy(
          conn,
          conn.lastError || "Disabled connection"
        );
        if (releasedProxyPoolId) {
          releasedFromDisabled += 1;
          console.log(
            `[AutoCheck] Released proxy ${releasedProxyPoolId} from disabled connection ${conn.provider} (${conn.name || conn.email || conn.id.slice(0, 8)}) → Unused`
          );
        }
      }

      const activeConns = allConns.filter((c) => c.isActive !== false && !isRefreshBackedOff(c.id));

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

          // Kiro's testSingleConnection only checks local expiresAt without hitting Kiro's API.
          // Perform a live quota probe through the connection's own proxy so rejected tokens are caught
          // and exhausted (0%) credit switches the connection OFF. API-key Kiro connections are
          // probed too (bearer api key + tokentype header inside getKiroUsage).
          const kiroTokenOf = (c) =>
            c?.accessToken || (c?.providerSpecificData?.authMethod === "api_key" ? c?.apiKey : null);
          let creditDisabled = false;
          if (res.valid && conn.provider === "kiro" && kiroTokenOf(conn)) {
            try {
              const latestConn = (await getProviderConnectionById(conn.id).catch(() => null)) || conn;
              const latestToken = kiroTokenOf(latestConn);
              if (!latestToken) throw new Error("no kiro token");
              const proxyCfg = await resolveConnectionProxyConfig(latestConn.providerSpecificData || {});
              const proxyOpts =
                proxyCfg.connectionProxyEnabled || proxyCfg.vercelRelayUrl
                  ? {
                      connectionProxyEnabled: proxyCfg.connectionProxyEnabled === true,
                      connectionProxyUrl: proxyCfg.connectionProxyUrl || "",
                      connectionNoProxy: proxyCfg.connectionNoProxy || "",
                      vercelRelayUrl: proxyCfg.vercelRelayUrl || "",
                      strictProxy: proxyCfg.strictProxy === true,
                    }
                  : null;
              const kiroUsage = await getKiroUsage(
                latestToken,
                latestConn.providerSpecificData || {},
                proxyOpts
              ).catch(() => null);
              if (kiroUsage?.message && isPermanentAccountFailure(kiroUsage.message)) {
                res = { valid: false, error: kiroUsage.message };
              } else if (kiroUsage?.quotas && Object.keys(kiroUsage.quotas).length > 0 && !kiroUsage.message) {
                const creditGuard = await guardKiroZeroCredit(latestConn, kiroUsage.quotas).catch(() => null);
                creditDisabled = Boolean(creditGuard?.disabled);
              }
            } catch {}
          }

          checked += 1;
          if (creditDisabled) {
            disabled += 1;
            disabledConnections.push({
              id: conn.id,
              provider: conn.provider,
              name: conn.name || conn.email || conn.id.slice(0, 8),
              error: "Kiro credit exhausted (0%) — auto-disabled",
              reason: "zero_credit",
            });
            // Do not count as healthy or clear dead-account strikes: the account
            // was just switched OFF and must stay OFF until manually re-enabled.
            continue;
          }
          if (res.valid) {
            healthy += 1;
            await resetDeadAccountStrikes(conn).catch(() => {});
            continue;
          }

          if (isPermanentAccountFailure(res.error)) {
            const reason = String(res.error || "Account unavailable").slice(0, 240);
            const strikeRes = await recordDeadAccountStrike(conn, reason);
            if (strikeRes.disabled) {
              disabled += 1;
              disabledConnections.push({
                id: conn.id,
                provider: conn.provider,
                name: conn.name || conn.email || conn.id.slice(0, 8),
                error: reason,
                releasedProxyPoolId: strikeRes.releasedProxyPoolId,
              });
              console.warn(
                `[AutoCheck] Auto-disabled dead connection (2/2 strikes): ${conn.provider} (${conn.name || conn.email || conn.id.slice(0, 8)})${strikeRes.releasedProxyPoolId ? ` + released proxy ${strikeRes.releasedProxyPoolId} → Unused` : ""} — ${reason}`
              );
            }
          } else {
            skippedTransient += 1;
          }
          // Gentle pacing between connections so 1-vCPU hosts stay responsive for live chat requests
          await new Promise((r) => setTimeout(r, 1500));
        }
      };

      const workerCount = Math.min(Math.max(1, concurrency), Math.max(1, activeConns.length));
      await Promise.all(Array.from({ length: workerCount }, worker));

      const summary = {
        ok: true,
        checked,
        healthy,
        disabled,
        releasedFromDisabled,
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
