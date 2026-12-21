"use client";

import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { Badge, Button, Card, CardSkeleton, Input, Modal, Toggle, ConfirmModal } from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";
import { filterProxyPools, getVisibleProxyPoolSelection, updateProxyPoolSelection } from "@/shared/utils/proxyPoolSelection";

function getStatusVariant(status) {
  if (status === "active") return "success";
  if (status === "error") return "error";
  return "default";
}

function formatDateTime(value) {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Never";
  return date.toLocaleString();
}

function normalizeFormData(data = {}) {
  return {
    name: data.name || "",
    proxyUrl: data.proxyUrl || "",
    noProxy: data.noProxy || "",
    isActive: data.isActive !== false,
    strictProxy: data.strictProxy === true,
  };
}

export default function ProxyPoolsPage() {
  const [proxyPools, setProxyPools] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showFormModal, setShowFormModal] = useState(false);
  const [showBatchImportModal, setShowBatchImportModal] = useState(false);
  const [showVercelModal, setShowVercelModal] = useState(false);
  const [showCloudflareModal, setShowCloudflareModal] = useState(false);
  const [showDenoModal, setShowDenoModal] = useState(false);
  const [showNetlifyModal, setShowNetlifyModal] = useState(false);
  const [showRelayMenu, setShowRelayMenu] = useState(false);
  const [editingProxyPool, setEditingProxyPool] = useState(null);
  const [formData, setFormData] = useState(normalizeFormData());
  const [batchImportText, setBatchImportText] = useState("");
  const [batchImportProgress, setBatchImportProgress] = useState(null); // { current, total, status: 'idle'|'reading'|'parsing'|'importing'|'done' }
  const [vercelForm, setVercelForm] = useState({ vercelToken: "", projectName: "vercel-relay" });
  const [cloudflareForm, setCloudflareForm] = useState({ accountId: "", apiToken: "", projectName: "cloudflare-relay" });
  const [denoForm, setDenoForm] = useState({ denoToken: "", orgDomain: "", projectName: "" });
  const [netlifyForm, setNetlifyForm] = useState({ netlifyToken: "", projectName: "netlify-relay" });
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [autoFetching, setAutoFetching] = useState(false);
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [autoLastRunAt, setAutoLastRunAt] = useState(null);
  const [farmState, setFarmState] = useState(null);
  const [autoFarmEnabled, setAutoFarmEnabled] = useState(false);
  const [autoFarmIntervalHours, setAutoFarmIntervalHours] = useState(1);
  const [autoFarmMaxProxies, setAutoFarmMaxProxies] = useState(500);
  const [autoFarmLastRunAt, setAutoFarmLastRunAt] = useState(null);
  const [autoFarmNextRunAt, setAutoFarmNextRunAt] = useState(null);
  const [autoFarmState, setAutoFarmState] = useState(null);
  const [autoFarmBusy, setAutoFarmBusy] = useState(false);
  const wasAutoFarmRunningRef = useRef(false);
  const [builtinSourcesCount, setBuiltinSourcesCount] = useState(84);
  const [customSources, setCustomSources] = useState([]);
  const [showSourcesModal, setShowSourcesModal] = useState(false);
  const [newSourceUrl, setNewSourceUrl] = useState("");
  const [newSourceType, setNewSourceType] = useState("auto");
  const [sourceBusy, setSourceBusy] = useState(false);
  const [providerConnections, setProviderConnections] = useState([]);
  const [showApplyModal, setShowApplyModal] = useState(false);
  const [assignModalMode, setAssignModalMode] = useState("apply");
  const [assignModalProxyIds, setAssignModalProxyIds] = useState([]);
  const [applyScope, setApplyScope] = useState("provider"); // "provider" | "connection"
  const [selectedApplyProviders, setSelectedApplyProviders] = useState([]);
  const [selectedConnIds, setSelectedConnIds] = useState([]);
  const [applyProgress, setApplyProgress] = useState(null);
  const wasFarmRunningRef = useRef(false);
  const wasApplyRunningRef = useRef(false);
  const [deploying, setDeploying] = useState(false);
  const [testingId, setTestingId] = useState(null);
  const [selectedPoolIds, setSelectedIds] = useState([]);
  const [statusFilter, setStatusFilter] = useState("all");
  const [healthChecking, setHealthChecking] = useState(false);
  const [healthProgress, setHealthProgress] = useState({ current: 0, total: 0 });
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmState, setConfirmState] = useState(null);
  const relayMenuRef = useRef(null);
  const selectionAnchorRef = useRef(null);
  const notify = useNotificationStore();
  const visiblePools = useMemo(() => filterProxyPools(proxyPools, statusFilter), [proxyPools, statusFilter]);
  const usedPools = useMemo(
    () => visiblePools.filter((p) => p.usageState === "used" || (p.boundConnectionCount || 0) > 0),
    [visiblePools]
  );
  const unusedPools = useMemo(
    () => visiblePools.filter((p) => p.usageState !== "used" && (p.boundConnectionCount || 0) === 0),
    [visiblePools]
  );
  const failedPools = useMemo(
    () => visiblePools.filter((p) => p.testStatus === "error"),
    [visiblePools]
  );
  const greenUnusedPools = useMemo(
    () => unusedPools.filter((p) => p.isActive && p.testStatus === "active"),
    [unusedPools]
  );
  const selectedIds = getVisibleProxyPoolSelection(visiblePools, selectedPoolIds);
  const visiblePoolsRef = useRef([]);
  useEffect(() => { visiblePoolsRef.current = visiblePools; }, [visiblePools]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (relayMenuRef.current && !relayMenuRef.current.contains(e.target)) {
        setShowRelayMenu(false);
      }
    };
    if (showRelayMenu) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showRelayMenu]);

  const fetchProxyPools = useCallback(async () => {
    try {
      const res = await fetch("/api/proxy-pools?includeUsage=true", { cache: "no-store" });
      const data = await res.json();
      if (res.ok) {
        setProxyPools(data.proxyPools || []);
      }
    } catch (error) {
      console.log("Error fetching proxy pools:", error);
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshAutoFetchMeta = useCallback(() => {
    return fetch("/api/proxy-pools/auto-fetch", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return null;
        setAutoEnabled(Boolean(data.enabled));
        setAutoLastRunAt(data.lastRunAt || null);
        if (typeof data.builtinSourcesCount === "number") setBuiltinSourcesCount(data.builtinSourcesCount);
        if (Array.isArray(data.customSources)) setCustomSources(data.customSources);
        if (Array.isArray(data.connections)) setProviderConnections(data.connections);
        if (data.farm) {
          setFarmState(data.farm);
          if (data.farm.running) {
            wasFarmRunningRef.current = true;
            setAutoFetching(true);
          }
        }
        if (data.applyProgress) {
          setApplyProgress(data.applyProgress);
          if (data.applyProgress.running) {
            wasApplyRunningRef.current = true;
          }
        }
        if (typeof data.autoFarmEnabled === "boolean") setAutoFarmEnabled(data.autoFarmEnabled);
        if (typeof data.autoFarmIntervalHours === "number") setAutoFarmIntervalHours(data.autoFarmIntervalHours);
        if (typeof data.autoFarmMaxProxies === "number") setAutoFarmMaxProxies(data.autoFarmMaxProxies);
        if (data.autoFarmLastRunAt !== undefined) setAutoFarmLastRunAt(data.autoFarmLastRunAt || null);
        if (data.autoFarmNextRunAt !== undefined) setAutoFarmNextRunAt(data.autoFarmNextRunAt || null);
        if (data.autoFarm) {
          setAutoFarmState(data.autoFarm);
          if (data.autoFarm.running) {
            wasAutoFarmRunningRef.current = true;
          }
        }
        return data;
      })
      .catch(() => null);
  }, []);

  useEffect(() => {
    fetchProxyPools();
    refreshAutoFetchMeta();
  }, [fetchProxyPools, refreshAutoFetchMeta]);

  useEffect(() => {
    if (!autoFetching && !farmState?.running && !applyProgress?.running && !autoFarmState?.running) return;
    const timer = setInterval(async () => {
      const data = await refreshAutoFetchMeta();
      if (data?.farm && !data.farm.running && wasFarmRunningRef.current) {
        wasFarmRunningRef.current = false;
        setAutoFetching(false);
        await fetchProxyPools();
        const r = data.farm.lastResult || {};
        const added = r.added ?? r.farmedAdded ?? 0;
        const bound = r.boundConnections || 0;
        if (data.farm.phase === "error") {
          notify.error(r.error || "Farm proxy failed");
        } else if (added > 0 || bound > 0) {
          notify.success(
            `Selesai (${data.farm.elapsedSeconds || 0}s): +${added} proxy disimpan (Valid: ${data.farm.valid || 0}, Lost: ${data.farm.lost || 0}, Applied: ${bound})`
          );
        } else {
          notify.warning(
            `Selesai (${data.farm.elapsedSeconds || 0}s): Valid ${data.farm.valid || 0}, Lost ${data.farm.lost || 0}`
          );
        }
      }
      if (data?.applyProgress && !data.applyProgress.running && wasApplyRunningRef.current) {
        wasApplyRunningRef.current = false;
        await fetchProxyPools();
        const r = data.applyProgress.lastResult || data.applyProgress;
        if (data.applyProgress.phase === "error") {
          notify.error(r.error || "Apply green proxies gagal");
        } else {
          const extra = [];
          if (r.deletedOldProxies > 0) extra.push(`${r.deletedOldProxies} proxy lama dihapus`);
          if (r.deletedDeadProxies > 0) extra.push(`${r.deletedDeadProxies} proxy mati auto-delete`);
          extra.push(`${r.unassignedConnections || 0} belum kebagian`);
          notify.success(
            `Apply 1:1 selesai (${data.applyProgress.elapsedSeconds || 0}s): ${r.applied || 0} terpasang (${extra.join(", ")})`
          );
        }
      }
      if (data?.autoFarm && !data.autoFarm.running && wasAutoFarmRunningRef.current) {
        wasAutoFarmRunningRef.current = false;
        await fetchProxyPools();
        const r = data.autoFarm.lastResult || {};
        if (data.autoFarm.phase === "error") {
          notify.error(r.error || "Auto farm gagal");
        } else {
          notify.success(
            `Auto Farm selesai: +${r.farmed || 0} proxy baru (Valid: ${r.valid || 0}, Removed: ${r.removed || 0})`
          );
        }
      }
    }, 2500);
    return () => clearInterval(timer);
  }, [autoFetching, farmState?.running, applyProgress?.running, autoFarmState?.running, refreshAutoFetchMeta, fetchProxyPools, notify]);

  const handleToggleAutoFarm = async (nextEnabled) => {
    setAutoFarmBusy(true);
    try {
      const res = await fetch("/api/proxy-pools/auto-fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "auto-farm-toggle",
          enabled: nextEnabled,
          intervalHours: Number(autoFarmIntervalHours) || 1,
          maxProxies: Number(autoFarmMaxProxies) || 500,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update Auto Farm");
      setAutoFarmEnabled(Boolean(data.enabled));
      if (data.autoFarm) {
        setAutoFarmState(data.autoFarm);
        if (data.autoFarm.running) wasAutoFarmRunningRef.current = true;
      }
      await refreshAutoFetchMeta();
      notify.success(
        nextEnabled
          ? `Auto Farm aktif (tiap ${data.intervalHours || 1} jam, target ${data.maxProxies || 500} proxy)`
          : "Auto Farm dimatikan"
      );
    } catch (err) {
      notify.error(err?.message || "Gagal update Auto Farm");
    } finally {
      setAutoFarmBusy(false);
    }
  };

  const handleRunAutoFarmNow = async () => {
    setAutoFarmBusy(true);
    try {
      const res = await fetch("/api/proxy-pools/auto-fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "auto-farm-run" }),
      });
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new Error(data.error || "Auto farm sudah berjalan");
      wasAutoFarmRunningRef.current = true;
      if (data.autoFarm) setAutoFarmState(data.autoFarm);
      await refreshAutoFetchMeta();
      notify.info("Auto Farm revalidation & farming dimulai di background...");
    } catch (err) {
      notify.error(err?.message || "Gagal menjalankan Auto Farm");
    } finally {
      setAutoFarmBusy(false);
    }
  };

  const resetForm = () => {
    setEditingProxyPool(null);
    setFormData(normalizeFormData());
  };

  const openCreateModal = () => {
    resetForm();
    setShowFormModal(true);
  };

  const openEditModal = (proxyPool) => {
    setEditingProxyPool(proxyPool);
    setFormData(normalizeFormData(proxyPool));
    setShowFormModal(true);
  };

  const closeFormModal = () => {
    setShowFormModal(false);
    resetForm();
  };

  const handleSave = async () => {
    const payload = {
      name: formData.name.trim(),
      proxyUrl: formData.proxyUrl.trim(),
      noProxy: formData.noProxy.trim(),
      isActive: formData.isActive === true,
      strictProxy: formData.strictProxy === true,
    };

    if (!payload.name || !payload.proxyUrl) return;

    setSaving(true);
    try {
      const isEdit = !!editingProxyPool;
      const res = await fetch(isEdit ? `/api/proxy-pools/${editingProxyPool.id}` : "/api/proxy-pools", {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        await fetchProxyPools();
        closeFormModal();
        notify.success(editingProxyPool ? "Proxy pool updated" : "Proxy pool created");
      } else {
        const data = await res.json();
        notify.error(data.error || "Failed to save proxy pool");
      }
    } catch (error) {
      console.log("Error saving proxy pool:", error);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (proxyPool) => {
    const isUsed = proxyPool.usageState === "used" || (proxyPool.boundConnectionCount || 0) > 0;
    setConfirmState({
      title: "Delete Proxy Pool",
      message: isUsed
        ? `Force delete "${proxyPool.name}"? It will be unbound from its API key / OAuth connection(s) and permanently deleted.`
        : `Delete proxy pool "${proxyPool.name}"?`,
      onConfirm: async () => {
        setConfirmState(null);
        try {
          const res = await fetch(`/api/proxy-pools/${proxyPool.id}`, { method: "DELETE" });
          if (res.ok) {
            const data = await res.json().catch(() => ({}));
            setProxyPools((prev) => prev.filter((item) => item.id !== proxyPool.id));
            notify.success(
              data.unboundConnections > 0
                ? `Proxy deleted & unbound from ${data.unboundConnections} connection(s)`
                : "Proxy pool deleted"
            );
            return;
          }

          const data = await res.json();
          notify.error(data.error || "Failed to delete proxy pool");
        } catch (error) {
          console.log("Error deleting proxy pool:", error);
          notify.error("Failed to delete proxy pool");
        }
      }
    });
  };

  const handleTest = async (proxyPoolId) => {
    setTestingId(proxyPoolId);
    try {
      const res = await fetch(`/api/proxy-pools/${proxyPoolId}/test`, { method: "POST" });
      const data = await res.json();

      if (!res.ok) {
        notify.error(data.error || "Failed to test proxy");
        return;
      }

      await fetchProxyPools();
      notify.success(data.ok ? "Proxy test passed" : "Proxy test failed");
    } catch (error) {
      console.log("Error testing proxy pool:", error);
      notify.error("Failed to test proxy");
    } finally {
      setTestingId(null);
    }
  };

  const handleToggleActive = async (pool) => {
    const next = !pool.isActive;
    setProxyPools((prev) => prev.map((p) => p.id === pool.id ? { ...p, isActive: next } : p));
    try {
      const res = await fetch(`/api/proxy-pools/${pool.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: next }),
      });
      if (!res.ok) {
        setProxyPools((prev) => prev.map((p) => p.id === pool.id ? { ...p, isActive: pool.isActive } : p));
        notify.error("Failed to update active state");
      }
    } catch (error) {
      console.log("Error toggling active:", error);
      setProxyPools((prev) => prev.map((p) => p.id === pool.id ? { ...p, isActive: pool.isActive } : p));
    }
  };

  const allSelected = visiblePools.length > 0 && selectedIds.length === visiblePools.length;
  const toggleSelect = (id, checked, shiftKey) => {
    const anchorId = selectionAnchorRef.current;
    setSelectedIds(prev => updateProxyPoolSelection(visiblePools, prev, { id, checked, shiftKey, anchorId }));
    selectionAnchorRef.current = id;
  };
  const toggleSelectAll = () => {
    setSelectedIds(allSelected ? [] : visiblePools.map(pool => pool.id));
    selectionAnchorRef.current = null;
  };
  const clearSelection = () => {
    setSelectedIds([]);
    selectionAnchorRef.current = null;
  };

  const bulkSetActive = async (isActive) => {
    const targets = selectedIds.length > 0 ? selectedIds : visiblePools.map((p) => p.id);
    if (targets.length === 0) return;
    setBulkBusy(true);
    try {
      let ok = 0; let failed = 0;
      for (const id of targets) {
        try {
          const res = await fetch(`/api/proxy-pools/${id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ isActive }),
          });
          if (res.ok) ok += 1; else failed += 1;
        } catch { failed += 1; }
      }
      await fetchProxyPools();
      notify.success(`${isActive ? "Activated" : "Deactivated"} ${ok}${failed ? `, failed ${failed}` : ""}`);
    } finally {
      setBulkBusy(false);
    }
  };

  const bulkDelete = async () => {
    if (selectedIds.length === 0) return;
    setConfirmState({
      title: "Delete Proxy Pools",
      message: `Delete ${selectedIds.length} proxy pool(s)?`,
      onConfirm: async () => {
        // A pending test can change a pool's status while confirmation is open.
        const targets = getVisibleProxyPoolSelection(visiblePoolsRef.current, selectedIds);
        setConfirmState(null);
        setBulkBusy(true);
        try {
          let ok = 0; let blocked = 0; let failed = 0;
          for (const id of targets) {
            try {
              const res = await fetch(`/api/proxy-pools/${id}`, { method: "DELETE" });
              if (res.ok) ok += 1;
              else if (res.status === 409) blocked += 1;
              else failed += 1;
            } catch { failed += 1; }
          }
          await fetchProxyPools();
          clearSelection();
          notify.success(`Deleted ${ok}${blocked ? `, ${blocked} bound` : ""}${failed ? `, ${failed} failed` : ""}`);
        } finally {
          setBulkBusy(false);
        }
      }
    });
  };

  const handleHealthCheck = async () => {
    const targets = selectedIds.length > 0
      ? visiblePools.filter((p) => selectedIds.includes(p.id))
      : visiblePools;
    if (targets.length === 0) return;
    setHealthChecking(true);
    setHealthProgress({ current: 0, total: targets.length });
    let alive = 0; const deadIds = [];
    let done = 0;
    const CONCURRENCY = 10;
    const queue = [...targets];

    const worker = async () => {
      while (queue.length > 0) {
        const pool = queue.shift();
        if (!pool) break;
        try {
          const res = await fetch(`/api/proxy-pools/${pool.id}/test`, { method: "POST" });
          const data = await res.json();
          if (res.ok && data.ok) alive += 1; else deadIds.push(pool.id);
        } catch {
          deadIds.push(pool.id);
        } finally {
          done += 1;
          setHealthProgress({ current: done, total: targets.length });
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));
    await fetchProxyPools();
    setHealthChecking(false);
    setHealthProgress({ current: 0, total: 0 });

    if (deadIds.length > 0) {
      setConfirmState({
        title: "Disable Dead Proxies",
        message: `Alive: ${alive}, Dead: ${deadIds.length}.\n\nDisable ${deadIds.length} dead proxies?`,
        onConfirm: async () => {
          setConfirmState(null);
          setBulkBusy(true);
          try {
            for (const id of deadIds) {
              try {
                await fetch(`/api/proxy-pools/${id}`, {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ isActive: false }),
                });
              } catch {}
            }
            await fetchProxyPools();
            notify.success(`Disabled ${deadIds.length} dead proxies`);
          } finally {
            setBulkBusy(false);
          }
        }
      });
    } else {
      notify.success(`Health check done. Alive: ${alive}, Dead: ${deadIds.length}`);
    }
  };

  // Cleanup selectedIds when pools change
  useEffect(() => {
    setSelectedIds((prev) => prev.filter((id) => proxyPools.some((p) => p.id === id)));
  }, [proxyPools]);

  const openBatchImportModal = () => {
    setBatchImportText("");
    setBatchImportProgress(null);
    setShowBatchImportModal(true);
  };

  const closeBatchImportModal = () => {
    if (importing) return;
    setShowBatchImportModal(false);
  };

  const openVercelModal = () => {
    setVercelForm({ vercelToken: "", projectName: "vercel-relay" });
    setShowVercelModal(true);
  };

  const closeVercelModal = () => {
    if (deploying) return;
    setShowVercelModal(false);
  };

  const openCloudflareModal = () => {
    setCloudflareForm({ accountId: "", apiToken: "", projectName: "cloudflare-relay" });
    setShowCloudflareModal(true);
  };

  const closeCloudflareModal = () => {
    if (deploying) return;
    setShowCloudflareModal(false);
  };

  const openDenoModal = () => {
    setDenoForm({ denoToken: "", orgDomain: "", projectName: "" });
    setShowDenoModal(true);
  };

  const closeDenoModal = () => {
    if (deploying) return;
    setShowDenoModal(false);
  };

  const openNetlifyModal = () => {
    setNetlifyForm({ netlifyToken: "", projectName: "netlify-relay" });
    setShowNetlifyModal(true);
  };

  const closeNetlifyModal = () => {
    if (deploying) return;
    setShowNetlifyModal(false);
  };

  const handleVercelDeploy = async () => {
    if (!vercelForm.vercelToken.trim()) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/proxy-pools/vercel-deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(vercelForm),
      });
      const data = await res.json();
      if (res.ok) {
        await fetchProxyPools();
        closeVercelModal();
        notify.success(`Deployed: ${data.deployUrl}`);
      } else {
        notify.error(data.error || "Deploy failed");
      }
    } catch (error) {
      console.log("Error deploying Vercel relay:", error);
      notify.error("Deploy failed");
    } finally {
      setDeploying(false);
    }
  };

  const handleCloudflareDeploy = async () => {
    if (!cloudflareForm.accountId.trim() || !cloudflareForm.apiToken.trim()) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/proxy-pools/cloudflare-deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cloudflareForm),
      });
      const data = await res.json();
      if (res.ok) {
        await fetchProxyPools();
        closeCloudflareModal();
        notify.success(`Deployed: ${data.deployUrl}`);
      } else {
        notify.error(data.error || "Deploy failed");
      }
    } catch (error) {
      console.log("Error deploying Cloudflare relay:", error);
      notify.error("Deploy failed");
    } finally {
      setDeploying(false);
    }
  };

  const handleDenoDeploy = async () => {
    if (!denoForm.denoToken.trim()) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/proxy-pools/deno-deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(denoForm),
      });
      const data = await res.json();
      if (res.ok) {
        await fetchProxyPools();
        closeDenoModal();
        notify.success(`Deployed: ${data.deployUrl}`);
      } else {
        notify.error(data.error || "Deploy failed");
      }
    } catch (error) {
      console.log("Error deploying Deno relay:", error);
      notify.error("Deploy failed");
    } finally {
      setDeploying(false);
    }
  };

  const handleNetlifyDeploy = async () => {
    if (!netlifyForm.netlifyToken.trim()) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/proxy-pools/netlify-deploy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(netlifyForm),
      });
      const data = await res.json();
      if (res.ok) {
        await fetchProxyPools();
        closeNetlifyModal();
        notify.success(`Deployed: ${data.deployUrl}`);
      } else {
        notify.error(data.error || "Deploy failed");
      }
    } catch (error) {
      console.log("Error deploying Netlify relay:", error);
      notify.error("Deploy failed");
    } finally {
      setDeploying(false);
    }
  };

  const parseProxyLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return null;

    // Format: protocol://user:pass@host:port
    if (trimmed.includes("://")) {
      const parsed = new URL(trimmed);
      const hostLabel = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
      return {
        proxyUrl: parsed.toString(),
        name: `Imported ${hostLabel}`,
      };
    }

    // Format: ip:port (HTTP proxy tanpa auth)
    const parts = trimmed.split(":");
    if (parts.length === 2) {
      const [host, port] = parts;
      if (!host || !port || isNaN(Number(port))) {
        throw new Error("Invalid host:port format");
      }
      const proxyUrl = `http://${host}:${port}`;
      return {
        proxyUrl,
        name: `Imported ${host}:${port}`,
      };
    }

    // Format: ip:port:username:password (HTTP proxy dengan auth)
    if (parts.length === 4) {
      const [host, port, username, password] = parts;
      if (!host || !port || !username || !password) {
        throw new Error("Invalid host:port:user:pass format");
      }

      const proxyUrl = `http://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}`;
      return {
        proxyUrl,
        name: `Imported ${host}:${port}`,
      };
    }

    throw new Error("Unsupported format");
  };

  // Handle file upload for batch import
  const handleFileUpload = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    // Reset file input so same file can be selected again
    event.target.value = "";

    setBatchImportProgress({ current: 0, total: 0, status: "reading", created: 0, skipped: 0, failed: 0 });

    try {
      // Read file content
      const text = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target?.result);
        reader.onerror = () => reject(new Error("Failed to read file"));
        reader.readAsText(file);
      });

      const lines = String(text)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

      if (lines.length === 0) {
        setBatchImportProgress(null);
        notify.warning("File kosong atau tidak ada proxy yang valid.");
        return;
      }

      // Parse all lines
      setBatchImportProgress((prev) => ({ ...prev, status: "parsing", total: lines.length }));
      
      const parsedEntries = [];
      const invalidLines = [];

      lines.forEach((line, index) => {
        try {
          const parsed = parseProxyLine(line);
          if (parsed) {
            parsedEntries.push({
              ...parsed,
              lineNumber: index + 1,
            });
          }
        } catch (error) {
          invalidLines.push(`Line ${index + 1}: ${error.message}`);
        }
      });

      if (invalidLines.length > 0 && parsedEntries.length === 0) {
        setBatchImportProgress(null);
        notify.error(`Semua baris tidak valid:\n${invalidLines.slice(0, 10).join("\n")}${invalidLines.length > 10 ? `\n...dan ${invalidLines.length - 10} lainnya` : ""}`);
        return;
      }

      if (parsedEntries.length === 0) {
        setBatchImportProgress(null);
        notify.warning("Tidak ada proxy valid ditemukan di file.");
        return;
      }

      // Start importing with progress
      setBatchImportProgress((prev) => ({ 
        ...prev, 
        status: "importing", 
        total: parsedEntries.length,
        current: 0,
        created: 0,
        skipped: 0,
        failed: 0
      }));

      const existingKeys = new Set(
        proxyPools.map((pool) => `${(pool.proxyUrl || "").trim()}|||${(pool.noProxy || "").trim()}`)
      );

      let created = 0;
      let skipped = 0;
      let failed = 0;

      for (let i = 0; i < parsedEntries.length; i++) {
        const entry = parsedEntries[i];
        const dedupeKey = `${entry.proxyUrl}|||`;
        
        // Update progress before processing
        setBatchImportProgress((prev) => ({ 
          ...prev, 
          current: i,
        }));

        if (existingKeys.has(dedupeKey)) {
          skipped += 1;
          setBatchImportProgress((prev) => ({ ...prev, skipped }));
          // Small delay to show progress
          await new Promise((r) => setTimeout(r, 50));
          continue;
        }

        try {
          const res = await fetch("/api/proxy-pools", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: entry.name,
              proxyUrl: entry.proxyUrl,
              noProxy: "",
              isActive: true,
            }),
          });

          if (res.ok) {
            created += 1;
            existingKeys.add(dedupeKey);
            setBatchImportProgress((prev) => ({ ...prev, created }));
          } else {
            failed += 1;
            setBatchImportProgress((prev) => ({ ...prev, failed }));
          }
        } catch {
          failed += 1;
          setBatchImportProgress((prev) => ({ ...prev, failed }));
        }

        // Delay between requests to avoid spamming API
        if (i < parsedEntries.length - 1) {
          await new Promise((r) => setTimeout(r, 150));
        }
      }

      // Final update
      setBatchImportProgress((prev) => ({ 
        ...prev, 
        current: parsedEntries.length,
        status: "done"
      }));

      await fetchProxyPools();
      
      // Show result summary
      if (invalidLines.length > 0) {
        notify.warning(`Import selesai dengan ${invalidLines.length} baris invalid: Created ${created}, Skipped ${skipped}, Failed ${failed}`);
      } else {
        notify.success(`Import selesai: Created ${created}, Skipped ${skipped}, Failed ${failed}`);
      }

      // Close modal after short delay
      setTimeout(() => {
        setShowBatchImportModal(false);
        setBatchImportProgress(null);
      }, 1000);

    } catch (error) {
      console.log("Error reading file:", error);
      setBatchImportProgress(null);
      notify.error("Gagal membaca file. Pastikan file .txt valid.");
    }
  };

  const handleBatchImport = async () => {
    const lines = batchImportText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      notify.warning("Please paste at least one proxy line.");
      return;
    }

    // Parse all lines first
    const parsedEntries = [];
    const invalidLines = [];

    lines.forEach((line, index) => {
      try {
        const parsed = parseProxyLine(line);
        if (parsed) {
          parsedEntries.push({
            ...parsed,
            lineNumber: index + 1,
          });
        }
      } catch (error) {
        invalidLines.push(`Line ${index + 1}: ${error.message}`);
      }
    });

    if (invalidLines.length > 0 && parsedEntries.length === 0) {
      notify.error(`Invalid proxy format:\n${invalidLines.join("\n")}`);
      return;
    }

    if (parsedEntries.length === 0) {
      notify.warning("No valid proxies found.");
      return;
    }

    // Initialize progress
    setBatchImportProgress({
      current: 0,
      total: parsedEntries.length,
      status: "importing",
      created: 0,
      skipped: 0,
      failed: 0
    });

    const existingKeys = new Set(
      proxyPools.map((pool) => `${(pool.proxyUrl || "").trim()}|||${(pool.noProxy || "").trim()}`)
    );

    let created = 0;
    let skipped = 0;
    let failed = 0;

    for (let i = 0; i < parsedEntries.length; i++) {
      const entry = parsedEntries[i];
      const dedupeKey = `${entry.proxyUrl}|||`;

      // Update progress
      setBatchImportProgress((prev) => ({ ...prev, current: i }));

      if (existingKeys.has(dedupeKey)) {
        skipped += 1;
        setBatchImportProgress((prev) => ({ ...prev, skipped }));
        await new Promise((r) => setTimeout(r, 50));
        continue;
      }

      try {
        const res = await fetch("/api/proxy-pools", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: entry.name,
            proxyUrl: entry.proxyUrl,
            noProxy: "",
            isActive: true,
          }),
        });

        if (res.ok) {
          created += 1;
          existingKeys.add(dedupeKey);
          setBatchImportProgress((prev) => ({ ...prev, created }));
        } else {
          failed += 1;
          setBatchImportProgress((prev) => ({ ...prev, failed }));
        }
      } catch {
        failed += 1;
        setBatchImportProgress((prev) => ({ ...prev, failed }));
      }

      // Delay between requests
      if (i < parsedEntries.length - 1) {
        await new Promise((r) => setTimeout(r, 150));
      }
    }

    // Final update
    setBatchImportProgress((prev) => ({
      ...prev,
      current: parsedEntries.length,
      status: "done"
    }));

    await fetchProxyPools();

    if (invalidLines.length > 0) {
      notify.warning(`Import completed with ${invalidLines.length} invalid lines: Created ${created}, Skipped ${skipped}, Failed ${failed}`);
    } else {
      notify.success(`Batch import completed: Created ${created}, Skipped ${skipped}, Failed ${failed}`);
    }

    // Close modal after short delay
    setTimeout(() => {
      setShowBatchImportModal(false);
      setBatchImportProgress(null);
      setBatchImportText("");
    }, 1000);
  };

  const handleFarmProxies = async () => {
    wasFarmRunningRef.current = true;
    setAutoFetching(true);
    setFarmState({ running: true, phase: "fetching", tested: 0, totalCandidates: 0, valid: 0, lost: 0, etaSeconds: 0, elapsedSeconds: 0 });
    try {
      const res = await fetch("/api/proxy-pools/auto-fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "farm", limit: 8, maxCandidates: 100 }),
      });
      const data = await res.json();
      if (!res.ok) {
        wasFarmRunningRef.current = false;
        setAutoFetching(false);
        notify.error(data.error || "Farm proxy failed");
        return;
      }
      notify.info("Farm Proxy berjalan di background — hasil otomatis tersimpan ke Unused Proxies.");
    } catch (error) {
      console.log("Error farming proxies:", error);
      wasFarmRunningRef.current = false;
      setAutoFetching(false);
      notify.error("Farm proxy failed");
    }
  };

  const handleAutoFetchHttp = async (forceRotate = false) => {
    wasFarmRunningRef.current = true;
    setAutoFetching(true);
    setFarmState({ running: true, phase: "fetching", tested: 0, totalCandidates: 0, valid: 0, lost: 0, etaSeconds: 0, elapsedSeconds: 0 });
    try {
      const res = await fetch("/api/proxy-pools/auto-fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run", forceRotate, extraStandby: 3, maxCandidates: 120 }),
      });
      const data = await res.json();
      if (!res.ok) {
        wasFarmRunningRef.current = false;
        setAutoFetching(false);
        notify.error(data.error || "Rotate 1:1 failed");
        return;
      }
      notify.info("Rotate 1:1 berjalan di background...");
    } catch (error) {
      console.log("Error auto-fetching HTTP proxies:", error);
      wasFarmRunningRef.current = false;
      setAutoFetching(false);
      notify.error("Rotate 1:1 failed");
    }
  };

  const handleToggleAutoHttp = async (nextEnabled) => {
    setAutoFetching(nextEnabled);
    if (nextEnabled) wasFarmRunningRef.current = true;
    try {
      const res = await fetch("/api/proxy-pools/auto-fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle", enabled: nextEnabled, extraStandby: 3, maxCandidates: 120 }),
      });
      const data = await res.json();
      if (!res.ok) {
        wasFarmRunningRef.current = false;
        setAutoFetching(false);
        notify.error(data.error || "Failed to update Auto HTTP setting");
        return;
      }
      setAutoEnabled(Boolean(data.enabled));
      if (data.enabled) {
        notify.info("Auto 2-Day HTTP diaktifkan — sedang sinkronisasi 1:1 di background.");
      } else {
        wasFarmRunningRef.current = false;
        setAutoFetching(false);
        notify.info("Auto 2-Day HTTP disabled");
      }
    } catch (error) {
      console.log("Error toggling Auto HTTP:", error);
      wasFarmRunningRef.current = false;
      setAutoFetching(false);
      notify.error("Failed to toggle Auto HTTP");
    }
  };

  const handleSelectGreen = async () => {
    if (greenUnusedPools.length === 0) {
      notify.warning("Tidak ada proxy hijau di Unused / Standby. Klik Farm Proxy dulu atau Unbind proxy lama.");
      return;
    }
    const greenIds = greenUnusedPools.map((p) => p.id);
    setSelectedIds(greenIds);
    setAssignModalMode("apply");
    setAssignModalProxyIds(greenIds);
    setApplyScope("provider");
    const meta = await refreshAutoFetchMeta();
    const conns = meta?.connections || providerConnections;
    const withoutProxy = conns.filter((c) => !c.proxyPoolId).map((c) => c.id);
    setSelectedConnIds(withoutProxy.length > 0 ? withoutProxy : conns.map((c) => c.id));
    setSelectedApplyProviders([]);
    setShowApplyModal(true);
  };

  const handleAddProxyMissingAll = async () => {
    if (greenUnusedPools.length === 0) {
      notify.warning("Tidak ada proxy hijau (active) di tabel Unused.");
      return;
    }
    setBulkBusy(true);
    try {
      const res = await fetch("/api/proxy-pools/auto-fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "apply-green",
          onlyMissing: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify.error(data.error || "Failed to add proxies to missing connections");
        return;
      }
      if (data.applyProgress) {
        setApplyProgress({ ...data.applyProgress, running: true });
        wasApplyRunningRef.current = true;
      }
      await refreshAutoFetchMeta();
      notify.success("Add Proxy (yang belum punya proxy) berjalan di latar belakang — pantau di progress bar.");
    } catch {
      notify.error("Failed to start Add Proxy");
    } finally {
      setBulkBusy(false);
    }
  };

  const handleOpenMoveModal = async (proxyIdsList) => {
    const ids = Array.isArray(proxyIdsList) ? proxyIdsList.filter(Boolean) : [];
    if (ids.length === 0) {
      notify.warning("Pilih minimal 1 proxy terlebih dahulu.");
      return;
    }
    setAssignModalMode("move");
    setAssignModalProxyIds(ids);
    setApplyScope("connection");
    const meta = await refreshAutoFetchMeta();
    const conns = meta?.connections || providerConnections;
    const withoutProxy = conns.filter((c) => !c.proxyPoolId).map((c) => c.id);
    setSelectedConnIds(withoutProxy.slice(0, ids.length));
    setShowApplyModal(true);
  };

  const handleApplyGreenOneToOne = async (customConnIds = null, customProviders = null) => {
    const isMove = assignModalMode === "move";
    const targetProxyIds = isMove
      ? assignModalProxyIds
      : (assignModalProxyIds.length > 0
        ? assignModalProxyIds
        : selectedPoolIds.filter((id) => greenUnusedPools.some((p) => p.id === id)));

    const useProviders = !isMove && applyScope === "provider" && Array.isArray(customProviders) && customProviders.length > 0;

    setBulkBusy(true);
    try {
      const res = await fetch("/api/proxy-pools/auto-fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: isMove ? "move" : "apply-green",
          proxyIds: targetProxyIds.length > 0 ? targetProxyIds : null,
          providers: useProviders ? customProviders : null,
          connectionIds: !useProviders && Array.isArray(customConnIds) ? customConnIds : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify.error(data.error || (isMove ? "Gagal memindahkan proxy" : "Failed to apply green proxies 1:1"));
        return;
      }
      setShowApplyModal(false);
      clearSelection();
      if (isMove) {
        await fetchProxyPools();
        await refreshAutoFetchMeta();
        notify.success(
          `Berhasil memindahkan ${data.moved || 0} proxy ke provider tujuan`
        );
      } else {
        if (data.applyProgress) {
          setApplyProgress({ ...data.applyProgress, running: true });
          wasApplyRunningRef.current = true;
        }
        await refreshAutoFetchMeta();
        notify.success("Apply Green 1:1 berjalan di latar belakang — aman di-refresh, pantau di progress bar.");
      }
    } catch {
      notify.error(isMove ? "Gagal memindahkan proxy" : "Failed to apply green proxies 1:1");
    } finally {
      setBulkBusy(false);
    }
  };

  const handleUnbindProxies = (proxyIdsArg = "all") => {
    const isAll = proxyIdsArg === "all";
    setConfirmState({
      title: isAll ? "Lepas Semua Proxy" : "Lepas Proxy Terpilih",
      message: isAll
        ? "Lepas proxy dari semua API Key / OAuth connection? Proxy akan dipindah ke Unused."
        : `Lepas ${proxyIdsArg.length} proxy terpilih dari API Key / OAuth connection?`,
      onConfirm: async () => {
        setConfirmState(null);
        setBulkBusy(true);
        try {
          const res = await fetch("/api/proxy-pools/auto-fetch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "unbind", proxyIds: proxyIdsArg }),
          });
          const data = await res.json();
          if (!res.ok) {
            notify.error(data.error || "Failed to unbind proxies");
            return;
          }
          await fetchProxyPools();
          await refreshAutoFetchMeta();
          clearSelection();
          notify.success(`Berhasil melepas proxy dari ${data.unboundConnections || 0} koneksi`);
        } catch {
          notify.error("Failed to unbind proxies");
        } finally {
          setBulkBusy(false);
        }
      },
    });
  };

  const handleDeleteFailed = () => {
    if (failedPools.length === 0) return;
    setConfirmState({
      title: "Delete Failed Proxies",
      message: `Delete all ${failedPools.length} failed proxies? Any bound connections will be unbound automatically.`,
      onConfirm: async () => {
        setConfirmState(null);
        setBulkBusy(true);
        let deleted = 0;
        for (const p of failedPools) {
          try {
            const res = await fetch(`/api/proxy-pools/${p.id}`, { method: "DELETE" });
            if (res.ok) deleted += 1;
          } catch {}
        }
        await fetchProxyPools();
        clearSelection();
        setBulkBusy(false);
        notify.success(`Deleted ${deleted} failed proxies`);
      },
    });
  };

  const handleAddCustomSource = async (e) => {
    e.preventDefault();
    if (!newSourceUrl.trim()) return;
    setSourceBusy(true);
    try {
      const res = await fetch("/api/proxy-pools/auto-fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "add-source", url: newSourceUrl.trim(), type: newSourceType }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify.error(data.error || "Failed to add source");
        return;
      }
      setCustomSources(data.customSources || []);
      setNewSourceUrl("");
      notify.success("Custom proxy source added");
    } catch {
      notify.error("Failed to add source");
    } finally {
      setSourceBusy(false);
    }
  };

  const handleBulkSourceNow = async (src) => {
    if (!src?.url) return;
    setSourceBusy(true);
    try {
      const res = await fetch("/api/proxy-pools/auto-fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bulk-source",
          url: src.url,
          type: src.type || "auto",
          limit: 15,
          maxCandidates: 150,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify.error(data.error || "Failed to start bulk fetch from source");
        return;
      }
      if (data.farm) setFarmState(data.farm);
      setShowSourcesModal(false);
      notify.success("Bulk Now dimulai dari source tersebut — hasil valid otomatis masuk ke tabel Unused.");
    } catch {
      notify.error("Failed to start bulk fetch from source");
    } finally {
      setSourceBusy(false);
    }
  };

  const handleDeleteCustomSource = async (id) => {
    setSourceBusy(true);
    try {
      const res = await fetch("/api/proxy-pools/auto-fetch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete-source", id }),
      });
      const data = await res.json();
      if (res.ok) {
        setCustomSources(data.customSources || []);
        notify.success("Source deleted");
      }
    } catch {
      notify.error("Failed to delete source");
    } finally {
      setSourceBusy(false);
    }
  };

  const activeCount = useMemo(
    () => proxyPools.filter((pool) => pool.isActive === true).length,
    [proxyPools]
  );

  if (loading) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-1 sm:gap-6 sm:px-0">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-1 sm:gap-6 sm:px-0">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold sm:text-2xl">Proxy Pools</h1>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:flex sm:items-center">
          <div className="relative" ref={relayMenuRef}>
            <Button
              size="sm"
              variant="secondary"
              icon="rocket_launch"
              aria-expanded={showRelayMenu}
              aria-haspopup="menu"
              aria-controls="relay-menu"
              onClick={() => setShowRelayMenu(!showRelayMenu)}
            >
              Deploy Relay
              <span className="material-symbols-outlined ml-1 text-[18px]">
                {showRelayMenu ? "expand_less" : "expand_more"}
              </span>
            </Button>

            {showRelayMenu && (
              <div id="relay-menu" role="menu" aria-label="Deploy relay" className="absolute left-0 top-full z-50 mt-1 w-48 rounded-[16px] lg-menu p-1.5 sm:left-auto sm:right-0">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    openCloudflareModal();
                    setShowRelayMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-main transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[20px] text-orange-500">cloud</span>
                  Cloudflare Relay
                </button>
                <button
                  onClick={() => {
                    openVercelModal();
                    setShowRelayMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-main transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[20px] text-blue-500">cloud_upload</span>
                  Vercel Relay
                </button>
                <button
                  onClick={() => {
                    openDenoModal();
                    setShowRelayMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-main transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[20px] text-green-500">terminal</span>
                  Deno Relay
                </button>
                <button
                  onClick={() => {
                    openNetlifyModal();
                    setShowRelayMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-main transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[20px] text-teal-500">deployed_code</span>
                  Netlify Relay
                </button>
              </div>
            )}
          </div>

          <Button
            size="sm"
            variant="secondary"
            icon="agriculture"
            loading={autoFetching}
            disabled={autoFetching || healthChecking || bulkBusy}
            onClick={handleFarmProxies}
          >
            {autoFetching ? "Farming..." : "Farm Proxy"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon="travel_explore"
            loading={autoFetching}
            disabled={autoFetching || healthChecking || bulkBusy}
            onClick={() => handleAutoFetchHttp(true)}
          >
            Rotate 1:1
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon="link"
            onClick={() => setShowSourcesModal(true)}
          >
            Sources ({builtinSourcesCount + customSources.length})
          </Button>
          <Button size="sm" variant="secondary" icon="upload" onClick={openBatchImportModal}>
            Batch Import
          </Button>
          <Button size="sm" icon="add" onClick={openCreateModal}>Add Proxy Pool</Button>
        </div>
      </div>

      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-black/[0.02] px-3 py-2.5 dark:bg-white/[0.02]">
          <div className="min-w-0">
            <p className="text-sm font-medium text-text-main">Auto HTTP Proxy (2-Day Rotation & Dead-Proxy Failover)</p>
            <p className="text-xs text-text-muted">
              Auto-creates active HTTP proxies, applies them to all provider connections, replaces dead proxies, and permanently deletes used ones.
              {autoLastRunAt ? ` Last run: ${formatDateTime(autoLastRunAt)}` : ""}
            </p>
          </div>
          <Toggle
            checked={autoEnabled}
            disabled={autoFetching}
            onChange={handleToggleAutoHttp}
            label="Auto 2-Day HTTP"
          />
        </div>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-black/[0.02] px-3 py-2.5 dark:bg-white/[0.02]">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-text-main">Auto Farm Proxy (Revalidate & Refill Scheduler)</p>
            <p className="text-xs text-text-muted">
              Revalidates existing proxies, removes dead ones, and farms fresh proxies up to target every {autoFarmIntervalHours}h.
              {autoFarmLastRunAt ? ` Last run: ${formatDateTime(autoFarmLastRunAt)}` : ""}
              {autoFarmEnabled && autoFarmNextRunAt ? ` · Next: ${formatDateTime(autoFarmNextRunAt)}` : ""}
            </p>
            {autoFarmState?.running && (
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="info">Auto Farm: {autoFarmState.phase || "running"}</Badge>
                <span className="tabular-nums text-text-muted">
                  Tested: {autoFarmState.testedProxies || 0}/{autoFarmState.totalProxies || 0}
                </span>
                <Badge variant="success">Valid: {autoFarmState.validProxies || 0}</Badge>
                <Badge variant="error">Removed: {autoFarmState.removedProxies || 0}</Badge>
                <Badge variant="default">Farmed: +{autoFarmState.farmedProxies || 0}</Badge>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-text-muted">
              <span>Interval(h):</span>
              <input
                type="number"
                min={1}
                max={24}
                value={autoFarmIntervalHours}
                onChange={(e) => setAutoFarmIntervalHours(Math.max(1, Math.min(24, Number(e.target.value) || 1)))}
                className="w-14 rounded-md border border-border bg-bg px-2 py-1 text-xs text-text-main"
              />
            </label>
            <label className="flex items-center gap-1 text-xs text-text-muted">
              <span>Max:</span>
              <input
                type="number"
                min={100}
                max={10000}
                step={50}
                value={autoFarmMaxProxies}
                onChange={(e) => setAutoFarmMaxProxies(Math.max(100, Math.min(10000, Number(e.target.value) || 500)))}
                className="w-16 rounded-md border border-border bg-bg px-2 py-1 text-xs text-text-main"
              />
            </label>
            <Button
              size="sm"
              variant="secondary"
              icon="play_arrow"
              disabled={autoFarmBusy || autoFarmState?.running}
              onClick={handleRunAutoFarmNow}
            >
              Run Now
            </Button>
            <Toggle
              checked={autoFarmEnabled}
              disabled={autoFarmBusy}
              onChange={handleToggleAutoFarm}
              label="Auto Farm"
            />
          </div>
        </div>
        {(autoFetching || farmState?.running || (farmState && (farmState.valid > 0 || farmState.lost > 0))) && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold uppercase text-primary">
                {farmState?.running ? `Farm: ${farmState.phase}` : "Last Farm"}
              </span>
              <span className="tabular-nums text-text-main">
                Tested: {farmState?.tested || 0} / {farmState?.totalCandidates || 0}
              </span>
              <Badge variant="success">Valid: {farmState?.valid || 0}</Badge>
              <Badge variant="error">Lost: {farmState?.lost || 0}</Badge>
            </div>
            <div className="flex flex-wrap items-center gap-3 font-medium tabular-nums text-text-muted">
              {farmState?.running && (
                <span>
                  Estimasi: {farmState.etaSeconds > 0 ? `~${farmState.etaSeconds}s` : "menghitung..."}
                </span>
              )}
              <span>
                Waktu Search: {farmState?.elapsedSeconds || 0}s
              </span>
            </div>
          </div>
        )}
        {(applyProgress?.running || (applyProgress && applyProgress.phase === "done" && (applyProgress.applied > 0 || applyProgress.deletedDeadProxies > 0))) && (
          <div className="mb-4 flex flex-col gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/5 px-3 py-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="font-semibold uppercase text-emerald-500">
                  {applyProgress.running ? "Applying Green 1:1 (Background)" : "Last Apply 1:1"}
                </span>
                <span className="tabular-nums text-text-main">
                  Target: {applyProgress.processedTargets || 0} / {applyProgress.totalTargets || 0}
                </span>
                <Badge variant="success">Applied: {applyProgress.applied || 0}</Badge>
                <Badge variant="info">Tested: {applyProgress.testedCandidates || 0}</Badge>
                {(applyProgress.deletedDeadProxies || 0) > 0 && (
                  <Badge variant="error">Dead Deleted: {applyProgress.deletedDeadProxies}</Badge>
                )}
                {(applyProgress.deletedOldProxies || 0) > 0 && (
                  <Badge variant="default">Old Deleted: {applyProgress.deletedOldProxies}</Badge>
                )}
              </div>
              <span className="font-medium tabular-nums text-text-muted">
                Waktu: {applyProgress.elapsedSeconds || 0}s
              </span>
            </div>
            {applyProgress.running && (
              <>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                    style={{
                      width: `${applyProgress.totalTargets > 0 ? Math.min(100, Math.round(((applyProgress.processedTargets || 0) / applyProgress.totalTargets) * 100)) : 10}%`,
                    }}
                  />
                </div>
                {applyProgress.currentTarget && (
                  <p className="truncate text-[11px] text-text-muted">
                    Sedang test &amp; pasang ke: <span className="font-mono text-text-main">{applyProgress.currentTarget}</span>
                  </p>
                )}
              </>
            )}
          </div>
        )}
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-text-muted">
            Status
            <select
              id="proxy-pool-status-filter"
              value={statusFilter}
              disabled={bulkBusy || healthChecking}
              onChange={(event) => { setStatusFilter(event.target.value); clearSelection(); }}
              className="rounded-lg border border-border bg-background px-2 py-1.5 text-sm text-text-main"
            >
              <option value="all">All</option>
              <option value="enabled">Enabled</option>
              <option value="disabled">Disabled</option>
            </select>
          </label>
          {visiblePools.length > 0 && (
            <label className="flex items-center gap-1.5 text-xs text-text-muted cursor-pointer">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleSelectAll}
                disabled={bulkBusy || healthChecking}
                className="size-4 rounded border-black/20 dark:border-white/20"
              />
              {allSelected ? "Unselect visible" : "Select all visible"}
            </label>
          )}
          <Badge variant="default">Total: {proxyPools.length}</Badge>
          <Badge variant="success">Active: {activeCount}</Badge>
          <span className="text-xs text-text-muted">Showing {visiblePools.length} · Shift+click to select a range</span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {visiblePools.length > 0 && (
              <Button
                size="sm"
                variant="secondary"
                icon={healthChecking ? "progress_activity" : "health_and_safety"}
                onClick={handleHealthCheck}
                disabled={healthChecking || bulkBusy}
              >
                {healthChecking ? `Checking ${healthProgress.current}/${healthProgress.total}` : "Health Check All"}
              </Button>
            )}
            {failedPools.length > 0 && (
              <Button
                size="sm"
                variant="secondary"
                icon="delete_sweep"
                onClick={handleDeleteFailed}
                disabled={bulkBusy || healthChecking}
              >
                Delete Failed ({failedPools.length})
              </Button>
            )}
            {visiblePools.some((p) => p.isActive && p.testStatus === "active") && (
              <Button
                size="sm"
                variant="secondary"
                icon="check_circle"
                onClick={handleSelectGreen}
                disabled={bulkBusy || healthChecking}
              >
                Select All Green
              </Button>
            )}
            {greenUnusedPools.length > 0 && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  icon="add_link"
                  onClick={handleAddProxyMissingAll}
                  disabled={bulkBusy || healthChecking || applyProgress?.running}
                  title="Auto-test & pasang proxy hijau 1:1 hanya untuk semua API Key / OAuth yang belum punya proxy"
                >
                  Add Proxy ({providerConnections.filter((c) => !c.proxyPoolId).length})
                </Button>
                <Button
                  size="sm"
                  icon="hub"
                  onClick={handleSelectGreen}
                  disabled={bulkBusy || healthChecking || applyProgress?.running}
                >
                  Apply Green 1:1 ({greenUnusedPools.length})
                </Button>
              </>
            )}
            {usedPools.length > 0 && (
              <Button
                size="sm"
                variant="secondary"
                icon="link_off"
                onClick={() => handleUnbindProxies("all")}
                disabled={bulkBusy || healthChecking}
              >
                Unbind All
              </Button>
            )}
          </div>
        </div>

        {(selectedIds.length > 0 || healthChecking) && (
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-brand-500/30 bg-brand-500/5 px-3 py-2">
            <span className="material-symbols-outlined text-[18px] text-primary">checklist</span>
            <span className="text-xs font-medium text-primary">
              {selectedIds.length > 0 ? `${selectedIds.length} selected` : "Visible pools"}
            </span>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                icon={healthChecking ? "progress_activity" : "health_and_safety"}
                onClick={handleHealthCheck}
                disabled={healthChecking || bulkBusy || visiblePools.length === 0}
              >
                {healthChecking ? `Checking ${healthProgress.current}/${healthProgress.total}` : "Health Check"}
              </Button>
              {selectedIds.length > 0 && (
                <>
                  <Button size="sm" variant="secondary" icon="toggle_on" onClick={() => bulkSetActive(true)} disabled={bulkBusy || healthChecking}>
                    Activate
                  </Button>
                  <Button size="sm" variant="secondary" icon="toggle_off" onClick={() => bulkSetActive(false)} disabled={bulkBusy || healthChecking}>
                    Deactivate
                  </Button>
                  <Button size="sm" variant="secondary" icon="swap_horiz" onClick={() => handleOpenMoveModal(selectedIds)} disabled={bulkBusy || healthChecking}>
                    Move / Assign
                  </Button>
                  <Button size="sm" variant="secondary" icon="link_off" onClick={() => handleUnbindProxies(selectedIds)} disabled={bulkBusy || healthChecking}>
                    Unbind
                  </Button>
                  <Button size="sm" variant="secondary" icon="delete" onClick={bulkDelete} disabled={bulkBusy || healthChecking}>
                    Delete
                  </Button>
                  <Button size="sm" variant="ghost" onClick={clearSelection} disabled={bulkBusy || healthChecking}>
                    Clear
                  </Button>
                </>
              )}
            </div>
          </div>
        )}

        {proxyPools.length === 0 ? (
          <div className="text-center py-10">
            <p className="text-text-main font-medium mb-1">No proxy pool entries yet</p>
            <p className="text-sm text-text-muted mb-4">
              Click Farm Proxy to fetch, test, ping, and assign 1:1 proxies to your connections.
            </p>
            <Button icon="add" onClick={openCreateModal}>Add Proxy Pool</Button>
          </div>
        ) : visiblePools.length === 0 ? (
          <p className="py-10 text-center text-sm text-text-muted">No proxy pools match this status.</p>
        ) : (
          <div className="flex flex-col gap-6">
            {/* Table 1: Used Proxies (Sudah Digunakan - 1:1 per API Key / OAuth) */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-text-main">
                  Used Proxies — Sudah Digunakan ({usedPools.length})
                </h3>
                <span className="text-xs text-text-muted">Locked 1:1 per connection (cannot be reused)</span>
              </div>
              {usedPools.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border/60 py-4 text-center text-xs text-text-muted">
                  No proxies currently assigned.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-border/60">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-black/[0.03] text-text-muted dark:bg-white/[0.03]">
                      <tr>
                        <th className="px-3 py-2">Sel</th>
                        <th className="px-3 py-2">Proxy</th>
                        <th className="px-3 py-2">Ping</th>
                        <th className="px-3 py-2">Used By (API Key / OAuth)</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {usedPools.map((pool) => (
                        <tr key={pool.id} className="hover:bg-black/[0.015] dark:hover:bg-white/[0.015]">
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={selectedIds.includes(pool.id)}
                              onChange={(event) => toggleSelect(pool.id, event.target.checked, event.nativeEvent.shiftKey === true)}
                              disabled={bulkBusy || healthChecking}
                              className="size-4 rounded border-black/20 dark:border-white/20"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-medium text-text-main">{pool.name}</div>
                            <div className="font-mono text-[11px] text-text-muted">{pool.proxyUrl}</div>
                          </td>
                          <td className="px-3 py-2 tabular-nums">
                            {Number.isFinite(pool.elapsedMs) ? `${pool.elapsedMs}ms` : "-"}
                          </td>
                          <td className="px-3 py-2">
                            {pool.boundConnections?.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {pool.boundConnections.map((c) => (
                                  <Badge key={c.id} variant="info">{c.provider}: {c.name}</Badge>
                                ))}
                              </div>
                            ) : pool.boundConnectionLabel ? (
                              <Badge variant="info">{pool.boundConnectionLabel}</Badge>
                            ) : (
                              <span className="text-text-muted">Used</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <Badge variant={getStatusVariant(pool.testStatus)}>
                              {pool.testStatus || "unknown"}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                onClick={() => handleOpenMoveModal([pool.id])}
                                disabled={bulkBusy || healthChecking}
                                className="rounded p-1.5 text-text-muted hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
                                title="Move to another provider"
                              >
                                <span className="material-symbols-outlined text-[16px]">swap_horiz</span>
                              </button>
                              <button
                                onClick={() => handleTest(pool.id)}
                                disabled={testingId === pool.id}
                                className="rounded p-1.5 text-text-muted hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
                                title="Test & Ping"
                              >
                                <span className="material-symbols-outlined text-[16px]">
                                  {testingId === pool.id ? "progress_activity" : "network_check"}
                                </span>
                              </button>
                              <button
                                onClick={() => handleDelete(pool)}
                                className="rounded p-1.5 text-red-500 hover:bg-red-500/10"
                                title="Force Delete & Unbind"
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

            {/* Table 2: Unused / Standby Proxies (Belum Digunakan - Menunggu Giliran) */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-text-main">
                  Unused / Standby Proxies — Belum Digunakan ({unusedPools.length})
                </h3>
                <span className="text-xs text-text-muted">Waiting in queue for failover or new connections</span>
              </div>
              {unusedPools.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border/60 py-4 text-center text-xs text-text-muted">
                  No standby proxies available. Click Farm Proxy to stock up.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-border/60">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-black/[0.03] text-text-muted dark:bg-white/[0.03]">
                      <tr>
                        <th className="px-3 py-2">Sel</th>
                        <th className="px-3 py-2">Proxy</th>
                        <th className="px-3 py-2">Ping</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Last Tested</th>
                        <th className="px-3 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {unusedPools.map((pool) => (
                        <tr key={pool.id} className="hover:bg-black/[0.015] dark:hover:bg-white/[0.015]">
                          <td className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={selectedIds.includes(pool.id)}
                              onChange={(event) => toggleSelect(pool.id, event.target.checked, event.nativeEvent.shiftKey === true)}
                              disabled={bulkBusy || healthChecking}
                              className="size-4 rounded border-black/20 dark:border-white/20"
                            />
                          </td>
                          <td className="px-3 py-2">
                            <div className="font-medium text-text-main">{pool.name}</div>
                            <div className="font-mono text-[11px] text-text-muted">{pool.proxyUrl}</div>
                          </td>
                          <td className="px-3 py-2 tabular-nums">
                            {Number.isFinite(pool.elapsedMs) ? `${pool.elapsedMs}ms` : "-"}
                          </td>
                          <td className="px-3 py-2">
                            <Badge variant={getStatusVariant(pool.testStatus)}>
                              {pool.testStatus || "unknown"}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 text-text-muted">{formatDateTime(pool.lastTestedAt)}</td>
                          <td className="px-3 py-2 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                onClick={() => handleOpenMoveModal([pool.id])}
                                disabled={bulkBusy || healthChecking}
                                className="rounded p-1.5 text-text-muted hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
                                title="Assign to provider"
                              >
                                <span className="material-symbols-outlined text-[16px]">swap_horiz</span>
                              </button>
                              <button
                                onClick={() => handleTest(pool.id)}
                                disabled={testingId === pool.id}
                                className="rounded p-1.5 text-text-muted hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
                                title="Test & Ping"
                              >
                                <span className="material-symbols-outlined text-[16px]">
                                  {testingId === pool.id ? "progress_activity" : "network_check"}
                                </span>
                              </button>
                              <button
                                onClick={() => openEditModal(pool)}
                                className="rounded p-1.5 text-text-muted hover:bg-black/5 hover:text-primary dark:hover:bg-white/5"
                                title="Edit"
                              >
                                <span className="material-symbols-outlined text-[16px]">edit</span>
                              </button>
                              <button
                                onClick={() => handleDelete(pool)}
                                className="rounded p-1.5 text-red-500 hover:bg-red-500/10"
                                title="Delete"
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
          </div>
        )}
      </Card>

      <Modal
        isOpen={showApplyModal}
        title={
          assignModalMode === "move"
            ? `Move / Assign Proxy (${assignModalProxyIds.length} proxy selected)`
            : `Apply Green Proxies 1:1 (${greenUnusedPools.length} standby available)`
        }
        onClose={() => !bulkBusy && setShowApplyModal(false)}
      >
        <div className="flex flex-col gap-4">
          <p className="text-xs text-text-muted">
            {assignModalMode === "move"
              ? "Pilih provider / API key / OAuth tujuan. Proxy akan otomatis dilepas dari provider lama dan dipindahkan 1:1 ke provider tujuan."
              : "Setiap proxy hijau akan di-test live dulu sebelum dipasang (yang mati otomatis dihapus & diganti). Proxy lama pada target otomatis dihapus, dan dijamin ketat 1 proxy = 1 API key/OAuth (tidak pernah dipakai ramean)."}
          </p>

          {assignModalMode === "apply" && (
            <div className="flex items-center gap-1.5 rounded-xl bg-black/5 p-1 dark:bg-white/5">
              <button
                type="button"
                onClick={() => setApplyScope("provider")}
                className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  applyScope === "provider"
                    ? "bg-primary text-white shadow-xs"
                    : "text-text-muted hover:text-text-main"
                }`}
              >
                Pilih Provider (Semua Koneksi)
              </button>
              <button
                type="button"
                onClick={() => setApplyScope("connection")}
                className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  applyScope === "connection"
                    ? "bg-primary text-white shadow-xs"
                    : "text-text-muted hover:text-text-main"
                }`}
              >
                Pilih Provider + API Key / OAuth
              </button>
            </div>
          )}

          {assignModalMode === "apply" && applyScope === "provider" ? (
            (() => {
              const uniqueProviders = Array.from(new Set(providerConnections.map((c) => c.provider))).sort();
              const targetCount = providerConnections.filter((c) => selectedApplyProviders.includes(c.provider)).length;
              return (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setSelectedApplyProviders(uniqueProviders)}
                    >
                      Select All Providers ({uniqueProviders.length})
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setSelectedApplyProviders([])}>
                      Clear
                    </Button>
                  </div>
                  <div className="max-h-64 divide-y divide-border/50 overflow-y-auto rounded-lg border border-border/60">
                    {uniqueProviders.length === 0 ? (
                      <p className="py-6 text-center text-xs text-text-muted">No active providers found.</p>
                    ) : (
                      uniqueProviders.map((prov) => {
                        const provConns = providerConnections.filter((c) => c.provider === prov);
                        const withProxyCount = provConns.filter((c) => !!c.proxyPoolId).length;
                        const checked = selectedApplyProviders.includes(prov);
                        return (
                          <label
                            key={prov}
                            className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-xs hover:bg-black/[0.02] dark:hover:bg-white/[0.02]"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  if (e.target.checked) setSelectedApplyProviders((prev) => [...prev, prov]);
                                  else setSelectedApplyProviders((prev) => prev.filter((p) => p !== prov));
                                }}
                                className="size-4 rounded border-black/20 dark:border-white/20"
                              />
                              <div className="min-w-0">
                                <div className="font-semibold text-text-main truncate">{prov}</div>
                                <div className="text-[11px] text-text-muted">
                                  {provConns.length} koneksi aktif ({withProxyCount} punya proxy lama → akan diganti &amp; dihapus)
                                </div>
                              </div>
                            </div>
                            <Badge variant={checked ? "success" : "default"}>
                              {provConns.length} key
                            </Badge>
                          </label>
                        );
                      })
                    )}
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setShowApplyModal(false)} disabled={bulkBusy}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      loading={bulkBusy}
                      disabled={bulkBusy || selectedApplyProviders.length === 0 || greenUnusedPools.length === 0}
                      onClick={() => handleApplyGreenOneToOne(null, selectedApplyProviders)}
                    >
                      {bulkBusy
                        ? "Testing & Applying..."
                        : `Test & Apply 1:1 (${Math.min(targetCount, greenUnusedPools.length)} / ${targetCount})`}
                    </Button>
                  </div>
                </>
              );
            })()
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setSelectedConnIds(providerConnections.filter((c) => !c.proxyPoolId).map((c) => c.id))}
                >
                  Select No-Proxy ({providerConnections.filter((c) => !c.proxyPoolId).length})
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setSelectedConnIds(providerConnections.map((c) => c.id))}
                >
                  Select All ({providerConnections.length})
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSelectedConnIds([])}>
                  Clear
                </Button>
              </div>
              {providerConnections.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {Array.from(new Set(providerConnections.map((c) => c.provider))).map((prov) => {
                    const allProvIds = providerConnections.filter((c) => c.provider === prov).map((c) => c.id);
                    return (
                      <button
                        key={prov}
                        type="button"
                        onClick={() => setSelectedConnIds(allProvIds)}
                        className="rounded-full border border-border px-2.5 py-0.5 text-[11px] font-medium text-text-main hover:border-primary hover:text-primary"
                      >
                        + {prov} ({allProvIds.length})
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="max-h-64 divide-y divide-border/50 overflow-y-auto rounded-lg border border-border/60">
                {providerConnections.length === 0 ? (
                  <p className="py-6 text-center text-xs text-text-muted">No active provider connections found.</p>
                ) : (
                  providerConnections.map((conn) => {
                    const checked = selectedConnIds.includes(conn.id);
                    return (
                      <label
                        key={conn.id}
                        className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-black/[0.02] dark:hover:bg-white/[0.02]"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              if (e.target.checked) setSelectedConnIds((prev) => [...prev, conn.id]);
                              else setSelectedConnIds((prev) => prev.filter((id) => id !== conn.id));
                            }}
                            className="size-4 rounded border-black/20 dark:border-white/20"
                          />
                          <span className="font-medium text-text-main truncate">{conn.provider}</span>
                          <span className="text-text-muted truncate">({conn.name})</span>
                        </div>
                        <Badge variant={conn.proxyPoolId ? "info" : "default"}>
                          {conn.proxyPoolId ? "Has Proxy" : "No Proxy"}
                        </Badge>
                      </label>
                    );
                  })
                )}
              </div>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setShowApplyModal(false)} disabled={bulkBusy}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  loading={bulkBusy}
                  disabled={
                    bulkBusy ||
                    selectedConnIds.length === 0 ||
                    (assignModalMode === "move" ? assignModalProxyIds.length === 0 : greenUnusedPools.length === 0)
                  }
                  onClick={() => handleApplyGreenOneToOne(selectedConnIds, null)}
                >
                  {bulkBusy
                    ? "Testing & Applying..."
                    : assignModalMode === "move"
                      ? `Move / Assign (${Math.min(selectedConnIds.length, assignModalProxyIds.length)})`
                      : `Test & Apply 1:1 (${Math.min(selectedConnIds.length, greenUnusedPools.length)})`}
                </Button>
              </div>
            </>
          )}
        </div>
      </Modal>

      <Modal
        isOpen={showSourcesModal}
        title={`Proxy Sources (${builtinSourcesCount} built-in + ${customSources.length} custom)`}
        onClose={() => !sourceBusy && setShowSourcesModal(false)}
      >
        <div className="flex flex-col gap-4">
          <p className="text-xs text-text-muted">
            Add web URLs (raw IP:port text, HTML tables like free-proxy-list.net, or JSON) to include them when farming proxies.
          </p>
          <form onSubmit={handleAddCustomSource} className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={newSourceUrl}
              onChange={(e) => setNewSourceUrl(e.target.value)}
              placeholder="https://example.com/proxies.txt"
              className="flex-1"
            />
            <select
              value={newSourceType}
              onChange={(e) => setNewSourceType(e.target.value)}
              className="rounded-lg border border-border bg-background px-2 py-2 text-xs text-text-main"
            >
              <option value="auto">Auto (Text / HTML)</option>
              <option value="text">Raw Text</option>
              <option value="html">HTML Table</option>
            </select>
            <Button type="submit" size="sm" loading={sourceBusy} disabled={sourceBusy || !newSourceUrl.trim()}>
              Add
            </Button>
          </form>

          <div className="max-h-64 divide-y divide-border/50 overflow-y-auto rounded-lg border border-border/60">
            {customSources.length === 0 ? (
              <p className="py-6 text-center text-xs text-text-muted">
                No custom sources added yet ({builtinSourcesCount} built-in sources are active).
              </p>
            ) : (
              customSources.map((src) => (
                <div key={src.id || src.url} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-text-main">{src.url}</p>
                    <span className="text-[10px] uppercase text-text-muted">{src.type || "auto"}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      icon="bolt"
                      disabled={sourceBusy || farmState?.running}
                      onClick={() => handleBulkSourceNow(src)}
                      title="Fetch, test, and import working proxies from this source now"
                    >
                      Bulk Now
                    </Button>
                    <button
                      type="button"
                      disabled={sourceBusy}
                      onClick={() => handleDeleteCustomSource(src.id)}
                      className="rounded p-1 text-red-500 hover:bg-red-500/10"
                      title="Delete source"
                    >
                      <span className="material-symbols-outlined text-[16px]">delete</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showBatchImportModal}
        title="Batch Import Proxies"
        onClose={() => !batchImportProgress?.status?.match(/reading|parsing|importing/) && closeBatchImportModal()}
      >
        <div className="flex flex-col gap-4">
          {/* File Upload Section */}
          <div className="flex flex-col gap-2">
            <label className="text-sm font-medium text-text-main">Upload File .txt</label>
            <div className="flex items-center gap-2">
              <input
                type="file"
                accept=".txt"
                onChange={handleFileUpload}
                disabled={batchImportProgress?.status?.match(/reading|parsing|importing/)}
                className="block w-full text-sm text-text-muted file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-primary/10 file:text-primary hover:file:bg-primary/20 file:cursor-pointer file:transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              />
            </div>
            <p className="text-xs text-text-muted">
              Format: ip:port atau ip:port:username:password atau http://user:pass@host:port
            </p>
          </div>

          {/* Divider */}
          <div className="flex items-center gap-3">
            <div className="flex-1 h-px bg-border/50" />
            <span className="text-xs text-text-muted">atau paste manual</span>
            <div className="flex-1 h-px bg-border/50" />
          </div>

          {/* Paste Text Section */}
          <div>
            <label htmlFor="batch-proxy-text" className="text-sm font-medium text-text-main mb-1 block">Paste Proxy List (One per line)</label>
            <textarea
              id="batch-proxy-text"
              value={batchImportText}
              onChange={(e) => setBatchImportText(e.target.value)}
              placeholder={"127.0.0.1:7897\n127.0.0.1:7897:user:pass\nhttp://user:pass@127.0.0.1:7897"}
              disabled={batchImportProgress?.status?.match(/reading|parsing|importing/)}
              className="w-full min-h-[120px] py-2.5 px-3.5 text-sm text-text-main lg-inset rounded-[14px] focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary/50 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            />
            <p className="text-xs text-text-muted mt-1">
              Supported: ip:port, ip:port:user:pass, protocol://user:pass@host:port
            </p>
          </div>

          {/* Progress Bar */}
          {batchImportProgress && batchImportProgress.status !== "idle" && (
            <div className="flex flex-col gap-2 rounded-lg border border-border/50 bg-black/[0.02] dark:bg-white/[0.02] p-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-text-main">
                  {batchImportProgress.status === "reading" && "Membaca file..."}
                  {batchImportProgress.status === "parsing" && "Parsing proxy..."}
                  {batchImportProgress.status === "importing" && `Importing... ${batchImportProgress.current}/${batchImportProgress.total}`}
                  {batchImportProgress.status === "done" && "Selesai!"}
                </span>
                {batchImportProgress.total > 0 && (
                  <span className="font-semibold text-primary">
                    {Math.round((batchImportProgress.current / batchImportProgress.total) * 100)}%
                  </span>
                )}
              </div>
              
              {/* Progress Bar Visual */}
              <div className="h-2 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                <div
                  className={`h-full rounded-full transition-all duration-200 ${
                    batchImportProgress.status === "done" ? "bg-green-500" : "bg-primary"
                  }`}
                  style={{
                    width: batchImportProgress.total > 0 
                      ? `${Math.min(100, Math.round((batchImportProgress.current / batchImportProgress.total) * 100))}%` 
                      : "0%",
                  }}
                />
              </div>

              {/* Status Counts */}
              {(batchImportProgress.created > 0 || batchImportProgress.skipped > 0 || batchImportProgress.failed > 0) && (
                <div className="flex items-center gap-3 text-xs">
                  {batchImportProgress.created > 0 && (
                    <span className="text-green-600 dark:text-green-400">
                      ✓ {batchImportProgress.created} sukses
                    </span>
                  )}
                  {batchImportProgress.skipped > 0 && (
                    <span className="text-yellow-600 dark:text-yellow-400">
                      ⊘ {batchImportProgress.skipped} duplikat
                    </span>
                  )}
                  {batchImportProgress.failed > 0 && (
                    <span className="text-red-500">
                      ✗ {batchImportProgress.failed} gagal
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button 
              fullWidth 
              onClick={handleBatchImport} 
              disabled={!batchImportText.trim() || importing || batchImportProgress?.status?.match(/reading|parsing|importing/)}
              loading={importing}
            >
              {importing ? "Importing..." : "Import from Text"}
            </Button>
            <Button 
              fullWidth 
              variant="ghost" 
              onClick={closeBatchImportModal} 
              disabled={importing || batchImportProgress?.status?.match(/reading|parsing|importing/)}
            >
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showVercelModal}
        title="Deploy Vercel Relay"
        onClose={closeVercelModal}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg bg-blue-500/5 border border-blue-500/10 p-3 flex flex-col gap-1.5">
            <p className="text-sm text-text-main font-medium">What is Vercel Relay?</p>
            <p className="text-xs text-text-muted">
              Deploys an edge relay function to Vercel. All AI provider requests will be forwarded through Vercel&apos;s edge network, masking your real IP from providers.
            </p>
            <ul className="text-xs text-text-muted list-disc pl-4 space-y-0.5">
              <li>Your IP is replaced by Vercel&apos;s dynamic edge IPs (hundreds of IPs across 20+ global regions)</li>
              <li>Vercel serves millions of apps — providers can&apos;t block Vercel IPs without affecting legitimate traffic</li>
              <li>Free tier: 100GB bandwidth/month, 500K edge invocations</li>
              <li>Deploy multiple relays on different accounts for more IP diversity</li>
            </ul>
          </div>
          <Input
            label="Vercel API Token"
            value={vercelForm.vercelToken}
            onChange={(e) => setVercelForm((prev) => ({ ...prev, vercelToken: e.target.value }))}
            placeholder="your-vercel-api-token"
            hint={<>Token is used once for deployment and not stored. <a href="https://vercel.com/account/tokens" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Get token →</a></>}
            type="password"
          />
          <Input
            label="Project Name"
            value={vercelForm.projectName}
            onChange={(e) => setVercelForm((prev) => ({ ...prev, projectName: e.target.value }))}
            placeholder="my-relay"
            hint="Unique name for your Vercel project. Leave empty for auto-generated name."
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleVercelDeploy}
              disabled={!vercelForm.vercelToken.trim() || deploying}
            >
              {deploying ? "Deploying... (may take ~1 min)" : "Deploy"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeVercelModal} disabled={deploying}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showCloudflareModal}
        title="Deploy Cloudflare Relay"
        onClose={closeCloudflareModal}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg bg-orange-500/5 border border-orange-500/10 p-3 flex flex-col gap-1.5">
            <p className="text-sm text-text-main font-medium">What is Cloudflare Relay?</p>
            <p className="text-xs text-text-muted">
              Deploys a Cloudflare Worker as a proxy relay. All AI provider requests will be forwarded through Cloudflare&apos;s global edge network.
            </p>
            <ul className="text-xs text-text-muted list-disc pl-4 space-y-0.5">
              <li>High performance global routing and IP masking via Cloudflare Workers</li>
              <li>Free tier: 100,000 requests per day</li>
              <li>Requires Cloudflare Account ID and a Workers API Token (Edit Workers permission)</li>
            </ul>
            <div className="mt-2 pt-2 border-t border-orange-500/10 text-xs text-text-muted">
              <p className="font-medium text-text-main mb-1">How to generate your API Token:</p>
              <ol className="list-decimal pl-4 space-y-0.5">
                <li>Go to <b>My Profile</b> → <b>API Tokens</b> → <b>Create Token</b></li>
                <li>Scroll down to <b>Custom Token</b> and click <b>Get started</b></li>
                <li>Under <b>Permissions</b>: Account | Workers Scripts | Edit</li>
                <li>Under <b>Account Resources</b>: Include | Account | <i>Your Account Name</i></li>
                <li>Click <b>Continue to summary</b> → <b>Create Token</b></li>
              </ol>
            </div>
          </div>
          <Input
            label="Account ID"
            value={cloudflareForm.accountId}
            onChange={(e) => setCloudflareForm((prev) => ({ ...prev, accountId: e.target.value }))}
            placeholder="your-cloudflare-account-id"
            hint={<>Found on the right side of the Cloudflare dashboard overview page.</>}
          />
          <Input
            label="API Token"
            value={cloudflareForm.apiToken}
            onChange={(e) => setCloudflareForm((prev) => ({ ...prev, apiToken: e.target.value }))}
            placeholder="your-cloudflare-api-token"
            hint={<>Requires "Workers Scripts: Edit" permission. <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Get token →</a></>}
            type="password"
          />
          <Input
            label="Worker Name"
            value={cloudflareForm.projectName}
            onChange={(e) => setCloudflareForm((prev) => ({ ...prev, projectName: e.target.value }))}
            placeholder="my-relay"
            hint="Unique name for your Cloudflare Worker. Leave empty for auto-generated name."
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleCloudflareDeploy}
              disabled={!cloudflareForm.accountId.trim() || !cloudflareForm.apiToken.trim() || deploying}
            >
              {deploying ? "Deploying..." : "Deploy Worker"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeCloudflareModal} disabled={deploying}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showDenoModal}
        title="Deploy Deno Relay"
        onClose={closeDenoModal}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 p-3 flex flex-col gap-1.5">
            <p className="text-sm text-text-main font-medium">What is Deno Relay?</p>
            <p className="text-xs text-text-muted">
              Deploys a relay worker to Deno Deploy&apos;s global edge network. All AI provider requests are forwarded through Deno&apos;s edge, masking your real IP.
            </p>
            <ul className="text-xs text-text-muted list-disc pl-4 space-y-0.5">
              <li>Deno Deploy v2 runs on a high-performance global edge network</li>
              <li>Free tier: 1M requests & 100GiB outbound traffic per month</li>
              <li>No per-request CPU time limits (unlike Vercel/Cloudflare)</li>
              <li>Support up to 20 active apps & 50 custom domains</li>
              <li>Deploy multiple relays for maximum IP diversity</li>
            </ul>
            <div className="mt-2 pt-2 border-t border-black/10 dark:border-white/10 text-xs text-text-muted">
              <p className="font-medium text-text-main mb-1">How to generate API token:</p>
              <ol className="list-decimal pl-4 space-y-0.5">
                <li>Go to <b>console.deno.com</b></li>
                <li>Select your <b>Organization</b> → <b>Settings</b> → <b>Organization Tokens</b></li>
                <li>Create a <b>Organization Token</b> (prefix <b>ddo_</b>)</li>
              </ol>
            </div>
          </div>
          <Input
            label="Deno Deploy API Token"
            value={denoForm.denoToken}
            onChange={(e) => setDenoForm((prev) => ({ ...prev, denoToken: e.target.value }))}
            placeholder="ddo_xxxxxxxxxxxxxxxx"
            hint={<>Token is used once for deployment, not stored. Found in Organization Settings.</>}
            type="password"
          />
          <Input
            label="Organization Domain"
            value={denoForm.orgDomain}
            onChange={(e) => setDenoForm((prev) => ({ ...prev, orgDomain: e.target.value }))}
            placeholder="your-org.deno.net"
            hint="Organization's default domain. Your relay URL will be in the format: https://my-relay.your-org.deno.net"
          />
          <Input
            label="App Name"
            value={denoForm.projectName}
            onChange={(e) => setDenoForm((prev) => ({ ...prev, projectName: e.target.value }))}
            placeholder="deno-relay"
            hint="Unique app name. Leave empty for auto-generated name."
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleDenoDeploy}
              disabled={!denoForm.denoToken.trim() || !denoForm.orgDomain.trim() || deploying}
            >
              {deploying ? "Deploying..." : "Deploy Relay"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeDenoModal} disabled={deploying}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showNetlifyModal}
        title="Deploy Netlify Relay"
        onClose={closeNetlifyModal}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg bg-teal-500/5 border border-teal-500/10 p-3 flex flex-col gap-1.5">
            <p className="text-sm text-text-main font-medium">What is Netlify Relay?</p>
            <p className="text-xs text-text-muted">
              Deploys a serverless relay function to Netlify&apos;s global edge network. All AI provider requests are forwarded through Netlify&apos;s edge, masking your real IP.
            </p>
            <ul className="text-xs text-text-muted list-disc pl-4 space-y-0.5">
              <li>Runs on Netlify Functions with a 60-second execution limit and streaming support</li>
              <li>Free tier: 125,000 function invocations and 100GB bandwidth per month</li>
              <li>Relay URL format: https://your-site.netlify.app/.netlify/functions/relay</li>
              <li>Deploy multiple relays on different accounts for more IP diversity</li>
            </ul>
            <div className="mt-2 pt-2 border-t border-teal-500/10 text-xs text-text-muted">
              <p className="font-medium text-text-main mb-1">How to generate API token:</p>
              <ol className="list-decimal pl-4 space-y-0.5">
                <li>Go to <b>User Settings</b> → <b>Applications</b> → <b>Personal access tokens</b></li>
                <li>Select <b>New access token</b> and generate a token</li>
                <li>Copy the token — you won&apos;t see it again after leaving the page</li>
              </ol>
            </div>
          </div>
          <Input
            label="Netlify API Token"
            value={netlifyForm.netlifyToken}
            onChange={(e) => setNetlifyForm((prev) => ({ ...prev, netlifyToken: e.target.value }))}
            placeholder="nfp_xxxxxxxxxxxxxxxx"
            hint={<>Token is used once for deployment and not stored. <a href="https://app.netlify.com/user/applications#personal-access-tokens" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Get token →</a></>}
            type="password"
          />
          <Input
            label="Site Name"
            value={netlifyForm.projectName}
            onChange={(e) => setNetlifyForm((prev) => ({ ...prev, projectName: e.target.value }))}
            placeholder="netlify-relay"
            hint="Unique site name (lowercase letters, numbers, hyphens). Your relay URL will be https://site-name.netlify.app/.netlify/functions/relay"
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleNetlifyDeploy}
              disabled={!netlifyForm.netlifyToken.trim() || deploying}
            >
              {deploying ? "Deploying... (may take ~1 min)" : "Deploy"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeNetlifyModal} disabled={deploying}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showFormModal}
        title={editingProxyPool ? "Edit Proxy Pool" : "Add Proxy Pool"}
        onClose={closeFormModal}
      >
        <div className="flex flex-col gap-4">
          <Input
            label="Name"
            value={formData.name}
            onChange={(e) => setFormData((prev) => ({ ...prev, name: e.target.value }))}
            placeholder="Office Proxy"
          />
          <Input
            label="Proxy URL"
            value={formData.proxyUrl}
            onChange={(e) => setFormData((prev) => ({ ...prev, proxyUrl: e.target.value }))}
            placeholder="http://127.0.0.1:7897"
          />
          <Input
            label="No Proxy"
            value={formData.noProxy}
            onChange={(e) => setFormData((prev) => ({ ...prev, noProxy: e.target.value }))}
            placeholder="localhost,127.0.0.1,.internal"
            hint="Comma-separated hosts/domains to bypass proxy"
          />

          <div className="flex flex-col gap-3 rounded-lg border border-border/50 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-sm">Active</p>
              <p className="text-xs text-text-muted">Inactive pools are ignored by runtime resolution.</p>
            </div>
            <Toggle
              checked={formData.isActive === true}
              onChange={() => setFormData((prev) => ({ ...prev, isActive: !prev.isActive }))}
              disabled={saving}
            />
          </div>

          <div className="flex flex-col gap-3 rounded-lg border border-border/50 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-sm">Strict Proxy</p>
              <p className="text-xs text-text-muted">Fail request if proxy is unreachable instead of falling back to direct.</p>
            </div>
            <Toggle
              checked={formData.strictProxy === true}
              onChange={() => setFormData((prev) => ({ ...prev, strictProxy: !prev.strictProxy }))}
              disabled={saving}
            />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleSave}
              disabled={!formData.name.trim() || !formData.proxyUrl.trim() || saving}
            >
              {saving ? "Saving..." : "Save"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeFormModal} disabled={saving}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      {/* Confirm Modal */}
      <ConfirmModal
        isOpen={!!confirmState}
        onClose={() => setConfirmState(null)}
        onConfirm={confirmState?.onConfirm}
        title={confirmState?.title || "Confirm"}
        message={confirmState?.message}
        variant="danger"
      />
    </div>
  );
}
