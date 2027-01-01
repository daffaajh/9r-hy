import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/db/driver.js";

export const dynamic = "force-dynamic";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const GO_HEALTH_TIMEOUT_MS = 600;
const MAX_REASONABLE_LATENCY_MS = 10 * 60 * 1000; // 10 min cap to avoid skew from hung requests

async function probeGoHealth() {
  const port = process.env.GO_PUBLIC_PORT || process.env.PORT || 20127;
  const url = `http://127.0.0.1:${port}/__go_health`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GO_HEALTH_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      method: "GET",
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.ok !== true) return null;
    return data;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isSuccessfulStatus(rowStatus, record) {
  if (record?.response?.error) return false;
  const status = rowStatus ?? record?.status;
  if (status === undefined || status === null || status === "") return true;
  if (typeof status === "number") return status >= 200 && status < 400;
  const normalized = String(status).toLowerCase().trim();
  if (normalized === "success" || normalized === "ok") return true;
  const numeric = Number(normalized);
  if (!Number.isNaN(numeric)) return numeric >= 200 && numeric < 400;
  return false;
}

function queryHourlyTraffic(db) {
  const hourlyUtc = Array(24).fill(0);
  let totalRequests7d = 0;

  try {
    const sevenDaysAgoIso = new Date(Date.now() - SEVEN_DAYS_MS).toISOString();
    const rows = db.all(
      `SELECT strftime('%H', timestamp) AS hr, COUNT(*) AS cnt
       FROM usageHistory
       WHERE timestamp >= ?
       GROUP BY hr`,
      [sevenDaysAgoIso]
    );

    for (const row of rows || []) {
      const hour = parseInt(row.hr, 10);
      const count = Number(row.cnt) || 0;
      if (!Number.isNaN(hour) && hour >= 0 && hour < 24 && count > 0) {
        hourlyUtc[hour] += count;
        totalRequests7d += count;
      }
    }
  } catch (err) {
    console.error("[api/home/metrics] Failed to query usageHistory:", err);
  }

  return { hourlyUtc, totalRequests7d };
}

function queryDbLatencyAndTps(db) {
  let latencySum = 0;
  let latencyCount = 0;
  let tpsTokens = 0;
  let tpsDurationMs = 0;

  try {
    const rows = db.all(
      `SELECT status, data FROM requestDetails ORDER BY timestamp DESC LIMIT 200`
    );

    for (const row of rows || []) {
      let record = null;
      try {
        record = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
      } catch {
        continue;
      }
      if (!record || !isSuccessfulStatus(row.status, record)) continue;

      const totalMs = Number(
        record.latency?.total ??
        record.latency?.durationMs ??
        record.durationMs ??
        record.duration ??
        0
      );

      if (totalMs > 0 && totalMs < MAX_REASONABLE_LATENCY_MS) {
        latencySum += totalMs;
        latencyCount += 1;

        const completionTokens = Number(
          record.tokens?.completion_tokens ??
          record.tokens?.output_tokens ??
          0
        );

        if (completionTokens > 0) {
          tpsTokens += completionTokens;
          tpsDurationMs += totalMs;
        }
      }
    }
  } catch (err) {
    console.error("[api/home/metrics] Failed to query requestDetails:", err);
  }

  const avgLatencyMs = latencyCount > 0 ? Math.round(latencySum / latencyCount) : 0;
  const avgTps =
    tpsDurationMs > 0 && tpsTokens > 0
      ? Math.round((tpsTokens / (tpsDurationMs / 1000)) * 10) / 10
      : 0;

  return { avgLatencyMs, avgTps };
}

export async function GET() {
  try {
    const [db, goHealth] = await Promise.all([
      getAdapter(),
      probeGoHealth(),
    ]);

    const { hourlyUtc, totalRequests7d } = queryHourlyTraffic(db);
    const dbMetrics = queryDbLatencyAndTps(db);

    const goRouter = {
      active: Boolean(goHealth),
      phase: Number(goHealth?.phase) || 0,
      activeV1Streams: Number(goHealth?.activeV1Streams) || 0,
      fastPathHits: Number(goHealth?.fastPathHits) || 0,
      comboFastPathHits: Number(goHealth?.comboFastPathHits) || 0,
    };

    const goAvgLatencyMs = Number(goHealth?.avgLatencyMs) || 0;
    const goAvgTps = Number(goHealth?.avgTps) || 0;

    let avgLatencyMs = dbMetrics.avgLatencyMs;
    let avgTps = dbMetrics.avgTps;
    let latencySource = dbMetrics.avgLatencyMs > 0 || dbMetrics.avgTps > 0 ? "db" : "none";

    if (goHealth && (goAvgLatencyMs > 0 || goAvgTps > 0)) {
      if (goAvgLatencyMs > 0) avgLatencyMs = Math.round(goAvgLatencyMs);
      if (goAvgTps > 0) avgTps = Math.round(goAvgTps * 10) / 10;
      latencySource = "go-live";
    }

    return NextResponse.json({
      avgLatencyMs,
      avgTps,
      latencySource,
      hourlyUtc,
      totalRequests7d,
      goRouter,
    });
  } catch (err) {
    console.error("[api/home/metrics] Error:", err);
    return NextResponse.json(
      {
        avgLatencyMs: 0,
        avgTps: 0,
        latencySource: "none",
        hourlyUtc: Array(24).fill(0),
        totalRequests7d: 0,
        goRouter: {
          active: false,
          phase: 0,
          activeV1Streams: 0,
          fastPathHits: 0,
          comboFastPathHits: 0,
        },
      },
      { status: 500 }
    );
  }
}
