"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, Button, Toggle, Badge, CardSkeleton } from "@/shared/components";

const SEVERITY_BADGE = {
  critical: "error",
  warning: "warning",
  info: "success",
};

export default function AlertsPage() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [statusMsg, setStatusMsg] = useState({ type: "", text: "" });
  const [filter, setFilter] = useState("all");
  const [alerts, setAlerts] = useState([]);
  const [cfg, setCfg] = useState({
    alertEnabled: false,
    webhookConfigured: false,
    alertOnBruteForce: true,
    alertOnSpam: true,
    alertOnLowProxy: true,
    alertOnProviderDown: true,
    alertOnKeyQuota: true,
    autoBlockSpamIp: false,
    spamRpmThreshold: 25,
  });

  const fetchAlerts = useCallback(async () => {
    try {
      const res = await fetch("/api/alerts", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data.settings) setCfg(data.settings);
      if (Array.isArray(data.alerts)) setAlerts(data.alerts);
    } catch (err) {
      console.error("Failed to fetch alerts:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAlerts();
  }, [fetchAlerts]);

  const saveSettings = async (patch) => {
    setSaving(true);
    setStatusMsg({ type: "", text: "" });
    try {
      const next = { ...cfg, ...patch };
      setCfg(next);
      const res = await fetch("/api/alerts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (res.ok && data.settings) {
        setCfg(data.settings);
        setStatusMsg({ type: "success", text: "Alert settings saved" });
      } else {
        setStatusMsg({ type: "error", text: data.error || "Failed to save settings" });
      }
    } catch {
      setStatusMsg({ type: "error", text: "Failed to save settings" });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setStatusMsg({ type: "", text: "" });
    try {
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test" }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        if (Array.isArray(data.alerts)) setAlerts(data.alerts);
        setStatusMsg({ type: "success", text: "Test alert sent to the configured Discord webhook!" });
      } else {
        setStatusMsg({ type: "error", text: data.error || "Failed to send test alert" });
      }
    } catch {
      setStatusMsg({ type: "error", text: "Failed to send test alert" });
    } finally {
      setTesting(false);
    }
  };

  const handleClear = async () => {
    setClearing(true);
    try {
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "clear" }),
      });
      if (res.ok) setAlerts([]);
    } finally {
      setClearing(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col gap-6">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  const filteredAlerts = alerts.filter((a) => filter === "all" || a.severity === filter);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Alerts &amp; Discord Notifier</h1>
          <p className="text-sm text-text-muted">
            Automatic notifications for brute-force logins, API key spam, low proxy stock, and provider outages.
          </p>
        </div>
        <Button size="sm" variant="secondary" icon="refresh" onClick={fetchAlerts}>
          Refresh
        </Button>
      </div>

      {/* Settings Card */}
      <Card>
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold">Enable Discord Alerts</p>
              <p className="text-xs text-text-muted">
                Send real-time alerts to Discord (deduplicated with 15-minute cooldown per event).
              </p>
            </div>
            <Toggle
              checked={cfg.alertEnabled}
              disabled={saving}
              onChange={(checked) => saveSettings({ alertEnabled: checked })}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/5 pt-4 dark:border-white/10">
            <div>
              <p className="text-sm font-semibold">Discord Webhook</p>
              <p className="text-xs text-text-muted">
                Diatur sekali di menu Profile &gt; Security (bagian Security Code) dan dipakai bersama untuk alert.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={cfg.webhookConfigured ? "success" : "warning"}>
                {cfg.webhookConfigured ? "Configured" : "Not configured"}
              </Badge>
              <Button
                size="sm"
                variant="secondary"
                icon="send"
                loading={testing}
                onClick={handleTest}
              >
                Test
              </Button>
            </div>
          </div>
          {statusMsg.text && (
            <p className={`text-xs ${statusMsg.type === "error" ? "text-red-500" : "text-emerald-500"}`}>
              {statusMsg.text}
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 border-t border-black/5 pt-4 sm:grid-cols-2 dark:border-white/10">
            <Toggle
              size="sm"
              checked={cfg.alertOnBruteForce}
              disabled={saving}
              label="Brute-force login lockout (+ IP)"
              onChange={(checked) => saveSettings({ alertOnBruteForce: checked })}
            />
            <Toggle
              size="sm"
              checked={cfg.alertOnSpam}
              disabled={saving}
              label="API Key SPAM detected (>= 25 req/m)"
              onChange={(checked) => saveSettings({ alertOnSpam: checked })}
            />
            <Toggle
              size="sm"
              checked={cfg.alertOnLowProxy}
              disabled={saving}
              label="Unused Proxy stock low (< 5)"
              onChange={(checked) => saveSettings({ alertOnLowProxy: checked })}
            />
            <Toggle
              size="sm"
              checked={cfg.alertOnProviderDown}
              disabled={saving}
              label="Provider active accounts exhausted"
              onChange={(checked) => saveSettings({ alertOnProviderDown: checked })}
            />
            <Toggle
              size="sm"
              checked={cfg.alertOnKeyQuota !== false}
              disabled={saving}
              label="API Key quota warning (80% / 100%)"
              onChange={(checked) => saveSettings({ alertOnKeyQuota: checked })}
            />
            <Toggle
              size="sm"
              checked={cfg.autoBlockSpamIp === true}
              disabled={saving}
              label={`Auto-Block SPAM IP (>= ${cfg.spamRpmThreshold || 25} req/m)`}
              onChange={(checked) => saveSettings({ autoBlockSpamIp: checked })}
            />
          </div>
        </div>
      </Card>

      {/* Alert History */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex flex-wrap items-center gap-1.5">
            {["all", "critical", "warning", "info"].map((sev) => (
              <button
                key={sev}
                type="button"
                onClick={() => setFilter(sev)}
                className={`rounded-full px-3 py-1 text-xs font-medium capitalize transition-colors ${
                  filter === sev
                    ? "bg-primary text-white"
                    : "bg-black/5 text-text-muted hover:text-text-main dark:bg-white/10"
                }`}
              >
                {sev} ({sev === "all" ? alerts.length : alerts.filter((a) => a.severity === sev).length})
              </button>
            ))}
          </div>
          {alerts.length > 0 && (
            <Button size="sm" variant="ghost" icon="delete_sweep" loading={clearing} onClick={handleClear}>
              Clear History
            </Button>
          )}
        </div>

        {filteredAlerts.length === 0 ? (
          <p className="py-10 text-center text-sm text-text-muted">No alerts recorded yet.</p>
        ) : (
          <div className="divide-y divide-black/5 dark:divide-white/5">
            {filteredAlerts.map((a) => (
              <div key={a.id} className="flex flex-col gap-1 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Badge variant={SEVERITY_BADGE[a.severity] || "default"}>
                      {String(a.severity || "info").toUpperCase()}
                    </Badge>
                    <span className="text-sm font-semibold text-text-main truncate">{a.title}</span>
                    {a.discordSent && (
                      <span className="rounded-full bg-indigo-500/15 px-2 py-0.5 text-[10px] font-medium text-indigo-400">
                        Discord Sent
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-text-muted tabular-nums">
                    {a.createdAt ? new Date(a.createdAt).toLocaleString() : ""}
                  </span>
                </div>
                <p className="text-xs text-text-muted">{a.message}</p>
                {a.meta && (
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {Object.entries(a.meta).map(([k, v]) => (
                      <span
                        key={k}
                        className="rounded-md bg-black/5 px-2 py-0.5 font-mono text-[11px] text-text-muted dark:bg-white/5"
                      >
                        {k}: {String(v)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
