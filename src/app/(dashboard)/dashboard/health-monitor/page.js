"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, CardSkeleton, Toggle } from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";

function formatTime(iso) {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Never";
  return d.toLocaleString();
}

export default function HealthMonitorPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const notify = useNotificationStore();

  const fetchHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/health-monitor", { cache: "no-store" });
      if (res.ok) {
        setData(await res.json());
      }
    } catch (err) {
      console.error("Failed to fetch health monitor:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchHealth();
  }, [fetchHealth]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(fetchHealth, 10000);
    return () => clearInterval(timer);
  }, [autoRefresh, fetchHealth]);

  const handleResetCooldown = async (connectionId) => {
    setBusyAction(connectionId);
    try {
      const res = await fetch("/api/health-monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reset-cooldown", connectionId }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify.error(json.error || "Failed to reset cooldown");
        return;
      }
      notify.success(`Reset cooldown (${json.resetCount || 0} account)`);
      await fetchHealth();
    } catch {
      notify.error("Failed to reset cooldown");
    } finally {
      setBusyAction(null);
    }
  };

  const handleProxyFailover = async () => {
    setBusyAction("proxy-failover");
    try {
      const res = await fetch("/api/health-monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run-proxy-failover" }),
      });
      const json = await res.json();
      if (!res.ok) {
        notify.error(json.error || "Proxy failover check failed");
        return;
      }
      notify.success(`Proxy check: +${json.added || 0} active, -${json.deleted || 0} dead deleted`);
      await fetchHealth();
    } catch {
      notify.error("Proxy failover check failed");
    } finally {
      setBusyAction(null);
    }
  };

  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  const summary = data?.summary || {};
  const connections = data?.connections || [];
  const proxies = data?.proxies || [];
  const recentErrors = data?.recentErrors || [];

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-1 sm:gap-6 sm:px-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold sm:text-2xl">Live Health Monitor</h1>
          <p className="text-xs text-text-muted">
            Last updated: {formatTime(data?.checkedAt)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Toggle
            checked={autoRefresh}
            onChange={setAutoRefresh}
            label="Auto-refresh (10s)"
          />
          <Button
            size="sm"
            variant="secondary"
            icon="refresh"
            onClick={fetchHealth}
          >
            Refresh
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon="sync_problem"
            loading={busyAction === "all"}
            disabled={busyAction !== null || (summary.cooldownConnections || 0) === 0}
            onClick={() => handleResetCooldown("all")}
          >
            Reset All Cooldowns
          </Button>
          <Button
            size="sm"
            icon="lan"
            loading={busyAction === "proxy-failover"}
            disabled={busyAction !== null}
            onClick={handleProxyFailover}
          >
            Check & Replace Dead Proxies
          </Button>
        </div>
      </div>

      {/* Overview Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="flex flex-col gap-1 px-4 py-3">
          <span className="text-xs font-semibold uppercase text-text-muted">Healthy Accounts</span>
          <span className="text-xl font-bold text-success tabular-nums">
            {summary.healthyConnections || 0} / {summary.totalConnections || 0}
          </span>
          <span className="text-[11px] text-text-muted">
            {summary.cooldownConnections || 0} in cooldown/error
          </span>
        </Card>
        <Card className="flex flex-col gap-1 px-4 py-3">
          <span className="text-xs font-semibold uppercase text-text-muted">Active Proxies</span>
          <span className="text-xl font-bold text-primary tabular-nums">
            {summary.activeProxies || 0} / {summary.totalProxies || 0}
          </span>
          <span className="text-[11px] text-text-muted">
            Auto 2-Day: {summary.autoHttpProxyEnabled ? "ON" : "OFF"}
          </span>
        </Card>
        <Card className="flex flex-col gap-1 px-4 py-3">
          <span className="text-xs font-semibold uppercase text-text-muted">Errors (Last 1h)</span>
          <span className="text-xl font-bold text-warning tabular-nums">
            {summary.errors1h || 0} / {summary.total1h || 0} req
          </span>
          <span className="text-[11px] text-text-muted">
            429: {summary.rateLimit429 || 0} • 401/403: {summary.auth403 || 0} • 5xx: {summary.server5xx || 0}
          </span>
        </Card>
        <Card className="flex flex-col gap-1 px-4 py-3">
          <span className="text-xs font-semibold uppercase text-text-muted">Last Auto-Proxy Run</span>
          <span className="truncate text-sm font-semibold text-text-main">
            {formatTime(summary.autoHttpProxyLastRunAt)}
          </span>
          <span className="text-[11px] text-text-muted">2-day rotation + 30m check</span>
        </Card>
      </div>

      {/* Proxies Health */}
      <Card>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">Proxy Pools Health ({proxies.length})</h2>
        </div>
        {proxies.length === 0 ? (
          <p className="text-sm text-text-muted">No proxy pools configured.</p>
        ) : (
          <div className="divide-y divide-border/50">
            {proxies.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{p.name}</span>
                    <Badge variant={p.isActive && p.testStatus !== "error" ? "success" : "error"}>
                      {p.isActive && p.testStatus !== "error" ? "active" : "error"}
                    </Badge>
                    <Badge>{p.type}</Badge>
                  </div>
                  <p className="truncate font-mono text-xs text-text-muted">{p.proxyUrl}</p>
                  {p.lastError && <p className="text-xs text-red-500">{p.lastError}</p>}
                </div>
                <span className="text-xs text-text-muted">Tested: {formatTime(p.lastTestedAt)}</span>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Provider Accounts Health */}
      <Card>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">Provider Accounts ({connections.length})</h2>
        </div>
        {connections.length === 0 ? (
          <p className="text-sm text-text-muted">No provider accounts configured.</p>
        ) : (
          <div className="divide-y divide-border/50">
            {connections.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{c.provider}</span>
                    <span className="text-text-muted">({c.name})</span>
                    <Badge variant={c.healthy ? "success" : "error"}>
                      {c.coolingDown ? "cooldown" : c.healthy ? "healthy" : c.testStatus}
                    </Badge>
                    <Badge>{c.authType}</Badge>
                    {c.proxyPoolId && <Badge variant="info">proxy bound</Badge>}
                  </div>
                  {c.lastError && <p className="truncate text-xs text-red-500">{c.lastError}</p>}
                  {c.coolingDown && (
                    <p className="text-xs text-orange-500">Cooldown until: {formatTime(c.rateLimitedUntil)}</p>
                  )}
                </div>
                {(c.coolingDown || c.errorCode || c.testStatus === "error") && (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={busyAction === c.id}
                    disabled={busyAction !== null}
                    onClick={() => handleResetCooldown(c.id)}
                  >
                    Reset Cooldown
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Recent Errors */}
      <Card>
        <h2 className="mb-3 text-base font-semibold">Recent Upstream Errors ({recentErrors.length})</h2>
        {recentErrors.length === 0 ? (
          <p className="text-sm text-text-muted">No recent upstream errors recorded.</p>
        ) : (
          <div className="divide-y divide-border/50">
            {recentErrors.map((err, idx) => (
              <div key={`${err.timestamp}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="error">{err.status}</Badge>
                  <span className="font-medium text-text-main">{err.provider}/{err.model}</span>
                  {err.connectionName && <span className="text-text-muted">({err.connectionName})</span>}
                </div>
                <span className="text-text-muted">{formatTime(err.timestamp)}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
