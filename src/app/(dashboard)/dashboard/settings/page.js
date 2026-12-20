"use client";

import { useState, useEffect, useRef } from "react";
import {
  Card,
  Button,
  Modal,
  CardSkeleton,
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
  const fileInputRef = useRef(null);
  const notify = useNotificationStore();

  useEffect(() => {
    let ignore = false;
    const load = async () => {
      setLoading(true);
      try {
        const [statsRes, infoRes] = await Promise.all([
          fetch(`/api/usage/stats?period=${period}`),
          fetch("/api/system/info"),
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
            </div>
          </div>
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
