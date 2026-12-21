"use client";

import { useCallback, useEffect, useState } from "react";
import PropTypes from "prop-types";
import { Card, Button, Input, Toggle, Badge } from "@/shared/components";

const OPENCODE_PROVIDERS = ["opencode", "opencode-zen", "opencode-go"];

function mapServers(list) {
  return (list || []).map((s) => ({
    id: s.id,
    name: s.name || "",
    baseUrl: s.baseUrl || "",
    apiKey: "",
    hasApiKey: !!s.hasApiKey,
    apiKeyMasked: s.apiKeyMasked || "",
    prefix: s.prefix || null,
    lastModels: Number(s.lastModels) || 0,
    lastError: s.lastError || null,
  }));
}

function formatResetLabel(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatRemaining(seconds) {
  const total = Math.ceil(Number(seconds) || 0);
  if (total <= 0) return "";
  if (total < 60) return `${total} dtk`;
  const minutes = Math.ceil(total / 60);
  if (minutes < 60) return `${minutes} mnt`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} jam ${rest} mnt` : `${hours} jam`;
}

/**
 * OpenCode Combo card: manages bridge servers and the managed "OpenCode-Combo".
 * Toggle ON creates/updates the combo; toggle OFF removes it from the Combo page.
 * Stored in settings.opencodeCombo (backed up with the rest of the database).
 */
export default function OpenCodeComboCard({ providerId }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [servers, setServers] = useState([]);
  const [modelGroups, setModelGroups] = useState([]);
  const [excludedModels, setExcludedModels] = useState([]);
  const [modelTest, setModelTest] = useState({});
  const [serverTest, setServerTest] = useState({});
  const [testingAllServers, setTestingAllServers] = useState(false);
  const [serverLimit, setServerLimit] = useState({});
  const [selectedModels, setSelectedModels] = useState({});
  const [bulkRunning, setBulkRunning] = useState(false);
  const [showAllServers, setShowAllServers] = useState(false);
  const [combo, setCombo] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Read each bridge server's own limit state (/bridge/status, SQLite-backed).
  const checkLimits = useCallback(async (list) => {
    const targets = (list || []).filter((s) => s.baseUrl);
    if (targets.length === 0) return;
    try {
      const res = await fetch(`/api/opencode-combo?provider=${encodeURIComponent(providerId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "status" }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.servers) setServerLimit(data.servers);
    } catch {
      // status check is best-effort
    }
  }, [providerId]);

  const clearServerLimit = async (server) => {
    try {
      const res = await fetch(`/api/opencode-combo?provider=${encodeURIComponent(providerId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "clear-limit", serverId: server.id }),
      });
      if (res.ok) {
        setNotice(`Limit gate untuk ${server.name || "server"} berhasil di-reset.`);
        await checkLimits(servers);
      }
    } catch {
      // ignore
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/opencode-combo?provider=${encodeURIComponent(providerId)}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to load OpenCode Combo");
      const mapped = mapServers(data.servers);
      setEnabled(data.enabled === true);
      setServers(mapped);
      setModelGroups(data.models || []);
      setExcludedModels(data.excludedModels || []);
      setCombo(data.combo || null);
      if (data.enabled) checkLimits(mapped);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [providerId, checkLimits]);

  useEffect(() => {
    load();
  }, [load]);

  // Periodically refresh per-server limit reset timers every 60s while enabled
  useEffect(() => {
    if (!enabled || servers.length === 0) return;
    const timer = setInterval(() => {
      checkLimits(servers);
    }, 60000);
    return () => clearInterval(timer);
  }, [enabled, servers, checkLimits]);

  const save = async (nextEnabled, nextServers, nextExcluded = excludedModels) => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/opencode-combo?provider=${encodeURIComponent(providerId)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: nextEnabled,
          excludedModels: nextExcluded,
          servers: nextServers.map((s) => ({ id: s.id, name: s.name, baseUrl: s.baseUrl, apiKey: s.apiKey })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to save OpenCode Combo");
      const mapped = mapServers(data.servers);
      setEnabled(data.enabled === true);
      setServers(mapped);
      setModelGroups(data.models || []);
      setExcludedModels(data.excludedModels || []);
      setCombo(data.combo || null);
      if (data.enabled) checkLimits(mapped);
      setNotice(
        data.enabled
          ? `Combo aktif${data.combo ? ` (${data.combo.models} model)` : ""}.`
          : "Combo dimatikan dan dihapus dari daftar Combo."
      );
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const updateServer = (index, patch) => {
    setServers((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  };

  const addServer = () => {
    setServers((prev) => [
      ...prev,
      { id: crypto.randomUUID(), name: "", baseUrl: "", apiKey: "", hasApiKey: false, apiKeyMasked: "" },
    ]);
  };

  const removeServer = (index) => {
    setServers((prev) => prev.filter((_, i) => i !== index));
  };

  // Test one bridge server: health + authenticated /v1/models using its URL/key.
  const testServer = async (server) => {
    setServerTest((prev) => ({ ...prev, [server.id]: { state: "testing" } }));
    try {
      const res = await fetch(`/api/opencode-combo?provider=${encodeURIComponent(providerId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          serverId: server.id,
          baseUrl: server.baseUrl,
          apiKey: server.apiKey,
        }),
      });
      const data = await res.json().catch(() => ({}));
      setServerTest((prev) => ({
        ...prev,
        [server.id]: {
          state: data.ok ? "ok" : "error",
          latencyMs: data.latencyMs,
          models: data.models,
          error: data.error,
        },
      }));
    } catch (e) {
      setServerTest((prev) => ({ ...prev, [server.id]: { state: "error", error: e.message } }));
    }
  };

  const testAllServers = async () => {
    const targets = servers.filter((s) => s.baseUrl);
    if (targets.length === 0) return;
    setTestingAllServers(true);
    try {
      await Promise.all([
        ...targets.map((s) => testServer(s)),
        checkLimits(targets),
      ]);
    } finally {
      setTestingAllServers(false);
    }
  };

  // Test one combo member (e.g. "oc/big-pickle" or "ocb-jkt/big-pickle").
  const testMember = async (modelStr) => {
    setModelTest((prev) => ({ ...prev, [modelStr]: { state: "testing" } }));
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: modelStr }),
      });
      const data = await res.json().catch(() => ({}));
      setModelTest((prev) => ({
        ...prev,
        [modelStr]: { state: data.ok ? "ok" : "error", latencyMs: data.latencyMs, error: data.error },
      }));
    } catch (e) {
      setModelTest((prev) => ({ ...prev, [modelStr]: { state: "error", error: e.message } }));
    }
  };

  const testModelGroup = async (group) => {
    for (const member of group.members) {
      await testMember(member.model);
    }
  };

  const selectedGroups = modelGroups.filter((group) => selectedModels[group.id]);

  const toggleModelSelection = (id) => {
    setSelectedModels((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const selectAllModels = () => {
    setSelectedModels(Object.fromEntries(modelGroups.map((group) => [group.id, true])));
  };

  const clearModelSelection = () => setSelectedModels({});

  // Test Run All System: test every selected model on 9r AND every bridge server.
  const runAllSystem = async () => {
    if (bulkRunning || selectedGroups.length === 0) return;
    setBulkRunning(true);
    try {
      for (const group of selectedGroups) {
        for (const member of group.members) {
          await testMember(member.model);
        }
      }
    } finally {
      setBulkRunning(false);
    }
  };

  // Counts 9r and every server together: ok / total members of the selection.
  const systemSummary = (() => {
    let total = 0;
    let done = 0;
    let ok = 0;
    for (const group of selectedGroups) {
      for (const member of group.members) {
        total += 1;
        const st = modelTest[member.model];
        if (st && st.state !== "testing") done += 1;
        if (st?.state === "ok") ok += 1;
      }
    }
    return { total, done, ok };
  })();

  const removeModelGroup = async (group) => {
    if (typeof window !== "undefined" && !window.confirm(
      `Hapus ${group.id} dari OpenCode-Combo? Request untuk model ini tidak akan dilayani combo.`
    )) return;
    const next = [...new Set([...excludedModels, group.id])];
    setExcludedModels(next);
    await save(enabled, servers, next);
  };

  const restoreModel = async (modelId) => {
    const next = excludedModels.filter((id) => id !== modelId);
    setExcludedModels(next);
    await save(enabled, servers, next);
  };

  return (
    <Card>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-brand-500/10 text-primary">
            <span className="material-symbols-outlined text-[20px]">hub</span>
          </div>
          <div>
            <p className="text-sm font-medium">OpenCode Combo</p>
            <p className="text-xs text-text-muted">
              Bridge server sebagai fallback saat OpenCode 9r kena limit. Route tetap oc/&lt;model&gt;. Tiap server dihitung terpisah.
            </p>
          </div>
        </div>
        <Toggle
          checked={enabled}
          disabled={saving || loading}
          onChange={(next) => {
            setEnabled(next);
            save(next, servers);
          }}
        />
      </div>

      {loading && <p className="text-xs text-text-muted">Loading...</p>}

      {!loading && enabled && (
        <div className="flex flex-col gap-3">
          {servers.length === 0 && (
            <p className="text-xs text-text-muted">Belum ada server. Tambahkan bridge server dulu.</p>
          )}
          {(showAllServers ? servers : servers.slice(0, 12)).map((server) => {
            const index = servers.indexOf(server);
            const st = serverTest[server.id];
            return (
              <div key={server.id} className="flex flex-col gap-1">
                <div className="grid items-end gap-2 sm:grid-cols-[1fr_1.4fr_1.4fr_auto_auto]">
                  <Input
                    placeholder="Server name"
                    value={server.name}
                    onChange={(e) => updateServer(index, { name: e.target.value })}
                  />
                  <Input
                    placeholder="http://host:4780"
                    value={server.baseUrl}
                    onChange={(e) => updateServer(index, { baseUrl: e.target.value })}
                  />
                  <Input
                    type="password"
                    placeholder={server.hasApiKey ? server.apiKeyMasked : "Bridge API key"}
                    value={server.apiKey}
                    onChange={(e) => updateServer(index, { apiKey: e.target.value })}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="science"
                    loading={st?.state === "testing"}
                    disabled={st?.state === "testing"}
                    title="Test server (health + models)"
                    onClick={() => testServer(server)}
                  />
                  <Button variant="ghost" size="sm" icon="delete" title="Remove server" onClick={() => removeServer(index)} />
                </div>
                {(st || serverLimit[server.id]) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {st && st.state !== "testing" && (
                      <span className={`text-[11px] ${st.state === "ok" ? "text-green-600 dark:text-green-400" : "text-red-500"}`}>
                        {st.state === "ok"
                          ? `OK · ${st.models} models · ${st.latencyMs}ms`
                          : `Failed: ${st.error || "unreachable"}`}
                      </span>
                    )}
                    {(() => {
                      const lim = serverLimit[server.id];
                      if (!lim) return null;
                      if (!lim.ok) {
                        return (
                          <Badge variant="error" size="sm">
                            <span className="mr-1 inline-block size-1.5 rounded-full bg-red-500" />
                            Offline: {lim.error || "unreachable"}
                          </Badge>
                        );
                      }
                      if (lim.limit?.limited) {
                        return (
                          <div className="flex items-center gap-1.5">
                            <Badge variant="error" size="sm" icon="schedule">
                              Limit reset: {formatResetLabel(lim.limit.resetsAt)}
                              {lim.limit.remainingSeconds ? ` · ${formatRemaining(lim.limit.remainingSeconds)}` : ""} (auto-skip)
                            </Badge>
                            <button
                              type="button"
                              onClick={() => clearServerLimit(server)}
                              className="rounded border border-border px-1.5 py-0.5 text-[10px] text-text-muted hover:border-primary/40 hover:text-primary"
                              title="Clear limit gate on this bridge server"
                            >
                              Reset
                            </button>
                          </div>
                        );
                      }
                      return (
                        <Badge variant="success" size="sm">
                          <span className="mr-1 inline-block size-1.5 rounded-full bg-green-500" />
                          Online · No limit
                        </Badge>
                      );
                    })()}
                  </div>
                )}
              </div>
            );
          })}
          {servers.length > 12 && (
            <Button size="xs" variant="ghost" onClick={() => setShowAllServers((v) => !v)}>
              {showAllServers ? "Show less" : `Show all (${servers.length})`}
            </Button>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" icon="add" onClick={addServer}>
              Add server
            </Button>
            <Button size="sm" icon="sync" loading={saving} onClick={() => save(enabled, servers)}>
              Save &amp; Apply
            </Button>
            <Button size="sm" variant="secondary" icon="monitor_heart" onClick={() => checkLimits(servers)}>
              Check limits
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon="science"
              loading={testingAllServers}
              disabled={testingAllServers || servers.length === 0}
              onClick={testAllServers}
            >
              Test All Servers
            </Button>
            {combo && (
              <Badge variant="success" size="sm">
                {combo.name}: {combo.models} models
              </Badge>
            )}
          </div>

          {/* Models in the managed combo, with per-server test + delete */}
          <div className="mt-2 border-t border-border pt-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">Models in combo ({modelGroups.length})</p>
              <p className="text-[11px] text-text-muted">
                Klik chip untuk test per server. Model yang dihapus tidak dilayani combo.
              </p>
            </div>
            {modelGroups.length > 0 && (
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <Button size="xs" variant="secondary" icon="checklist" onClick={selectAllModels}>
                  Select all
                </Button>
                <Button size="xs" variant="secondary" icon="clear_all" onClick={clearModelSelection}>
                  Clear
                </Button>
                <Button
                  size="xs"
                  icon="play_arrow"
                  loading={bulkRunning}
                  disabled={selectedGroups.length === 0}
                  onClick={runAllSystem}
                >
                  Test Run All System ({selectedGroups.length})
                </Button>
                {systemSummary.total > 0 && (
                  <Badge
                    size="sm"
                    variant={
                      systemSummary.done === systemSummary.total
                        ? (systemSummary.ok === systemSummary.total ? "success" : "error")
                        : "warning"
                    }
                  >
                    {systemSummary.ok}/{systemSummary.total} ok · {systemSummary.done}/{systemSummary.total} tested
                  </Badge>
                )}
              </div>
            )}
            {modelGroups.length === 0 ? (
              <p className="text-xs text-text-muted">Belum ada model di combo. Save &amp; Apply untuk mengisi.</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {modelGroups.map((group) => (
                  <div key={group.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-2.5 py-1.5">
                    <input
                      type="checkbox"
                      checked={!!selectedModels[group.id]}
                      onChange={() => toggleModelSelection(group.id)}
                      title="Select for Test Run All System"
                    />
                    <span className="min-w-0 flex-1 truncate text-xs font-medium" title={group.id}>
                      {group.id}
                    </span>
                    <div className="flex flex-wrap items-center gap-1">
                      {group.members.map((member) => {
                        const st = modelTest[member.model];
                        const dot =
                          st?.state === "ok" ? "bg-green-500"
                          : st?.state === "error" ? "bg-red-500"
                          : st?.state === "testing" ? "bg-amber-500 animate-pulse"
                          : "bg-border";
                        return (
                          <button
                            key={member.model}
                            type="button"
                            onClick={() => testMember(member.model)}
                            title={st?.error || member.model}
                            className="flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[10px] text-text-main transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                          >
                            <span className={`size-1.5 rounded-full ${dot}`} />
                            {member.server}
                            {st?.state === "ok" && st.latencyMs ? (
                              <span className="text-text-muted">{st.latencyMs}ms</span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                    <Button size="xs" variant="ghost" icon="science" onClick={() => testModelGroup(group)}>
                      Test
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      icon="delete"
                      title="Remove model from combo"
                      onClick={() => removeModelGroup(group)}
                    />
                  </div>
                ))}
              </div>
            )}

            {excludedModels.length > 0 && (
              <div className="mt-3">
                <p className="mb-1 text-xs text-text-muted">Dihapus dari combo ({excludedModels.length})</p>
                <div className="flex flex-wrap gap-1.5">
                  {excludedModels.map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => restoreModel(id)}
                      title="Restore to combo"
                      className="flex items-center gap-1 rounded-lg border border-dashed border-border px-2 py-1 text-[11px] text-text-muted transition-colors hover:border-primary/40 hover:text-primary"
                    >
                      <span className="material-symbols-outlined text-[12px]">add</span>
                      {id}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {!loading && !enabled && servers.length > 0 && (
        <p className="text-xs text-text-muted">
          Config tersimpan ({servers.length} server). Nyalakan toggle untuk mengaktifkan combo.
        </p>
      )}

      {!!notice && <p className="mt-2 text-xs text-green-600 dark:text-green-400">{notice}</p>}
      {!!error && <p className="mt-2 break-words text-xs text-red-500">{error}</p>}
    </Card>
  );
}

OpenCodeComboCard.propTypes = {
  providerId: PropTypes.string.isRequired,
};

export { OPENCODE_PROVIDERS };
