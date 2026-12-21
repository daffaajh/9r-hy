"use client";

import { useState, useEffect, useRef } from "react";
import {
  Card,
  Button,
  Modal,
  CardSkeleton,
  Toggle,
  Badge,
} from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";

const PERIODS = [
  { value: "all", label: "All Time" },
  { value: "30d", label: "30 Days" },
  { value: "7d", label: "7 Days" },
];

export default function SettingsPage() {
  const [loading, setLoading] = useState(true);
  const [usageStats, setUsageStats] = useState(null);
  const [systemInfo, setSystemInfo] = useState(null);
  const [period, setPeriod] = useState("all");
  const [downloading, setDownloading] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [restoreFile, setRestoreFile] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const [autoBackup, setAutoBackup] = useState({
    autoBackupEnabled: false,
    autoBackupDiscord: true,
    autoBackupIntervalHours: 24,
    autoBackupLastRunAt: null,
    autoBackupLastStatus: null,
    autoBackupWebhookUrl: "",
    webhookConfigured: false,
  });
  const [localBackups, setLocalBackups] = useState([]);
  const [autoBackupBusy, setAutoBackupBusy] = useState(false);
  const [deletingBackup, setDeletingBackup] = useState(null);
  const [sendingBackupFile, setSendingBackupFile] = useState(null);
  const fileInputRef = useRef(null);
  const notify = useNotificationStore();

  useEffect(() => {
    let ignore = false;
    const load = async () => {
      setLoading(true);
      try {
        const [statsRes, infoRes, autoRes] = await Promise.all([
          fetch(`/api/usage/stats?period=${period}`),
          fetch("/api/system/info"),
          fetch("/api/backup/auto", { cache: "no-store" }),
        ]);
        if (!ignore) {
          if (statsRes.ok) {
            const statsData = await statsRes.json();
            setUsageStats(statsData);
          }
          if (infoRes.ok) {
            const infoData = await infoRes.json();
            setSystemInfo(infoData);
          }
          if (autoRes.ok) {
            const autoData = await autoRes.json();
            if (autoData.settings) setAutoBackup(autoData.settings);
            if (Array.isArray(autoData.localBackups)) setLocalBackups(autoData.localBackups);
          }
        }
      } catch (error) {
        if (!ignore) console.error("Failed to fetch data:", error);
      } finally {
        if (!ignore) setLoading(false);
      }
    };
    load();
    return () => { ignore = true; };
  }, [period]);

  const handleDownloadBackup = async () => {
    setDownloading(true);
    try {
      const response = await fetch("/api/backup");
      if (!response.ok) {
        throw new Error("Failed to create backup");
      }
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      a.download = `9router-backup-${timestamp}.json`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      notify.success("Backup downloaded successfully");
    } catch (error) {
      console.error("Backup failed:", error);
      notify.error("Failed to create backup");
    } finally {
      setDownloading(false);
    }
  };

  const handleSaveAutoBackup = async (patch) => {
    setAutoBackupBusy(true);
    try {
      const next = { ...autoBackup, ...patch };
      setAutoBackup(next);
      const res = await fetch("/api/backup/auto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "settings", ...patch }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.settings) {
        setAutoBackup(data.settings);
        if (Array.isArray(data.localBackups)) setLocalBackups(data.localBackups);
        notify.success("Auto-backup settings saved");
      } else {
        notify.error(data.error || "Failed to save auto-backup settings");
      }
    } catch {
      notify.error("Failed to save auto-backup settings");
    } finally {
      setAutoBackupBusy(false);
    }
  };

  const handleDeleteLocalBackup = async (filename) => {
    setDeletingBackup(filename);
    try {
      const res = await fetch("/api/backup/auto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", filename }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        if (Array.isArray(data.localBackups)) setLocalBackups(data.localBackups);
        notify.success(`Deleted ${filename}`);
      } else {
        notify.error(data.error || "Failed to delete backup");
      }
    } catch {
      notify.error("Failed to delete backup");
    } finally {
      setDeletingBackup(null);
    }
  };

  const handleDeleteAllLocalBackups = async () => {
    if (typeof window !== "undefined" && !window.confirm("Hapus semua file backup lokal?")) return;
    setAutoBackupBusy(true);
    try {
      const res = await fetch("/api/backup/auto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete-all" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setLocalBackups([]);
        notify.success(`Deleted ${data.removed || 0} local backup(s)`);
      }
    } finally {
      setAutoBackupBusy(false);
    }
  };

  const handleSendLocalBackupToDiscord = async (filename) => {
    setSendingBackupFile(filename);
    try {
      const res = await fetch("/api/backup/auto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send-file", filename }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        notify.success(`Sent ${filename} to Discord!`);
      } else {
        notify.error(data.discord?.error || data.error || "Failed to send to Discord");
      }
    } catch {
      notify.error("Failed to send to Discord");
    } finally {
      setSendingBackupFile(null);
    }
  };

  const handleRunAutoBackupNow = async (sendToDiscord = true) => {
    setAutoBackupBusy(true);
    try {
      const res = await fetch("/api/backup/auto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run-now", sendToDiscord }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        if (data.settings) setAutoBackup(data.settings);
        if (Array.isArray(data.localBackups)) setLocalBackups(data.localBackups);
        if (sendToDiscord && data.discord?.sent) {
          notify.success(`Backup saved & sent to Discord (${data.discord.filename})`);
        } else if (sendToDiscord && data.discord?.error) {
          notify.warning(`Saved locally, Discord failed: ${data.discord.error}`);
        } else {
          notify.success(`Backup saved locally (${data.filename})`);
        }
      } else {
        notify.error(data.error || "Auto-backup failed");
      }
    } catch {
      notify.error("Auto-backup failed");
    } finally {
      setAutoBackupBusy(false);
    }
  };

  const handleDeleteLocalBackup = async (filename) => {
    setDeletingBackup(filename);
    try {
      const res = await fetch("/api/backup/auto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", filename }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        if (Array.isArray(data.localBackups)) setLocalBackups(data.localBackups);
        notify.success(`Deleted ${filename}`);
      } else {
        notify.error(data.error || "Failed to delete backup");
      }
    } catch {
      notify.error("Failed to delete backup");
    } finally {
      setDeletingBackup(null);
    }
  };

  const handleDeleteAllLocalBackups = async () => {
    if (typeof window !== "undefined" && !window.confirm("Hapus semua file backup lokal?")) return;
    setAutoBackupBusy(true);
    try {
      const res = await fetch("/api/backup/auto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete-all" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setLocalBackups([]);
        notify.success(`Deleted ${data.removed || 0} local backup(s)`);
      }
    } finally {
      setAutoBackupBusy(false);
    }
  };

  const handleSendLocalBackupToDiscord = async (filename) => {
    setSendingBackupFile(filename);
    try {
      const res = await fetch("/api/backup/auto", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send-file", filename }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        notify.success(`Sent ${filename} to Discord!`);
      } else {
        notify.error(data.discord?.error || data.error || "Failed to send to Discord");
      }
    } catch {
      notify.error("Failed to send to Discord");
    } finally {
      setSendingBackupFile(null);
    }
  };

  const handleFileSelect = (e) => {
    const file = e.target.files?.[0];
    if (file) {
      setRestoreFile(file);
    }
  };

  const handleRestore = async () => {
    if (!restoreFile) return;

    setRestoring(true);
    try {
      const formData = new FormData();
      formData.append("backup", restoreFile);

      const response = await fetch("/api/backup/restore", {
        method: "POST",
        body: formData,
      });

      const result = await response.json();

      if (response.ok) {
        notify.success("Database restored successfully. Refreshing...");
        setShowRestoreModal(false);
        setRestoreFile(null);
        setTimeout(() => window.location.reload(), 1500);
      } else {
        throw new Error(result.error || "Restore failed");
      }
    } catch (error) {
      console.error("Restore failed:", error);
      notify.error(error.message || "Failed to restore backup");
    } finally {
      setRestoring(false);
    }
  };

  const formatNumber = (num) => {
    if (num === null || num === undefined) return "0";
    if (num >= 1000000) return `${(num / 1000000).toFixed(2)}M`;
    if (num >= 1000) return `${(num / 1000).toFixed(1)}K`;
    return num.toLocaleString();
  };

  const formatCost = (cost) => {
    if (cost === null || cost === undefined) return "$0.00";
    return `$${cost.toFixed(4)}`;
  };

  const formatBytes = (bytes) => {
    if (!bytes) return "0 B";
    const k = 1024;
    const sizes = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
  };

  return (
    <div className="flex min-w-0 flex-col gap-6 px-1 sm:px-0">
      {/* Header */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
          <p className="text-text-muted text-sm mt-1">
            Backup, restore, and system information
          </p>
        </div>
      </div>

      {/* Backup & Restore Section */}
      <Card className="p-6">
        <h2 className="text-lg font-semibold mb-4 flex items-center gap-2">
          <span className="material-symbols-outlined text-[20px]">backup</span>
          Backup & Restore
        </h2>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-6">
          <div className="flex-1">
            <p className="text-sm text-text-muted mb-3">
              Export all your data including connections, API keys, usage history, and settings.
              Keep your backup safe - it contains sensitive credentials.
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                icon="download"
                onClick={handleDownloadBackup}
                loading={downloading}
                className="w-full sm:w-auto"
              >
                Download Backup
              </Button>
              <Button
                variant="secondary"
                icon="restore"
                onClick={() => setShowRestoreModal(true)}
                className="w-full sm:w-auto"
              >
                Restore from Backup
              </Button>
              <Button
                variant="secondary"
                icon="send"
                onClick={() => handleRunAutoBackupNow(true)}
                loading={autoBackupBusy}
                className="w-full sm:w-auto"
              >
                Send Backup to Discord Now
              </Button>
            </div>
          </div>
        </div>

        {/* Scheduled Auto-Backup (7-day local rotation + Discord attachment) */}
        <div className="mt-5 border-t border-black/5 pt-5 dark:border-white/10">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold">Scheduled Auto-Backup (Local 7-File Rotation + Discord)</p>
                <Badge variant={autoBackup.webhookConfigured ? "success" : "warning"} size="sm">
                  {autoBackup.webhookConfigured ? "Discord Ready" : "No Discord Webhook"}
                </Badge>
              </div>
              <p className="text-xs text-text-muted mt-1">
                Saves backup to <code className="font-mono">./data/backups/</code> (keeps latest 7) and sends the backup file to Discord (uses webhook below, or falls back to Profile &gt; Security webhook).
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  type="url"
                  value={autoBackup.autoBackupWebhookUrl || ""}
                  onChange={(e) => setAutoBackup((prev) => ({ ...prev, autoBackupWebhookUrl: e.target.value }))}
                  placeholder="Optional custom Discord Webhook URL (kosongkan = pakai webhook Profile > Security)"
                  className="min-w-[260px] flex-1 rounded-md border border-border bg-bg px-2.5 py-1.5 text-xs text-text-main"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={autoBackupBusy}
                  onClick={() => handleSaveAutoBackup({ autoBackupWebhookUrl: autoBackup.autoBackupWebhookUrl || "" })}
                >
                  Save Webhook
                </Button>
              </div>
              {autoBackup.autoBackupLastRunAt && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-text-muted">
                  <Badge variant="info" size="sm">Last Backup</Badge>
                  <span>{new Date(autoBackup.autoBackupLastRunAt).toLocaleString()}</span>
                  {autoBackup.autoBackupLastStatus && <span>— {autoBackup.autoBackupLastStatus}</span>}
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs text-text-muted">
                <span>Every(h):</span>
                <input
                  type="number"
                  min={1}
                  max={168}
                  value={autoBackup.autoBackupIntervalHours}
                  onChange={(e) => {
                    const val = Math.max(1, Math.min(168, Number(e.target.value) || 24));
                    setAutoBackup((prev) => ({ ...prev, autoBackupIntervalHours: val }));
                  }}
                  onBlur={() => handleSaveAutoBackup({ autoBackupIntervalHours: autoBackup.autoBackupIntervalHours })}
                  className="w-16 rounded-md border border-border bg-bg px-2 py-1 text-xs text-text-main"
                />
              </label>
              <Toggle
                checked={autoBackup.autoBackupDiscord}
                disabled={autoBackupBusy}
                onChange={(checked) => handleSaveAutoBackup({ autoBackupDiscord: checked })}
                label="Discord"
              />
              <Toggle
                checked={autoBackup.autoBackupEnabled}
                disabled={autoBackupBusy}
                onChange={(checked) => handleSaveAutoBackup({ autoBackupEnabled: checked })}
                label="Auto-Backup"
              />
            </div>
          </div>

          {localBackups.length > 0 && (
            <div className="mt-4 rounded-xl border border-border/60 p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                  Local Backups ({localBackups.length} / 7)
                </span>
                <Button
                  size="xs"
                  variant="ghost"
                  icon="delete_sweep"
                  disabled={autoBackupBusy}
                  onClick={handleDeleteAllLocalBackups}
                >
                  Delete All
                </Button>
              </div>
              <div className="flex flex-col gap-1.5">
                {localBackups.map((b, idx) => (
                  <div
                    key={b.name}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/50 bg-black/[0.02] px-2.5 py-1.5 text-xs dark:bg-white/[0.02]"
                  >
                    <div className="min-w-0 flex-1 flex flex-wrap items-center gap-2">
                      <span className="font-mono text-text-main truncate">{b.name}</span>
                      {idx === 0 && <Badge variant="success" size="sm">Latest</Badge>}
                      <span className="text-text-muted">{formatBytes(b.size)}</span>
                      <span className="text-text-muted">· {new Date(b.createdAt).toLocaleString()}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <a
                        href={`/api/backup/auto?download=${encodeURIComponent(b.name)}`}
                        download={b.name}
                        className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-text-main hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                        title="Download this backup"
                      >
                        <span className="material-symbols-outlined text-[14px]">download</span>
                        Download
                      </a>
                      <Button
                        size="xs"
                        variant="secondary"
                        icon="send"
                        loading={sendingBackupFile === b.name}
                        disabled={sendingBackupFile === b.name}
                        onClick={() => handleSendLocalBackupToDiscord(b.name)}
                        title="Send this backup file to Discord"
                      >
                        Discord
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        icon="delete"
                        loading={deletingBackup === b.name}
                        disabled={deletingBackup === b.name}
                        onClick={() => handleDeleteLocalBackup(b.name)}
                        title="Delete this local backup"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </Card>

      {/* Usage Stats Summary */}
      <Card className="p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-4">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <span className="material-symbols-outlined text-[20px]">analytics</span>
            Usage Statistics
          </h2>
          <div className="flex gap-1">
            {PERIODS.map((p) => (
              <button
                key={p.value}
                onClick={() => setPeriod(p.value)}
                className={`px-3 py-1.5 text-sm rounded-lg transition-colors ${
                  period === p.value
                    ? "bg-primary text-white"
                    : "bg-black/[0.05] dark:bg-white/[0.05] hover:bg-black/[0.1] dark:hover:bg-white/[0.1]"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="animate-pulse">
                <div className="h-4 bg-black/[0.05] dark:bg-white/[0.05] rounded w-16 mb-2" />
                <div className="h-6 bg-black/[0.05] dark:bg-white/[0.05] rounded w-24" />
              </div>
            ))}
          </div>
        ) : usageStats ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div>
              <div className="text-text-muted text-xs uppercase font-semibold mb-1">
                Total Requests
              </div>
              <div className="text-2xl font-bold tabular-nums">
                {formatNumber(usageStats.totalRequests)}
              </div>
            </div>
            <div>
              <div className="text-text-muted text-xs uppercase font-semibold mb-1">
                Input Tokens
              </div>
              <div className="text-2xl font-bold tabular-nums">
                {formatNumber(usageStats.totalPromptTokens)}
              </div>
            </div>
            <div>
              <div className="text-text-muted text-xs uppercase font-semibold mb-1">
                Output Tokens
              </div>
              <div className="text-2xl font-bold tabular-nums">
                {formatNumber(usageStats.totalCompletionTokens)}
              </div>
            </div>
            <div>
              <div className="text-text-muted text-xs uppercase font-semibold mb-1">
                Total Cost
              </div>
              <div className="text-2xl font-bold tabular-nums text-primary">
                {formatCost(usageStats.totalCost)}
              </div>
            </div>
          </div>
        ) : (
          <div className="text-text-muted text-sm">No usage data available</div>
        )}
      </Card>

      {/* System Info */}
      <Card className="p-6">
        <h2 className="text-lg font-semibold mb-4 flex items-center gap-2">
          <span className="material-symbols-outlined text-[20px]">info</span>
          System Information
        </h2>

        {loading ? (
          <CardSkeleton />
        ) : systemInfo ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex items-center gap-3">
              <div className="size-10 rounded-lg bg-primary/10 flex items-center justify-center">
                <span className="material-symbols-outlined text-primary text-[20px]">
                  tag
                </span>
              </div>
              <div>
                <div className="text-text-muted text-xs uppercase font-semibold">
                  Version
                </div>
                <div className="font-semibold">{systemInfo.version || "N/A"}</div>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="size-10 rounded-lg bg-primary/10 flex items-center justify-center">
                <span className="material-symbols-outlined text-primary text-[20px]">
                  storage
                </span>
              </div>
              <div>
                <div className="text-text-muted text-xs uppercase font-semibold">
                  Database Size
                </div>
                <div className="font-semibold">{formatBytes(systemInfo.dbSize)}</div>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="size-10 rounded-lg bg-primary/10 flex items-center justify-center">
                <span className="material-symbols-outlined text-primary text-[20px]">
                  schedule
                </span>
              </div>
              <div>
                <div className="text-text-muted text-xs uppercase font-semibold">
                  Uptime
                </div>
                <div className="font-semibold">{systemInfo.uptime || "N/A"}</div>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <div className="size-10 rounded-lg bg-primary/10 flex items-center justify-center">
                <span className="material-symbols-outlined text-primary text-[20px]">
                  hub
                </span>
              </div>
              <div>
                <div className="text-text-muted text-xs uppercase font-semibold">
                  Connections
                </div>
                <div className="font-semibold">{systemInfo.connections || 0}</div>
              </div>
            </div>
          </div>
        ) : (
          <div className="text-text-muted text-sm">System info unavailable</div>
        )}
      </Card>

      {/* Data Directory Info */}
      {systemInfo?.dataDir && (
        <Card className="p-4">
          <div className="flex items-center gap-2 text-sm text-text-muted">
            <span className="material-symbols-outlined text-[16px]">folder</span>
            <span>Data directory:</span>
            <code className="px-2 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.05] font-mono text-xs">
              {systemInfo.dataDir}
            </code>
          </div>
        </Card>
      )}

      {/* Restore Modal */}
      <Modal
        isOpen={showRestoreModal}
        onClose={() => {
          setShowRestoreModal(false);
          setRestoreFile(null);
        }}
        title="Restore from Backup"
        size="md"
      >
        <div className="space-y-4">
          <div className="p-4 rounded-lg bg-amber-500/10 border border-amber-500/30">
            <div className="flex items-start gap-2">
              <span className="material-symbols-outlined text-amber-500 text-[20px]">
                warning
              </span>
              <div className="text-sm">
                <p className="font-semibold text-amber-700 dark:text-amber-400">
                  Warning: This will replace all existing data
                </p>
                <p className="text-amber-600 dark:text-amber-300 mt-1">
                  Your current connections, API keys, and settings will be overwritten.
                  Make sure to download a backup first.
                </p>
              </div>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium mb-2">
              Select backup file (.json)
            </label>
            <div
              onClick={() => fileInputRef.current?.click()}
              className="border-2 border-dashed border-border rounded-lg p-6 text-center cursor-pointer hover:border-primary/50 transition-colors"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleFileSelect}
                className="hidden"
              />
              <span className="material-symbols-outlined text-[32px] text-text-muted mb-2 block">
                {restoreFile ? "check_circle" : "upload_file"}
              </span>
              {restoreFile ? (
                <div>
                  <p className="font-medium text-primary">{restoreFile.name}</p>
                  <p className="text-xs text-text-muted mt-1">
                    {(restoreFile.size / 1024).toFixed(2)} KB
                  </p>
                </div>
              ) : (
                <p className="text-text-muted text-sm">
                  Click to select or drag and drop
                </p>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setShowRestoreModal(false);
                setRestoreFile(null);
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={handleRestore}
              disabled={!restoreFile}
              loading={restoring}
            >
              Restore
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
