import {
  createProxyPool,
  deleteProxyPool,
  getProviderConnections,
  getProxyPools,
  getSettings,
  updateProviderConnection,
  updateProxyPool,
  updateSettings,
} from "@/lib/localDb";
import { testProxyUrl } from "@/lib/network/proxyTest";

const PUBLIC_HTTP_PROXY_SOURCES = [
  "https://api.proxyscrape.com/v2/?request=displayproxies&protocol=http&timeout=5000&country=all&ssl=all&anonymity=all",
  "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt",
  "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt",
];

const IP_PORT_RE = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/;
const AUTO_PROXY_PREFIX = "Auto HTTP ";
const TWO_DAYS_MS = 48 * 60 * 60 * 1000;
const HEALTH_CHECK_INTERVAL_MS = 30 * 60 * 1000;

function isAutoHttpPool(pool) {
  return pool?.type === "http" && typeof pool?.name === "string" && pool.name.startsWith(AUTO_PROXY_PREFIX);
}

function isValidIpPort(line) {
  const m = line.trim().match(IP_PORT_RE);
  if (!m) return false;
  const octets = m[1].split(".").map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return false;
  const port = Number(m[2]);
  return port >= 1 && port <= 65535;
}

async function fetchSourceText(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, cache: "no-store" });
    if (!res.ok) return "";
    return await res.text();
  } catch {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export async function findActiveHttpProxies({ limit = 3, maxCandidates = 60, excludeUrls = new Set() } = {}) {
  const targetCount = Math.min(20, Math.max(1, Math.floor(Number(limit) || 3)));
  const candidateCap = Math.min(120, Math.max(10, Math.floor(Number(maxCandidates) || 60)));

  const texts = await Promise.all(PUBLIC_HTTP_PROXY_SOURCES.map((src) => fetchSourceText(src)));
  const candidates = [];
  const seen = new Set();

  for (const text of texts) {
    if (!text) continue;
    for (const rawLine of text.split(/\r?\n/)) {
      const cleaned = rawLine.trim().replace(/^https?:\/\//i, "");
      if (!isValidIpPort(cleaned)) continue;
      const proxyUrl = `http://${cleaned}`;
      const key = proxyUrl.toLowerCase();
      if (excludeUrls.has(key) || seen.has(key)) continue;
      seen.add(key);
      candidates.push({ hostPort: cleaned, proxyUrl });
    }
  }

  shuffleInPlace(candidates);
  const queue = candidates.slice(0, candidateCap);
  const active = [];
  let tested = 0;
  let cursor = 0;

  const CONCURRENCY = 8;
  const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    while (cursor < queue.length && active.length < targetCount) {
      const item = queue[cursor++];
      if (!item) break;
      tested += 1;
      const result = await testProxyUrl({ proxyUrl: item.proxyUrl, timeoutMs: 5000 });
      if (result?.ok && active.length < targetCount) {
        active.push({ ...item, elapsedMs: result.elapsedMs || 0 });
      }
    }
  });

  await Promise.all(workers);
  return { totalCandidates: candidates.length, tested, active };
}

async function bindProxyToConnections(connections, proxyPoolId, onlyMatchingIds = null) {
  let bound = 0;
  for (const conn of connections) {
    if (!conn?.id) continue;
    const currentPoolId = conn?.providerSpecificData?.proxyPoolId || null;
    if (onlyMatchingIds && currentPoolId && !onlyMatchingIds.has(currentPoolId)) {
      continue;
    }
    if (currentPoolId === proxyPoolId) continue;
    await updateProviderConnection(conn.id, {
      providerSpecificData: {
        ...(conn.providerSpecificData || {}),
        proxyPoolId,
      },
    });
    bound += 1;
  }
  return bound;
}

/**
 * Run an Auto HTTP Proxy cycle:
 * - Creates fresh active HTTP proxies when none exist, on 2-day rotation (`forceRotate`),
 *   or when existing Auto HTTP proxies fail health check.
 * - Automatically binds the active proxy to all provider connections (API key / OAuth / etc.).
 * - Permanently deletes dead or replaced Auto HTTP proxies.
 */
export async function runAutoHttpProxyCycle({ forceRotate = false, targetCount = 3, maxCandidates = 60 } = {}) {
  if (globalThis._autoHttpProxyInFlight) {
    return globalThis._autoHttpProxyInFlight;
  }

  const task = (async () => {
    const [existingPools, connections] = await Promise.all([
      getProxyPools().catch(() => []),
      getProviderConnections().catch(() => []),
    ]);

    const autoPools = existingPools.filter(isAutoHttpPool);
    const excludeUrls = new Set(existingPools.map((p) => String(p.proxyUrl || "").trim().toLowerCase()));

    let deadAutoPools = [];
    let liveAutoPools = [];

    if (!forceRotate && autoPools.length > 0) {
      const checks = await Promise.all(
        autoPools.map(async (pool) => ({
          pool,
          ok: Boolean((await testProxyUrl({ proxyUrl: pool.proxyUrl, timeoutMs: 5000 }))?.ok),
        }))
      );
      for (const item of checks) {
        if (item.ok) liveAutoPools.push(item.pool);
        else deadAutoPools.push(item.pool);
      }
    } else if (forceRotate) {
      // On 2-day rotation, all previous Auto HTTP proxies are marked for replacement & permanent deletion.
      deadAutoPools = [...autoPools];
    }

    const needFresh = liveAutoPools.length === 0 || deadAutoPools.length > 0;
    const createdPools = [];
    let tested = 0;
    let totalCandidates = 0;

    if (needFresh) {
      const want = liveAutoPools.length === 0 ? targetCount : deadAutoPools.length;
      const found = await findActiveHttpProxies({ limit: want, maxCandidates, excludeUrls });
      tested = found.tested;
      totalCandidates = found.totalCandidates;

      const now = new Date().toISOString();
      for (const item of found.active) {
        const created = await createProxyPool({
          name: `${AUTO_PROXY_PREFIX}${item.hostPort}`,
          proxyUrl: item.proxyUrl,
          noProxy: "",
          isActive: true,
          strictProxy: false,
          type: "http",
        });
        await updateProxyPool(created.id, {
          testStatus: "active",
          lastTestedAt: now,
          lastError: null,
          isActive: true,
        }).catch(() => {});
        createdPools.push({ ...created, testStatus: "active", elapsedMs: item.elapsedMs });
      }
    }

    const availablePool = createdPools[0] || liveAutoPools[0] || null;
    let boundConnections = 0;
    let deletedCount = 0;

    if (availablePool) {
      const deadIds = deadAutoPools.length > 0 ? new Set(deadAutoPools.map((p) => p.id)) : null;
      // Apply to connections that used a replaced/dead proxy, or to all connections when rotating/initializing.
      const onlyMatching = (!forceRotate && liveAutoPools.length > 0 && deadIds) ? deadIds : null;
      boundConnections = await bindProxyToConnections(connections, availablePool.id, onlyMatching);

      for (const oldPool of deadAutoPools) {
        const ok = await deleteProxyPool(oldPool.id).catch(() => false);
        if (ok) deletedCount += 1;
      }
    }

    const nowIso = new Date().toISOString();
    if (forceRotate || createdPools.length > 0) {
      await updateSettings({ autoHttpProxyLastRunAt: nowIso }).catch(() => {});
    }

    return {
      ok: Boolean(availablePool),
      candidates: totalCandidates,
      tested,
      added: createdPools.length,
      deleted: deletedCount,
      boundConnections,
      proxies: createdPools,
      activeProxyId: availablePool?.id || null,
    };
  })();

  globalThis._autoHttpProxyInFlight = task;
  try {
    return await task;
  } finally {
    globalThis._autoHttpProxyInFlight = null;
  }
}

export function startAutoHttpProxyScheduler() {
  if (globalThis._autoHttpProxyTimer) return;

  const tick = async () => {
    try {
      const settings = await getSettings();
      if (!settings?.autoHttpProxyEnabled) return;
      const lastRunMs = settings.autoHttpProxyLastRunAt ? Date.parse(settings.autoHttpProxyLastRunAt) : 0;
      const dueForTwoDayRotation = !Number.isFinite(lastRunMs) || lastRunMs <= 0 || (Date.now() - lastRunMs >= TWO_DAYS_MS);
      await runAutoHttpProxyCycle({ forceRotate: dueForTwoDayRotation, targetCount: 3 });
    } catch (err) {
      console.warn("[AutoHttpProxy] Scheduler tick failed:", err?.message || err);
    }
  };

  globalThis._autoHttpProxyTimer = setInterval(tick, HEALTH_CHECK_INTERVAL_MS);
  if (globalThis._autoHttpProxyTimer.unref) globalThis._autoHttpProxyTimer.unref();
}
