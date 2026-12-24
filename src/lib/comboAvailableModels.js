// Server-side source of truth for the models selectable inside a Combo.
//
// The Combo pickers used to rely entirely on heuristics in ModelSelectModal
// (UI category maps, no-auth lists, compatible-node detection). Providers that
// have a real connection — API key, OAuth, access token or cookie — could end
// up missing from the picker when they were not present in one of those maps.
// This module starts from the connection rows instead: every provider with an
// active connection is offered together with the models it can route to
// (static catalog + registered custom models + user aliases).
import { getProviderConnections, getCustomModels, getModelAliases, getProviderNodes } from "@/lib/db";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { buildModelGroups, PROVIDER_ORDER } from "@/shared/utils/selectableModels";
import { getModelsByProviderId, getModelKind } from "@/shared/constants/models";
import { AI_PROVIDERS, getProviderAlias } from "@/shared/constants/providers";

const safe = (promise, fallback) => promise.then((value) => value ?? fallback).catch(() => fallback);

/**
 * Build ordered [{ id, name, alias, color, models }] groups for every provider
 * that has an active connection (any auth type), plus keyless providers that
 * already expose models. Custom models are always merged in.
 */
export async function getComboAvailableModels() {
  const [connections, customModels, aliases, nodes, disabled] = await Promise.all([
    safe(getProviderConnections(), []),
    safe(getCustomModels(), []),
    safe(getModelAliases(), {}),
    safe(getProviderNodes(), []),
    safe(getDisabledModels(), {}),
  ]);

  const allConnections = Array.isArray(connections) ? connections : [];
  // isActive is the only gate here — apikey, oauth, access_token and cookie
  // connections all live in the same table and are all valid routing targets.
  const activeConnections = allConnections.filter((c) => c && c.provider && c.isActive !== false);

  // Reuse the picker's shared grouping logic so disabled models, per-connection
  // enabledModels and compatible nodes keep behaving exactly as before.
  const groups = buildModelGroups({
    connections: activeConnections,
    allConnections,
    modelAliases: aliases || {},
    providerNodes: nodes || [],
    customModels: customModels || [],
    disabledModels: disabled || {},
  });

  // Guarantee every connected provider is represented. A provider missing from
  // the UI category maps used to be dropped even though its key/token works;
  // fall back to the static catalog + its own custom models in that case.
  const connectedIds = [...new Set(activeConnections.map((c) => c.provider))];
  for (const providerId of connectedIds) {
    if (groups[providerId]?.models?.length) continue;

    const alias = getProviderAlias(providerId);
    const info = AI_PROVIDERS[providerId] || {};
    const registered = (customModels || [])
      .filter((m) => m && (m.providerAlias === providerId || m.providerAlias === alias) && m.id)
      .map((m) => ({
        id: m.id,
        name: m.name || m.id,
        value: `${alias}/${m.id}`,
        kind: getModelKind(m),
        isCustom: true,
      }));
    const seen = new Set(registered.map((m) => m.value));
    const staticModels = getModelsByProviderId(providerId)
      .filter((m) => m?.id)
      .map((m) => ({
        id: m.id,
        name: m.name || m.id,
        value: `${alias}/${m.id}`,
        kind: getModelKind(m),
      }))
      .filter((m) => !seen.has(m.value));

    const models = [...registered, ...staticModels];
    if (models.length === 0) continue;

    groups[providerId] = {
      name: info.name || providerId,
      alias,
      color: info.color || "#666",
      models,
    };
  }

  return Object.entries(groups)
    .filter(([, group]) => Array.isArray(group?.models) && group.models.length > 0)
    .sort(([a], [b]) => {
      const ia = PROVIDER_ORDER.indexOf(a);
      const ib = PROVIDER_ORDER.indexOf(b);
      return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    })
    .map(([id, group]) => ({ id, ...group }));
}
