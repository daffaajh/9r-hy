// Ensure proxyFetch is loaded to patch globalThis.fetch
import "open-sse/index.js";

import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { isUnrecoverableRefreshError } from "open-sse/services/tokenRefresh.js";
import { getExecutor } from "open-sse/executors/index.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { USAGE_APIKEY_PROVIDERS } from "@/shared/constants/providers";
import { isLeaseConnection } from "open-sse/services/minimaxCodeLease.js";
import { releaseRateLimitFromUsage } from "@/sse/services/auth.js";
import {
  isPermanentAccountFailure,
  recordDeadAccountStrike,
  resetDeadAccountStrikes,
} from "@/lib/network/connectionAutoCheck.js";
import { clearRefreshBackoff, isRefreshBackedOff, markRefreshBackedOff } from "@/sse/services/tokenRefresh.js";

// Server-side 24h quota cache per connectionId (load once per day unless force=1 manual refresh)
const USAGE_QUOTA_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const USAGE_QUOTA_CACHE_KEY = Symbol.for("9router.usageQuotaCache");

function usageQuotaCache() {
  if (!globalThis[USAGE_QUOTA_CACHE_KEY]) globalThis[USAGE_QUOTA_CACHE_KEY] = new Map();
  return globalThis[USAGE_QUOTA_CACHE_KEY];
}
import { guardKiroZeroCredit } from "@/lib/network/kiroCreditGuard.js";

// Detect auth-expired messages returned by usage providers instead of throwing
const AUTH_EXPIRED_PATTERNS = ["expired", "authentication", "unauthorized", "401", "re-authorize"];
function isAuthExpiredMessage(usage) {
  if (!usage?.message) return false;
  const msg = usage.message.toLowerCase();
  return AUTH_EXPIRED_PATTERNS.some((p) => msg.includes(p));
}

/**
 * Refresh credentials using executor and update database
 * @param {boolean} force - Skip needsRefresh check and always attempt refresh
 * @returns Promise<{ connection, refreshed: boolean }>
 */
export async function refreshAndUpdateCredentials(connection, force = false, proxyOptions = null) {
  // Re-read latest tokens: OpenAI rotates the refresh token on every refresh, and
  // refreshing with a stale snapshot (reuse) revokes the whole session → account logout.
  const latest = connection.id ? await getProviderConnectionById(connection.id) : null;
  if (latest) connection = latest;

  const executor = getExecutor(connection.provider);

  // Build credentials object from connection
  const credentials = {
    accessToken: connection.accessToken,
    refreshToken: connection.refreshToken,
    idToken: connection.idToken,
    expiresAt: connection.expiresAt || connection.tokenExpiresAt,
    lastRefreshAt: connection.lastRefreshAt,
    connectionId: connection.id,
    providerSpecificData: connection.providerSpecificData,
    // For GitHub
    copilotToken: connection.providerSpecificData?.copilotToken,
    copilotTokenExpiresAt: connection.providerSpecificData?.copilotTokenExpiresAt,
  };

  // Check if refresh is needed (skip when force=true)
  const needsRefresh = force || executor.needsRefresh(credentials);

  if (!needsRefresh) {
    return { connection, refreshed: false };
  }

  // Use executor's refreshCredentials method (with optional proxy)
  const refreshResult = await executor.refreshCredentials(credentials, console, proxyOptions);

  // Refresh token reused/invalidated — token family is revoked; do not continue with the dead token.
  if (refreshResult && isUnrecoverableRefreshError(refreshResult)) {
    throw new Error("Refresh token invalid or reused. Please re-authorize the connection.");
  }

  if (!refreshResult) {
    // Refresh failed but we still have an accessToken — try with existing token
    if (connection.accessToken) {
      return { connection, refreshed: false };
    }
    throw new Error("Failed to refresh credentials. Please re-authorize the connection.");
  }

  // Build update object
  const now = new Date().toISOString();
  const updateData = {
    updatedAt: now,
  };

  // Update accessToken if present
  if (refreshResult.accessToken) {
    updateData.accessToken = refreshResult.accessToken;
  }

  // Update refreshToken if present
  if (refreshResult.refreshToken) {
    updateData.refreshToken = refreshResult.refreshToken;
  }

  if (refreshResult.idToken) {
    updateData.idToken = refreshResult.idToken;
  }

  if (refreshResult.lastRefreshAt) {
    updateData.lastRefreshAt = refreshResult.lastRefreshAt;
  }

  // Update token expiry
  if (refreshResult.expiresIn) {
    updateData.expiresAt = new Date(Date.now() + refreshResult.expiresIn * 1000).toISOString();
    updateData.expiresIn = refreshResult.expiresIn;
  } else if (refreshResult.expiresAt) {
    updateData.expiresAt = refreshResult.expiresAt;
  }

  // Handle provider-specific data (copilotToken for GitHub, etc.)
  const providerSpecificUpdates = {
    ...(refreshResult.providerSpecificData || {}),
    ...(refreshResult.copilotToken ? { copilotToken: refreshResult.copilotToken } : {}),
    ...(refreshResult.copilotTokenExpiresAt ? { copilotTokenExpiresAt: refreshResult.copilotTokenExpiresAt } : {}),
  };
  if (Object.keys(providerSpecificUpdates).length > 0) {
    updateData.providerSpecificData = {
      ...(connection.providerSpecificData || {}),
      ...providerSpecificUpdates,
    };
  }

  // Update database
  await updateProviderConnection(connection.id, updateData);

  // Return updated connection
  const updatedConnection = {
    ...connection,
    ...updateData,
    providerSpecificData: updateData.providerSpecificData || connection.providerSpecificData,
  };

  return {
    connection: updatedConnection,
    refreshed: true,
  };
}

/**
 * GET /api/usage/[connectionId] - Get usage data for a specific connection
 */
export async function GET(request, { params }) {
  let connection;
  try {
    const { connectionId } = await params;
    const force = new URL(request.url).searchParams.get("force") === "1";


    // Get connection from database
    connection = await getProviderConnectionById(connectionId);
    if (!connection) {
      return Response.json({ error: "Connection not found" }, { status: 404 });
    }

    const cache = usageQuotaCache();
    const cachedEntry = cache.get(connectionId);
    if (force) {
      clearRefreshBackoff(connectionId);
    } else {
      // Serve 24h cached quota immediately (once-per-day load)
      if (cachedEntry && (Date.now() - cachedEntry.ts) < USAGE_QUOTA_CACHE_TTL_MS) {
        return Response.json({ ...cachedEntry.data, cached: true, cachedAt: new Date(cachedEntry.ts).toISOString() });
      }
      // Never hit upstream or refresh tokens for disabled connections unless manually forced
      if (connection.isActive === false) {
        return Response.json(
          cachedEntry?.data || {
            message: connection.lastError || "Connection is disabled",
            disabled: true,
          }
        );
      }
      // Skip connections already backed off for 24h after failed refresh
      if (isRefreshBackedOff(connectionId)) {
        return Response.json(
          cachedEntry?.data || {
            message: connection.lastError || "Token refresh failed (paused 24h — click Refresh to retry)",
          }
        );
      }
    }

    // Allow OAuth connections, plus whitelisted apikey providers (glm/minimax/kiro/...)
    // Kiro's headless api-key flow persists authType "api_key" (underscore) while
    // generic apikey providers persist "apikey" — accept both spellings here.
    const isOAuth = connection.authType === "oauth";
    const isApikeyAuth =
      connection.authType === "apikey" || connection.authType === "api_key";
    const isApikeyEligible =
      isApikeyAuth && USAGE_APIKEY_PROVIDERS.includes(connection.provider);
    // Lease connections borrow the desktop app's token inside the usage handler.
    const isLease = isLeaseConnection(connection);

    if (!isOAuth && !isApikeyEligible && !isLease) {
      return Response.json({ message: "Usage not available for this connection" });
    }

    // Resolve connection proxy config and preserve its strictProxy setting
    const proxyConfig = await resolveConnectionProxyConfig(connection.providerSpecificData);
    const proxyOptions = {
      connectionProxyEnabled: proxyConfig.connectionProxyEnabled === true,
      connectionProxyUrl: proxyConfig.connectionProxyUrl || "",
      connectionNoProxy: proxyConfig.connectionNoProxy || "",
      vercelRelayUrl: proxyConfig.vercelRelayUrl || "",
      strictProxy: proxyConfig.strictProxy === true,
    };

    // Refresh credentials only for OAuth connections (apikey has no token refresh)
    if (isOAuth) {
      try {
        const result = await refreshAndUpdateCredentials(connection, false, proxyOptions);
        connection = result.connection;
      } catch (refreshError) {
        console.error("[Usage API] Credential refresh failed:", refreshError);
        markRefreshBackedOff(connectionId, refreshError?.message || "usage_refresh_failed");
        if (isPermanentAccountFailure(refreshError?.message)) {
          await recordDeadAccountStrike(connection, refreshError.message).catch(() => {});
        }
        return Response.json({
          error: `Credential refresh failed: ${refreshError.message}`
        }, { status: 401 });
      }
    }

    // A 429-limited account needs a fresh read (not the cached one) to prove its quota is back.
    const isRateLimited = Number(connection.errorCode) === 429;
    const readOptions = { force: force || isRateLimited };
    const readStartedAt = Date.now();

    // Fetch usage from provider API
    let usage = await getUsageForProvider(connection, proxyOptions, readOptions);

    // If provider returned an auth-expired message instead of throwing,
    // force-refresh token and retry once (OAuth only)
    if (isOAuth && isAuthExpiredMessage(usage) && connection.refreshToken) {
      try {
        const retryResult = await refreshAndUpdateCredentials(connection, true, proxyOptions);
        connection = retryResult.connection;
        usage = await getUsageForProvider(connection, proxyOptions, readOptions);
      } catch (retryError) {
        console.warn(`[Usage] ${connection.provider}: force refresh failed: ${retryError.message}`);
      }
    }

    // 2-strike auto-disable: only disable after 2 consecutive failures
    if (usage?.message && isPermanentAccountFailure(usage.message) && connection.isActive !== false) {
      const strikeRes = await recordDeadAccountStrike(connection, usage.message).catch(() => null);
      if (strikeRes?.disabled) usage = { ...usage, autoDisabled: true };
    } else if (
      usage?.quotas &&
      Object.keys(usage.quotas).length > 0 &&
      !usage.message &&
      connection.isActive !== false
    ) {
      await resetDeadAccountStrikes(connection).catch(() => {});
      if (["unavailable", "error", "expired"].includes(connection.testStatus)) {
        await updateProviderConnection(connection.id, {
          testStatus: "active",
          lastError: null,
          lastErrorAt: null,
        }).catch(() => {});
      }
    }

    // Kiro credit guard: switch the connection OFF when every quota bucket is
    // exhausted (0%). Runs after the strike logic so this final write wins and
    // the connection is not re-activated by a "healthy quotas" path.
    if (connection.provider === "kiro" && !usage?.message) {
      try {
        const creditGuard = await guardKiroZeroCredit(connection, usage?.quotas);
        if (creditGuard.disabled) usage = { ...usage, autoDisabledByCredit: true };
      } catch (error) {
        console.warn(`[Usage] ${connection.provider}: credit guard failed: ${error.message}`);
      }
    }

    if (isRateLimited) {
      try {
        await releaseRateLimitFromUsage(connection.id, usage, readStartedAt);
      } catch (error) {
        console.warn(`[Usage] ${connection.provider}: failed to release 429 lock: ${error.message}`);
      }
    }

    cache.set(connectionId, { ts: Date.now(), data: usage });
    return Response.json(usage);
  } catch (error) {
    const provider = connection?.provider ?? "unknown";
    console.warn(`[Usage] ${provider}: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
}
