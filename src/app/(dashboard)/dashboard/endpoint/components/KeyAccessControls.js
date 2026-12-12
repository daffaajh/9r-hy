"use client";

// Per-API-key access control on the Endpoint page & Create/Edit Key modals.
// "Restrict access" toggle per key; when on, the key may call only the listed
// providers (`<provider>/*`), combos, or specific models, shown as removable badges.
import { useState, useMemo } from "react";
import PropTypes from "prop-types";
import { Toggle, ModelSelectModal, Modal, Button, Input } from "@/shared/components";
import { AI_PROVIDERS, FREE_PROVIDERS } from "@/shared/constants/providers";

function isProviderEntry(entry) {
  const s = String(entry || "").trim();
  return s.endsWith("/*") || s.toLowerCase().startsWith("provider:");
}

function providerIdFromEntry(entry) {
  const s = String(entry || "").trim();
  if (s.endsWith("/*")) return s.slice(0, -2).trim();
  if (s.toLowerCase().startsWith("provider:")) return s.slice(9).trim();
  return s;
}

export default function KeyAccessControls({
  apiKey,
  onChange,
  onRequestRestrict = null,
  inline = false,
  label = "Restrict access (Custom Provider / Model)",
}) {
  const access = apiKey.access || { restricted: false, allow: [] };
  const [pickerOpen, setPickerOpen] = useState(false);
  const [providerPickerOpen, setProviderPickerOpen] = useState(false);
  const [providerSearch, setProviderSearch] = useState("");
  const [activeProviders, setActiveProviders] = useState([]);
  const [providerNodes, setProviderNodes] = useState([]);
  const [modelAliases, setModelAliases] = useState({});
  const [loadingProviders, setLoadingProviders] = useState(false);

  const loadPickerData = async () => {
    setLoadingProviders(true);
    try {
      const [providersRes, nodesRes, aliasRes] = await Promise.all([
        fetch("/api/providers", { cache: "no-store" }),
        fetch("/api/provider-nodes", { cache: "no-store" }),
        fetch("/api/models/alias", { cache: "no-store" }),
      ]);
      if (providersRes.ok) setActiveProviders((await providersRes.json()).connections || []);
      if (nodesRes.ok) setProviderNodes((await nodesRes.json()).nodes || []);
      if (aliasRes.ok) setModelAliases((await aliasRes.json()).aliases || {});
    } catch (error) {
      console.log("Error loading picker data:", error);
    } finally {
      setLoadingProviders(false);
    }
  };

  const openModelPicker = async () => {
    setPickerOpen(true);
    await loadPickerData();
  };

  const openProviderPicker = async () => {
    setProviderSearch("");
    setProviderPickerOpen(true);
    await loadPickerData();
  };

  const providerOptions = useMemo(() => {
    const map = new Map();
    const nodeById = new Map((providerNodes || []).map((n) => [n.id, n]));

    // Active connections grouped by provider
    for (const conn of activeProviders || []) {
      if (conn.isActive === false) continue;
      const pid = conn.provider;
      if (!pid) continue;
      const node = nodeById.get(pid);
      const info = AI_PROVIDERS[pid];
      const existing = map.get(pid);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(pid, {
          id: pid,
          entry: `${pid}/*`,
          name: node?.name || info?.name || pid,
          subtitle: node?.prefix ? `prefix: ${node.prefix}` : (info?.alias ? `alias: ${info.alias}` : pid),
          count: 1,
        });
      }
    }

    // Free no-auth providers (e.g. opencode)
    for (const [pid, info] of Object.entries(FREE_PROVIDERS || {})) {
      if (!info?.noAuth || map.has(pid)) continue;
      map.set(pid, {
        id: pid,
        entry: `${pid}/*`,
        name: info.name || pid,
        subtitle: "Free (no-auth)",
        count: 0,
      });
    }

    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [activeProviders, providerNodes]);

  const filteredProviderOptions = useMemo(() => {
    const q = providerSearch.trim().toLowerCase();
    if (!q) return providerOptions;
    return providerOptions.filter(
      (p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || p.subtitle.toLowerCase().includes(q)
    );
  }, [providerOptions, providerSearch]);

  const setAllow = (allow) => onChange({ restricted: true, allow });
  const addEntry = (value) => {
    if (value && !access.allow.some((e) => e.toLowerCase() === value.toLowerCase())) {
      setAllow([...access.allow, value]);
    }
  };
  const remove = (value) => setAllow(access.allow.filter((e) => e !== value));
  const addModel = (model) => addEntry(model?.value);

  const toggleProvider = (entry) => {
    const existing = access.allow.find((e) => e.toLowerCase() === entry.toLowerCase());
    if (existing) remove(existing);
    else addEntry(entry);
  };

  return (
    <div className={inline ? "" : "mt-1"} data-testid="key-access">
      <Toggle
        size="sm"
        checked={access.restricted}
        label={label}
        onChange={(checked) => {
          if (checked) {
            if (onRequestRestrict) onRequestRestrict();
            else onChange({ restricted: true, allow: access.allow });
          } else {
            onChange({ restricted: false, allow: access.allow });
          }
        }}
      />
      {access.restricted && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {access.allow.length === 0 && (
            <span className="text-xs text-orange-500">
              No providers or models selected — this key cannot call any model yet.
            </span>
          )}
          {access.allow.map((entry) => {
            const isProv = isProviderEntry(entry);
            return (
              <span
                key={entry}
                className={`flex items-center gap-1 rounded-xl border px-2 py-0.5 font-mono text-xs text-text-main ${
                  isProv
                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-brand-500/30 bg-brand-500/10"
                }`}
              >
                {isProv && (
                  <span className="material-symbols-outlined leading-none" style={{ fontSize: "12px" }}>dns</span>
                )}
                {isProv ? `Provider: ${providerIdFromEntry(entry)}` : entry}
                <button
                  type="button"
                  onClick={() => remove(entry)}
                  className="rounded text-text-muted hover:text-red-500"
                  title={`Remove ${entry}`}
                  aria-label={`Remove ${entry}`}
                >
                  <span className="material-symbols-outlined leading-none" style={{ fontSize: "12px" }}>close</span>
                </button>
              </span>
            );
          })}
          <button
            type="button"
            onClick={openProviderPicker}
            className="flex items-center gap-0.5 rounded-xl border border-dashed border-emerald-500/40 px-2 py-0.5 text-xs font-medium text-emerald-600 hover:border-emerald-500 dark:text-emerald-400"
          >
            <span className="material-symbols-outlined leading-none" style={{ fontSize: "14px" }}>dns</span>
            Select Provider
          </button>
          <button
            type="button"
            onClick={openModelPicker}
            className="flex items-center gap-0.5 rounded-xl border border-dashed border-black/15 px-2 py-0.5 text-xs font-medium text-primary hover:border-brand-500/60 dark:border-white/15"
          >
            <span className="material-symbols-outlined leading-none" style={{ fontSize: "14px" }}>add</span>
            Select Model / Combo
          </button>
        </div>
      )}

      {providerPickerOpen && (
        <Modal
          isOpen={providerPickerOpen}
          title={`Select Allowed Providers${apiKey.name ? ` — "${apiKey.name}"` : ""}`}
          onClose={() => setProviderPickerOpen(false)}
        >
          <div className="flex flex-col gap-3">
            <Input
              placeholder="Search provider..."
              value={providerSearch}
              onChange={(e) => setProviderSearch(e.target.value)}
            />
            <div className="max-h-72 overflow-y-auto flex flex-col gap-1.5 pr-1">
              {loadingProviders && providerOptions.length === 0 ? (
                <p className="py-6 text-center text-xs text-text-muted">Loading active providers...</p>
              ) : filteredProviderOptions.length === 0 ? (
                <p className="py-6 text-center text-xs text-text-muted">No matching active providers found.</p>
              ) : (
                filteredProviderOptions.map((prov) => {
                  const selected = access.allow.some((e) => e.toLowerCase() === prov.entry.toLowerCase());
                  return (
                    <button
                      key={prov.id}
                      type="button"
                      onClick={() => toggleProvider(prov.entry)}
                      className={`flex items-center justify-between rounded-xl border px-3 py-2 text-left transition-colors ${
                        selected
                          ? "border-emerald-500/50 bg-emerald-500/10"
                          : "border-black/10 hover:bg-black/5 dark:border-white/10 dark:hover:bg-white/5"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-text-main truncate">{prov.name}</div>
                        <div className="text-xs font-mono text-text-muted truncate">
                          {prov.id} {prov.count > 0 ? `• ${prov.count} active key(s)` : `• ${prov.subtitle}`}
                        </div>
                      </div>
                      <span className={`material-symbols-outlined text-[20px] ${selected ? "text-emerald-500" : "text-text-muted/40"}`}>
                        {selected ? "check_box" : "check_box_outline_blank"}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
            <div className="flex justify-end pt-1">
              <Button size="sm" onClick={() => setProviderPickerOpen(false)}>
                Done
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {pickerOpen && (
        <ModelSelectModal
          isOpen={pickerOpen}
          onClose={() => setPickerOpen(false)}
          onSelect={addModel}
          onDeselect={(model) => remove(access.allow.find((e) => e.toLowerCase() === String(model?.value).toLowerCase()))}
          activeProviders={activeProviders}
          modelAliases={modelAliases}
          title={`Allowed Models${apiKey.name ? ` for "${apiKey.name}"` : ""}`}
          addedModelValues={access.allow}
          closeOnSelect={false}
        />
      )}
    </div>
  );
}

KeyAccessControls.propTypes = {
  apiKey: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    access: PropTypes.shape({ restricted: PropTypes.bool, allow: PropTypes.arrayOf(PropTypes.string) }),
  }).isRequired,
  onChange: PropTypes.func.isRequired,
  onRequestRestrict: PropTypes.func,
  inline: PropTypes.bool,
  label: PropTypes.string,
};
