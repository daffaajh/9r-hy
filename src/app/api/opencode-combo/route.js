import { NextResponse } from "next/server";
import {
  createCombo,
  createProviderConnection,
  createProviderNode,
  deleteCombo,
  deleteProviderConnection,
  getComboByName,
  getProviderConnections,
  getProviderNodeById,
  getProviderNodes,
  updateCombo,
  updateProviderConnection,
  updateProviderNode,
} from "@/models";
import { getDisabledByProvider, getSettings, updateSettings } from "@/lib/db";
import { getModelsByProviderId, getModelKind } from "@/shared/constants/models";
import { OPENAI_COMPATIBLE_PREFIX, getProviderAlias } from "@/shared/constants/providers";
import { generateId } from "@/shared/utils";
import { recordBridgeLimit, clearBridgeLimit } from "@/lib/network/providerLimitState.js";

export const dynamic = "force-dynamic";

// Managed combo name (no space: combo names are routed as model strings).
const COMBO_NAME = "OpenCode-Combo";
const OPENCODE_PROVIDERS = new Set(["opencode", "opencode-zen", "opencode-go"]);

function maskKey(key) {
  const value = String(key || "");
  if (!value) return "";
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

function slugify(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
}

function normalizeBridgeBaseUrl(raw) {
  let url = String(raw || "").trim().replace(/\/+$/, "");
  if (!url) throw new Error("Base URL is required");
  if (!/^https?:\/\//i.test(url)) throw new Error("Base URL must start with http:// or https://");
  // The bridge speaks OpenAI-compatible paths under /v1.
  if (!/\/v1$/i.test(url)) url = `${url}/v1`;
  return url;
}

async function uniquePrefix(name, nodes, ignoreNodeId) {
  const base = `ocb-${slugify(name) || "server"}`;
  const taken = new Set(nodes.filter((n) => n.id !== ignoreNodeId).map((n) => n.prefix));
  let prefix = base;
  let i = 2;
  while (taken.has(prefix)) prefix = `${base}-${i++}`;
  return prefix;
}

function normalizeConfig(raw) {
  const cfg = raw && typeof raw === "object" ? raw : {};
  const servers = Array.isArray(cfg.servers) ? cfg.servers : [];
  return {
    enabled: cfg.enabled === true,
    excludedModels: Array.isArray(cfg.excludedModels) ? cfg.excludedModels.map(String) : [],
    servers: servers
      .filter((s) => s && typeof s === "object")
      .map((s) => ({
        id: s.id || generateId(),
        name: String(s.name || "").trim(),
        baseUrl: String(s.baseUrl || "").trim(),
        apiKey: String(s.apiKey || ""),
        nodeId: s.nodeId || null,
        prefix: s.prefix || null,
        connectionId: s.connectionId || null,
        lastModels: Number(s.lastModels) || 0,
        lastAppliedAt: s.lastAppliedAt || null,
        lastError: s.lastError || null,
      })),
  };
}

async function applyCombo(providerId, cfg) {
  const opencodeAlias = getProviderAlias(providerId) || providerId;
  const disabled = new Set(await getDisabledByProvider(opencodeAlias).catch(() => []));
  const excluded = new Set(cfg.excludedModels || []);
  const baseModelIds = (getModelsByProviderId(providerId) || [])
    .filter((m) => {
      const kind = getModelKind(m);
      return !kind || kind === "llm";
    })
    .map((m) => m.id)
    .filter((id) => id && !disabled.has(id) && !excluded.has(id));

  const nodes = await getProviderNodes();
  const appliedServers = [];

  for (const server of cfg.servers) {
    if (!server.name || !server.baseUrl) continue;
    try {
      const baseUrl = normalizeBridgeBaseUrl(server.baseUrl);

      let node = server.nodeId ? await getProviderNodeById(server.nodeId) : null;
      const prefix = await uniquePrefix(server.name, nodes, node?.id);
      if (node) {
        node = await updateProviderNode(node.id, { name: server.name, prefix, baseUrl, apiType: "chat" });
      } else {
        node = await createProviderNode({
          id: `${OPENAI_COMPATIBLE_PREFIX}chat-${generateId()}`,
          type: "openai-compatible",
          prefix,
          apiType: "chat",
          baseUrl,
          name: server.name,
        });
      }

      const conns = await getProviderConnections({ provider: node.id });
      let connection = conns[0] || null;
      if (connection) {
        await updateProviderConnection(connection.id, {
          apiKey: server.apiKey || connection.apiKey,
          name: server.name,
          isActive: true,
          providerSpecificData: {
            ...(connection.providerSpecificData || {}),
            prefix,
            apiType: "chat",
            baseUrl,
            nodeName: server.name,
          },
        });
      } else {
        connection = await createProviderConnection({
          provider: node.id,
          authType: "apikey",
          name: server.name,
          apiKey: server.apiKey || "",
          providerSpecificData: { prefix, apiType: "chat", baseUrl, nodeName: server.name },
          isActive: true,
        });
      }

      // Also register the bridge as an extra account of the OpenCode provider
      // itself, so oc/<model> falls back transparently without changing the route.
      let bridgeConnection = null;
      try {
        const providerConns = await getProviderConnections({ provider: providerId });
        bridgeConnection = providerConns.find((c) => c.providerSpecificData?.bridgeServerId === server.id)
          || providerConns.find((c) => c.name === `${server.name} (bridge)`)
          || null;
        const bridgeName = `${server.name} (bridge)`;
        const bridgeSpecific = {
          opencodeBridge: true,
          bridgeServerId: server.id,
          baseUrlOverride: `${baseUrl}/chat/completions`,
          nodeName: server.name,
        };
        if (bridgeConnection) {
          await updateProviderConnection(bridgeConnection.id, {
            apiKey: server.apiKey || bridgeConnection.apiKey,
            name: bridgeName,
            isActive: true,
            providerSpecificData: { ...(bridgeConnection.providerSpecificData || {}), ...bridgeSpecific },
          });
        } else {
          bridgeConnection = await createProviderConnection({
            provider: providerId,
            authType: "apikey",
            name: bridgeName,
            apiKey: server.apiKey || "",
            providerSpecificData: bridgeSpecific,
            isActive: true,
          });
        }
      } catch (bridgeErr) {
        console.warn("Bridge connection setup failed:", bridgeErr?.message || bridgeErr);
      }

      // Fetch the live model list from the bridge (server-side, no CORS).
      let bridgeModelIds = [];
      try {
        const res = await fetch(`${baseUrl}/models`, {
          headers: { Authorization: `Bearer ${server.apiKey || ""}`, Accept: "application/json" },
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const data = await res.json();
          bridgeModelIds = (data?.data || data?.models || [])
            .map((m) => (typeof m === "string" ? m : m?.id))
            .filter(Boolean);
        }
      } catch {
        // Bridge unreachable: still add the server, models fall back to the full list.
      }

      appliedServers.push({
        ...server,
        nodeId: node.id,
        prefix,
        connectionId: connection?.id || null,
        bridgeConnectionId: bridgeConnection?.id || null,
        lastModels: bridgeModelIds.length,
        lastAppliedAt: new Date().toISOString(),
        lastError: null,
      });
    } catch (error) {
      appliedServers.push({ ...server, lastError: error?.message || "Failed to apply server" });
    }
  }

  // Remove bridge accounts for servers that were removed from the list.
  try {
    const keepIds = new Set(appliedServers.map((s) => s.bridgeConnectionId).filter(Boolean));
    const providerConns = await getProviderConnections({ provider: providerId });
    for (const c of providerConns) {
      if (c.providerSpecificData?.opencodeBridge === true && !keepIds.has(c.id)) {
        await deleteProviderConnection(c.id).catch(() => {});
      }
    }
  } catch {
    // cleanup is best-effort
  }

  // Interleave per model: 9r's OpenCode first, then each bridge server.
  const models = [];
  for (const modelId of baseModelIds) {
    models.push(`${opencodeAlias}/${modelId}`);
    for (const server of appliedServers) {
      if (!server.prefix || server.lastError) continue;
      models.push(`${server.prefix}/${modelId}`);
    }
  }

  let combo = await getComboByName(COMBO_NAME);
  if (combo) {
    combo = await updateCombo(combo.id, { models, kind: null });
  } else {
    combo = await createCombo({ name: COMBO_NAME, models, kind: null });
  }

  return { servers: appliedServers, combo: combo ? { id: combo.id, name: combo.name, models: combo.models.length } : null };
}

// Group the managed combo's entries by model id, e.g.
// big-pickle → [oc/big-pickle (9r), ocb-jkt/big-pickle (jkt)].
async function readComboGroups(providerId, servers) {
  const combo = await getComboByName(COMBO_NAME);
  const opencodeAlias = getProviderAlias(providerId) || providerId;
  const groups = new Map();
  for (const entry of combo?.models || []) {
    const slash = String(entry).indexOf("/");
    if (slash < 0) continue;
    const prefix = String(entry).slice(0, slash);
    const modelId = String(entry).slice(slash + 1);
    if (!groups.has(modelId)) groups.set(modelId, { id: modelId, members: [] });
    const server = servers.find((s) => s.prefix === prefix);
    groups.get(modelId).members.push({
      model: entry,
      prefix,
      server: prefix === opencodeAlias ? "9r" : server?.name || prefix,
    });
  }
  return [...groups.values()];
}

function parseProvider(request) {
  const provider = new URL(request.url).searchParams.get("provider") || "opencode";
  return OPENCODE_PROVIDERS.has(provider) ? provider : null;
}

// GET /api/opencode-combo?provider=opencode - current config (API keys masked).
export async function GET(request) {
  try {
    const provider = parseProvider(request);
    if (!provider) return NextResponse.json({ error: "Unsupported provider" }, { status: 400 });

    const settings = await getSettings();
    const cfg = normalizeConfig(settings.opencodeCombo);
    const combo = await getComboByName(COMBO_NAME);

    return NextResponse.json({
      provider,
      enabled: cfg.enabled,
      excludedModels: cfg.excludedModels,
      models: await readComboGroups(provider, cfg.servers),
      servers: cfg.servers.map((s) => ({
        id: s.id,
        name: s.name,
        baseUrl: s.baseUrl,
        hasApiKey: !!s.apiKey,
        apiKeyMasked: maskKey(s.apiKey),
        prefix: s.prefix,
        nodeId: s.nodeId,
        lastModels: s.lastModels,
        lastAppliedAt: s.lastAppliedAt,
        lastError: s.lastError,
      })),
      combo: combo ? { id: combo.id, name: combo.name, models: combo.models.length } : null,
    });
  } catch (error) {
    console.log("Error reading opencode combo:", error);
    return NextResponse.json({ error: "Failed to read OpenCode combo" }, { status: 500 });
  }
}

// POST /api/opencode-combo?provider=opencode
// Body: { action: "test", baseUrl, apiKey, serverId? }
// Probes the bridge: public health endpoint + authenticated /v1/models.
export async function POST(request) {
  try {
    const provider = parseProvider(request);
    if (!provider) return NextResponse.json({ error: "Unsupported provider" }, { status: 400 });

    const body = await request.json().catch(() => ({}));

    // Per-server limit/status: read each bridge's own SQLite-backed limit state.
    if (body.action === "status") {
      const settings = await getSettings();
      const cfg = normalizeConfig(settings.opencodeCombo);
      const results = {};
      await Promise.all(cfg.servers.map(async (server) => {
        if (!server.baseUrl) return;
        try {
          const v1 = normalizeBridgeBaseUrl(server.baseUrl);
          const origin = v1.replace(/\/v1$/, "");
          const res = await fetch(`${origin}/bridge/status`, {
            headers: { Authorization: `Bearer ${server.apiKey || ""}`, Accept: "application/json" },
            signal: AbortSignal.timeout(6000),
          });
          if (!res.ok) {
            results[server.id] = { ok: false, error: `HTTP ${res.status}` };
            return;
          }
          const data = await res.json();
          const lim = data.limit || { limited: false };
          if (lim.limited) {
            recordBridgeLimit(server.id, lim.remainingSeconds || lim.retryAfterSeconds || 60, {
              resetsAt: lim.resetsAt || null,
            });
          } else {
            clearBridgeLimit(server.id);
          }
          results[server.id] = {
            ok: true,
            name: data.name || server.name,
            limit: lim,
            ipv4: data.ipv4 || [],
          };
        } catch (error) {
          results[server.id] = { ok: false, error: error?.message || "unreachable" };
        }
      }));
      return NextResponse.json({ ok: true, servers: results });
    }

    // Clear recorded limit gate on a specific bridge server (DELETE /bridge/limit)
    if (body.action === "clear-limit" && body.serverId) {
      const settings = await getSettings();
      const cfg = normalizeConfig(settings.opencodeCombo);
      const target = cfg.servers.find((s) => s.id === body.serverId);
      if (!target?.baseUrl) return NextResponse.json({ ok: false, error: "Server not found" }, { status: 404 });
      const v1 = normalizeBridgeBaseUrl(target.baseUrl);
      const origin = v1.replace(/\/v1$/, "");
      const res = await fetch(`${origin}/bridge/limit`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${target.apiKey || ""}`, Accept: "application/json" },
        signal: AbortSignal.timeout(6000),
      });
      const data = await res.json().catch(() => ({}));
      clearBridgeLimit(body.serverId);
      return NextResponse.json({ ok: res.ok, ...data });
    }

    if (body.action !== "test") return NextResponse.json({ error: "Unknown action" }, { status: 400 });

    let apiKey = String(body.apiKey || "").trim();
    if (!apiKey && body.serverId) {
      const settings = await getSettings();
      const cfg = normalizeConfig(settings.opencodeCombo);
      apiKey = cfg.servers.find((s) => s.id === body.serverId)?.apiKey || "";
    }
    if (!body.baseUrl) return NextResponse.json({ ok: false, error: "Base URL is required" }, { status: 400 });

    let v1;
    try {
      v1 = normalizeBridgeBaseUrl(body.baseUrl);
    } catch (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
    }
    const origin = v1.replace(/\/v1$/, "");
    const started = Date.now();

    // 1) Public health check.
    let health = null;
    try {
      const res = await fetch(`${origin}/bridge/health`, { signal: AbortSignal.timeout(6000) });
      health = res.ok ? await res.json().catch(() => ({})) : { error: `HTTP ${res.status}` };
    } catch (error) {
      health = { error: error?.message || "unreachable" };
    }

    // 2) Authenticated models probe: validates the API key end-to-end.
    let models = null;
    let modelsError = null;
    try {
      const res = await fetch(`${v1}/models`, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        models = (data?.data || data?.models || []).length;
      } else {
        const text = await res.text().catch(() => "");
        modelsError = `HTTP ${res.status}${text ? `: ${text.slice(0, 160)}` : ""}`;
      }
    } catch (error) {
      modelsError = error?.message || "models probe failed";
    }

    const ok = models !== null;
    return NextResponse.json({
      ok,
      latencyMs: Date.now() - started,
      health,
      models,
      error: ok ? null : modelsError || health?.error || "Server not reachable",
    });
  } catch (error) {
    console.log("Error testing opencode combo server:", error);
    return NextResponse.json({ ok: false, error: error?.message || "Failed to test server" }, { status: 500 });
  }
}
// Body: { enabled, servers: [{ id, name, baseUrl, apiKey }] }
// Empty apiKey on an existing server keeps the stored key.
// PUT /api/opencode-combo?provider=opencode
// Body: { enabled, servers: [{ id, name, baseUrl, apiKey }] }
export async function PUT(request) {
  try {
    const provider = parseProvider(request);
    if (!provider) return NextResponse.json({ error: "Unsupported provider" }, { status: 400 });

    const body = await request.json().catch(() => ({}));
    const settings = await getSettings();
    const current = normalizeConfig(settings.opencodeCombo);
    const currentById = new Map(current.servers.map((s) => [s.id, s]));

    const incoming = Array.isArray(body.servers) ? body.servers : [];
    const servers = incoming.map((s) => {
      const id = s.id || generateId();
      const prev = currentById.get(id);
      const apiKey = String(s.apiKey || "").trim() || prev?.apiKey || "";
      return {
        id,
        name: String(s.name || "").trim(),
        baseUrl: String(s.baseUrl || "").trim(),
        apiKey,
        nodeId: prev?.nodeId || null,
        prefix: prev?.prefix || null,
        connectionId: prev?.connectionId || null,
        lastModels: prev?.lastModels || 0,
        lastAppliedAt: prev?.lastAppliedAt || null,
        lastError: null,
      };
    });

    if (incoming.some((s, i) => !servers[i].name || !servers[i].baseUrl)) {
      return NextResponse.json({ error: "Each server needs a name and base URL" }, { status: 400 });
    }

    const enabled = body.enabled === true;
    const excludedModels = Array.isArray(body.excludedModels)
      ? [...new Set(body.excludedModels.map(String))]
      : current.excludedModels;
    let cfg = { enabled, servers, excludedModels };
    await updateSettings({ opencodeCombo: cfg });

    let applied = null;
    if (enabled) {
      if (servers.length === 0) return NextResponse.json({ error: "Add at least one bridge server first" }, { status: 400 });
      applied = await applyCombo(provider, cfg);
      cfg = { enabled, servers: applied.servers, excludedModels };
      await updateSettings({ opencodeCombo: cfg });
    } else {
      // Toggle OFF: remove the managed combo so it disappears from the Combo page.
      const combo = await getComboByName(COMBO_NAME);
      if (combo) await deleteCombo(combo.id);
      // Remove the transparent bridge accounts from the OpenCode provider too.
      const providerConns = await getProviderConnections({ provider });
      for (const c of providerConns) {
        if (c.providerSpecificData?.opencodeBridge === true) {
          await deleteProviderConnection(c.id).catch(() => {});
        }
      }
    }

    return NextResponse.json({
      ok: true,
      provider,
      enabled,
      excludedModels: cfg.excludedModels,
      models: await readComboGroups(provider, cfg.servers),
      servers: cfg.servers.map((s) => ({
        id: s.id, name: s.name, baseUrl: s.baseUrl, prefix: s.prefix,
        hasApiKey: !!s.apiKey, apiKeyMasked: maskKey(s.apiKey), lastModels: s.lastModels, lastError: s.lastError,
      })),
      combo: applied?.combo || null,
    });
  } catch (error) {
    console.log("Error saving opencode combo:", error);
    return NextResponse.json({ error: error?.message || "Failed to save OpenCode combo" }, { status: 500 });
  }
}
