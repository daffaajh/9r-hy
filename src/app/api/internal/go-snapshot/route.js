import crypto from "crypto";
import { NextResponse } from "next/server";
import {
  getSettings,
  getApiKeys,
  getProviderConnections,
  getProxyPools,
  getCombos,
} from "@/lib/localDb";
import { getAdapter } from "@/lib/db/driver.js";
import registryProviders from "open-sse/providers/registry/index.js";

export const dynamic = "force-dynamic";

const ALLOWED_PROVIDER_IDS = new Set([
  "openrouter-oauth",
  "openrouter",
  "kilocode",
  "groq",
  "cerebras",
  "nvidia",
  "deepseek",
  "chutes",
  "mistral",
  "siliconflow",
]);

function hasValidGoSecret(request) {
  const expected = process.env.GO_INTERNAL_SECRET;
  const provided = request.headers.get("x-9r-go-secret");
  if (!expected || !provided) return false;
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function resolveProxyUrl(conn, proxyPoolMap) {
  const psd = conn?.providerSpecificData;
  if (!psd || typeof psd !== "object") return "";

  let rawUrl = "";
  let poolType = "";

  if (psd.proxyPoolId) {
    const pool = proxyPoolMap.get(psd.proxyPoolId);
    if (pool && pool.isActive !== false && pool.proxyUrl) {
      rawUrl = String(pool.proxyUrl).trim();
      poolType = String(pool.type || "").trim().toLowerCase();
    }
  } else if (psd.connectionProxyEnabled && psd.connectionProxyUrl) {
    rawUrl = String(psd.connectionProxyUrl).trim();
  }

  if (!rawUrl) return "";
  if (poolType.startsWith("socks") || /^socks/i.test(rawUrl)) {
    return "__unsupported_proxy__";
  }
  if (/^https?:\/\//i.test(rawUrl)) {
    return rawUrl;
  }
  return "__unsupported_proxy__";
}

export async function GET(request) {
  if (!hasValidGoSecret(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [settings, apiKeyRows, connections, proxyPools, comboRows, db] = await Promise.all([
    getSettings(),
    getApiKeys(),
    getProviderConnections(),
    getProxyPools(),
    getCombos(),
    getAdapter(),
  ]);

  const blockedIpsByKeyId = new Map();
  try {
    const blockedRows = db.all(`SELECT apiKeyId, ip FROM apiKeyIpActivity WHERE isBlocked = 1`);
    for (const row of blockedRows || []) {
      if (!row?.apiKeyId || !row?.ip) continue;
      if (!blockedIpsByKeyId.has(row.apiKeyId)) blockedIpsByKeyId.set(row.apiKeyId, []);
      blockedIpsByKeyId.get(row.apiKeyId).push(String(row.ip).trim());
    }
  } catch {
    // Table may not exist yet on fresh DB before migration; ignore.
  }

  const apiKeys = {};
  for (const k of apiKeyRows || []) {
    if (!k?.key) continue;
    apiKeys[k.key] = {
      id: k.id,
      name: k.name || "",
      isActive: k.isActive !== false,
      expiresAt: k.expiresAt || null,
      restricted: Boolean(k.access?.restricted),
      hasLimit: Boolean(k.limit && Number(k.limit.value) > 0),
      blockedIps: blockedIpsByKeyId.get(k.id) || [],
    };
  }

  const proxyPoolMap = new Map();
  for (const pool of proxyPools || []) {
    if (pool?.id) proxyPoolMap.set(pool.id, pool);
  }

  const connsByProvider = new Map();
  for (const conn of connections || []) {
    if (!conn?.provider || !ALLOWED_PROVIDER_IDS.has(conn.provider)) continue;
    if (conn.isActive === false || conn.testStatus === "unavailable") continue;
    const token = conn.accessToken || conn.apiKey;
    if (!token) continue;
    if (!connsByProvider.has(conn.provider)) connsByProvider.set(conn.provider, []);
    connsByProvider.get(conn.provider).push(conn);
  }

  const providers = {};
  for (const entry of registryProviders) {
    if (!entry?.id || !ALLOWED_PROVIDER_IDS.has(entry.id)) continue;
    const baseUrl = entry.transport?.baseUrl;
    if (!baseUrl) continue;

    const rawConns = connsByProvider.get(entry.id) || [];
    rawConns.sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999));

    const accounts = rawConns.map((conn) => {
      const account = {
        id: conn.id,
        name: conn.name || conn.email || conn.id,
        token: conn.accessToken || conn.apiKey,
        priority: Number.isFinite(conn.priority) ? conn.priority : 999,
        proxyUrl: resolveProxyUrl(conn, proxyPoolMap),
      };
      if (entry.id === "kilocode" && conn.providerSpecificData?.organizationId) {
        account.extraHeaders = {
          "X-Kilocode-OrganizationID": String(conn.providerSpecificData.organizationId),
        };
      }
      return account;
    });

    const providerSnapshot = {
      id: entry.id,
      baseUrl,
      headers: entry.transport?.headers ? { ...entry.transport.headers } : {},
      accounts,
    };

    const keys = new Set([entry.id]);
    if (entry.alias) keys.add(entry.alias);
    if (entry.uiAlias) keys.add(entry.uiAlias);
    if (Array.isArray(entry.aliases)) {
      for (const a of entry.aliases) {
        if (a) keys.add(a);
      }
    }

    for (const key of keys) {
      providers[key] = providerSnapshot;
    }
  }

  const comboStrategies =
    settings?.comboStrategies && typeof settings.comboStrategies === "object"
      ? settings.comboStrategies
      : {};

  const combos = {};
  for (const c of comboRows || []) {
    if (!c?.name || !Array.isArray(c.models) || c.models.length === 0) continue;
    const models = c.models
      .map((entry) => {
        if (typeof entry === "string") return entry.trim();
        if (entry && typeof entry === "object" && typeof entry.model === "string") {
          return entry.model.trim();
        }
        return "";
      })
      .filter(Boolean);
    if (models.length === 0) continue;

    const origName = String(c.name).trim();
    if (!origName) continue;
    const rawStrategy =
      comboStrategies[c.id] ||
      comboStrategies[origName] ||
      c.strategy ||
      c.kind ||
      "fallback";
    const strategy = String(rawStrategy).trim().toLowerCase() || "fallback";

    combos[origName.toLowerCase()] = {
      name: origName,
      models,
      strategy,
    };
  }

  return NextResponse.json({
    generatedAt: Date.now(),
    requireApiKey: settings?.requireApiKey !== false,
    apiKeys,
    providers,
    combos,
  });
}
