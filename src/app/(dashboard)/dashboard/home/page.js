"use client";

import { useState, useEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import Card from "@/shared/components/Card";
import { CardSkeleton } from "@/shared/components";

// Lazy-load chart components
const ProviderBarChart = dynamic(
  () => import("@/app/(dashboard)/dashboard/usage/components/ProviderBarChart"),
  { ssr: false }
);
const TopModelsChart = dynamic(
  () => import("@/app/(dashboard)/dashboard/usage/components/TopModelsChart"),
  { ssr: false }
);

const fmt = (n) => new Intl.NumberFormat().format(n || 0);
const fmtCost = (n) => `$${(n || 0).toFixed(2)}`;
const pad2 = (n) => String(n).padStart(2, "0");

// Performance & Traffic Insights Row (Avg Latency, Peak Hour, Avg Speed)
function PerformanceInsightsRow() {
  const [metrics, setMetrics] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    const fetchMetrics = async () => {
      try {
        const res = await fetch("/api/home/metrics", { cache: "no-store" });
        if (res.ok && active) {
          const data = await res.json();
          setMetrics(data);
        }
      } catch (err) {
        console.error("Failed to fetch home metrics:", err);
      } finally {
        if (active) setLoading(false);
      }
    };

    fetchMetrics();
    const interval = setInterval(fetchMetrics, 30000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  const hourlyUtc = metrics?.hourlyUtc;
  const peakInfo = useMemo(() => {
    const hourlyLocal = Array(24).fill(0);
    if (Array.isArray(hourlyUtc) && hourlyUtc.length === 24) {
      const offsetHours = Math.round(new Date().getTimezoneOffset() / 60);
      for (let utcHour = 0; utcHour < 24; utcHour++) {
        const localHour = ((utcHour - offsetHours) % 24 + 24) % 24;
        hourlyLocal[localHour] += Number(hourlyUtc[utcHour]) || 0;
      }
    }

    let peakHour = 0;
    let peakCount = 0;
    for (let h = 0; h < 24; h++) {
      if (hourlyLocal[h] > peakCount) {
        peakCount = hourlyLocal[h];
        peakHour = h;
      }
    }

    return { hourlyLocal, peakHour, peakCount };
  }, [hourlyUtc]);

  if (loading) {
    return (
      <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-3">
        {[0, 1, 2].map((idx) => (
          <Card key={idx} className="flex flex-col gap-2 p-4">
            <div className="h-4 w-28 bg-surface-2 rounded animate-pulse" />
            <div className="h-7 w-24 bg-surface-2 rounded animate-pulse" />
            <div className="h-3 w-40 bg-surface-2 rounded animate-pulse" />
          </Card>
        ))}
      </div>
    );
  }

  const avgLatencyMs = Number(metrics?.avgLatencyMs) || 0;
  const avgTps = Number(metrics?.avgTps) || 0;
  const totalRequests7d = Number(metrics?.totalRequests7d) || 0;
  const goRouter = metrics?.goRouter || {};
  const totalFastPath = (Number(goRouter.fastPathHits) || 0) + (Number(goRouter.comboFastPathHits) || 0);
  const { hourlyLocal, peakHour, peakCount } = peakInfo;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-3">
      {/* Avg Latency */}
      <Card className="flex min-w-0 flex-col justify-between gap-2 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-lg text-info">speed</span>
            <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
              Avg Latency
            </span>
          </div>
          {goRouter.active && (
            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-text-muted tabular-nums">
              Go Phase {goRouter.phase}
            </span>
          )}
        </div>
        <span className="text-xl font-bold text-text-main tabular-nums xl:text-2xl">
          {avgLatencyMs > 0 ? `${fmt(avgLatencyMs)} ms` : "—"}
        </span>
        <span className="text-xs text-text-muted truncate">
          {goRouter.active
            ? `Go Phase ${goRouter.phase} · ${fmt(totalFastPath)} fast-path`
            : metrics?.latencySource === "db"
              ? "From recent completed requests"
              : "Waiting for traffic samples"}
        </span>
      </Card>

      {/* Jam Sibuk (Peak Hour) */}
      <Card className="flex min-w-0 flex-col justify-between gap-2 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-lg text-warning">schedule</span>
            <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
              Jam Sibuk (Peak Hour)
            </span>
          </div>
          <span className="text-[10px] font-medium text-text-muted tabular-nums">
            7d · {fmt(totalRequests7d)} req
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xl font-bold text-text-main tabular-nums xl:text-2xl">
            {peakCount > 0 ? `${pad2(peakHour)}:00 - ${pad2((peakHour + 1) % 24)}:00` : "—"}
          </span>
          {peakCount > 0 && (
            <span className="text-xs font-medium text-text-muted tabular-nums">
              {fmt(peakCount)} req
            </span>
          )}
        </div>
        {/* 24-hour compact sparkline */}
        <div
          className="mt-1 flex h-6 w-full items-end gap-[2px]"
          aria-label="Hourly request distribution (local time)"
        >
          {hourlyLocal.map((count, hour) => {
            const isPeak = peakCount > 0 && hour === peakHour;
            const pct =
              peakCount > 0 && count > 0
                ? Math.max(16, Math.round((count / peakCount) * 100))
                : 8;
            return (
              <div
                key={hour}
                title={`${pad2(hour)}:00 - ${pad2((hour + 1) % 24)}:00 · ${fmt(count)} req`}
                className={`flex-1 rounded-t-[2px] transition-all duration-300 ${
                  isPeak
                    ? "bg-[#e56a4a]"
                    : count > 0
                      ? "bg-primary/40"
                      : "bg-surface-2"
                }`}
                style={{ height: `${pct}%` }}
              />
            );
          })}
        </div>
      </Card>

      {/* Avg Speed (TPS) */}
      <Card className="flex min-w-0 flex-col justify-between gap-2 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-lg text-success">bolt</span>
            <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
              Avg Speed (TPS)
            </span>
          </div>
          {goRouter.active && (
            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-success tabular-nums">
              {fmt(goRouter.activeV1Streams)} live
            </span>
          )}
        </div>
        <span className="text-xl font-bold text-text-main tabular-nums xl:text-2xl">
          {avgTps > 0 ? `${avgTps.toFixed(1)} tok/s` : "—"}
        </span>
        <span className="text-xs text-text-muted truncate">
          {goRouter.active
            ? `${fmt(goRouter.activeV1Streams)} active stream${goRouter.activeV1Streams === 1 ? "" : "s"} · Live edge throughput`
            : avgTps > 0
              ? "Avg completion token throughput"
              : "Waiting for completion samples"}
        </span>
      </Card>
    </div>
  );
}

// System Specs Card Component
function SystemSpecsCard() {
  const [specs, setSpecs] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchSpecs = async () => {
      try {
        const res = await fetch("/api/system/specs");
        if (res.ok) {
          const data = await res.json();
          setSpecs(data);
        }
      } catch (err) {
        console.error("Failed to fetch system specs:", err);
      } finally {
        setLoading(false);
      }
    };

    fetchSpecs();
    // Update every 3 seconds for real-time CPU/RAM
    const interval = setInterval(fetchSpecs, 3000);
    return () => clearInterval(interval);
  }, []);

  if (loading) {
    return (
      <Card className="flex min-w-0 flex-col gap-4 p-4">
        <div className="h-6 w-32 bg-surface-2 rounded animate-pulse" />
        <div className="space-y-3">
          <div className="h-4 w-full bg-surface-2 rounded animate-pulse" />
          <div className="h-4 w-3/4 bg-surface-2 rounded animate-pulse" />
          <div className="h-4 w-5/6 bg-surface-2 rounded animate-pulse" />
        </div>
      </Card>
    );
  }

  if (!specs) {
    return (
      <Card className="flex min-w-0 flex-col gap-4 p-4">
        <span className="text-sm font-semibold text-text-muted uppercase tracking-wide">Server Specs</span>
        <div className="text-text-muted text-sm">Failed to load system specs</div>
      </Card>
    );
  }

  const { cpu, memory, platform } = specs;

  return (
    <Card className="flex min-w-0 flex-col gap-4 p-4">
      <div className="flex items-center gap-2">
        <span className="material-symbols-outlined text-primary text-xl">dns</span>
        <span className="text-sm font-semibold text-text-muted uppercase tracking-wide">Server Specs</span>
      </div>

      {/* CPU Name */}
      <div className="space-y-1">
        <span className="text-xs text-text-muted">CPU</span>
        <p className="text-sm font-medium text-text-main truncate" title={cpu.name}>{cpu.name}</p>
      </div>

      {/* CPU Usage */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs text-text-muted">CPU Usage</span>
          <span className="text-sm font-semibold tabular-nums" style={{ color: cpu.usage > 80 ? '#ef4444' : cpu.usage > 60 ? '#f59e0b' : '#10b981' }}>
            {cpu.usage}%
          </span>
        </div>
        <div className="h-2 bg-surface-2 rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-500"
            style={{
              width: `${cpu.usage}%`,
              backgroundColor: cpu.usage > 80 ? '#ef4444' : cpu.usage > 60 ? '#f59e0b' : '#10b981'
            }}
          />
        </div>
      </div>

      {/* RAM Usage */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs text-text-muted">RAM Usage</span>
          <span className="text-sm font-semibold tabular-nums" style={{ color: memory.usagePercent > 80 ? '#ef4444' : memory.usagePercent > 60 ? '#f59e0b' : '#10b981' }}>
            {memory.usagePercent}%
          </span>
        </div>
        <div className="h-2 bg-surface-2 rounded-full overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-500"
            style={{
              width: `${memory.usagePercent}%`,
              backgroundColor: memory.usagePercent > 80 ? '#ef4444' : memory.usagePercent > 60 ? '#f59e0b' : '#10b981'
            }}
          />
        </div>
        <p className="text-xs text-text-muted">
          {memory.usedGB} GB / {memory.totalGB} GB
        </p>
      </div>

      {/* Platform */}
      <div className="pt-2 border-t border-border">
        <div className="flex items-center justify-between">
          <span className="text-xs text-text-muted">Platform</span>
          <span className="text-sm font-medium text-text-main">{platform.name}</span>
        </div>
        <div className="flex items-center justify-between mt-1">
          <span className="text-xs text-text-muted">Architecture</span>
          <span className="text-sm text-text-muted">{platform.arch}</span>
        </div>
      </div>
    </Card>
  );
}

// Quick Stats Cards
function QuickStatsCards({ stats }) {
  if (!stats) return null;

  const cards = [
    {
      label: "Total Requests",
      value: fmt(stats.totalRequests),
      icon: "swap_horiz",
      color: "text-primary"
    },
    {
      label: "Input Tokens",
      value: fmt(stats.totalPromptTokens),
      icon: "arrow_upward",
      color: "text-info"
    },
    {
      label: "Output Tokens",
      value: fmt(stats.totalCompletionTokens),
      icon: "arrow_downward",
      color: "text-success"
    },
    {
      label: "Est. Cost",
      value: fmtCost(stats.totalCost),
      icon: "payments",
      color: "text-warning",
      note: "Estimated"
    }
  ];

  return (
    <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4">
      {cards.map((card) => (
        <Card key={card.label} className="flex flex-col gap-1.5 p-3 sm:p-4">
          <div className="flex items-center gap-2">
            <span className={`material-symbols-outlined text-lg ${card.color}`}>{card.icon}</span>
            <span className="text-xs text-text-muted uppercase font-semibold">{card.label}</span>
          </div>
          <span className="text-lg font-bold text-text-main tabular-nums xl:text-xl" title={card.value}>
            {card.value}
          </span>
          {card.note && <span className="text-[10px] text-text-muted">{card.note}</span>}
        </Card>
      ))}
    </div>
  );
}

// Leaderboard Style Top Providers Chart
function TopProvidersLeaderboard({ byProvider }) {
  const [viewMode, setViewMode] = useState("requests");

  const sortedData = useMemo(() => {
    if (!byProvider) return [];
    return Object.entries(byProvider)
      .map(([id, data]) => ({
        name: id,
        tokens: (data.promptTokens || 0) + (data.completionTokens || 0),
        requests: data.requests || 0,
      }))
      .filter((d) => d[viewMode] > 0)
      .sort((a, b) => b[viewMode] - a[viewMode])
      .slice(0, 5);
  }, [byProvider, viewMode]);

  const maxValue = useMemo(() => {
    if (sortedData.length === 0) return 1;
    return Math.max(...sortedData.map((d) => d[viewMode]));
  }, [sortedData, viewMode]);

  const fmtValue = viewMode === "tokens"
    ? (n) => {
        if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
        if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
        if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
        return fmt(n);
      }
    : fmt;

  const COLORS = ["#6366f1", "#14b8a6", "#f59e0b", "#ef4444", "#8b5cf6"];

  return (
    <Card className="flex min-w-0 flex-col gap-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-primary text-lg">leaderboard</span>
          <span className="text-sm font-semibold text-text-muted uppercase tracking-wide">Top Providers</span>
        </div>
        <div className="flex items-center gap-1 rounded-full lg-inset p-1">
          <button
            type="button"
            aria-pressed={viewMode === "requests"}
            onClick={() => setViewMode("requests")}
            className={`px-2.5 py-0.5 rounded-full text-xs font-medium transition-colors ${
              viewMode === "requests"
                ? "bg-[#e56a4a] text-white shadow-sm"
                : "text-text-muted hover:text-text-main hover:bg-surface-2"
            }`}
          >
            Requests
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "tokens"}
            onClick={() => setViewMode("tokens")}
            className={`px-2.5 py-0.5 rounded-full text-xs font-medium transition-colors ${
              viewMode === "tokens"
                ? "bg-[#e56a4a] text-white shadow-sm"
                : "text-text-muted hover:text-text-main hover:bg-surface-2"
            }`}
          >
            Tokens
          </button>
        </div>
      </div>

      {!sortedData.length ? (
        <div className="h-48 flex items-center justify-center text-text-muted text-sm">No provider usage yet</div>
      ) : (
        <div className="flex flex-col gap-3">
          {sortedData.map((item, index) => (
            <div key={item.name} className="flex items-center gap-3">
              <div
                className="flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold text-white shrink-0"
                style={{ backgroundColor: COLORS[index % COLORS.length] }}
              >
                {index + 1}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-sm font-medium text-text-main truncate" title={item.name}>
                    {item.name}
                  </span>
                  <span className="text-sm font-semibold tabular-nums text-text-main">
                    {fmtValue(item[viewMode])}
                  </span>
                </div>
                <div className="h-2 bg-surface-2 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${(item[viewMode] / maxValue) * 100}%`,
                      backgroundColor: COLORS[index % COLORS.length]
                    }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

// Leaderboard Style Top Models Chart
function TopModelsLeaderboard({ byModel }) {
  const [viewMode, setViewMode] = useState("requests");

  const sortedData = useMemo(() => {
    if (!byModel) return [];
    return Object.values(byModel)
      .map((data) => ({
        name: data.rawModel || "Unknown",
        tokens: (data.promptTokens || 0) + (data.completionTokens || 0),
        requests: data.requests || 0,
      }))
      .filter((d) => d[viewMode] > 0)
      .sort((a, b) => b[viewMode] - a[viewMode])
      .slice(0, 5);
  }, [byModel, viewMode]);

  const maxValue = useMemo(() => {
    if (sortedData.length === 0) return 1;
    return Math.max(...sortedData.map((d) => d[viewMode]));
  }, [sortedData, viewMode]);

  const fmtValue = viewMode === "tokens"
    ? (n) => {
        if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
        if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
        if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
        return fmt(n);
      }
    : fmt;

  const COLORS = ["#6366f1", "#14b8a6", "#f59e0b", "#ef4444", "#8b5cf6"];

  const truncate = (s, max = 24) => (s && s.length > max ? s.slice(0, max) + "..." : s || "");

  return (
    <Card className="flex min-w-0 flex-col gap-4 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-primary text-lg">emoji_events</span>
          <span className="text-sm font-semibold text-text-muted uppercase tracking-wide">Top Models</span>
        </div>
        <div className="flex items-center gap-1 rounded-full lg-inset p-1">
          <button
            type="button"
            aria-pressed={viewMode === "requests"}
            onClick={() => setViewMode("requests")}
            className={`px-2.5 py-0.5 rounded-full text-xs font-medium transition-colors ${
              viewMode === "requests"
                ? "bg-[#e56a4a] text-white shadow-sm"
                : "text-text-muted hover:text-text-main hover:bg-surface-2"
            }`}
          >
            Requests
          </button>
          <button
            type="button"
            aria-pressed={viewMode === "tokens"}
            onClick={() => setViewMode("tokens")}
            className={`px-2.5 py-0.5 rounded-full text-xs font-medium transition-colors ${
              viewMode === "tokens"
                ? "bg-[#e56a4a] text-white shadow-sm"
                : "text-text-muted hover:text-text-main hover:bg-surface-2"
            }`}
          >
            Tokens
          </button>
        </div>
      </div>

      {!sortedData.length ? (
        <div className="h-48 flex items-center justify-center text-text-muted text-sm">No model usage yet</div>
      ) : (
        <div className="flex flex-col gap-3">
          {sortedData.map((item, index) => (
            <div key={item.name + index} className="flex items-center gap-3">
              <div
                className="flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold text-white shrink-0"
                style={{ backgroundColor: COLORS[index % COLORS.length] }}
              >
                {index + 1}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-sm font-medium text-text-main truncate" title={item.name}>
                    {truncate(item.name)}
                  </span>
                  <span className="text-sm font-semibold tabular-nums text-text-main">
                    {fmtValue(item[viewMode])}
                  </span>
                </div>
                <div className="h-2 bg-surface-2 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${(item[viewMode] / maxValue) * 100}%`,
                      backgroundColor: COLORS[index % COLORS.length]
                    }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export default function HomePage() {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchStats = async () => {
      try {
        const res = await fetch("/api/usage/stats?period=today");
        if (res.ok) {
          const data = await res.json();
          setStats(data);
        }
      } catch (err) {
        console.error("Failed to fetch stats:", err);
      } finally {
        setLoading(false);
      }
    };

    fetchStats();
  }, []);

  if (loading) {
    return (
      <div className="flex flex-col gap-6">
        <CardSkeleton />
        <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
          <CardSkeleton />
          <CardSkeleton />
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {/* Quick Stats */}
      <QuickStatsCards stats={stats} />

      {/* Performance & Traffic Insights */}
      <PerformanceInsightsRow />

      {/* Main Content Grid */}
      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Top Providers - Leaderboard Style */}
        <div className="lg:col-span-1">
          <TopProvidersLeaderboard byProvider={stats?.byProvider} />
        </div>

        {/* Top Models - Leaderboard Style */}
        <div className="lg:col-span-1">
          <TopModelsLeaderboard byModel={stats?.byModel} />
        </div>

        {/* Server Specs Card */}
        <div className="lg:col-span-1">
          <SystemSpecsCard />
        </div>
      </div>
    </div>
  );
}
