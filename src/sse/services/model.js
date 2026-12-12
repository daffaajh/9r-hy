// Re-export from open-sse with localDb integration
import { getModelAliases, getComboByName, getProviderNodes, getProviderConnections, getCustomModels } from "@/lib/localDb";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { PROVIDER_MODELS, PROVIDER_ID_TO_ALIAS, getModelKind } from "@/shared/constants/models";
import { FREE_PROVIDERS } from "@/shared/constants/providers";
import { parseModel as parseModelCore, resolveModelAliasFromMap, getModelInfoCore } from "open-sse/services/model.js";
import REGISTRY from "open-sse/providers/registry/index.js";

const BUILTIN_AUTO_MODEL = "9r/auto";

// Local provider alias overrides (HMR-friendly, applied on top of open-sse map)
const LOCAL_PROVIDER_ALIASES = {
  xmtp: "xiaomi-tokenplan",
  "xiaomi-tokenplan": "xiaomi-tokenplan",
};

const RESERVED_PROVIDER_PREFIXES = new Set(Object.keys(LOCAL_PROVIDER_ALIASES));
for (const entry of REGISTRY) {
  RESERVED_PROVIDER_PREFIXES.add(entry.id);
  if (entry.alias) RESERVED_PROVIDER_PREFIXES.add(entry.alias);
  for (const alias of entry.aliases || []) RESERVED_PROVIDER_PREFIXES.add(alias);
}

export function parseModel(modelStr) {
  const parsed = parseModelCore(modelStr);
  if (parsed?.providerAlias && LOCAL_PROVIDER_ALIASES[parsed.providerAlias]) {
    return { ...parsed, provider: LOCAL_PROVIDER_ALIASES[parsed.providerAlias] };
  }
  return parsed;
}

/**
 * Resolve model alias from localDb
 */
export async function resolveModelAlias(alias) {
  const aliases = await getModelAliases();
  return resolveModelAliasFromMap(alias, aliases);
}

/**
 * Get full model info (parse or resolve)
 */
export async function getModelInfo(modelStr) {
  const parsed = parseModel(modelStr);

  if (!parsed.isAlias) {
    // Provider-node prefixes are user-defined. They must not override built-in
    // provider ids/aliases such as `cf`, `cloudflare-ai`, `openai`, or `hf`.
    if (!RESERVED_PROVIDER_PREFIXES.has(parsed.providerAlias)) {
      const openaiNodes = await getProviderNodes({ type: "openai-compatible" });
      const matchedOpenAI = openaiNodes.find((node) => node.prefix === parsed.providerAlias);
      if (matchedOpenAI) {
        return { provider: matchedOpenAI.id, model: parsed.model };
      }

      const anthropicNodes = await getProviderNodes({ type: "anthropic-compatible" });
      const matchedAnthropic = anthropicNodes.find((node) => node.prefix === parsed.providerAlias);
      if (matchedAnthropic) {
        return { provider: matchedAnthropic.id, model: parsed.model };
      }

      const embeddingNodes = await getProviderNodes({ type: "custom-embedding" });
      const matchedEmbedding = embeddingNodes.find((node) => node.prefix === parsed.providerAlias);
      if (matchedEmbedding) {
        return { provider: matchedEmbedding.id, model: parsed.model };
      }
    }
    return {
      provider: parsed.provider,
      model: parsed.model
    };
  }

  // Check if this is a combo name before resolving as alias
  // This prevents combo names from being incorrectly routed to providers
  const combo = await getComboByName(parsed.model);
  if (combo) {
    // Return null provider to signal this should be handled as combo
    // The caller (handleChat) will detect this and handle it as combo
    return { provider: null, model: parsed.model };
  }

  return fallbackToClaudeOAuth(await getModelInfoCore(modelStr, getModelAliases));
}

async function getAllAvailableComboModels() {
  const [connections, disabledByAlias, customModels] = await Promise.all([
    getProviderConnections({ isActive: true }).catch(() => []),
    getDisabledModels().catch(() => ({})),
    getCustomModels().catch(() => []),
  ]);

  const activeProviders = new Set(connections.map((c) => c.provider).filter(Boolean));
  for (const [id, provider] of Object.entries(FREE_PROVIDERS || {})) {
    if (provider?.noAuth) activeProviders.add(id);
  }

  const isDisabled = (alias, modelId) =>
    Array.isArray(disabledByAlias?.[alias]) && disabledByAlias[alias].includes(modelId);

  const result = [];
  const seen = new Set();

  for (const providerId of activeProviders) {
    const alias = PROVIDER_ID_TO_ALIAS[providerId] || providerId;
    const list = PROVIDER_MODELS[alias] || [];
    for (const m of list) {
      if (!m?.id || isDisabled(alias, m.id)) continue;
      if ((getModelKind(m) || "llm") !== "llm") continue;
      const fullId = `${alias}/${m.id}`;
      if (!seen.has(fullId)) {
        seen.add(fullId);
        result.push(fullId);
      }
    }
    if (Array.isArray(customModels)) {
      for (const cm of customModels) {
        if (!cm?.id || isDisabled(alias, cm.id)) continue;
        if (cm.providerAlias !== alias && cm.providerAlias !== providerId) continue;
        if ((getModelKind(cm) || "llm") !== "llm") continue;
        const fullId = `${alias}/${cm.id}`;
        if (!seen.has(fullId)) {
          seen.add(fullId);
          result.push(fullId);
        }
      }
    }
  }

  return result.length > 0 ? result : null;
}

/**
 * Check if model is a combo and get models list
 * @returns {Promise<string[]|null>} Array of models or null if not a combo
 */
export async function getComboModels(modelStr) {
  if (typeof modelStr !== "string" || !modelStr) return null;
  const normalized = modelStr.startsWith("/") ? modelStr.slice(1) : modelStr;
  if (normalized === BUILTIN_AUTO_MODEL) {
    return await getAllAvailableComboModels();
  }

  // Only check if it's not in provider/model format
  if (modelStr.includes("/")) return null;

  const combo = await getComboByName(modelStr);
  if (combo && combo.models && combo.models.length > 0) {
    return combo.models;
  }
  return null;
}

// A bare `claude-*` id infers provider "anthropic" (API key). When no anthropic
// connection is active but a Claude OAuth connection is, use "claude" instead of
// failing with "No active credentials for provider: anthropic" (same idea as the
// Codex-only gpt-* rules in open-sse/services/model.js).
async function fallbackToClaudeOAuth(info) {
  if (info?.provider !== "anthropic") return info;
  const hasActive = async (provider) =>
    (await getProviderConnections({ provider, isActive: true })).length > 0;
  if (await hasActive("anthropic")) return info;
  if (!(await hasActive("claude"))) return info;
  return { ...info, provider: "claude" };
}
