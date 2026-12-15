"use client";

import { useState, useEffect } from "react";
import { Card, Input, Badge } from "@/shared/components";
import { APP_CONFIG } from "@/shared/constants/config";
import { CHANGELOG_ENTRIES, CHANGELOG_STORAGE_KEY } from "@/shared/constants/changelog";

const TYPE_META = {
  new: { label: "NEW", variant: "success" },
  fix: { label: "FIX", variant: "warning" },
  security: { label: "SECURITY", variant: "error" },
  perf: { label: "PERF", variant: "info" },
};

export default function ChangelogPage() {
  const [typeFilter, setTypeFilter] = useState("all");
  const [search, setSearch] = useState("");

  useEffect(() => {
    try {
      if (typeof window !== "undefined" && APP_CONFIG.version) {
        window.localStorage.setItem(CHANGELOG_STORAGE_KEY, APP_CONFIG.version);
      }
    } catch {}
  }, []);

  const q = search.trim().toLowerCase();

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">Changelog</h1>
            <Badge variant="info">v{APP_CONFIG.version}</Badge>
          </div>
          <p className="text-sm text-text-muted">
            Version-by-version history of new features, bug fixes, security patches, and performance updates.
          </p>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          placeholder="Search updates, fixes, features..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="flex-1 min-w-[220px]"
          inputClassName="h-9 py-0 text-sm"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: "all", label: "All" },
            { id: "new", label: "New" },
            { id: "fix", label: "Fix" },
            { id: "security", label: "Security" },
            { id: "perf", label: "Perf" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setTypeFilter(tab.id)}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                typeFilter === tab.id
                  ? "bg-primary text-white"
                  : "bg-black/5 text-text-muted hover:text-text-main dark:bg-white/10"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Version Timeline */}
      <div className="flex flex-col gap-4">
        {CHANGELOG_ENTRIES.map((release, idx) => {
          const filteredChanges = (release.changes || []).filter((c) => {
            if (typeFilter !== "all" && c.type !== typeFilter) return false;
            if (q && !c.text.toLowerCase().includes(q) && !release.version.toLowerCase().includes(q) && !(release.title || "").toLowerCase().includes(q)) {
              return false;
            }
            return true;
          });

          if (filteredChanges.length === 0) return null;

          const isCurrent = release.version === APP_CONFIG.version || idx === 0;

          return (
            <Card key={release.version} className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/5 pb-3 dark:border-white/10">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-base font-bold text-text-main">
                    v{release.version}
                  </span>
                  {isCurrent && <Badge variant="success">Current</Badge>}
                  {release.title && (
                    <span className="text-sm font-semibold text-text-main">
                      — {release.title}
                    </span>
                  )}
                </div>
                <span className="text-xs font-mono text-text-muted">{release.date}</span>
              </div>

              {release.summary && (
                <p className="text-xs text-text-muted leading-relaxed">{release.summary}</p>
              )}

              <ul className="flex flex-col gap-2">
                {filteredChanges.map((item, i) => {
                  const meta = TYPE_META[item.type] || { label: String(item.type || "INFO").toUpperCase(), variant: "default" };
                  return (
                    <li key={`${release.version}-${i}`} className="flex items-start gap-2.5 text-xs sm:text-sm">
                      <span className="mt-0.5 shrink-0">
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                      </span>
                      <span className="text-text-main leading-relaxed">{item.text}</span>
                    </li>
                  );
                })}
              </ul>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
