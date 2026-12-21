import {
  createProxyPool,
  deleteProxyPool,
  getProviderConnectionById,
  getProviderConnections,
  getProxyPools,
  getSettings,
  updateProviderConnection,
  updateProxyPool,
  updateSettings,
} from "@/lib/localDb";
import { testProxyUrl } from "@/lib/network/proxyTest";

const PRIORITY_PROXY_SOURCES = [
  {
    type: "text",
    url: "https://api.proxyscrape.com/v2/?request=displayproxies&protocol=http&timeout=3000&country=all&ssl=yes&anonymity=all",
  },
  {
    type: "text",
    url: "https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=http&proxy_format=ipport&format=text&timeout=5000",
  },
  {
    type: "text",
    url: "https://api.proxyscrape.com/v3/free-proxy-list/get?request=displayproxies&protocol=http&proxy_format=ipport&format=text&timeout=5000",
  },
  {
    type: "text",
    url: "https://www.proxy-list.download/api/v1/get?type=https",
  },
  {
    type: "geonode",
    url: "https://proxylist.geonode.com/api/proxy-list?limit=100&page=1&sort_by=lastChecked&sort_type=desc&protocols=https%2Chttp",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/https.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/iplocate/free-proxy-list/main/protocols/https.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/elliottophellia/yakumo/master/results/http/global/http_checked.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/Skillter/ProxyGather/master/proxies/working-proxies-http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/prxchk/proxy-list/main/http.txt",
  },
  {
    type: "html",
    url: "https://www.sslproxies.org/",
  },
  {
    type: "html",
    url: "https://free-proxy-list.net/",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/roosterkid/openproxylist/main/HTTPS_RAW.txt",
  },
  {
    type: "text",
    url: "https://cdn.jsdelivr.net/gh/databay-labs/free-proxy-list/https.txt",
  },
  {
    type: "text",
    url: "https://proxyspace.pro/https.txt",
  },
  {
    type: "text",
    url: "https://api.proxyscrape.com/v2/?request=displayproxies&protocol=http&timeout=10000&country=all&ssl=all&anonymity=elite",
  },
  {
    type: "text",
    url: "https://api.proxyscrape.com/v2/?request=displayproxies&protocol=http&timeout=10000&country=all&ssl=all&anonymity=anonymous",
  },
  {
    type: "text",
    url: "https://www.proxy-list.download/api/v1/get?type=http&anon=elite",
  },
  {
    type: "geonode",
    url: "https://proxylist.geonode.com/api/proxy-list?limit=100&page=2&sort_by=lastChecked&sort_type=desc&protocols=https%2Chttp",
  },
  {
    type: "html",
    url: "https://www.us-proxy.org/",
  },
  {
    type: "html",
    url: "https://free-proxy-list.net/uk-proxy.html",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/aslisk/proxyhttps/main/https.txt",
  },
  // Additional reliable sources for 500-1000 proxies
  {
    type: "text",
    url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/https.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/http/data.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/https/data.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/https.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/https.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/mmpx12/proxy-list/main/http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/mmpx12/proxy-list/main/https.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/rdavydov/proxy-list/main/proxies/http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/rdavydov/proxy-list/main/proxies/https.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/B4RC0DE-TM/proxy-list/main/HTTP.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/B4RC0DE-TM/proxy-list/main/HTTPS.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/ErcinDedeoglu/proxies/main/proxies/http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/ErcinDedeoglu/proxies/main/proxies/https.txt",
  },
  {
    type: "text",
    url: "https://api.openproxylist.xyz/http.txt",
  },
  {
    type: "text",
    url: "https://api.openproxylist.xyz/https.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/officialputuid/KangProxy/KangProxy/http/http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/officialputuid/KangProxy/KangProxy/https/https.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/Yemris/Htaccess-Proxy-List/master/list.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/clarketm/proxy-list/master/proxy-list-raw.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/sunny9577/proxy-scraper/master/generated/http_proxies.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/im-razvan/proxy_list/main/http.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/saisuiu/Lionkings-Http-Proxys-Proxies/main/free.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/almroot/proxylist/master/list.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/hendrikbgr/Free-Proxy-Repo/master/proxy_list.txt",
  },
  {
    type: "text",
    url: "https://raw.githubusercontent.com/andigwandi/free-proxy/main/proxy_list.txt",
  },
];

const FALLBACK_PROXY_SOURCES = [
  "https://spys.me/proxy.txt",
  "https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/http.txt",
  "https://raw.githubusercontent.com/proxylist-to/proxy-list/main/http.txt",
  "https://raw.githubusercontent.com/B4RC0DE-TM/proxy-list/main/HTTP.txt",
  "https://raw.githubusercontent.com/Anonym0usWork1221/Free-Proxies/main/proxy_files/http_proxies.txt",
  "https://raw.githubusercontent.com/zevtyardt/proxy-list/main/http.txt",
  "https://www.proxy-list.download/api/v1/get?type=http",
  "https://proxyspace.pro/http.txt",
  "https://api.openproxylist.xyz/http.txt",
  "https://cdn.jsdelivr.net/gh/databay-labs/free-proxy-list/http.txt",
  "https://raw.githubusercontent.com/iplocate/free-proxy-list/main/protocols/http.txt",
  "https://raw.githubusercontent.com/ErcinDedeoglu/proxies/main/proxies/https.txt",
  "https://raw.githubusercontent.com/MuRongPIG/Proxy-Master/main/http.txt",
  "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt",
  "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt",
  "https://raw.githubusercontent.com/clarketm/proxy-list/master/proxy-list-raw.txt",
  "https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/http.txt",
  "https://raw.githubusercontent.com/mmpx12/proxy-list/main/http.txt",
  "https://raw.githubusercontent.com/sunny9577/proxy-scraper/master/generated/http_proxies.txt",
  "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/http/data.txt",
  "https://raw.githubusercontent.com/officialputuid/KangProxy/KangProxy/http/http.txt",
  "https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-http.txt",
  "https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/http.txt",
  "https://raw.githubusercontent.com/dpangestuw/Free-Proxy/main/http_proxies.txt",
  "https://raw.githubusercontent.com/rdavydov/proxy-list/main/proxies/http.txt",
  "https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/http.txt",
  "https://raw.githubusercontent.com/im-razvan/proxy_list/main/http.txt",
  "https://raw.githubusercontent.com/saisuiu/Lionkings-Http-Proxys-Proxies/main/free.txt",
  "https://raw.githubusercontent.com/almroot/proxylist/master/list.txt",
  "https://raw.githubusercontent.com/hendrikbgr/Free-Proxy-Repo/master/proxy_list.txt",
  "https://raw.githubusercontent.com/andigwandi/free-proxy/main/proxy_list.txt",
];

// Ping fast anycast endpoints with zero rate-limiting first; fall back to api.ipify.org only if needed
const FARM_TEST_URLS = [
  "https://www.gstatic.com/generate_204",
  "https://cp.cloudflare.com/generate_204",
  "https://api.ipify.org",
];
const FARM_TEST_URL = FARM_TEST_URLS[0];
const FARM_TEST_METHOD = "GET";
const FARM_TEST_TIMEOUT_MS = 6000;

async function probeProxyReliable(proxyUrl, timeoutMs = 5500) {
  let lastResult = { ok: false, error: "probe failed" };
  for (let i = 0; i < 2; i++) {
    const res = await testProxyUrl({
      proxyUrl,
      testUrl: FARM_TEST_URLS[i],
      method: FARM_TEST_METHOD,
      timeoutMs,
    }).catch((err) => ({ ok: false, error: err?.message || "probe failed" }));
    if (res?.ok) return res;
    lastResult = res;
  }
  return lastResult;
}

async function hasDirectInternetConnectivity() {
  for (const url of FARM_TEST_URLS.slice(0, 2)) {
    try {
      const res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(3500) });
      if (res.ok || res.status === 204) return true;
    } catch {
      // try next
    }
  }
  return false;
}

export const BUILTIN_SOURCE_COUNT = PRIORITY_PROXY_SOURCES.length + FALLBACK_PROXY_SOURCES.length;

function extractLinesByType(raw, type = "auto") {
  if (!raw) return [];
  if (type === "geonode") {
    try {
      const parsed = JSON.parse(raw);
      const rows = Array.isArray(parsed?.data) ? parsed.data : [];
      return rows.map((r) => `${r.ip}:${r.port}`);
    } catch {
      return [];
    }
  }
  if (type === "html" || type === "auto") {
    const out = [];
    const tdRe = /(\d{1,3}(?:\.\d{1,3}){3})<\/td>\s*<td>(\d{1,5})/g;
    let m;
    while ((m = tdRe.exec(raw)) !== null) out.push(`${m[1]}:${m[2]}`);
    const plain = raw.match(/\b\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}\b/g) || [];
    return out.concat(plain);
  }
  return raw.split(/\r?\n/);
}

const IP_PORT_RE = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/;
const AUTO_PROXY_PREFIX = "Auto HTTP ";
const TWO_DAYS_MS = 48 * 60 * 60 * 1000;
const HEALTH_CHECK_INTERVAL_MS = 30 * 60 * 1000;

function defaultFarmState() {
  return {
    running: false,
    phase: "idle",
    startedAt: null,
    totalCandidates: 0,
    tested: 0,
    valid: 0,
    lost: 0,
    targetNeeded: 0,
    etaSeconds: 0,
    elapsedSeconds: 0,
    lastResult: null,
  };
}

export function getFarmProgress() {
  if (!globalThis._proxyFarmState) {
    globalThis._proxyFarmState = defaultFarmState();
  }
  const cur = globalThis._proxyFarmState;
  if (cur.running && cur.startedAt) {
    return {
      ...cur,
      elapsedSeconds: Math.max(0, Math.round((Date.now() - cur.startedAt) / 1000)),
    };
  }
  return { ...cur };
}

function updateFarmState(patch) {
  const cur = getFarmProgress();
  const next = { ...cur, ...patch };
  if (next.startedAt) {
    next.elapsedSeconds = Math.max(0, Math.round((Date.now() - next.startedAt) / 1000));
  }
  if (next.running && next.startedAt && next.tested > 0 && next.totalCandidates > next.tested) {
    const elapsedSec = (Date.now() - next.startedAt) / 1000;
    const rate = next.tested / Math.max(0.5, elapsedSec);
    const remainingCandidates = Math.max(0, next.totalCandidates - next.tested);
    next.etaSeconds = Math.max(1, Math.round(remainingCandidates / Math.max(0.1, rate)));
  } else if (!next.running) {
    next.etaSeconds = 0;
  }
  globalThis._proxyFarmState = next;
  return next;
}

function getApplyGreenStateObj() {
  if (!globalThis._applyGreenState) {
    globalThis._applyGreenState = {
      running: false,
      phase: "idle",
      startedAt: 0,
      finishedAt: 0,
      totalTargets: 0,
      processedTargets: 0,
      testedCandidates: 0,
      applied: 0,
      deletedOldProxies: 0,
      deletedDeadProxies: 0,
      unassignedConnections: 0,
      currentTarget: "",
      lastResult: null,
    };
  }
  return globalThis._applyGreenState;
}

function updateApplyGreenState(patch) {
  Object.assign(getApplyGreenStateObj(), patch);
}

export function getApplyGreenProgress() {
  const s = getApplyGreenStateObj();
  const endTs = s.running ? Date.now() : (s.finishedAt || s.startedAt);
  const elapsedSeconds = s.startedAt ? Math.max(0, Math.round((endTs - s.startedAt) / 1000)) : 0;
  return { ...s, elapsedSeconds };
}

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

export async function findActiveHttpProxies({ limit = 10, maxCandidates = 100, excludeUrls = new Set(), onlySources = null } = {}) {
  const targetCount = Math.min(50, Math.max(1, Math.floor(Number(limit) || 10)));
  const candidateCap = Math.min(200, Math.max(20, Math.floor(Number(maxCandidates) || 100)));

  updateFarmState({
    running: true,
    phase: "fetching",
    startedAt: Date.now(),
    totalCandidates: 0,
    tested: 0,
    valid: 0,
    lost: 0,
    targetNeeded: targetCount,
    etaSeconds: 0,
  });

  const hasOnlySources = Array.isArray(onlySources) && onlySources.length > 0;
  let allPriority;
  if (hasOnlySources) {
    allPriority = onlySources.map((s) => ({ type: s.type || "auto", url: s.url }));
  } else {
    const settings = await getSettings().catch(() => ({}));
    const customSources = Array.isArray(settings?.customProxySources) ? settings.customProxySources : [];
    allPriority = [
      ...customSources.map((s) => ({ type: s.type || "auto", url: s.url })),
      ...PRIORITY_PROXY_SOURCES,
    ];
  }

  const priorityTexts = await Promise.all(
    allPriority.map(async (src) => {
      const raw = await fetchSourceText(src.url);
      return extractLinesByType(raw, src.type);
    })
  );

  const candidates = [];
  const seen = new Set();

  const pushLines = (lines) => {
    for (const rawLine of lines) {
      const cleaned = String(rawLine || "").trim().replace(/^https?:\/\//i, "");
      if (!isValidIpPort(cleaned)) continue;
      const proxyUrl = `http://${cleaned}`;
      const key = proxyUrl.toLowerCase();
      if (excludeUrls.has(key) || seen.has(key)) continue;
      seen.add(key);
      candidates.push({ hostPort: cleaned, proxyUrl });
    }
  };

  for (const lines of priorityTexts) pushLines(lines);

  if (!hasOnlySources && candidates.length < candidateCap) {
    const fallbackTexts = await Promise.all(FALLBACK_PROXY_SOURCES.map((src) => fetchSourceText(src)));
    const fallbackPool = [];
    for (const text of fallbackTexts) {
      if (!text) continue;
      const matches = text.match(/\b\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}\b/g) || [];
      for (const line of matches) fallbackPool.push(line);
    }
    shuffleInPlace(fallbackPool);
    pushLines(fallbackPool.slice(0, candidateCap * 2));
  }

  const queue = candidates.slice(0, candidateCap);
  updateFarmState({ phase: "testing", totalCandidates: queue.length });

  const active = [];
  let tested = 0;
  let valid = 0;
  let lost = 0;
  let cursor = 0;

  const CONCURRENCY = 10;
  const bufferTarget = targetCount + Math.min(4, Math.ceil(targetCount * 0.5));
  const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    while (cursor < queue.length && active.length < bufferTarget) {
      const item = queue[cursor++];
      if (!item) break;
      const result = await testProxyUrl({ proxyUrl: item.proxyUrl, testUrl: FARM_TEST_URL, method: FARM_TEST_METHOD, timeoutMs: FARM_TEST_TIMEOUT_MS });
      tested += 1;
      if (result?.ok) {
        valid += 1;
        if (active.length < bufferTarget) {
          active.push({ ...item, elapsedMs: result.elapsedMs || 0 });
        }
      } else {
        lost += 1;
      }
      updateFarmState({ tested, valid, lost });
    }
  });

  await Promise.all(workers);

  // Re-test & ping all valid candidates before applying/saving
  updateFarmState({ phase: "verifying" });
  const verified = [];
  await Promise.all(
    active.map(async (item) => {
      const recheck = await testProxyUrl({ proxyUrl: item.proxyUrl, testUrl: FARM_TEST_URL, method: FARM_TEST_METHOD, timeoutMs: FARM_TEST_TIMEOUT_MS });
      if (recheck?.ok) {
        verified.push({ ...item, elapsedMs: recheck.elapsedMs || item.elapsedMs || 0 });
      } else {
        valid = Math.max(0, valid - 1);
        lost += 1;
      }
    })
  );
  verified.sort((a, b) => (a.elapsedMs || 0) - (b.elapsedMs || 0));
  updateFarmState({ valid, lost });

  return { totalCandidates: queue.length, tested, valid, lost, active: verified.slice(0, targetCount) };
}

function connLabel(conn) {
  return `${conn.provider} (${conn.name || conn.email || conn.id.slice(0, 6)})`;
}

/**
 * Run 1-to-1 Auto HTTP Proxy Cycle:
 * - Ensures every active provider connection (API key / OAuth) gets its OWN unique proxy (1:1).
 * - Never reuses a proxy already marked "used" on another connection.
 * - Re-tests & pings proxies before applying.
 * - Leaves excess valid proxies in "unused" standby queue.
 * - Permanently deletes dead or replaced Auto HTTP proxies.
 */
export async function runAutoHttpProxyCycle({
  forceRotate = false,
  extraStandby = 3,
  maxCandidates = 120,
} = {}) {
  if (globalThis._autoHttpProxyInFlight) {
    return globalThis._autoHttpProxyInFlight;
  }
  // Shared farm lock: let the background auto farm cycle finish first.
  if (globalThis._autoFarmInFlight) {
    console.log("[ProxyFarm] Skipped: auto farm cycle is running");
    return { ok: false, skipped: true, reason: "auto farm running" };
  }

  const task = (async () => {
    try {
      const [existingPools, allConnections] = await Promise.all([
        getProxyPools().catch(() => []),
        getProviderConnections().catch(() => []),
      ]);

      const activeConnections = allConnections.filter((c) => c.isActive !== false);
      const poolById = new Map(existingPools.map((p) => [p.id, p]));
      const excludeUrls = new Set(existingPools.map((p) => String(p.proxyUrl || "").trim().toLowerCase()));

      // Track 1-to-1 ownership: only 1 connection can keep a given proxyPoolId.
      const claimedPoolIds = new Set();
      const connectionsNeedingProxy = [];
      const deadOrReplacedPoolIds = new Set();

      for (const conn of activeConnections) {
        const pid = conn?.providerSpecificData?.proxyPoolId || null;
        const pool = pid ? poolById.get(pid) : null;

        if (forceRotate) {
          if (pool && isAutoHttpPool(pool)) deadOrReplacedPoolIds.add(pool.id);
          connectionsNeedingProxy.push(conn);
          continue;
        }

        if (!pool || claimedPoolIds.has(pool.id)) {
          connectionsNeedingProxy.push(conn);
          continue;
        }

        // Health check existing bound Auto HTTP proxy
        if (isAutoHttpPool(pool)) {
          const check = await testProxyUrl({ proxyUrl: pool.proxyUrl, testUrl: FARM_TEST_URL, method: FARM_TEST_METHOD, timeoutMs: FARM_TEST_TIMEOUT_MS });
          if (!check?.ok) {
            deadOrReplacedPoolIds.add(pool.id);
            connectionsNeedingProxy.push(conn);
            continue;
          }
          await updateProxyPool(pool.id, {
            testStatus: "active",
            isActive: true,
            elapsedMs: check.elapsedMs || 0,
            lastTestedAt: new Date().toISOString(),
            lastError: null,
            usageState: "used",
            boundConnectionId: conn.id,
            boundConnectionLabel: connLabel(conn),
          }).catch(() => {});
          claimedPoolIds.add(pool.id);
        } else if (pool.isActive && pool.testStatus !== "error") {
          claimedPoolIds.add(pool.id);
        } else {
          connectionsNeedingProxy.push(conn);
        }
      }

      // Collect unused standby HTTP proxies (not bound and not previously marked used)
      const standbyPools = [];
      for (const pool of existingPools) {
        if (claimedPoolIds.has(pool.id) || deadOrReplacedPoolIds.has(pool.id)) continue;
        if (pool.type !== "http" || pool.usageState === "used") continue;
        if (!pool.isActive || pool.testStatus === "error") {
          if (isAutoHttpPool(pool)) deadOrReplacedPoolIds.add(pool.id);
          continue;
        }
        standbyPools.push(pool);
      }

      // Re-test standby proxies before using them
      const verifiedStandby = [];
      for (const pool of standbyPools) {
        const check = await testProxyUrl({ proxyUrl: pool.proxyUrl, timeoutMs: 4500 });
        if (check?.ok) {
          await updateProxyPool(pool.id, {
            testStatus: "active",
            isActive: true,
            elapsedMs: check.elapsedMs || 0,
            lastTestedAt: new Date().toISOString(),
            lastError: null,
          }).catch(() => {});
          verifiedStandby.push({ ...pool, elapsedMs: check.elapsedMs || 0 });
        } else if (isAutoHttpPool(pool)) {
          deadOrReplacedPoolIds.add(pool.id);
        }
      }

      const neededForConns = connectionsNeedingProxy.length;
      const desiredTotal = neededForConns + Math.max(0, extraStandby);
      const deficit = Math.max(0, desiredTotal - verifiedStandby.length);

      let farmStats = { totalCandidates: 0, tested: 0, valid: 0, lost: 0 };
      const newlyCreated = [];

      if (deficit > 0) {
        const found = await findActiveHttpProxies({
          limit: deficit,
          maxCandidates: Math.max(maxCandidates, deficit * 10),
          excludeUrls,
        });
        farmStats = {
          totalCandidates: found.totalCandidates,
          tested: found.tested,
          valid: found.valid,
          lost: found.lost,
        };
        const now = new Date().toISOString();
        for (const item of found.active) {
          const created = await createProxyPool({
            name: `${AUTO_PROXY_PREFIX}${item.hostPort}`,
            proxyUrl: item.proxyUrl,
            noProxy: "",
            isActive: true,
            strictProxy: true,
            type: "http",
            testStatus: "active",
            lastTestedAt: now,
            elapsedMs: item.elapsedMs || 0,
            usageState: "unused",
            boundConnectionId: null,
            boundConnectionLabel: null,
          });
          if (created) newlyCreated.push(created);
        }
      }

      updateFarmState({ phase: "applying" });
      const readyQueue = [...verifiedStandby, ...newlyCreated];
      let boundConnections = 0;

      for (const conn of connectionsNeedingProxy) {
        const proxy = readyQueue.shift();
        if (!proxy) break;

        await updateProviderConnection(conn.id, {
          providerSpecificData: {
            ...(conn.providerSpecificData || {}),
            proxyPoolId: proxy.id,
            strictProxy: true,
          },
        });
        await updateProxyPool(proxy.id, {
          usageState: "used",
          boundConnectionId: conn.id,
          boundConnectionLabel: connLabel(conn),
          isActive: true,
          strictProxy: true,
          testStatus: "active",
        }).catch(() => {});
        boundConnections += 1;
      }

      // Never unbind a dead proxy without a replacement (would leak server IP via direct traffic).
      // Only delete dead/replaced pools that are no longer referenced by any connection.
      const stillReferencedPoolIds = new Set();
      for (const conn of activeConnections) {
        const pid = conn?.providerSpecificData?.proxyPoolId;
        if (pid && deadOrReplacedPoolIds.has(pid)) {
          // Was not replaced because no standby/farmed proxy was available yet; keep strictProxy=true
          // and mark pool error so it cannot go direct and will be replaced on next tick.
          stillReferencedPoolIds.add(pid);
          await updateProxyPool(pid, {
            isActive: false,
            strictProxy: true,
            testStatus: "error",
            lastError: "Waiting for proxy replacement (strictProxy=true)",
          }).catch(() => {});
        }
      }

      let deletedCount = 0;
      for (const oldId of deadOrReplacedPoolIds) {
        if (stillReferencedPoolIds.has(oldId)) continue;
        const ok = await deleteProxyPool(oldId).catch(() => false);
        if (ok) deletedCount += 1;
      }

      const nowIso = new Date().toISOString();
      if (forceRotate || newlyCreated.length > 0 || boundConnections > 0) {
        await updateSettings({ autoHttpProxyLastRunAt: nowIso }).catch(() => {});
      }

      const result = {
        ok: true,
        totalConnections: activeConnections.length,
        neededForConnections: neededForConns,
        boundConnections,
        added: newlyCreated.length,
        standbyRemaining: readyQueue.length,
        deleted: deletedCount,
        ...farmStats,
      };

      updateFarmState({ running: false, phase: "done", lastResult: result });
      return result;
    } catch (err) {
      updateFarmState({ running: false, phase: "error" });
      throw err;
    }
  })();

  globalThis._autoHttpProxyInFlight = task;
  try {
    return await task;
  } finally {
    globalThis._autoHttpProxyInFlight = null;
  }
}

/**
 * Farm proxies on demand:
 * - Farms `targetCount` active proxies, re-tests/pings them,
 *   and saves them directly into Unused / Standby queue.
 */
export async function farmProxies({ targetCount = 8, maxCandidates = 100, onlySources = null } = {}) {
  if (globalThis._autoHttpProxyInFlight) {
    return globalThis._autoHttpProxyInFlight;
  }
  // Shared farm lock: let the background auto farm cycle finish first.
  if (globalThis._autoFarmInFlight) {
    console.log("[ProxyFarm] Skipped: auto farm cycle is running");
    return { ok: false, skipped: true, reason: "auto farm running" };
  }

  const task = (async () => {
    try {
      const existingPools = await getProxyPools().catch(() => []);
      const excludeUrls = new Set(existingPools.map((p) => String(p.proxyUrl || "").trim().toLowerCase()));

      const needed = Math.min(50, Math.max(1, Math.floor(Number(targetCount) || 8)));
      const found = await findActiveHttpProxies({
        limit: needed,
        maxCandidates: Math.max(maxCandidates, needed * 10),
        excludeUrls,
        onlySources,
      });

      const now = new Date().toISOString();
      const created = [];
      for (const item of found.active) {
        const pool = await createProxyPool({
          name: `${AUTO_PROXY_PREFIX}${item.hostPort}`,
          proxyUrl: item.proxyUrl,
          noProxy: "",
          isActive: true,
          strictProxy: true,
          type: "http",
          testStatus: "active",
          lastTestedAt: now,
          elapsedMs: item.elapsedMs || 0,
          usageState: "unused",
          boundConnectionId: null,
          boundConnectionLabel: null,
        });
        if (pool) created.push(pool);
      }

      const result = {
        ok: true,
        farmedAdded: created.length,
        added: created.length,
        tested: found.tested,
        valid: found.valid,
        lost: found.lost,
        totalCandidates: found.totalCandidates,
      };
      updateFarmState({ running: false, phase: "done", lastResult: result });
      return result;
    } catch (err) {
      updateFarmState({ running: false, phase: "error", lastResult: { ok: false, error: err?.message || "Farm failed" } });
      throw err;
    }
  })();

  globalThis._autoHttpProxyInFlight = task;
  try {
    return await task;
  } finally {
    globalThis._autoHttpProxyInFlight = null;
  }
}

/**
 * Apply existing green/active unused proxies strictly 1:1 to selected providers
 * and/or specific API Key / OAuth connections:
 * - Pre-tests EVERY candidate green proxy live before binding.
 * - Any candidate that fails live test is permanently deleted, and the loop
 *   automatically tries the next candidate until a live proxy is found.
 * - Any old proxy bound to a target connection is permanently deleted when replaced.
 * - Strictly enforces 1 proxy = 1 connection (never shared across connections/providers).
 */
export async function applyActiveProxiesOneToOne({
  proxyIds = null,
  connectionIds = null,
  providers = null,
  onlyMissing = false,
  skipLiveVerify = false,
} = {}) {
  if (globalThis._applyGreenInFlight) {
    return globalThis._applyGreenInFlight;
  }

  const task = (async () => {
    updateApplyGreenState({
      running: true,
      phase: "preparing",
      startedAt: Date.now(),
      finishedAt: 0,
      totalTargets: 0,
      processedTargets: 0,
      testedCandidates: 0,
      applied: 0,
      deletedOldProxies: 0,
      deletedDeadProxies: 0,
      unassignedConnections: 0,
      currentTarget: "Loading connections & proxy pools...",
      lastResult: null,
    });

    try {
      const [existingPools, allConnections] = await Promise.all([
        getProxyPools().catch(() => []),
        getProviderConnections().catch(() => []),
      ]);

      const activeConnections = allConnections.filter((c) => c.isActive !== false);
      const poolById = new Map(existingPools.map((p) => [p.id, p]));
      const claimedPoolIds = new Set();

      const provFilter = Array.isArray(providers) && providers.length > 0
        ? new Set(providers.map((p) => String(p).trim().toLowerCase()).filter(Boolean))
        : null;
      const connFilter = Array.isArray(connectionIds) && connectionIds.length > 0
        ? new Set(connectionIds)
        : null;
      const hasExplicitSelection = Boolean(provFilter || connFilter);

      const connectionsNeedingProxy = [];
      const targetConnIdSet = new Set();

      for (const conn of activeConnections) {
        const pid = conn?.providerSpecificData?.proxyPoolId || null;
        const pool = pid ? poolById.get(pid) : null;
        const provMatch = provFilter ? provFilter.has(String(conn.provider || "").toLowerCase()) : false;
        const connMatch = connFilter ? connFilter.has(conn.id) : false;

        if (hasExplicitSelection) {
          const hasValidProxy = Boolean(pool && pool.isActive && pool.testStatus !== "error" && !claimedPoolIds.has(pool.id));
          if (provMatch || connMatch) {
            if (onlyMissing && hasValidProxy) {
              claimedPoolIds.add(pool.id);
            } else {
              connectionsNeedingProxy.push(conn);
              targetConnIdSet.add(conn.id);
            }
          } else if (pool && pool.isActive && pool.testStatus !== "error") {
            claimedPoolIds.add(pool.id);
          }
          continue;
        }

        if (pool && pool.isActive && pool.testStatus !== "error" && !claimedPoolIds.has(pool.id)) {
          claimedPoolIds.add(pool.id);
        } else {
          connectionsNeedingProxy.push(conn);
          targetConnIdSet.add(conn.id);
        }
      }

      // Also protect any pool still referenced by non-target connections (strict 1:1 anti-sharing)
      for (const conn of allConnections) {
        if (targetConnIdSet.has(conn.id)) continue;
        const pid = conn?.providerSpecificData?.proxyPoolId || null;
        if (pid) claimedPoolIds.add(pid);
      }

      const idFilter = Array.isArray(proxyIds) && proxyIds.length > 0 ? new Set(proxyIds) : null;
      const greenUnused = existingPools
        .filter((p) => {
          if (!p.proxyUrl) return false;
          if (claimedPoolIds.has(p.id)) return false;
          if (p.usageState === "used" || p.boundConnectionId) return false;
          if (!p.isActive || p.testStatus !== "active") return false;
          if (idFilter && !idFilter.has(p.id)) return false;
          return true;
        })
        .sort((a, b) => {
          const ea = Number.isFinite(a.elapsedMs) ? a.elapsedMs : 999999;
          const eb = Number.isFinite(b.elapsedMs) ? b.elapsedMs : 999999;
          return ea - eb;
        });

      updateApplyGreenState({
        phase: "testing",
        totalTargets: connectionsNeedingProxy.length,
        processedTargets: 0,
      });

      const assignedProxyIds = new Set();
      let applied = 0;
      let deletedOldProxies = 0;
      let deletedDeadProxies = 0;
      let testedCandidates = 0;
      let processedTargets = 0;

      for (const conn of connectionsNeedingProxy) {
        updateApplyGreenState({ currentTarget: connLabel(conn) });
        let liveProxy = null;
        let liveElapsedMs = null;

        // Live-test candidates one-by-one until we find a working proxy (auto-deleting dead ones)
        while (greenUnused.length > 0) {
          const candidate = greenUnused.shift();
          if (!candidate || assignedProxyIds.has(candidate.id) || claimedPoolIds.has(candidate.id)) {
            continue;
          }

          testedCandidates += 1;
          updateApplyGreenState({ testedCandidates });

          if (skipLiveVerify) {
            liveProxy = candidate;
            liveElapsedMs = Number.isFinite(candidate.elapsedMs) ? candidate.elapsedMs : null;
            break;
          }

          const probe = await probeProxyReliable(candidate.proxyUrl, 5500);

          if (probe?.ok) {
            liveProxy = candidate;
            liveElapsedMs = Number.isFinite(probe.elapsedMs) ? probe.elapsedMs : (candidate.elapsedMs ?? null);
            break;
          }

          // Mark failed rather than wiping every unused candidate if outbound network blipped;
          // only auto-delete up to 5 confirmed dead candidates per apply pass when direct net is healthy.
          if (deletedDeadProxies < 5 && (await hasDirectInternetConnectivity())) {
            await deleteProxyPool(candidate.id).catch(() => {});
            deletedDeadProxies += 1;
            updateApplyGreenState({ deletedDeadProxies });
          } else {
            await updateProxyPool(candidate.id, {
              isActive: false,
              testStatus: "error",
              lastTestedAt: new Date().toISOString(),
              lastError: probe?.error || "Live test failed",
            }).catch(() => {});
          }
        }

        if (!liveProxy) {
          processedTargets = connectionsNeedingProxy.length;
          updateApplyGreenState({
            processedTargets,
            unassignedConnections: Math.max(0, connectionsNeedingProxy.length - applied),
          });
          break;
        }

        // Permanently delete the old proxy bound to this target connection (unless still claimed by a non-target)
        const oldPoolId = conn?.providerSpecificData?.proxyPoolId || null;
        if (oldPoolId && oldPoolId !== liveProxy.id && !claimedPoolIds.has(oldPoolId)) {
          await deleteProxyPool(oldPoolId).catch(() => {});
          deletedOldProxies += 1;
        }

        // Bind strictly 1:1 to this connection
        assignedProxyIds.add(liveProxy.id);
        claimedPoolIds.add(liveProxy.id);

        await updateProviderConnection(conn.id, {
          providerSpecificData: {
            ...(conn.providerSpecificData || {}),
            proxyPoolId: liveProxy.id,
            strictProxy: true,
          },
        });
        await updateProxyPool(liveProxy.id, {
          usageState: "used",
          boundConnectionId: conn.id,
          boundConnectionLabel: connLabel(conn),
          isActive: true,
          strictProxy: true,
          testStatus: "active",
          lastTestedAt: new Date().toISOString(),
          lastError: null,
          elapsedMs: liveElapsedMs,
        }).catch(() => {});
        applied += 1;
        processedTargets += 1;
        updateApplyGreenState({
          applied,
          processedTargets,
          deletedOldProxies,
          deletedDeadProxies,
          unassignedConnections: Math.max(0, connectionsNeedingProxy.length - applied),
        });
      }

      const result = {
        ok: true,
        applied,
        deletedOldProxies,
        deletedDeadProxies,
        testedCandidates,
        unassignedConnections: Math.max(0, connectionsNeedingProxy.length - applied),
        totalTargets: connectionsNeedingProxy.length,
        totalConnections: activeConnections.length,
      };
      updateApplyGreenState({
        running: false,
        phase: "done",
        finishedAt: Date.now(),
        currentTarget: "",
        lastResult: result,
      });
      return result;
    } catch (err) {
      updateApplyGreenState({
        running: false,
        phase: "error",
        finishedAt: Date.now(),
        currentTarget: "",
        lastResult: { ok: false, error: err?.message || "Apply green failed" },
      });
      throw err;
    }
  })();

  globalThis._applyGreenInFlight = task;
  try {
    return await task;
  } finally {
    globalThis._applyGreenInFlight = null;
  }
}

/**
 * Unbind proxies from all (or selected) provider connections so they are
 * detached from API key / OAuth accounts.
 */
export async function unbindProxiesFromConnections({ proxyIds = null } = {}) {
  const [existingPools, allConnections] = await Promise.all([
    getProxyPools().catch(() => []),
    getProviderConnections().catch(() => []),
  ]);

  const unbindAll = proxyIds === "all" || !Array.isArray(proxyIds) || proxyIds.length === 0;
  const idSet = unbindAll ? null : new Set(proxyIds);

  let unboundConnections = 0;
  for (const conn of allConnections) {
    const pid = conn?.providerSpecificData?.proxyPoolId;
    if (!pid) continue;
    if (idSet && !idSet.has(pid)) continue;
    const nextSpecific = { ...(conn.providerSpecificData || {}) };
    delete nextSpecific.proxyPoolId;
    delete nextSpecific.strictProxy;
    await updateProviderConnection(conn.id, { providerSpecificData: nextSpecific });
    unboundConnections += 1;
  }

  let updatedPools = 0;
  for (const pool of existingPools) {
    if (idSet && !idSet.has(pool.id)) continue;
    if (pool.usageState === "used" || pool.boundConnectionId) {
      await updateProxyPool(pool.id, {
        usageState: "unused",
        boundConnectionId: null,
        boundConnectionLabel: null,
      }).catch(() => {});
      updatedPools += 1;
    }
  }

  return { ok: true, unboundConnections, updatedPools };
}

/**
 * Move / reassign specific proxy pool(s) (whether currently Used or Unused)
 * 1:1 to selected target provider connection(s).
 * - Unbinds each moved proxy from its previous connection (if any).
 * - Unbinds any previous proxy on the target connection back to "unused".
 * - Binds moved proxy 1:1 to target connection with strictProxy=true.
 */
export async function moveProxiesToConnections({ proxyIds = [], connectionIds = [] } = {}) {
  if (!Array.isArray(proxyIds) || proxyIds.length === 0) {
    return { ok: false, error: "proxyIds is required", moved: 0 };
  }
  if (!Array.isArray(connectionIds) || connectionIds.length === 0) {
    return { ok: false, error: "connectionIds is required", moved: 0 };
  }

  const [existingPools, allConnections] = await Promise.all([
    getProxyPools().catch(() => []),
    getProviderConnections().catch(() => []),
  ]);

  const poolById = new Map(existingPools.map((p) => [p.id, p]));
  const connById = new Map(allConnections.map((c) => [c.id, c]));

  const validProxies = proxyIds.map((id) => poolById.get(id)).filter(Boolean);
  const validConns = connectionIds.map((id) => connById.get(id)).filter(Boolean);

  if (validProxies.length === 0) {
    return { ok: false, error: "No valid proxies found", moved: 0 };
  }
  if (validConns.length === 0) {
    return { ok: false, error: "No valid target connections found", moved: 0 };
  }

  const pairCount = Math.min(validProxies.length, validConns.length);
  const movingProxyIdSet = new Set(validProxies.slice(0, pairCount).map((p) => p.id));

  // 1. Detach moving proxies from any previous owner connections
  for (const conn of allConnections) {
    const pid = conn?.providerSpecificData?.proxyPoolId;
    if (!pid || !movingProxyIdSet.has(pid)) continue;
    const nextSpecific = { ...(conn.providerSpecificData || {}) };
    delete nextSpecific.proxyPoolId;
    delete nextSpecific.strictProxy;
    await updateProviderConnection(conn.id, { providerSpecificData: nextSpecific });
    conn.providerSpecificData = nextSpecific;
  }

  // 2. Bind each moving proxy 1:1 to its target connection
  let moved = 0;
  for (let i = 0; i < pairCount; i++) {
    const proxy = validProxies[i];
    const targetConn = validConns[i];

    const oldTargetPoolId = targetConn?.providerSpecificData?.proxyPoolId || null;
    if (oldTargetPoolId && oldTargetPoolId !== proxy.id && !movingProxyIdSet.has(oldTargetPoolId)) {
      await updateProxyPool(oldTargetPoolId, {
        usageState: "unused",
        boundConnectionId: null,
        boundConnectionLabel: null,
      }).catch(() => {});
    }

    await updateProviderConnection(targetConn.id, {
      providerSpecificData: {
        ...(targetConn.providerSpecificData || {}),
        proxyPoolId: proxy.id,
        strictProxy: true,
      },
    });
    await updateProxyPool(proxy.id, {
      usageState: "used",
      boundConnectionId: targetConn.id,
      boundConnectionLabel: connLabel(targetConn),
      isActive: true,
      strictProxy: true,
    }).catch(() => {});
    moved += 1;
  }

  return {
    ok: true,
    moved,
    unassignedConnections: Math.max(0, validConns.length - moved),
  };
}

export function startAutoHttpProxyScheduler() {
  if (globalThis._autoHttpProxyTimer) return;

  const tick = async () => {
    try {
      const settings = await getSettings();
      if (!settings?.autoHttpProxyEnabled) return;
      const lastRunMs = settings.autoHttpProxyLastRunAt ? Date.parse(settings.autoHttpProxyLastRunAt) : 0;
      const dueForTwoDayRotation = !Number.isFinite(lastRunMs) || lastRunMs <= 0 || (Date.now() - lastRunMs >= TWO_DAYS_MS);
      await runAutoHttpProxyCycle({ forceRotate: dueForTwoDayRotation, extraStandby: 3 });
    } catch (err) {
      console.warn("[AutoHttpProxy] Scheduler tick failed:", err?.message || err);
    }
  };

  // Stagger initial check 45s after boot so dashboard responds immediately on startup
  const bootTimer = setTimeout(tick, 45 * 1000);
  if (bootTimer.unref) bootTimer.unref();

  globalThis._autoHttpProxyTimer = setInterval(tick, HEALTH_CHECK_INTERVAL_MS);
  if (globalThis._autoHttpProxyTimer.unref) globalThis._autoHttpProxyTimer.unref();
}

/**
 * Detect whether a failed upstream response/error was caused by a dead strict proxy
 * (e.g. `[ProxyFetch] Proxy required but failed (strictProxy=true): fetch failed`).
 */
export function isStrictProxyFailure(status, error) {
  const msg = String(error || "").toLowerCase();
  if (!msg) return false;
  if (msg.includes("[proxyfetch]")) return true;
  if (msg.includes("strictproxy")) return true;
  if (msg.includes("proxy required but failed")) return true;
  if ((Number(status) === 502 || Number(status) === 504) && msg.includes("proxy")) return true;
  return false;
}

// Serial mutex so concurrent 502s never race to claim the same unused proxy.
let healProxyMutex = Promise.resolve();

/**
 * Continuous self-healing proxy replacement for a connection that hit a dead proxy (`502 ProxyFetch`):
 * 1. Permanently deletes the dead proxy pool bound to this connection.
 * 2. Iterates through Unused green proxies (fastest ping first) and live-tests each one:
 *    - Dead candidates are permanently auto-deleted on the spot.
 *    - The first live candidate is bound 1:1 to the connection (`strictProxy: true`, `usageState: "used"`).
 * 3. If Unused stock runs out (or all unused candidates were dead), optionally auto-farms
 *    fresh working HTTP proxies and binds the first working one automatically.
 */
export async function healDeadProxyForConnection(
  connectionId,
  { reason = "", autoFarmIfEmpty = true, skipLiveVerify = false } = {}
) {
  if (!connectionId || connectionId === "noauth") {
    return { healed: false, replaced: false, reason: "invalid_connection" };
  }

  const prev = healProxyMutex;
  let release;
  healProxyMutex = new Promise((r) => { release = r; });

  try {
    await prev;

    const conn = await getProviderConnectionById(connectionId);
    if (!conn) return { healed: false, replaced: false, reason: "connection_not_found" };

    const deadPoolId = conn?.providerSpecificData?.proxyPoolId || null;
    if (!deadPoolId || deadPoolId === "__none__") {
      return { healed: false, replaced: false, reason: "no_proxy_pool" };
    }

    // Safety guard: if the server itself has no outbound internet or is under extreme CPU load,
    // NEVER delete any proxies (prevents cascading wipeout of the entire proxy pool table).
    const internetUp = await hasDirectInternetConnectivity();
    if (!internetUp) {
      console.warn(
        `[AutoHealProxy] Skipping heal for ${connLabel(conn)}: direct internet check failed (keeping proxies intact)`
      );
      return { healed: false, replaced: false, reason: "host_network_unavailable" };
    }

    // 1. Delete dead proxy pool (or mark dead) only after confirming host connectivity works
    await deleteProxyPool(deadPoolId).catch(() => {});
    let deletedDeadCount = 1;

    const bindReplacement = async (replacement, elapsedMsOverride = null, remainingUnused = 0) => {
      const prevSpecific = { ...(conn.providerSpecificData || {}) };
      await updateProviderConnection(connectionId, {
        providerSpecificData: {
          ...prevSpecific,
          proxyPoolId: replacement.id,
          strictProxy: true,
        },
      });
      const elapsedMs = Number.isFinite(elapsedMsOverride)
        ? elapsedMsOverride
        : (Number.isFinite(replacement.elapsedMs) ? replacement.elapsedMs : null);
      await updateProxyPool(replacement.id, {
        usageState: "used",
        boundConnectionId: connectionId,
        boundConnectionLabel: connLabel(conn),
        isActive: true,
        testStatus: "active",
        lastTestedAt: new Date().toISOString(),
        lastError: null,
        elapsedMs,
        strictProxy: true,
      }).catch(() => {});

      console.log(
        `[AutoHealProxy] ${connLabel(conn)}: deleted ${deletedDeadCount} dead proxy(ies) → bound live ${replacement.proxyUrl} (${elapsedMs ?? "?"}ms) | reason=${String(reason).slice(0, 80)}`
      );
      if (remainingUnused < 5) {
        import("@/lib/alerts/alertManager.js")
          .then(({ recordAndDispatchAlert }) =>
            recordAndDispatchAlert({
              type: "low_proxy",
              severity: remainingUnused === 0 ? "critical" : "warning",
              title: "Low Unused Proxy Stock",
              message: `Only ${remainingUnused} unused green proxy remaining after self-healing ${connLabel(conn)}.`,
              dedupeKey: "low_proxy_stock",
              meta: { RemainingUnused: remainingUnused, Connection: connLabel(conn) },
            })
          )
          .catch(() => {});
      }
      return {
        healed: true,
        replaced: true,
        deadPoolId,
        deletedDeadCount,
        newPoolId: replacement.id,
        newProxyUrl: replacement.proxyUrl,
        remainingUnused,
      };
    };

    // 2. Find & live-verify Unused green proxies until one actually works (auto-deleting dead ones)
    const [allPools, allConns] = await Promise.all([
      getProxyPools().catch(() => []),
      getProviderConnections().catch(() => []),
    ]);
    const inUsePoolIds = new Set(
      allConns
        .filter((c) => c.id !== connectionId)
        .map((c) => c?.providerSpecificData?.proxyPoolId)
        .filter(Boolean)
    );

    const unusedCandidates = allPools
      .filter(
        (p) =>
          p.id !== deadPoolId &&
          p.proxyUrl &&
          p.isActive !== false &&
          p.testStatus === "active" &&
          p.usageState !== "used" &&
          !p.boundConnectionId &&
          !inUsePoolIds.has(p.id)
      )
      .sort((a, b) => {
        const ea = Number.isFinite(a.elapsedMs) ? a.elapsedMs : 999999;
        const eb = Number.isFinite(b.elapsedMs) ? b.elapsedMs : 999999;
        return ea - eb;
      });

    const MAX_DELETE_PER_HEAL = 5;
    for (let i = 0; i < unusedCandidates.length; i++) {
      const cand = unusedCandidates[i];
      if (skipLiveVerify) {
        return await bindReplacement(cand, cand.elapsedMs, Math.max(0, unusedCandidates.length - i - 1));
      }
      const probe = await probeProxyReliable(cand.proxyUrl, 5000);

      if (probe?.ok) {
        return await bindReplacement(cand, probe.elapsedMs, Math.max(0, unusedCandidates.length - i - 1));
      }
      if (deletedDeadCount < MAX_DELETE_PER_HEAL) {
        // Candidate is dead while host net is up -> delete and keep trying next (capped)
        await deleteProxyPool(cand.id).catch(() => {});
        deletedDeadCount += 1;
      } else {
        // Cap reached -> mark inactive instead of wiping out the entire pool table
        await updateProxyPool(cand.id, {
          isActive: false,
          testStatus: "error",
          lastTestedAt: new Date().toISOString(),
          lastError: probe?.error || "Probe failed during heal",
        }).catch(() => {});
        break;
      }
    }

    // 3. Unused stock exhausted -> auto-farm fresh live proxies if enabled
    if (autoFarmIfEmpty) {
      try {
        const farmed = await farmProxies({ targetCount: 4, maxTest: 120, concurrency: 20 });
        const freshPools = Array.isArray(farmed?.created) ? farmed.created : [];
        if (freshPools.length > 0) {
          return await bindReplacement(freshPools[0], freshPools[0].elapsedMs, Math.max(0, freshPools.length - 1));
        }
      } catch (err) {
        console.warn("[AutoHealProxy] Auto-farm fallback failed:", err?.message || err);
      }
    }

    // Still no working proxy found: detach dead poolId while preserving strictProxy so direct IP is never leaked
    const prevSpecific = { ...(conn.providerSpecificData || {}) };
    delete prevSpecific.proxyPoolId;
    await updateProviderConnection(connectionId, {
      providerSpecificData: {
        ...prevSpecific,
        strictProxy: prevSpecific.strictProxy === true,
      },
    });
    console.warn(
      `[AutoHealProxy] ${connLabel(conn)}: deleted ${deletedDeadCount} dead proxy(ies), no working proxy available`
    );
    return {
      healed: true,
      replaced: false,
      deadPoolId,
      deletedDeadCount,
      remainingUnused: 0,
      reason: "no_unused_proxy",
    };
  } finally {
    release();
  }
}

/**
 * Anti-limit proxy rotation: when a connection is rate-limited (429/403/503),
 * move it to another working proxy pool without deleting the previous one
 * (it may only be rate-limited, not dead). The old pool goes back to standby.
 */
export async function rotateProxyForConnection(connectionId, { reason = "" } = {}) {
  if (!connectionId || connectionId === "noauth") {
    return { rotated: false, reason: "invalid_connection" };
  }

  const prev = healProxyMutex;
  let release;
  healProxyMutex = new Promise((r) => { release = r; });

  try {
    await prev;

    const conn = await getProviderConnectionById(connectionId);
    if (!conn) return { rotated: false, reason: "connection_not_found" };

    const currentPoolId = conn?.providerSpecificData?.proxyPoolId || null;

    const [allPools, allConns] = await Promise.all([
      getProxyPools().catch(() => []),
      getProviderConnections().catch(() => []),
    ]);

    const inUse = new Set(
      allConns
        .filter((c) => c.id !== connectionId)
        .map((c) => c?.providerSpecificData?.proxyPoolId)
        .filter(Boolean)
    );

    const candidates = allPools
      .filter((p) => p.type === "http" && p.proxyUrl && p.isActive !== false && p.id !== currentPoolId && !inUse.has(p.id))
      .sort((a, b) => (Number(a.elapsedMs) || 999999) - (Number(b.elapsedMs) || 999999));

    for (const candidate of candidates.slice(0, 8)) {
      const test = await testProxyForRevalidation(candidate.proxyUrl, 5000);
      if (!test?.ok) {
        await deleteProxyPool(candidate.id).catch(() => {});
        continue;
      }

      // Release the previous pool back to standby instead of deleting it.
      if (currentPoolId && currentPoolId !== "__none__") {
        await updateProxyPool(currentPoolId, {
          usageState: "unused",
          boundConnectionId: null,
          boundConnectionLabel: null,
        }).catch(() => {});
      }

      const prevSpecific = { ...(conn.providerSpecificData || {}) };
      await updateProviderConnection(connectionId, {
        providerSpecificData: { ...prevSpecific, proxyPoolId: candidate.id, strictProxy: true },
      });
      await updateProxyPool(candidate.id, {
        usageState: "used",
        boundConnectionId: connectionId,
        boundConnectionLabel: connLabel(conn),
        isActive: true,
        testStatus: "active",
        lastTestedAt: new Date().toISOString(),
        lastError: null,
        elapsedMs: test.elapsedMs || candidate.elapsedMs || null,
        strictProxy: true,
      }).catch(() => {});

      console.log(
        `[AntiLimit] ${connLabel(conn)}: rotated ${currentPoolId || "none"} → ${candidate.proxyUrl} | reason=${String(reason).slice(0, 60)}`
      );
      return {
        rotated: true,
        previousPoolId: currentPoolId,
        newPoolId: candidate.id,
        newProxyUrl: candidate.proxyUrl,
      };
    }

    return { rotated: false, reason: "no_working_proxy" };
  } finally {
    release();
  }
}
const OAUTH_PROXY_RESERVATION_TTL_MS = 15 * 60 * 1000;

function getOAuthProxyReservations() {
  if (!globalThis._oauthProxyReservations) {
    globalThis._oauthProxyReservations = new Map();
  }
  const now = Date.now();
  for (const [poolId, entry] of globalThis._oauthProxyReservations.entries()) {
    if (!entry || entry.expiresAt <= now) {
      globalThis._oauthProxyReservations.delete(poolId);
    }
  }
  return globalThis._oauthProxyReservations;
}

function getOAuthFlowProxyMap() {
  if (!globalThis._oauthFlowProxyMap) {
    globalThis._oauthFlowProxyMap = new Map();
  }
  const now = Date.now();
  for (const [key, entry] of globalThis._oauthFlowProxyMap.entries()) {
    if (!entry || entry.expiresAt <= now) {
      globalThis._oauthFlowProxyMap.delete(key);
    }
  }
  return globalThis._oauthFlowProxyMap;
}

const PROXY_GEO_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function getProxyGeoCache() {
  if (!globalThis._proxyGeoCache) {
    globalThis._proxyGeoCache = new Map();
  }
  return globalThis._proxyGeoCache;
}

function extractProxyHost(proxyUrl) {
  if (!proxyUrl || typeof proxyUrl !== "string") return null;
  try {
    const normalized = /^https?:\/\/|^socks/i.test(proxyUrl) ? proxyUrl : `http://${proxyUrl}`;
    const u = new URL(normalized);
    return u.hostname || null;
  } catch {
    return null;
  }
}

/**
 * Detect country/city of a proxy IP (cached 24h in memory).
 * Uses direct fetch (not through proxy) with a short 2.5s timeout so it never stalls OAuth.
 */
export async function detectProxyCountry(proxyUrl) {
  const host = extractProxyHost(proxyUrl);
  if (!host || host === "localhost" || host === "127.0.0.1") return null;

  const cache = getProxyGeoCache();
  const cached = cache.get(host);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.geo;
  }

  let geo = null;
  try {
    const res = await fetch(`http://ip-api.com/json/${encodeURIComponent(host)}?fields=status,country,countryCode,city`, {
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.status === "success" && (data.countryCode || data.country)) {
        geo = {
          countryCode: data.countryCode || null,
          country: data.country || null,
          city: data.city || null,
        };
      }
    }
  } catch {
    // Try fallback below
  }

  if (!geo) {
    try {
      const res = await fetch(`https://ipwho.is/${encodeURIComponent(host)}`, {
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.success !== false && (data.country_code || data.country)) {
          geo = {
            countryCode: data.country_code || null,
            country: data.country || null,
            city: data.city || null,
          };
        }
      }
    } catch {
      // Ignore geo failure gracefully
    }
  }

  cache.set(host, { geo, expiresAt: Date.now() + (geo ? PROXY_GEO_CACHE_TTL_MS : 5 * 60 * 1000) });
  return geo;
}

function buildOAuthProxySelection(pool, elapsedMs = null, reusedExisting = false, geo = null) {
  if (!pool?.id || !pool?.proxyUrl) return null;
  const countryCode = geo?.countryCode || pool.countryCode || null;
  const country = geo?.country || pool.country || null;
  const city = geo?.city || pool.city || null;
  return {
    poolId: pool.id,
    proxyUrl: pool.proxyUrl,
    elapsedMs: Number.isFinite(elapsedMs) ? elapsedMs : (Number.isFinite(pool.elapsedMs) ? pool.elapsedMs : null),
    countryCode,
    country,
    city,
    reusedExisting,
    proxyOptions: {
      enabled: true,
      url: pool.proxyUrl,
      proxyPoolId: pool.id,
      strictProxy: true,
    },
  };
}

async function enrichProxyWithGeo(pool) {
  if (!pool?.proxyUrl) return null;
  if (pool.countryCode && pool.country) {
    return { countryCode: pool.countryCode, country: pool.country, city: pool.city || null };
  }
  const geo = await detectProxyCountry(pool.proxyUrl);
  if (geo && pool.id) {
    updateProxyPool(pool.id, {
      countryCode: geo.countryCode,
      country: geo.country,
      ...(geo.city ? { city: geo.city } : {}),
    }).catch(() => {});
  }
  return geo;
}

/**
 * Automatically pick a live, unused green proxy for an OAuth login flow.
 * - If reconnecting an existing connection that already has a bound proxy, reuses that exact proxy.
 * - Otherwise picks the fastest unused green proxy, live-verifies it (auto-deleting dead candidates),
 *   detects its country, and temporarily reserves it so concurrent logins never share the same proxy.
 * - Returns null if no unused proxy is available (caller falls back gracefully to direct).
 */
export async function pickLiveUnusedProxyForOAuth({
  reconnectConnectionId = null,
  skipLiveVerify = false,
  excludePoolIds = [],
  maxProbeAttempts = 12,
} = {}) {
  const excluded = new Set(Array.isArray(excludePoolIds) ? excludePoolIds : []);
  const [allPools, allConns] = await Promise.all([
    getProxyPools().catch(() => []),
    getProviderConnections().catch(() => []),
  ]);

  if (reconnectConnectionId) {
    const existingConn = allConns.find((c) => c.id === String(reconnectConnectionId));
    const existingPoolId = existingConn?.providerSpecificData?.proxyPoolId;
    if (existingPoolId && !excluded.has(existingPoolId)) {
      const existingPool = allPools.find((p) => p.id === existingPoolId && p.proxyUrl && p.isActive !== false);
      if (existingPool) {
        const geo = await enrichProxyWithGeo(existingPool);
        return buildOAuthProxySelection(existingPool, existingPool.elapsedMs, true, geo);
      }
    }
  }

  const reservations = getOAuthProxyReservations();
  const inUsePoolIds = new Set(
    allConns
      .map((c) => c?.providerSpecificData?.proxyPoolId)
      .filter(Boolean)
  );

  const candidates = allPools
    .filter(
      (p) =>
        p?.id &&
        p?.proxyUrl &&
        !excluded.has(p.id) &&
        p.isActive !== false &&
        p.testStatus === "active" &&
        p.usageState !== "used" &&
        !p.boundConnectionId &&
        !inUsePoolIds.has(p.id) &&
        !reservations.has(p.id)
    )
    .sort((a, b) => {
      const ea = Number.isFinite(a.elapsedMs) ? a.elapsedMs : 999999;
      const eb = Number.isFinite(b.elapsedMs) ? b.elapsedMs : 999999;
      return ea - eb;
    });

  let attempts = 0;
  for (const cand of candidates) {
    if (attempts >= maxProbeAttempts) break;
    attempts += 1;

    if (skipLiveVerify) {
      reservations.set(cand.id, { expiresAt: Date.now() + OAUTH_PROXY_RESERVATION_TTL_MS });
      const geo = await enrichProxyWithGeo(cand);
      return buildOAuthProxySelection(cand, cand.elapsedMs, false, geo);
    }

    const probe = await probeProxyReliable(cand.proxyUrl, 5000);

    if (probe?.ok) {
      reservations.set(cand.id, { expiresAt: Date.now() + OAUTH_PROXY_RESERVATION_TTL_MS });
      const geo = await enrichProxyWithGeo(cand);
      return buildOAuthProxySelection(cand, probe.elapsedMs, false, geo);
    }

    // Dead unused proxy -> delete permanently and try next candidate
    await deleteProxyPool(cand.id).catch(() => {});
  }

  return null;
}

export function registerOAuthFlowProxy(flowKey, selection) {
  if (!flowKey || !selection?.poolId) return;
  const expiresAt = Date.now() + OAUTH_PROXY_RESERVATION_TTL_MS;
  getOAuthFlowProxyMap().set(flowKey, {
    poolId: selection.poolId,
    proxyUrl: selection.proxyUrl,
    elapsedMs: selection.elapsedMs ?? null,
    countryCode: selection.countryCode || null,
    country: selection.country || null,
    city: selection.city || null,
    reusedExisting: !!selection.reusedExisting,
    expiresAt,
  });
  if (!selection.reusedExisting) {
    getOAuthProxyReservations().set(selection.poolId, { expiresAt, flowKey });
  }
}

export function releaseOAuthFlowProxy(flowKey, poolId = null) {
  const flowMap = getOAuthFlowProxyMap();
  const entry = flowKey ? flowMap.get(flowKey) : null;
  if (flowKey) flowMap.delete(flowKey);
  const targetPoolId = poolId || entry?.poolId || null;
  if (targetPoolId) {
    getOAuthProxyReservations().delete(targetPoolId);
    // Also purge any flow entries pointing to this poolId
    for (const [k, v] of flowMap.entries()) {
      if (v?.poolId === targetPoolId) {
        flowMap.delete(k);
      }
    }
  }
}

export async function resolveOAuthFlowProxy(flowKey, fallbackPoolId = null) {
  const entry = flowKey ? getOAuthFlowProxyMap().get(flowKey) : null;
  const targetPoolId = entry?.poolId || fallbackPoolId || null;
  if (!targetPoolId) return null;

  if (entry?.proxyUrl) {
    return buildOAuthProxySelection(
      { id: entry.poolId, proxyUrl: entry.proxyUrl, elapsedMs: entry.elapsedMs },
      entry.elapsedMs,
      !!entry.reusedExisting,
      { countryCode: entry.countryCode, country: entry.country, city: entry.city }
    );
  }

  const allPools = await getProxyPools().catch(() => []);
  const pool = allPools.find((p) => p.id === targetPoolId && p.proxyUrl);
  if (!pool) return null;
  return buildOAuthProxySelection(pool, pool.elapsedMs, false);
}

/**
 * Permanently bind the OAuth login proxy 1:1 to the newly connected provider account.
 */
export async function bindProxyPoolToOAuthConnection(connection, selection, flowKey = null) {
  const poolId = selection?.poolId || null;
  const proxyUrl = selection?.proxyUrl || null;
  releaseOAuthFlowProxy(flowKey, poolId);

  if (!connection?.id || !poolId) {
    return { bound: false };
  }

  try {
    const prevSpecific = { ...(connection.providerSpecificData || {}) };
    await updateProviderConnection(connection.id, {
      providerSpecificData: {
        ...prevSpecific,
        proxyPoolId: poolId,
        strictProxy: true,
      },
    });
    await updateProxyPool(poolId, {
      usageState: "used",
      boundConnectionId: connection.id,
      boundConnectionLabel: connLabel(connection),
      isActive: true,
      testStatus: "active",
      lastTestedAt: new Date().toISOString(),
      lastError: null,
      strictProxy: true,
      ...(Number.isFinite(selection.elapsedMs) ? { elapsedMs: selection.elapsedMs } : {}),
    }).catch(() => {});

    console.log(
      `[OAuthProxy] Auto-bound ${proxyUrl || poolId} (1:1) -> ${connLabel(connection)}`
    );
    return { bound: true, poolId, proxyUrl };
  } catch (err) {
    console.warn(`[OAuthProxy] Failed to bind ${poolId} -> ${connection.id}:`, err?.message || err);
    return { bound: false, error: err?.message || String(err) };
  }
}

// ---------------------------------------------------------------------------
// Auto Farm Scheduler with Revalidation
// ---------------------------------------------------------------------------

const AUTO_FARM_DEFAULT_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const AUTO_FARM_MIN_PROXIES = 100;
const AUTO_FARM_MAX_PROXIES = 10000;
const AUTO_FARM_REVALIDATE_CONCURRENCY = 5; // low concurrency: test standby proxies one-by-one
const AUTO_FARM_SCHEDULER_POLL_MS = 60 * 1000; // poll so setting changes take effect quickly

function clampAutoFarmTarget(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return 500;
  return Math.max(AUTO_FARM_MIN_PROXIES, Math.min(AUTO_FARM_MAX_PROXIES, n));
}

function defaultAutoFarmState() {
  return {
    running: false,
    phase: "idle",
    startedAt: null,
    finishedAt: null,
    totalProxies: 0,
    testedProxies: 0,
    validProxies: 0,
    deadProxies: 0,
    removedProxies: 0,
    farmedProxies: 0,
    targetProxies: 0,
    elapsedSeconds: 0,
    lastResult: null,
    error: null,
  };
}

export function getAutoFarmProgress() {
  if (!globalThis._autoFarmState) {
    globalThis._autoFarmState = defaultAutoFarmState();
  }
  const cur = globalThis._autoFarmState;
  if (cur.running && cur.startedAt) {
    return {
      ...cur,
      elapsedSeconds: Math.max(0, Math.round((Date.now() - cur.startedAt) / 1000)),
    };
  }
  return { ...cur };
}

function updateAutoFarmState(patch) {
  const cur = getAutoFarmProgress();
  const next = { ...cur, ...patch };
  if (next.startedAt) {
    next.elapsedSeconds = Math.max(0, Math.round((Date.now() - next.startedAt) / 1000));
  }
  globalThis._autoFarmState = next;
  return next;
}

/**
 * Test a single proxy for revalidation
 */
async function testProxyForRevalidation(proxyUrl, timeoutMs = 5000) {
  return await testProxyUrl({
    proxyUrl,
    testUrl: FARM_TEST_URL,
    method: FARM_TEST_METHOD,
    timeoutMs,
  }).catch((err) => ({ ok: false, error: err?.message || "test failed" }));
}

/**
 * Background Auto Farm cycle (runs every intervalHours, default 1 hour):
 * 1. Load all HTTP proxy pools; split into IN-USE (bound to a connection) and STANDBY (unused).
 * 2. Live-test only STANDBY proxies, one-by-one with low concurrency (5).
 * 3. Permanently delete failed standby proxies. IN-USE proxies are never tested or deleted.
 * 4. deficit = target - (in-use + valid standby).
 * 5. Farm fresh proxies in batches until the deficit is filled; save them as unused standby.
 * 6. Record last/next run times so the scheduler cycles continuously.
 */
export async function revalidateAndFarm() {
  // Prevent concurrent runs
  if (globalThis._autoFarmInFlight) {
    return globalThis._autoFarmInFlight;
  }
  // Shared farm lock: never overlap with a manual farm/apply cycle.
  if (globalThis._autoHttpProxyInFlight) {
    console.log("[AutoFarm] Skipped: a manual proxy farm cycle is running");
    return { ok: false, skipped: true, reason: "manual proxy farm running" };
  }

  const task = (async () => {
    try {
      const settings = await getSettings();
      const maxProxies = clampAutoFarmTarget(settings?.autoFarmMaxProxies);

      updateAutoFarmState({
        running: true,
        phase: "preparing",
        startedAt: Date.now(),
        finishedAt: null,
        totalProxies: 0,
        testedProxies: 0,
        validProxies: 0,
        deadProxies: 0,
        removedProxies: 0,
        farmedProxies: 0,
        targetProxies: maxProxies,
        lastResult: null,
        error: null,
      });

      // Step 1: Load pools + connections. A proxy bound to a connection (or flagged
      // "used") is IN USE and must NEVER be health-checked or deleted here.
      const [allPools, allConnections] = await Promise.all([
        getProxyPools().catch(() => []),
        getProviderConnections().catch(() => []),
      ]);

      const inUsePoolIds = new Set();
      for (const conn of allConnections) {
        const pid = conn?.providerSpecificData?.proxyPoolId;
        if (pid) inUsePoolIds.add(pid);
      }
      for (const pool of allPools) {
        if (pool.usageState === "used" || pool.boundConnectionId) inUsePoolIds.add(pool.id);
      }

      const httpPools = allPools.filter((p) => p.type === "http" && p.proxyUrl);
      const boundPools = httpPools.filter((p) => inUsePoolIds.has(p.id));
      const standbyPools = httpPools.filter((p) => !inUsePoolIds.has(p.id));

      updateAutoFarmState({
        phase: "revalidating",
        totalProxies: standbyPools.length,
        // In-use proxies count toward the target but are skipped from testing.
        validProxies: boundPools.length,
      });

      console.log(
        `[AutoFarm] Revalidating ${standbyPools.length} standby proxies (skipping ${boundPools.length} in-use), target=${maxProxies}`
      );

      // Step 2: Test standby proxies one-by-one with low concurrency.
      const REVALIDATE_TIMEOUT_MS = 5000;
      let cursor = 0;
      let validStandby = 0;
      let deadCount = 0;
      let testedCount = 0;
      const deadPoolIds = [];

      const worker = async () => {
        while (cursor < standbyPools.length) {
          const proxy = standbyPools[cursor++];
          if (!proxy) break;
          let result = await testProxyForRevalidation(proxy.proxyUrl, REVALIDATE_TIMEOUT_MS);
          if (!result?.ok) {
            // One retry: a single network blip must not condemn a standby proxy.
            result = await testProxyForRevalidation(proxy.proxyUrl, REVALIDATE_TIMEOUT_MS);
          }
          testedCount += 1;
          if (result?.ok) {
            validStandby += 1;
            await updateProxyPool(proxy.id, {
              testStatus: "active",
              isActive: true,
              elapsedMs: result.elapsedMs || proxy.elapsedMs || 0,
              lastTestedAt: new Date().toISOString(),
              lastError: null,
            }).catch(() => {});
          } else {
            deadCount += 1;
            deadPoolIds.push(proxy.id);
          }
          updateAutoFarmState({
            testedProxies: testedCount,
            validProxies: boundPools.length + validStandby,
            deadProxies: deadCount,
          });
        }
      };
      await Promise.all(
        Array.from(
          { length: Math.min(AUTO_FARM_REVALIDATE_CONCURRENCY, standbyPools.length) },
          worker
        )
      );

      console.log(
        `[AutoFarm] Revalidation complete: ${validStandby} valid standby, ${deadCount} dead, ${boundPools.length} in-use skipped`
      );

      // Step 3: Permanently delete failed standby proxies (never touch in-use ones).
      // Guard with a direct-connectivity probe: if the machine itself is offline,
      // every test fails and we must not wipe the whole standby pool.
      let deletedDeadCount = 0;
      const internetUp = deadPoolIds.length === 0 ? true : await hasDirectInternetConnectivity();
      if (!internetUp) {
        console.warn("[AutoFarm] No direct internet connectivity; skipping deletion of dead standby proxies this cycle");
      }
      for (const poolId of deadPoolIds) {
        if (!internetUp) break;
        if (inUsePoolIds.has(poolId)) continue;
        const ok = await deleteProxyPool(poolId).catch(() => false);
        if (ok) deletedDeadCount += 1;
      }
      updateAutoFarmState({ removedProxies: deletedDeadCount });
      console.log(`[AutoFarm] Deleted ${deletedDeadCount} dead standby proxies`);

      // Step 4: Deficit is measured against total active proxies (in-use + valid standby).
      const activeCount = boundPools.length + validStandby;
      const deficit = Math.max(0, maxProxies - activeCount);

      let farmedCount = 0;

      if (deficit > 0) {
        updateAutoFarmState({
          phase: "farming",
          targetProxies: maxProxies,
        });

        console.log(`[AutoFarm] Farming ${deficit} new proxies to reach target of ${maxProxies}`);

        // Step 5: Farm new proxies in batches. Exclude every existing URL (including
        // in-use ones) so we never create a duplicate bound proxy.
        const FARM_BATCH_SIZE = 50;
        const MAX_CANDIDATES_MULTIPLIER = 8;
        const excludeUrls = new Set(
          httpPools
            .filter((p) => !deadPoolIds.includes(p.id))
            .map((p) => String(p.proxyUrl || "").trim().toLowerCase())
        );

        let remainingToFarm = deficit;
        let farmAttempts = 0;
        const MAX_FARM_ATTEMPTS = Math.ceil(deficit / 10) + 5; // extra headroom for low-yield sources

        while (remainingToFarm > 0 && farmAttempts < MAX_FARM_ATTEMPTS) {
          farmAttempts++;
          const batchSize = Math.min(FARM_BATCH_SIZE, remainingToFarm);

          updateAutoFarmState({
            phase: `farming-batch-${farmAttempts}`,
          });

          try {
            const found = await findActiveHttpProxies({
              limit: batchSize,
              maxCandidates: batchSize * MAX_CANDIDATES_MULTIPLIER,
              excludeUrls,
            });

            if (found.active && found.active.length > 0) {
              const now = new Date().toISOString();
              for (const item of found.active) {
                const created = await createProxyPool({
                  name: `${AUTO_PROXY_PREFIX}${item.hostPort}`,
                  proxyUrl: item.proxyUrl,
                  noProxy: "",
                  isActive: true,
                  strictProxy: true,
                  type: "http",
                  testStatus: "active",
                  lastTestedAt: now,
                  elapsedMs: item.elapsedMs || 0,
                  usageState: "unused",
                  boundConnectionId: null,
                  boundConnectionLabel: null,
                });

                if (created) {
                  excludeUrls.add(item.proxyUrl.toLowerCase());
                  farmedCount++;
                  remainingToFarm--;

                  updateAutoFarmState({
                    farmedProxies: farmedCount,
                  });
                }
              }

              console.log(`[AutoFarm] Batch ${farmAttempts}: farmed ${found.active.length} proxies, ${remainingToFarm} more needed`);
            } else {
              console.log(`[AutoFarm] Batch ${farmAttempts}: no valid proxies found, waiting before retry`);
              // Wait a bit before retrying
              await new Promise((resolve) => setTimeout(resolve, 2000));
            }
          } catch (farmErr) {
            console.warn(`[AutoFarm] Batch ${farmAttempts} failed:`, farmErr?.message || farmErr);
            // Wait before retrying
            await new Promise((resolve) => setTimeout(resolve, 3000));
          }
        }
      }

      // Step 6: Record the run and compute the next due time.
      const now = new Date();
      const intervalHours = Math.max(1, Number(settings?.autoFarmIntervalHours) || 1);
      const nextRunAt = new Date(now.getTime() + intervalHours * AUTO_FARM_DEFAULT_INTERVAL_MS);

      await updateSettings({
        autoFarmLastRunAt: now.toISOString(),
        autoFarmNextRunAt: nextRunAt.toISOString(),
      });

      const finalCount = activeCount + farmedCount;
      const result = {
        ok: true,
        totalProxies: standbyPools.length,
        skippedInUse: boundPools.length,
        testedProxies: testedCount,
        validProxies: activeCount,
        deadProxies: deadCount,
        deletedProxies: deletedDeadCount,
        farmedProxies: farmedCount,
        finalCount,
        targetProxies: maxProxies,
        nextRunAt: nextRunAt.toISOString(),
      };

      updateAutoFarmState({
        running: false,
        phase: "done",
        finishedAt: Date.now(),
        testedProxies: testedCount,
        validProxies: activeCount,
        deadProxies: deadCount,
        removedProxies: deletedDeadCount,
        farmedProxies: farmedCount,
        lastResult: result,
      });
      // findActiveHttpProxies flips the shared farm-progress state to "running";
      // clear it so manual farm / toggle buttons are never stuck afterwards.
      updateFarmState({ running: false, phase: "done" });

      console.log(
        `[AutoFarm] Complete: ${boundPools.length} in-use + ${validStandby} valid standby + ${farmedCount} farmed = ${finalCount}/${maxProxies} proxies`
      );
      return result;

    } catch (err) {
      const errorResult = {
        ok: false,
        error: err?.message || "Auto farm failed",
      };

      updateAutoFarmState({
        running: false,
        phase: "error",
        finishedAt: Date.now(),
        error: err?.message || "Auto farm failed",
        lastResult: errorResult,
      });
      updateFarmState({ running: false, phase: "error" });

      console.error("[AutoFarm] Error:", err?.message || err);
      throw err;
    }
  })();

  globalThis._autoFarmInFlight = task;
  try {
    return await task;
  } finally {
    globalThis._autoFarmInFlight = null;
  }
}

/**
 * Start the auto farm scheduler
 * Runs every X hours based on settings (default 1 hour)
 */
export function startAutoFarmScheduler() {
  if (globalThis._autoFarmTimer) return; // idempotent: background worker already running

  const tick = async () => {
    try {
      const settings = await getSettings();
      if (!settings?.autoFarmEnabled) return;
      if (getAutoFarmProgress().running) return;

      const lastRunMs = settings.autoFarmLastRunAt ? Date.parse(settings.autoFarmLastRunAt) : 0;
      const intervalMs =
        Math.max(1, Number(settings?.autoFarmIntervalHours) || 1) * AUTO_FARM_DEFAULT_INTERVAL_MS;
      const dueForRun =
        !Number.isFinite(lastRunMs) || lastRunMs <= 0 || Date.now() - lastRunMs >= intervalMs;

      if (dueForRun) {
        console.log("[AutoFarm] Starting scheduled auto farm cycle");
        await revalidateAndFarm();
      }
    } catch (err) {
      console.warn("[AutoFarm] Scheduler tick failed:", err?.message || err);
    }
  };

  // Background worker: stagger the first check so the dashboard responds at boot.
  const bootTimer = setTimeout(tick, 60 * 1000);
  if (bootTimer.unref) bootTimer.unref();

  // Cheap 1-minute poll so enabled/interval changes take effect quickly; the real
  // revalidate + farm cycle only fires once per configured hour. Both timers are
  // unref'd so they never block requests or keep the process alive.
  globalThis._autoFarmTimer = setInterval(tick, AUTO_FARM_SCHEDULER_POLL_MS);
  if (globalThis._autoFarmTimer.unref) globalThis._autoFarmTimer.unref();

  console.log("[AutoFarm] Background scheduler started");
}

/**
 * Stop the auto farm scheduler
 */
export function stopAutoFarmScheduler() {
  if (globalThis._autoFarmTimer) {
    clearInterval(globalThis._autoFarmTimer);
    globalThis._autoFarmTimer = null;
    console.log("[AutoFarm] Scheduler stopped");
  }
}
