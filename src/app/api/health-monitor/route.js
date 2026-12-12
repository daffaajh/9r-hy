import { NextResponse } from "next/server";
import {
  getProviderConnections,
  getProxyPools,
  getSettings,
  updateProviderConnection,
} from "@/lib/localDb";
import { getAdapter } from "@/lib/db/driver";
import { runAutoHttpProxyCycle } from "@/lib/network/autoHttpProxy";

export const dynamic = "force-dynamic";

function isConnectionCoolingDown(conn, nowMs) {
  if (!conn?.rateLimitedUntil) return false;
  const untilMs = Date.parse(conn.rateLimitedUntil);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

// GET /api/health-monitor - Live snapshot of provider accounts, proxies, and recent upstream errors
export async function GET() {
  try {
    const nowMs = Date.now();
    const oneHourAgoIso = new Date(nowMs - 60 * 60 * 1000).toISOString();

    const [connections, proxyPools, settings, db] = await Promise.all([
      getProviderConnections().catch(() => []),
      getProxyPools().catch(() => []),
      getSettings().catch(() => ({})),
      getAdapter().catch(() => null),
    ]);

    const connNameById = new Map();
    for (const c of connections) {
      connNameById.set(c.id, c.name || c.email || c.id);
    }

    const mappedConnections = connections.map((c) => {
      const coolingDown = isConnectionCoolingDown(c, nowMs);
      const hasError = c.testStatus === "error" || Boolean(c.errorCode);
      return {
        id: c.id,
        provider: c.provider,
        name: c.name || c.email || c.id.slice(0, 8),
        authType: c.authType || "apikey",
        isActive: c.isActive !== false,
        testStatus: c.testStatus || "unknown",
        coolingDown,
        rateLimitedUntil: c.rateLimitedUntil || null,
        errorCode: c.errorCode || null,
        lastError: c.lastError || null,
        proxyPoolId: c.providerSpecificData?.proxyPoolId || null,
        healthy: c.isActive !== false && !coolingDown && !hasError,
      };
    });

    const mappedProxies = proxyPools.map((p) => ({
      id: p.id,
      name: p.name,
      proxyUrl: p.proxyUrl,
      type: p.type || "http",
      isActive: p.isActive !== false,
      testStatus: p.testStatus || "unknown",
      lastTestedAt: p.lastTestedAt || null,
      lastError: p.lastError || null,
    }));

    let errorBreakdown = { total1h: 0, errors1h: 0, rateLimit429: 0, auth403: 0, server5xx: 0, otherErr: 0 };
    let recentErrors = [];

    if (db) {
      try {
        const rows1h = db.all(
          `SELECT status FROM usageHistory WHERE timestamp >= ?`,
          [oneHourAgoIso]
        );
        errorBreakdown.total1h = rows1h.length;
        for (const r of rows1h) {
          const st = Number(r.status);
          if (!st || st < 400) continue;
          errorBreakdown.errors1h += 1;
          if (st === 429) errorBreakdown.rateLimit429 += 1;
          else if (st === 401 || st === 403) errorBreakdown.auth403 += 1;
          else if (st >= 500) errorBreakdown.server5xx += 1;
          else errorBreakdown.otherErr += 1;
        }

        const errRows = db.all(
          `SELECT timestamp, provider, model, connectionId, status
           FROM usageHistory
           WHERE status IS NOT NULL AND status >= 400
           ORDER BY id DESC LIMIT 20`
        );
        recentErrors = errRows.map((r) => ({
          timestamp: r.timestamp,
          provider: r.provider,
          model: r.model,
          status: r.status,
          connectionName: r.connectionId ? (connNameById.get(r.connectionId) || r.connectionId.slice(0, 8)) : null,
        }));
      } catch (e) {
        console.warn("[health-monitor] usageHistory query failed:", e?.message || e);
      }
    }

    return NextResponse.json({
      checkedAt: new Date(nowMs).toISOString(),
      summary: {
        totalConnections: mappedConnections.length,
        healthyConnections: mappedConnections.filter((c) => c.healthy).length,
        cooldownConnections: mappedConnections.filter((c) => c.coolingDown || c.errorCode || c.testStatus === "error").length,
        totalProxies: mappedProxies.length,
        activeProxies: mappedProxies.filter((p) => p.isActive && p.testStatus !== "error").length,
        autoHttpProxyEnabled: Boolean(settings?.autoHttpProxyEnabled),
        autoHttpProxyLastRunAt: settings?.autoHttpProxyLastRunAt || null,
        ...errorBreakdown,
      },
      connections: mappedConnections,
      proxies: mappedProxies,
      recentErrors,
    });
  } catch (error) {
    console.error("[API] health-monitor GET failed:", error);
    return NextResponse.json({ error: "Failed to load health monitor" }, { status: 500 });
  }
}

// POST /api/health-monitor - Reset account cooldowns or trigger proxy failover check
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = body?.action;

    if (action === "reset-cooldown") {
      const connectionId = body?.connectionId;
      const clearPayload = {
        rateLimitedUntil: null,
        errorCode: null,
        lastError: null,
        testStatus: "active",
        isActive: true,
      };

      if (connectionId === "all") {
        const connections = await getProviderConnections();
        let resetCount = 0;
        for (const c of connections) {
          if (c.rateLimitedUntil || c.errorCode || c.testStatus === "error") {
            await updateProviderConnection(c.id, clearPayload);
            resetCount += 1;
          }
        }
        return NextResponse.json({ ok: true, resetCount });
      }

      if (!connectionId || typeof connectionId !== "string") {
        return NextResponse.json({ error: "connectionId is required" }, { status: 400 });
      }
      const updated = await updateProviderConnection(connectionId, clearPayload);
      if (!updated) {
        return NextResponse.json({ error: "Connection not found" }, { status: 404 });
      }
      return NextResponse.json({ ok: true, resetCount: 1 });
    }

    if (action === "run-proxy-failover") {
      const result = await runAutoHttpProxyCycle({ forceRotate: false, targetCount: 3 });
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  } catch (error) {
    console.error("[API] health-monitor POST failed:", error);
    return NextResponse.json({ error: "Action failed" }, { status: 500 });
  }
}
