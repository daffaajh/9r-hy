import { NextResponse } from "next/server";
import fs from "node:fs";
import { getSyncState, syncModelCatalog } from "@/lib/modelCatalog/sync.js";
import { CATALOG_FILE } from "open-sse/providers/catalogOverride.js";

// GET /api/models/sync - Get sync status summary for dashboard
export async function GET() {
  const state = getSyncState();
  
  let catalogInfo = null;
  let stats = null;
  
  try {
    const parsed = JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8"));
    const fileStats = fs.statSync(CATALOG_FILE);
    
    catalogInfo = {
      lastSync: parsed.syncedAt ? new Date(parsed.syncedAt).toISOString() : null,
      totalModels: Object.keys(parsed.models || {}).length,
      totalProviders: Object.keys(parsed.providers || {}).length,
      totalPrices: Object.keys(parsed.prices || {}).length,
      fileSize: fileStats.size,
      fileModified: fileStats.mtimeMs,
    };
    
    // Context window distribution
    if (parsed._stats?.modelsByContextRange) {
      stats = {
        modelsByContextRange: parsed._stats.modelsByContextRange,
        totalUpstreamModels: parsed._stats.totalUpstreamModels,
        totalUpstreamProviders: parsed._stats.totalUpstreamProviders,
      };
    }
  } catch {
    // Catalog file doesn't exist or is invalid
    catalogInfo = null;
    stats = null;
  }
  
  return NextResponse.json({
    status: state.running ? "syncing" : (state.lastError ? "error" : "ready"),
    running: state.running,
    lastSync: state.lastSync ? new Date(state.lastSync).toISOString() : null,
    lastError: state.lastError,
    lastResult: state.lastResult,
    catalog: catalogInfo,
    stats,
    interval: {
      ms: state.intervalMs,
      hours: Math.round(state.intervalMs / (60 * 60 * 1000)),
    },
  });
}

// POST /api/models/sync - Trigger manual sync
export async function POST() {
  const state = getSyncState();
  
  // Check if already running
  if (state.running) {
    return NextResponse.json({ 
      error: "Sync already in progress",
      status: "syncing",
    }, { status: 409 });
  }
  
  const result = await syncModelCatalog();
  
  if (!result) {
    const errorState = getSyncState();
    return NextResponse.json({ 
      error: errorState.lastError || "Sync failed",
      status: "error",
    }, { status: 500 });
  }
  
  // Return detailed result
  return NextResponse.json({
    success: true,
    status: result.status,
    syncedAt: new Date().toISOString(),
    summary: {
      models: result.models,
      providers: result.providers,
      removed: result.removed || 0,
      bytes: result.bytes,
    },
    deprecatedModels: result.deprecatedModels || [],
    stats: result.stats || null,
  });
}
