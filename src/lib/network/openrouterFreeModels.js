import fs from "node:fs";
import path from "node:path";

const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const DAILY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (1x per day)
const CACHE_SYMBOL = Symbol.for("9router.openrouterOAuthFreeModels");
const SCHEDULER_SYMBOL = Symbol.for("9router.openrouterOAuthFreeModelsScheduler");

function getCacheFilePath() {
  try {
    const dataDir = process.env.DATA_DIR
      ? path.resolve(process.env.DATA_DIR)
      : path.join(process.cwd(), "data");
    return path.join(dataDir, "openrouter-oauth-free-models.json");
  } catch {
    return null;
  }
}

function getMemoryState() {
  if (!globalThis[CACHE_SYMBOL]) {
    globalThis[CACHE_SYMBOL] = {
      models: null,
      lastCheckedAt: 0,
      inFlight: null,
    };
  }
  return globalThis[CACHE_SYMBOL];
}

function readDiskCache() {
  const file = getCacheFilePath();
  if (!file || !fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(raw?.models) && raw.models.length > 0 && typeof raw.lastCheckedAt === "number") {
      return raw;
    }
  } catch {}
  return null;
}

function writeDiskCache(models, lastCheckedAt) {
  const file = getCacheFilePath();
  if (!file) return;
  try {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ models, lastCheckedAt }, null, 2));
  } catch {}
}

function isFreeOpenRouterModel(m) {
  const id = String(m?.id || "").trim();
  if (!id) return false;
  if (id === "openrouter/free" || id.endsWith(":free")) return true;
  const promptPrice = m?.pricing?.prompt;
  const completionPrice = m?.pricing?.completion;
  if (promptPrice !== undefined && completionPrice !== undefined) {
    const p = Number(promptPrice);
    const c = Number(completionPrice);
    if (Number.isFinite(p) && Number.isFinite(c) && p === 0 && c === 0) {
      return true;
    }
  }
  return false;
}

function isChatTextModel(m) {
  const out = m?.architecture?.output_modalities;
  if (Array.isArray(out) && out.length > 0 && !out.includes("text")) return false;
  const id = String(m?.id || "").toLowerCase();
  if (id.includes("embed") || id.includes("whisper") || id.includes("tts")) return false;
  return true;
}

function normalizeModel(m) {
  const inputMods = Array.isArray(m?.architecture?.input_modalities) ? m.architecture.input_modalities : [];
  const supportedParams = Array.isArray(m?.supported_parameters) ? m.supported_parameters : [];
  return {
    id: m.id,
    name: m.name || m.id,
    isFree: true,
    contextLength: m.context_length || m.top_provider?.context_length || 0,
    maxTokens: m.top_provider?.max_completion_tokens || 0,
    isVL: inputMods.includes("image"),
    isReasoning: supportedParams.includes("reasoning") || supportedParams.includes("include_reasoning"),
  };
}

/**
 * Fetch and cache OpenRouter free models once per 24 hours.
 * Persisted to DATA_DIR so server restarts reuse today's snapshot.
 */
export async function getOpenRouterFreeModels({ force = false } = {}) {
  const state = getMemoryState();
  const now = Date.now();

  // Hydrate memory from disk cache once on cold boot
  if (!state.models) {
    const disk = readDiskCache();
    if (disk) {
      state.models = disk.models;
      state.lastCheckedAt = disk.lastCheckedAt;
    }
  }

  if (!force && Array.isArray(state.models) && state.models.length > 0 && now - state.lastCheckedAt < DAILY_TTL_MS) {
    return {
      models: state.models,
      cached: true,
      lastCheckedAt: new Date(state.lastCheckedAt).toISOString(),
      nextCheckAt: new Date(state.lastCheckedAt + DAILY_TTL_MS).toISOString(),
    };
  }

  if (state.inFlight) {
    return state.inFlight;
  }

  state.inFlight = (async () => {
    try {
      const res = await fetch(OPENROUTER_MODELS_URL, {
        headers: {
          Accept: "application/json",
          "User-Agent": "9router/openrouter-oauth-sync",
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) {
        throw new Error(`OpenRouter API returned HTTP ${res.status}`);
      }
      const json = await res.json();
      const rawList = Array.isArray(json?.data) ? json.data : [];
      const seen = new Set();
      const models = [];
      for (const item of rawList) {
        if (!isFreeOpenRouterModel(item) || !isChatTextModel(item)) continue;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        models.push(normalizeModel(item));
      }
      // Sort with openrouter/free first, then alphabetically
      models.sort((a, b) => {
        if (a.id === "openrouter/free") return -1;
        if (b.id === "openrouter/free") return 1;
        return a.id.localeCompare(b.id);
      });

      const checkedAt = Date.now();
      if (models.length > 0) {
        state.models = models;
        state.lastCheckedAt = checkedAt;
        writeDiskCache(models, checkedAt);
      }

      return {
        models: state.models || models,
        cached: false,
        lastCheckedAt: new Date(state.lastCheckedAt || checkedAt).toISOString(),
        nextCheckAt: new Date((state.lastCheckedAt || checkedAt) + DAILY_TTL_MS).toISOString(),
      };
    } catch (error) {
      if (Array.isArray(state.models) && state.models.length > 0) {
        return {
          models: state.models,
          cached: true,
          warning: error?.message || "Failed to refresh OpenRouter free models",
          lastCheckedAt: state.lastCheckedAt ? new Date(state.lastCheckedAt).toISOString() : null,
          nextCheckAt: state.lastCheckedAt ? new Date(state.lastCheckedAt + DAILY_TTL_MS).toISOString() : null,
        };
      }
      throw error;
    } finally {
      state.inFlight = null;
    }
  })();

  return state.inFlight;
}

/**
 * Daily background scheduler: checks once shortly after boot (if cache > 24h old)
 * and then once every 24 hours.
 */
export function startOpenRouterFreeModelsScheduler() {
  if (globalThis[SCHEDULER_SYMBOL]) return;
  const runCheck = () => {
    getOpenRouterFreeModels({ force: false })
      .then((res) => {
        if (!res.cached) {
          console.log(`[OpenRouterOAuth] Daily free models sync complete: ${res.models.length} free models`);
        }
      })
      .catch((err) => {
        console.warn(`[OpenRouterOAuth] Daily free models sync skipped: ${err?.message || err}`);
      });
  };

  const bootTimer = setTimeout(runCheck, 15_000);
  if (bootTimer.unref) bootTimer.unref();

  const dailyTimer = setInterval(runCheck, DAILY_TTL_MS);
  if (dailyTimer.unref) dailyTimer.unref();

  globalThis[SCHEDULER_SYMBOL] = { bootTimer, dailyTimer };
}
