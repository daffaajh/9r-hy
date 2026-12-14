"use client";

import { useState, useEffect, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Card, Button, Input, Toggle, Modal, ConfirmModal, CardSkeleton } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import KeyAccessControls from "../../components/KeyAccessControls";
import KeyLimitFields, { limitFormFromKey, limitFormError, limitPayloadFromForm } from "../../components/KeyLimitFields";
import { KeyLimitBadge, KeyLimitMeter } from "../../components/KeyLimitStatus";
import { API_KEY_NAME_MAX_LENGTH, API_KEY_NOTE_MAX_LENGTH } from "@/shared/constants/apiKeys.js";

function maskKey(fullKey) {
  if (!fullKey || fullKey.length <= 10) return fullKey || "";
  return fullKey.slice(0, 6) + "•".repeat(fullKey.length - 10) + fullKey.slice(-4);
}

export default function ApiKeySettingsPage() {
  const params = useParams();
  const router = useRouter();
  const keyId = params?.id;

  const [keyData, setKeyData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [showFullKey, setShowFullKey] = useState(false);
  const { copied, copy } = useCopyToClipboard();

  // Editable form fields
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [access, setAccess] = useState({ restricted: false, allow: [] });
  const [limits, setLimits] = useState(() => limitFormFromKey(null));
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState({ type: "", message: "" });

  // Visible models modal
  const [modelsModal, setModelsModal] = useState(null);

  // IP blocking & activity
  const [ipActivities, setIpActivities] = useState([]);
  const [manualBlockIp, setManualBlockIp] = useState("");
  const [ipLoading, setIpLoading] = useState(false);
  const [ipStatus, setIpStatus] = useState({ type: "", message: "" });

  // Delete confirm
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const fetchKey = useCallback(async () => {
    if (!keyId) return;
    try {
      const res = await fetch(`/api/keys/${keyId}`, { cache: "no-store" });
      if (res.status === 404) {
        setNotFound(true);
        setLoading(false);
        return;
      }
      const data = await res.json();
      if (res.ok && data.key) {
        setKeyData(data.key);
        setName(data.key.name || "");
        setNote(data.key.note || "");
        setAccess(data.key.access || { restricted: false, allow: [] });
        setLimits(limitFormFromKey(data.key));
        setIpActivities(Array.isArray(data.key.ipActivities) ? data.key.ipActivities : []);
      }
    } catch (err) {
      console.error("Failed to fetch API key:", err);
    } finally {
      setLoading(false);
    }
  }, [keyId]);

  useEffect(() => {
    fetchKey();
  }, [fetchKey]);

  const handleToggleActive = async (checked) => {
    try {
      const res = await fetch(`/api/keys/${keyId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: checked }),
      });
      if (res.ok) {
        setKeyData((prev) => (prev ? { ...prev, isActive: checked } : prev));
      }
    } catch (err) {
      console.error("Failed to toggle key:", err);
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    const invalid = limitFormError(limits);
    if (invalid) {
      setSaveStatus({ type: "error", message: invalid });
      return;
    }
    setSaving(true);
    setSaveStatus({ type: "", message: "" });
    try {
      const res = await fetch(`/api/keys/${keyId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          note: note.trim(),
          access,
          ...limitPayloadFromForm(limits),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.key) {
        await fetchKey();
        setSaveStatus({ type: "success", message: "API key settings saved" });
      } else {
        setSaveStatus({ type: "error", message: data.error || "Failed to save settings" });
      }
    } catch {
      setSaveStatus({ type: "error", message: "Failed to save settings" });
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      const res = await fetch(`/api/keys/${keyId}`, { method: "DELETE" });
      if (res.ok) {
        router.push("/dashboard/endpoint");
      }
    } catch (err) {
      console.error("Failed to delete key:", err);
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  };

  const handleCheckModels = async () => {
    if (!keyData?.key) return;
    setModelsModal({ loading: true, models: [], error: null });
    try {
      const res = await fetch("/v1/models", {
        headers: { Authorization: `Bearer ${keyData.key}` },
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setModelsModal({ loading: false, models: [], error: data?.error?.message || `HTTP ${res.status}` });
        return;
      }
      setModelsModal({ loading: false, models: Array.isArray(data.data) ? data.data : [], error: null });
    } catch (err) {
      setModelsModal({ loading: false, models: [], error: err.message || "Failed to check models" });
    }
  };

  const handleToggleIpBlock = async (ip, blocked) => {
    setIpLoading(true);
    setIpStatus({ type: "", message: "" });
    try {
      const res = await fetch(`/api/keys/${keyId}/ips`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ip, blocked }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setIpActivities(data.ips || []);
        setIpStatus({
          type: "success",
          message: blocked ? `IP ${ip} blocked for this API key` : `IP ${ip} unblocked`,
        });
      } else {
        setIpStatus({ type: "error", message: data.error || "Failed to update IP status" });
      }
    } catch {
      setIpStatus({ type: "error", message: "Failed to update IP status" });
    } finally {
      setIpLoading(false);
    }
  };

  const handleManualBlockIp = async (e) => {
    e.preventDefault();
    const target = manualBlockIp.trim();
    if (!target) return;
    await handleToggleIpBlock(target, true);
    setManualBlockIp("");
  };

  const handleDeleteIpRecord = async (ip) => {
    setIpLoading(true);
    setIpStatus({ type: "", message: "" });
    try {
      const res = await fetch(`/api/keys/${keyId}/ips?ip=${encodeURIComponent(ip)}`, {
        method: "DELETE",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setIpActivities(data.ips || []);
      }
    } catch (err) {
      console.error("Failed to delete IP record:", err);
    } finally {
      setIpLoading(false);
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

  if (notFound || !keyData) {
    return (
      <Card>
        <div className="py-10 text-center flex flex-col items-center gap-3">
          <p className="text-base font-semibold">API Key not found</p>
          <Link href="/dashboard/endpoint">
            <Button variant="secondary" icon="arrow_back">Back to Endpoint &amp; Key</Button>
          </Link>
        </div>
      </Card>
    );
  }

  const stats = keyData.usageStats || { requests: 0, promptTokens: 0, completionTokens: 0 };
  const blockedCount = ipActivities.filter((x) => x.isBlocked).length;

  return (
    <div className="flex flex-col gap-6">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/dashboard/endpoint"
            className="flex size-9 items-center justify-center rounded-full border border-black/10 text-text-muted hover:text-primary dark:border-white/10"
            title="Back to Endpoint & Key"
          >
            <span className="material-symbols-outlined text-[20px]">arrow_back</span>
          </Link>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold truncate">{keyData.name}</h1>
              <KeyLimitBadge status={keyData.limitStatus} />
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  keyData.isActive
                    ? "bg-emerald-500/15 text-emerald-500"
                    : "bg-amber-500/15 text-amber-500"
                }`}
              >
                {keyData.isActive ? "Active" : "Paused"}
              </span>
            </div>
            <p className="text-xs text-text-muted">
              Created {new Date(keyData.createdAt).toLocaleString()}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Toggle
            size="sm"
            checked={keyData.isActive ?? true}
            label={keyData.isActive ? "Active" : "Paused"}
            onChange={handleToggleActive}
          />
          <Button variant="secondary" size="sm" icon="checklist" onClick={handleCheckModels}>
            Check Models
          </Button>
          <Button variant="danger" size="sm" icon="delete" onClick={() => setConfirmDelete(true)}>
            Delete Key
          </Button>
        </div>
      </div>

      {/* Key String & Stats Overview */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="p-4">
          <p className="text-xs text-text-muted">Total Requests</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{stats.requests.toLocaleString()}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-text-muted">Input Tokens</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{stats.promptTokens.toLocaleString()}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-text-muted">Output Tokens</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">{stats.completionTokens.toLocaleString()}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-text-muted">Recorded / Blocked IPs</p>
          <p className="mt-1 text-2xl font-bold tabular-nums">
            {ipActivities.length}
            {blockedCount > 0 && (
              <span className="ml-2 text-sm font-medium text-red-500">({blockedCount} blocked)</span>
            )}
          </p>
        </Card>
      </div>

      {/* API Key Credential */}
      <Card>
        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold">API Key Secret</span>
          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-0 break-all rounded-xl border border-black/10 bg-black/[0.02] px-3 py-2 font-mono text-xs text-text-main dark:border-white/10 dark:bg-white/[0.03]">
              {showFullKey ? keyData.key : maskKey(keyData.key)}
            </code>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={showFullKey ? "visibility_off" : "visibility"}
              onClick={() => setShowFullKey((v) => !v)}
            >
              {showFullKey ? "Hide" : "Show"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={copied === "key_secret" ? "check" : "content_copy"}
              onClick={() => copy(keyData.key, "key_secret")}
            >
              {copied === "key_secret" ? "Copied" : "Copy"}
            </Button>
          </div>
          <div className="pt-1">
            <KeyLimitMeter status={keyData.limitStatus} />
          </div>
        </div>
      </Card>

      {/* Main Settings Form: General + Access + Usage Limit */}
      <Card>
        <form onSubmit={handleSave} className="flex flex-col gap-5">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-primary">tune</span>
            <h2 className="text-base font-semibold">Key Configuration, Models &amp; Usage Limit</h2>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Input
              label="Key Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={API_KEY_NAME_MAX_LENGTH}
              required
            />
            <Input
              label="Note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional description or owner note"
              maxLength={API_KEY_NOTE_MAX_LENGTH}
            />
          </div>

          <div className="border-t border-black/5 pt-4 dark:border-white/10">
            <KeyAccessControls
              apiKey={{ id: keyData.id, name: name || keyData.name, access }}
              onChange={(nextAccess) => {
                setAccess(nextAccess);
                setSaveStatus({ type: "", message: "" });
              }}
            />
          </div>

          <div className="border-t border-black/5 pt-4 dark:border-white/10">
            <KeyLimitFields
              idPrefix="key-settings"
              value={limits}
              onChange={(v) => {
                setLimits(v);
                setSaveStatus({ type: "", message: "" });
              }}
            />
          </div>

          {saveStatus.message && (
            <p className={`text-xs sm:text-sm ${saveStatus.type === "error" ? "text-red-500" : "text-emerald-500"}`}>
              {saveStatus.message}
            </p>
          )}

          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" loading={saving} disabled={!name.trim()}>
              Save Changes
            </Button>
            <Button type="button" variant="secondary" icon="checklist" onClick={handleCheckModels}>
              Check Visible Models (/v1/models)
            </Button>
          </div>
        </form>
      </Card>

      {/* IP Activity Log & Blocking */}
      <Card>
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-primary">lan</span>
              <div>
                <h2 className="text-base font-semibold">IP Activity &amp; Access Blocking</h2>
                <p className="text-xs text-text-muted">
                  Tracks every IP using this API key (requests, tokens in/out, last model, device). Blocked IPs are rejected even with a valid key.
                </p>
              </div>
            </div>
            <Button type="button" variant="ghost" size="sm" icon="refresh" onClick={fetchKey}>
              Refresh
            </Button>
          </div>

          {/* Manual Block IP */}
          <form onSubmit={handleManualBlockIp} className="flex flex-wrap items-center gap-2">
            <Input
              placeholder="Block an IP manually (e.g. 103.93.162.199)"
              value={manualBlockIp}
              onChange={(e) => setManualBlockIp(e.target.value)}
              className="flex-1 min-w-[220px]"
            />
            <Button type="submit" variant="danger" size="sm" icon="block" loading={ipLoading} disabled={!manualBlockIp.trim()}>
              Block IP
            </Button>
          </form>

          {ipStatus.message && (
            <p className={`text-xs sm:text-sm ${ipStatus.type === "error" ? "text-red-500" : "text-emerald-500"}`}>
              {ipStatus.message}
            </p>
          )}

          {ipActivities.length === 0 ? (
            <p className="py-8 text-center text-sm text-text-muted">
              No IP activity recorded for this API key yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-black/10 text-text-muted dark:border-white/10">
                    <th className="py-2 pr-3 font-medium">IP Address</th>
                    <th className="py-2 px-3 font-medium text-right">Requests</th>
                    <th className="py-2 px-3 font-medium text-right">RPM</th>
                    <th className="py-2 px-3 font-medium text-right">Tokens In</th>
                    <th className="py-2 px-3 font-medium text-right">Tokens Out</th>
                    <th className="py-2 px-3 font-medium">Last Model / Device</th>
                    <th className="py-2 px-3 font-medium">Last Seen</th>
                    <th className="py-2 px-3 font-medium">Status</th>
                    <th className="py-2 pl-3 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/5 dark:divide-white/5">
                  {ipActivities.map((row) => (
                    <tr key={row.ip} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                      <td className="py-2.5 pr-3 font-mono font-medium text-text-main whitespace-nowrap">
                        {row.ip}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums">
                        {row.requests.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                        {row.isSpam ? (
                          <span className="inline-flex items-center rounded-full bg-red-500/15 px-2 py-0.5 text-[11px] font-semibold text-red-500">
                            SPAM {row.rpm}/m
                          </span>
                        ) : (
                          <span className="text-text-muted">{row.rpm || 0}/m</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums">
                        {row.promptTokens.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums">
                        {row.completionTokens.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 max-w-[240px]">
                        <div className="truncate font-mono text-text-main" title={row.lastModel || ""}>
                          {row.lastModel || "-"}
                        </div>
                        {row.lastUserAgent && (
                          <div className="truncate text-[11px] text-text-muted" title={row.lastUserAgent}>
                            {row.lastUserAgent}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-text-muted whitespace-nowrap">
                        {row.lastSeenAt ? new Date(row.lastSeenAt).toLocaleString() : "-"}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            row.isBlocked
                              ? "bg-red-500/15 text-red-500"
                              : "bg-emerald-500/15 text-emerald-500"
                          }`}
                        >
                          {row.isBlocked ? "Blocked" : "Allowed"}
                        </span>
                      </td>
                      <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant={row.isBlocked ? "secondary" : "danger"}
                            disabled={ipLoading}
                            onClick={() => handleToggleIpBlock(row.ip, !row.isBlocked)}
                          >
                            {row.isBlocked ? "Unblock" : "Block"}
                          </Button>
                          <button
                            type="button"
                            title="Remove record"
                            onClick={() => handleDeleteIpRecord(row.ip)}
                            className="flex size-7 items-center justify-center rounded-full text-text-muted hover:bg-red-500/10 hover:text-red-500"
                          >
                            <span className="material-symbols-outlined text-[16px]">delete</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      {/* Check Visible Models Modal */}
      <Modal
        isOpen={!!modelsModal}
        title={`Visible Models (/v1/models) — ${keyData.name}`}
        onClose={() => setModelsModal(null)}
      >
        <div className="flex flex-col gap-3">
          {modelsModal?.loading ? (
            <p className="py-6 text-center text-sm text-text-muted">Checking /v1/models with this API key...</p>
          ) : modelsModal?.error ? (
            <p className="text-sm text-red-500">Error: {modelsModal.error}</p>
          ) : (
            <>
              <p className="text-xs text-text-muted">
                Total models visible to this API key: <strong>{modelsModal?.models?.length || 0}</strong>
              </p>
              <div className="max-h-72 overflow-y-auto rounded-xl border border-black/10 p-2 dark:border-white/10">
                {modelsModal?.models?.length ? (
                  <div className="flex flex-col gap-1">
                    {modelsModal.models.map((m) => (
                      <div key={m.id} className="flex items-center justify-between rounded-lg px-2 py-1 text-xs hover:bg-black/5 dark:hover:bg-white/5">
                        <span className="font-mono text-text-main">{m.id}</span>
                        <span className="text-text-muted">{m.owned_by || ""}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="py-4 text-center text-xs text-text-muted">No models visible for this API key.</p>
                )}
              </div>
            </>
          )}
          <div className="flex justify-end">
            <Button size="sm" onClick={() => setModelsModal(null)}>Close</Button>
          </div>
        </div>
      </Modal>

      {/* Delete Confirm Modal */}
      <ConfirmModal
        isOpen={confirmDelete}
        title="Delete API Key"
        message={`Delete API key "${keyData.name}" permanently? This action cannot be undone.`}
        confirmText={deleting ? "Deleting..." : "Delete"}
        onConfirm={handleDelete}
        onClose={() => setConfirmDelete(false)}
      />
    </div>
  );
}
