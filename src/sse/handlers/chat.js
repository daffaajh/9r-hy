import "open-sse/index.js";

import {
  getProviderCredentials,
  markAccountUnavailable,
  clearAccountError,
  extractApiKey,
  isValidApiKey,
} from "../services/auth.js";
import { handleAntigravityQuotaError, clearAntigravityStrikes } from "../services/antigravityQuota.js";
import { getSettings } from "@/lib/localDb";
import { getModelInfo, getComboModels } from "../services/model.js";
import { handleChatCore } from "open-sse/handlers/chatCore.js";
import { DEFAULT_HEADROOM_URL } from "@/lib/headroom/detect";
import { getTransform as getPxpipeTransform } from "@/lib/pxpipe/loader.js";
import { appendPxpipeEvent } from "@/lib/pxpipe/events.js";
import { errorResponse, unavailableResponse } from "open-sse/utils/error.js";
import { classifyClaudeError } from "open-sse/utils/claudeCloaking.js";
import { upstreamResponseHeaders } from "open-sse/utils/upstreamHeaders.js";
import { handleComboChat, handleFusionChat, detectRequiredCapabilities } from "open-sse/services/combo.js";
import { augmentModelsWithCapacityAdapter, withCapacityAdapterStripping, getActiveAdapterStrategy } from "open-sse/services/capacityAdapter.js";
import { handleBypassRequest } from "open-sse/utils/bypassHandler.js";
import { HTTP_STATUS } from "open-sse/config/runtimeConfig.js";
import { detectFormatByEndpoint } from "open-sse/translator/formats.js";
import { resolveSessionIdentity } from "open-sse/utils/sessionManager.js";
import * as log from "../utils/logger.js";
import { updateProviderCredentials, checkAndRefreshToken, markRefreshBackedOff, isRefreshBackedOff } from "../services/tokenRefresh.js";
import { getProjectIdForConnection } from "open-sse/services/projectId.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";
import { getKeyAccessContext, enforceKeyAccess, filterAdapterModels } from "../services/keyAccess.js";
import { recordApiKeyIpActivity } from "@/lib/db/repos/apiKeysRepo.js";
import { extractRequestIp } from "@/lib/auth/securityCode.js";
import { isStrictProxyFailure, healDeadProxyForConnection } from "@/lib/network/autoHttpProxy.js";
import { recordProviderLimitReset, recordBridgeLimit } from "@/lib/network/providerLimitState.js";
import { withRequestSlot } from "@/lib/network/requestQueue.js";
import { resolveSmartChoice } from "../services/systemoneRouter.js";

/**
 * Handle chat completion request
 * Supports: OpenAI, Claude, Gemini, OpenAI Responses API formats
 * Format detection and translation handled by translator
 */
export async function handleChat(request, clientRawRequest = null) {
  // Admission queue: bounded requests per minute and in flight; extra requests
  // wait, and only a full/long queue returns "System sedang mengantri".
  return withRequestSlot({ signal: request.signal }, () => handleChatInner(request, clientRawRequest));
}

async function handleChatInner(request, clientRawRequest = null) {
  let body;
  try {
    body = await request.json();
  } catch {
    log.warn("CHAT", "Invalid JSON body");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid JSON body");
  }

  // Build clientRawRequest for logging (if not provided)
  if (!clientRawRequest) {
    const url = new URL(request.url);
    clientRawRequest = {
      endpoint: url.pathname,
      body,
      headers: Object.fromEntries(request.headers.entries())
    };
  }
  // Claude Code marks a 1M-context request as `<model>[1m]`; the marker matches
  // no combo, alias or provider/model pair, so it must not reach resolution.
  // The capability travels in the anthropic-beta header, forwarded as-is.
  const { model: modelStr, contextMarker } = stripModelContextMarker(body.model);
  if (contextMarker) body.model = modelStr;

  const session = resolveSessionIdentity({ headers: clientRawRequest?.headers, body });
  const sessionId = session?.sessionId || null;

  // Request summary is emitted as the unified "▶" line in chatCore (has fmt/thinking/account)

  // Log API key (masked)
  const authHeader = request.headers.get("Authorization");
  const apiKey = extractApiKey(request);
  if (authHeader && apiKey) {
    const masked = log.maskKey(apiKey);
    log.debug("AUTH", `API Key: ${masked}`);
  } else {
    log.debug("AUTH", "No API key provided (local mode)");
  }

  // Enforce API key if enabled in settings
  const settings = await getSettings();
  if (settings.requireApiKey) {
    if (!apiKey) {
      log.warn("AUTH", "Missing API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Missing API key");
    }
    const valid = await isValidApiKey(apiKey);
    if (!valid) {
      log.warn("AUTH", "Invalid API key (requireApiKey=true)");
      return errorResponse(HTTP_STATUS.UNAUTHORIZED, "Invalid API key");
    }
  }

  if (!modelStr) {
    log.warn("CHAT", "Missing model");
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Missing model");
  }

  // Per-key access control: a restricted key may call only its listed combos and
  // models. Checked once on the requested target, before bypass, combo expansion
  // and any credential lookup; an allowed combo grants the members it routes to.
  const keyAccess = await getKeyAccessContext(request);
  const keyAccessDenied = await enforceKeyAccess(keyAccess, modelStr);
  if (keyAccessDenied) return keyAccessDenied;

  // Record IP activity for valid API key requests (non-blocking)
  const clientIp = keyAccess?.clientIp || extractRequestIp(request);
  if (apiKey) {
    if (!globalThis._lastKeyIpMap) globalThis._lastKeyIpMap = new Map();
    if (globalThis._lastKeyIpMap.size >= 2000 && !globalThis._lastKeyIpMap.has(apiKey)) {
      const oldestKey = globalThis._lastKeyIpMap.keys().next().value;
      if (oldestKey !== undefined) globalThis._lastKeyIpMap.delete(oldestKey);
    }
    globalThis._lastKeyIpMap.set(apiKey, {
      ip: clientIp,
      userAgent: request?.headers?.get?.("user-agent") || "",
      ts: Date.now(),
    });
    if (keyAccess?.keyId) {
      recordApiKeyIpActivity({
        apiKeyId: keyAccess.keyId,
        ip: clientIp,
        requestsDelta: 1,
        model: modelStr,
        userAgent: request?.headers?.get?.("user-agent") || "",
      }).catch(() => {});
    }
  }

  // Bypass naming/warmup requests before combo rotation to avoid wasting rotation slots
  const userAgent = request?.headers?.get("user-agent") || "";
  const bypassResponse = handleBypassRequest(body, modelStr, userAgent, !!settings.ccFilterNaming);
  if (bypassResponse) return bypassResponse.response || bypassResponse;

  const requiredCapabilities = detectRequiredCapabilities(body);

  // Check if model is a combo (has multiple models with fallback)
  const comboModels = await getComboModels(modelStr);
  if (comboModels) {
    // Check for combo-specific strategy first, fallback to global
    const comboStrategies = settings.comboStrategies || {};
    const comboSpecificStrategy = comboStrategies[modelStr]?.fallbackStrategy;
    const comboStrategy = comboSpecificStrategy || settings.comboStrategy || "fallback";
    const augmentedModels = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, settings), comboModels);
    const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m));

    if (comboStrategy === "fusion") {
      log.info("CHAT", `Combo "${modelStr}" with ${comboModels.length} models (strategy: fusion)`);
      const nextVisited = new Set([modelStr]);
      return handleFusionChat({
        body,
        models: comboModels,
        handleSingleModel: (b, m, isPanel) => {
          let cleanRawReq = clientRawRequest;
          if (isPanel && clientRawRequest) {
            const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
            cleanRawReq = { ...clientRawRequest, body: cleanBody };
          }
          return handleSingleModelChat(b, m, cleanRawReq, request, apiKey, null, nextVisited);
        },
        log,
        comboName: modelStr,
        judgeModel: comboStrategies[modelStr]?.judgeModel,
        tuning: comboStrategies[modelStr]?.fusionTuning,
      });
    }

    const comboStickyLimit = settings.comboStickyRoundRobinLimit;
    const comboCfg = comboStrategies[modelStr] || {};
    const nextVisited = new Set([modelStr]);
    log.info("CHAT", `Combo "${modelStr}" with ${augmentedModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
    return handleComboChat({
      body,
      models: augmentedModels,
      handleSingleModel: withCapacityAdapterStripping(
        (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, null, nextVisited),
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy,
      comboStickyLimit,
      sessionId,
      smartPolicy: comboCfg.smartPolicy || "smart",
      sessionSticky: comboCfg.sessionSticky !== false,
      confidenceThreshold: typeof comboCfg.confidenceThreshold === "number" ? comboCfg.confidenceThreshold : 0.8,
      resolveSmartChoice: comboStrategy === "smart"
        ? (b, m) => resolveSmartChoice({
            body: b,
            models: m,
            routerModel: comboCfg.routerModel,
            log,
          })
        : null,
    });
  }

  // Single model request — may still switch to a capacity-adapter model if the
  // target lacks a capability the request needs (e.g. no vision, request has an image).
  const soloAugmented = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter([modelStr], requiredCapabilities, settings), [modelStr]);
  if (soloAugmented.length > 1) {
    const adapterAdded = soloAugmented.filter((m) => m !== modelStr);
    log.info("CHAT", `Capacity adapter for [${[...requiredCapabilities].join(",")}] on "${modelStr}" → trying ${soloAugmented.join(", ")}`);
    return handleComboChat({
      body,
      models: soloAugmented,
      handleSingleModel: withCapacityAdapterStripping(
        (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey),
        adapterAdded
      ),
      log,
      comboName: modelStr,
      comboStrategy: getActiveAdapterStrategy(requiredCapabilities, settings)
    });
  }

  return handleSingleModelChat(body, modelStr, clientRawRequest, request, apiKey, contextMarker ? `${modelStr.slice(modelStr.indexOf("/") + 1)}[${contextMarker}]` : null);
}

/**
 * Handle single model chat request
 */
async function handleSingleModelChat(body, modelStr, clientRawRequest = null, request = null, apiKey = null, requestedModel = null, visitedCombos = new Set()) {
  const modelInfo = await getModelInfo(modelStr);

  // If provider is null, this might be a combo name - check and handle
  if (!modelInfo.provider) {
    const comboModels = await getComboModels(modelStr);
    if (comboModels) {
      if (visitedCombos.has(modelStr)) {
        log.warn("CHAT", `Circular combo reference detected: "${modelStr}"`);
        return errorResponse(HTTP_STATUS.BAD_REQUEST, `Circular combo reference detected: ${modelStr}`);
      }
      const nextVisited = new Set(visitedCombos);
      nextVisited.add(modelStr);
      const chatSettings = await getSettings();
      // Check for combo-specific strategy first, fallback to global
      const comboStrategies = chatSettings.comboStrategies || {};
      const comboSpecificStrategy = comboStrategies[modelStr]?.fallbackStrategy;
      const comboStrategy = comboSpecificStrategy || chatSettings.comboStrategy || "fallback";
      const requiredCapabilities = detectRequiredCapabilities(body);
      // Nested combo (a combo member that is itself a combo): the access decision
      // was made on the outer target; only drop adapter models the key may not call.
      const keyAccess = await getKeyAccessContext(request);
      const augmentedModels = await filterAdapterModels(keyAccess, augmentModelsWithCapacityAdapter(comboModels, requiredCapabilities, chatSettings), comboModels);
      const adapterAdded = augmentedModels.filter((m) => !comboModels.includes(m));

      if (comboStrategy === "fusion") {
        log.info("CHAT", `Combo "${modelStr}" with ${comboModels.length} models (strategy: fusion)`);
        return handleFusionChat({
          body,
          models: comboModels,
          handleSingleModel: (b, m, isPanel) => {
            let cleanRawReq = clientRawRequest;
            if (isPanel && clientRawRequest) {
              const { tools, tool_choice, ...cleanBody } = clientRawRequest.body || {};
              cleanRawReq = { ...clientRawRequest, body: cleanBody };
            }
            return handleSingleModelChat(b, m, cleanRawReq, request, apiKey, null, nextVisited);
          },
          log,
          comboName: modelStr,
          judgeModel: comboStrategies[modelStr]?.judgeModel,
          tuning: comboStrategies[modelStr]?.fusionTuning,
        });
      }

      const comboStickyLimit = chatSettings.comboStickyRoundRobinLimit;
      const comboCfg = comboStrategies[modelStr] || {};
      const nestedSession = resolveSessionIdentity({ headers: clientRawRequest?.headers, body });
      const nestedSessionId = nestedSession?.sessionId || null;
      log.info("CHAT", `Combo "${modelStr}" with ${augmentedModels.length} models (strategy: ${comboStrategy}, sticky: ${comboStickyLimit})`);
      return handleComboChat({
        body,
        models: augmentedModels,
        handleSingleModel: withCapacityAdapterStripping(
          (b, m) => handleSingleModelChat(b, m, clientRawRequest, request, apiKey, null, nextVisited),
          adapterAdded
        ),
        log,
        comboName: modelStr,
        comboStrategy,
        comboStickyLimit,
        sessionId: nestedSessionId,
        smartPolicy: comboCfg.smartPolicy || "smart",
        sessionSticky: comboCfg.sessionSticky !== false,
        confidenceThreshold: typeof comboCfg.confidenceThreshold === "number" ? comboCfg.confidenceThreshold : 0.8,
        resolveSmartChoice: comboStrategy === "smart"
          ? (b, m) => resolveSmartChoice({
              body: b,
              models: m,
              routerModel: comboCfg.routerModel,
              log,
            })
          : null,
      });
    }
    log.warn("CHAT", "Invalid model format", { model: modelStr });
    return errorResponse(HTTP_STATUS.BAD_REQUEST, "Invalid model format");
  }

  const { provider, model } = modelInfo;

  // Routing shown in the unified "▶" line (client model → provider/model)

  // Extract userAgent from request
  const userAgent = request?.headers?.get("user-agent") || "";

  // Try ALL available active accounts one-by-one, up to 2 full passes (rounds).
  // Only return an error after all accounts fail across both passes.
  const parsedMaxRounds = Number(process.env.ACCOUNT_RETRY_ROUNDS);
  const maxRounds = Number.isFinite(parsedMaxRounds) && parsedMaxRounds >= 1
    ? Math.floor(parsedMaxRounds)
    : 2;
  const parsedAttemptTimeout = Number(process.env.ACCOUNT_ATTEMPT_TIMEOUT_MS);
  const attemptTimeoutMs = Number.isFinite(parsedAttemptTimeout) && parsedAttemptTimeout >= 1000
    ? Math.floor(parsedAttemptTimeout)
    : 45000;

  let round = 1;
  let excludeConnectionIds = new Set();
  const proxyHealRetriesByConn = new Map();
  let triedAnyInRound = false;
  let lastError = null;
  let lastStatus = null;
  let lastHeaders = null;
  let lastResponse = null;

  while (true) {
    const credentials = await getProviderCredentials(provider, excludeConnectionIds, model, {
      requestedModel: requestedModel || model,
      ignoreModelLock: round > 1,
    });

    // Exhausted all available accounts in this round
    if (!credentials || credentials.allRateLimited) {
      // If we tried at least one account and still have another retry round left, start next round
      if (triedAnyInRound && round < maxRounds) {
        round += 1;
        log.warn("FALLBACK", `⇄ [${provider}/${model}] Round ${round - 1}/${maxRounds} exhausted → starting retry round ${round}/${maxRounds}`);
        excludeConnectionIds = new Set();
        triedAnyInRound = false;
        continue;
      }

      if (credentials?.allRateLimited) {
        if (lastResponse) return lastResponse;
        const errorMsg = lastError || credentials.lastError || "Unavailable";
        const status = lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE;
        log.warn("CHAT", `[${provider}/${model}] ${errorMsg} (${credentials.retryAfterHuman})`);
        return unavailableResponse(status, `[${provider}/${model}] ${errorMsg}`, credentials.retryAfter, credentials.retryAfterHuman, lastHeaders);
      }
      if (excludeConnectionIds.size === 0 && round === 1) {
        log.warn("AUTH", `No active credentials for provider: ${provider}`);
        return errorResponse(HTTP_STATUS.NOT_FOUND, `No active credentials for provider: ${provider}`);
      }
      log.warn("CHAT", `No more accounts available after ${round}/${maxRounds} round(s)`, { provider });
      return lastResponse || errorResponse(lastStatus || HTTP_STATUS.SERVICE_UNAVAILABLE, lastError || "All accounts unavailable", lastHeaders);
    }

    // Fast-skip connections already known to have a dead/revoked token (24h backoff) in 0ms
    if (credentials.connectionId && credentials.connectionId !== "noauth" && isRefreshBackedOff(credentials.connectionId)) {
      excludeConnectionIds.add(credentials.connectionId);
      continue;
    }

    // Account selection shown in the unified "▶" line (acc:...)
    triedAnyInRound = true;
    const refreshedCredentials = await checkAndRefreshToken(provider, credentials);

    // If token refresh just failed (dead/revoked account), skip upstream call immediately and move to next healthy account
    if (refreshedCredentials?._refreshFailed && credentials.connectionId && credentials.connectionId !== "noauth") {
      log.warn("FALLBACK", `⏭️ ACC:${credentials.connectionName} token refresh failed (24h backoff) → NEXT ACCOUNT`);
      excludeConnectionIds.add(credentials.connectionId);
      lastError = "Token refresh failed (24h backoff)";
      lastStatus = HTTP_STATUS.UNAUTHORIZED;
      continue;
    }

    // Ensure real project ID is available for providers that need it (P0 fix: cold miss)
    if ((provider === "antigravity" || provider === "gemini-cli") && !refreshedCredentials.projectId) {
      const pid = await getProjectIdForConnection(credentials.connectionId, refreshedCredentials.accessToken, provider);
      if (pid) {
        refreshedCredentials.projectId = pid;
        // Persist to DB in background so subsequent requests have it immediately
        updateProviderCredentials(credentials.connectionId, { projectId: pid }).catch(() => { });
      }
    }

    // Use shared chatCore with a per-attempt timeout guard so a hung key/proxy moves on to the next account
    const chatSettings = await getSettings();
    const providerThinking = (chatSettings.providerThinking || {})[provider] || null;
    let attemptTimer;
    const result = await Promise.race([
      handleChatCore({
        body: { ...body, model: `${provider}/${model}` },
        modelInfo: { provider, model },
        credentials: refreshedCredentials,
        log,
        clientRawRequest,
        connectionId: credentials.connectionId,
        userAgent,
        apiKey,
        ccFilterNaming: !!chatSettings.ccFilterNaming,
        rtkEnabled: !!chatSettings.rtkEnabled,
        headroomEnabled: !!chatSettings.headroomEnabled,
        headroomUrl: chatSettings.headroomUrl || DEFAULT_HEADROOM_URL,
        headroomCompressUserMessages: !!chatSettings.headroomCompressUserMessages,
        headroomTimeoutMs: chatSettings.headroomTimeoutMs,
        cavemanEnabled: !!chatSettings.cavemanEnabled,
        cavemanLevel: chatSettings.cavemanLevel || "full",
        ponytailEnabled: !!chatSettings.ponytailEnabled,
        ponytailLevel: chatSettings.ponytailLevel || "full",
        customPromptEnabled: !!chatSettings.customPromptEnabled,
        customPrompt: chatSettings.customPrompt || "",
        reaAllowEnabled: !!chatSettings.reaAllowEnabled,
        pxpipeEnabled: !!chatSettings.pxpipeEnabled,
        pxpipeMinChars: chatSettings.pxpipeMinChars,
        pxpipeTimeoutMs: chatSettings.pxpipeTimeoutMs,
        // Lazily warms the in-process module on first use; null when not installed (fail-open)
        pxpipeTransform: chatSettings.pxpipeEnabled ? await getPxpipeTransform() : null,
        onPxpipeEvent: appendPxpipeEvent,
        providerThinking,
        // Per-provider user overrides (custom headers / connect timeout) from settings
        providerOverrides: (chatSettings.providerOverrides || {})[provider] || null,
        // Detect source format by endpoint + body
        sourceFormatOverride: request?.url ? detectFormatByEndpoint(new URL(request.url).pathname, body) : null,
        onCredentialsRefreshed: async (newCreds) => {
          await updateProviderCredentials(credentials.connectionId, {
            ...newCreds,
            existingProviderSpecificData: credentials.providerSpecificData,
            testStatus: "active"
          });
        },
        onRequestSuccess: async () => {
          await clearAccountError(credentials.connectionId, credentials, model);
          // "Consecutive" strikes: a success clears the breaker for this pair.
          clearAntigravityStrikes(credentials.connectionId, model);
        }
      }).catch((err) => ({
        success: false,
        status: HTTP_STATUS.BAD_GATEWAY || 502,
        error: err?.message || "Upstream request failed",
      })),
      new Promise((resolve) => {
        attemptTimer = setTimeout(() => {
          resolve({
            success: false,
            status: HTTP_STATUS.GATEWAY_TIMEOUT || 504,
            error: `Account attempt timed out after ${attemptTimeoutMs}ms`,
          });
        }, attemptTimeoutMs);
      }),
    ]).finally(() => clearTimeout(attemptTimer));

    if (result.success) return result.response;

    // Remember an upstream 429's Retry-After so the dashboard can show the
    // reset time (OpenCode free sends retry-after, no usage endpoint exists).
    if (Number(result.status) === 429) {
      const retryAfter = result.response?.headers?.get?.("retry-after");
      if (retryAfter) recordProviderLimitReset(provider, retryAfter, { status: result.status });
    }

    // A request-scoped Claude failure (model-level 429, entitlement refusal,
    // transport error) belongs to this request. Rotating accounts or cooling
    // the credential down would evict a healthy connection.
    const claudeError = provider === "claude"
      ? classifyClaudeError(result.status, result.error, result.response?.headers)
      : null;
    if (claudeError?.requestScoped) return result.response;

    // Antigravity 409/429: refresh live quota to get exact resetAt before locking
    let quotaResetMs = null;
    let resetsAtMs = result.resetsAtMs || claudeError?.resetsAtMs;
    if (provider === "antigravity" && (result.status === 409 || result.status === 429)) {
      quotaResetMs = await handleAntigravityQuotaError(
        credentials.connectionId, result.status, model,
        refreshedCredentials.accessToken, credentials.providerSpecificData
      );
      if (quotaResetMs) resetsAtMs = quotaResetMs;
    }

    // Guard against virtual "noauth" providers (e.g. opencode free) or duplicate IDs looping infinitely
    if (!credentials.connectionId || credentials.connectionId === "noauth") {
      // Let bridge-backed connections of the same provider take over on retry.
      excludeConnectionIds.add("noauth");
      if (round < maxRounds) {
        round += 1;
        log.warn("FALLBACK", `⇄ [R${round - 1}/${maxRounds}] ${provider}/${model} (${credentials.connectionName}) FAILED (${result.status}) → RETRY ${round}/${maxRounds}`);
        lastError = result.error || lastError;
        lastStatus = result.status || lastStatus;
        lastHeaders = upstreamResponseHeaders(result.response?.headers) || lastHeaders;
        if (result.response) lastResponse = result.response;
        continue;
      }
      return result.response || lastResponse || errorResponse(result.status || HTTP_STATUS.SERVICE_UNAVAILABLE, result.error || "Provider unavailable", lastHeaders);
    }

    if (excludeConnectionIds.has(credentials.connectionId)) {
      return result.response || lastResponse || errorResponse(result.status || HTTP_STATUS.SERVICE_UNAVAILABLE, result.error || "All accounts failed", lastHeaders);
    }

    // Self-healing proxy: if this attempt failed due to a dead strict proxy (502 ProxyFetch),
    // permanently delete the dead proxy, live-verify & swap in a working proxy (or auto-farm),
    // and immediately retry this same connection (up to 2 proxy swaps per connection) before moving on.
    if (isStrictProxyFailure(result.status, result.error)) {
      const healed = await healDeadProxyForConnection(credentials.connectionId, { reason: result.error }).catch(() => null);
      if (healed?.replaced) {
        const healCount = (proxyHealRetriesByConn.get(credentials.connectionId) || 0) + 1;
        proxyHealRetriesByConn.set(credentials.connectionId, healCount);
        log.info("FALLBACK", `🔄 [AUTO-HEAL #${healCount}] ACC:${credentials.connectionName} dead proxy deleted → swapped to ${healed.newProxyUrl}`);
        if (healCount <= 2) {
          lastError = result.error || lastError;
          lastStatus = result.status || lastStatus;
          if (result.response) lastResponse = result.response;
          continue;
        }
      } else if (healed?.healed) {
        log.warn("FALLBACK", `⚠️ [AUTO-HEAL] ACC:${credentials.connectionName} dead proxy deleted (no working proxy left)`);
      }
    }

    // Record cooldown/error metadata on this connection (best effort),
    // and ALWAYS rotate to the next untried account so one broken key/proxy
    // never blocks healthy keys from being tried.
    if (provider === "antigravity" && quotaResetMs) {
      // Exhausted Antigravity model is blocked only in RAM cache until upstream resetAt.
    } else if (credentials.providerSpecificData?.opencodeBridge === true) {
      // Bridge accounts are per-request fallbacks: never persist a model lock,
      // but record an in-memory bridge cooldown on 429 OR dead/timeout (502/503/504/ENOTFOUND)
      // so subsequent requests skip dead tunnels/bridges in 0ms instead of hanging 45-60s.
      const bridgeId = credentials.providerSpecificData?.bridgeServerId;
      const statusNum = Number(result.status);
      const bridgeErrLower = String(result.error || "").toLowerCase();
      if (bridgeId) {
        if (statusNum === 429) {
          let ra = result.response?.headers?.get?.("retry-after") || null;
          if (!ra) {
            const m = String(result.error || "").match(/"retry_after"\s*:\s*(\d+)/i);
            if (m) ra = Number(m[1]);
          }
          recordBridgeLimit(bridgeId, ra || 60);
        } else if (
          bridgeErrLower.includes("enotfound") ||
          bridgeErrLower.includes("econnrefused") ||
          bridgeErrLower.includes("dns")
        ) {
          // Dead trycloudflare tunnel or offline bridge host -> skip for 15 minutes
          recordBridgeLimit(bridgeId, 900);
        } else if (statusNum === 502 || statusNum === 503 || statusNum === 504 || statusNum === 408) {
          // Hanging/timed-out bridge -> skip for 5 minutes
          recordBridgeLimit(bridgeId, 300);
        }
      }
    } else {
      await markAccountUnavailable(credentials.connectionId, result.status, result.error, provider, model, resetsAtMs).catch(() => {});
    }

    // Record 24h backoff when upstream rejects the bearer token as invalid/revoked so dead accounts
    // aren't retried every 120s while healthy accounts are available.
    const errLower = String(result.error || "").toLowerCase();
    if (
      credentials.connectionId &&
      credentials.connectionId !== "noauth" &&
      (Number(result.status) === 401 || Number(result.status) === 403) &&
      (errLower.includes("bearer token") || errLower.includes("access_denied") || errLower.includes("invalid_grant") || errLower.includes("invalid_api_key") || errLower.includes("token is invalid"))
    ) {
      markRefreshBackedOff(credentials.connectionId, `http_${result.status}_invalid_token`);
    }

    log.warn("FALLBACK", `⇄ [R${round}/${maxRounds}] ACC:${credentials.connectionName} FAILED (${result.status}) → NEXT ACCOUNT`);
    excludeConnectionIds.add(credentials.connectionId);
    lastError = result.error || lastError;
    lastStatus = result.status || lastStatus;
    lastHeaders = upstreamResponseHeaders(result.response?.headers) || lastHeaders;
    if (result.response) lastResponse = result.response;
    continue;
  }
}
