import { NextResponse } from "next/server";
import { getProviderConnectionById } from "@/lib/localDb";
import { getCustomModels, getDisabledByProvider } from "@/lib/db";
import {
  getProviderModels,
  getModelType,
  PROVIDER_ID_TO_ALIAS,
} from "open-sse/config/providerModels.js";
import { UPDATER_CONFIG } from "@/shared/constants/config";
import { pingModelByKind } from "@/app/api/models/test/ping";

// Bounded parallelism: testing a large catalog must not burn quota in one burst.
const TEST_CONCURRENCY = 3;

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * POST /api/providers/[id]/test-models
 * id = connectionId — used only to resolve the provider and its model catalog.
 * Actual requests go through the internal endpoint that matches each model kind.
 *
 * Flow:
 *   1. "Mancing" the provider's own /models endpoint to get the freshest catalog.
 *   2. Merge those live models with the static registry models (dedup by id).
 *   3. Test every resulting model (warm up once, then run in parallel batches).
 */
export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const connection = await getProviderConnectionById(id);
    if (!connection) {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }

    const providerId = connection.provider;
    const alias = PROVIDER_ID_TO_ALIAS[providerId] || providerId;
    const prefixes = [alias, providerId];
    const baseUrl = `http://127.0.0.1:${process.env.PORT || UPDATER_CONFIG.appPort}`;

    // 1) Mancing: ambil daftar model terbaru langsung dari endpoint /models
    //    milik provider, memakai koneksi aktif yang sedang dipilih.
    const liveModels = [];
    let liveError = null;
    try {
      const modelsRes = await fetch(`${baseUrl}/api/providers/${id}/models`, { cache: "no-store" });
      const data = await modelsRes.json().catch(() => null);
      if (modelsRes.ok && Array.isArray(data?.models)) {
        for (const entry of data.models) {
          const normalized = normalizeModel(entry, alias, prefixes, "live");
          if (normalized) liveModels.push(normalized);
        }
        if (data.warning) liveError = data.warning;
      } else {
        liveError = data?.error || `HTTP ${modelsRes.status}`;
      }
    } catch (error) {
      liveError = error?.message || "Failed to reach the provider /models endpoint";
    }

    // 2) Gabungkan model live dengan model statis dari registry, model custom,
    //    lalu buang model yang di-disable user.
    const staticModels = getProviderModels(alias) || [];
    const [allCustomModels, disabledAliasIds, disabledProviderIds] = await Promise.all([
      getCustomModels().catch(() => []),
      getDisabledByProvider(alias).catch(() => []),
      alias === providerId ? Promise.resolve([]) : getDisabledByProvider(providerId).catch(() => []),
    ]);
    const customModels = (allCustomModels || []).filter(
      (m) => m && (m.providerAlias === alias || m.providerAlias === providerId)
    );
    // Disabled models can be stored under either the alias or the raw provider id.
    const disabled = new Set([...(disabledAliasIds || []), ...(disabledProviderIds || [])]);

    const seen = new Set();
    const models = [];
    for (const entry of [
      ...liveModels,
      ...staticModels.map((model) => normalizeModel(model, alias, prefixes, "static")),
      ...customModels.map((model) =>
        normalizeModel(
          { id: model.id, name: model.name, kind: model.type },
          alias,
          prefixes,
          "custom"
        )
      ),
    ]) {
      if (!entry || seen.has(entry.id)) continue;
      if (disabled.has(entry.id)) continue;
      seen.add(entry.id);
      models.push(entry);
    }

    if (models.length === 0) {
      return NextResponse.json(
        {
          error: "No models configured for this provider",
          ...(liveError ? { liveError } : {}),
        },
        { status: 400 }
      );
    }

    // Warm up with the first model to trigger token refresh (if needed) before
    // parallel calls. This prevents a race where multiple requests concurrently
    // refresh the same token.
    const [first, ...rest] = models;
    const firstResult = await pingModelByKind(`${alias}/${first.id}`, first.kind, baseUrl);
    const results = [{ modelId: first.id, name: first.name, source: first.source, ...firstResult }];

    if (rest.length > 0) {
      const restResults = await mapWithConcurrency(rest, TEST_CONCURRENCY, async (model) => {
        const result = await pingModelByKind(`${alias}/${model.id}`, model.kind, baseUrl);
        return { modelId: model.id, name: model.name, source: model.source, ...result };
      });
      results.push(...restResults);
    }

    return NextResponse.json({
      provider: providerId,
      connectionId: id,
      models: models.map(({ id: modelId, name, source }) => ({ id: modelId, name, source })),
      ...(liveError ? { liveError } : {}),
      results,
    });
  } catch (error) {
    console.log("Error testing models:", error);
    return NextResponse.json({ error: "Test failed" }, { status: 500 });
  }
}

/**
 * Normalize a catalog entry into a flat { id, name, kind, source } shape.
 * Strips a leading provider/alias prefix so ping does not produce double
 * prefixes like "cursor/cursor/model-id".
 */
function normalizeModel(entry, alias, prefixes, source) {
  const rawId = entry?.id || entry?.slug || entry?.model || entry?.name;
  if (!rawId || typeof rawId !== "string") return null;

  let id = rawId.trim();
  for (const prefix of prefixes) {
    if (prefix && id.startsWith(`${prefix}/`)) {
      id = id.slice(prefix.length + 1);
      break;
    }
  }
  if (!id) return null;

  return {
    id,
    name: entry?.name || entry?.displayName || entry?.display_name || id,
    kind: entry?.kind || entry?.type || getModelType(alias, id) || "llm",
    source,
  };
}
