import { NextResponse } from "next/server";
import { getProviderConnections, getSettings, updateSettings, getProxyPools, updateProxyPool, deleteProxyPool } from "@/lib/localDb";
import {
  applyActiveProxiesOneToOne,
  BUILTIN_SOURCE_COUNT,
  farmProxies,
  getApplyGreenProgress,
  getFarmProgress,
  moveProxiesToConnections,
  runAutoHttpProxyCycle,
  unbindProxiesFromConnections,
  startAutoFarmScheduler,
  getAutoFarmProgress,
  revalidateAndFarm,
} from "@/lib/network/autoHttpProxy";

export const dynamic = "force-dynamic";

function isValidHttpUrl(str) {
  try {
    const u = new URL(String(str || "").trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

// GET /api/proxy-pools/auto-fetch - Get Auto HTTP Proxy status, custom sources, connections, and live farm progress
export async function GET() {
  try {
    const [settings, connections] = await Promise.all([
      getSettings(),
      getProviderConnections().catch(() => []),
    ]);
    const activeConns = connections
      .filter((c) => c.isActive !== false)
      .map((c) => ({
        id: c.id,
        provider: c.provider,
        name: c.name || c.email || c.id.slice(0, 8),
        authType: c.authType || "apikey",
        proxyPoolId: c?.providerSpecificData?.proxyPoolId || null,
      }));

    return NextResponse.json({
      enabled: Boolean(settings?.autoHttpProxyEnabled),
      lastRunAt: settings?.autoHttpProxyLastRunAt || null,
      builtinSourcesCount: BUILTIN_SOURCE_COUNT,
      customSources: Array.isArray(settings?.customProxySources) ? settings.customProxySources : [],
      connections: activeConns,
      farm: getFarmProgress(),
      applyProgress: getApplyGreenProgress(),
      autoFarm: getAutoFarmProgress(),
      autoFarmEnabled: Boolean(settings?.autoFarmEnabled),
      autoFarmIntervalHours: Number(settings?.autoFarmIntervalHours) || 1,
      autoFarmMaxProxies: Number(settings?.autoFarmMaxProxies) || 500,
      autoFarmLastRunAt: settings?.autoFarmLastRunAt || null,
      autoFarmNextRunAt: settings?.autoFarmNextRunAt || null,
    });
  } catch (error) {
    console.log("Error reading auto HTTP proxy settings:", error);
    return NextResponse.json({ error: "Failed to read settings" }, { status: 500 });
  }
}

// POST /api/proxy-pools/auto-fetch - Start background farm/rotate, apply green 1:1, unbind, or manage custom sources
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));

    if (body?.action === "toggle") {
      const enabled = Boolean(body.enabled);
      await updateSettings({ autoHttpProxyEnabled: enabled });

      if (!enabled) {
        return NextResponse.json({ ok: true, enabled: false });
      }

      if (!getFarmProgress().running) {
        void runAutoHttpProxyCycle({
          forceRotate: false,
          extraStandby: Number(body?.extraStandby ?? 3),
          maxCandidates: Number(body?.maxCandidates ?? 120),
        }).catch((err) => console.warn("[AutoHttpProxy] Background toggle cycle failed:", err?.message || err));
      }
      return NextResponse.json({ ok: true, enabled: true, started: true, farm: getFarmProgress() });
    }

    if (body?.action === "farm") {
      if (!getFarmProgress().running) {
        void farmProxies({
          targetCount: Number(body?.limit ?? 8),
          maxCandidates: Number(body?.maxCandidates ?? 100),
        }).catch((err) => console.warn("[AutoHttpProxy] Background farm failed:", err?.message || err));
      }
      return NextResponse.json({ ok: true, started: true, farm: getFarmProgress() });
    }

    if (body?.action === "bulk-source") {
      const url = typeof body?.url === "string" ? body.url.trim() : "";
      if (!isValidHttpUrl(url)) {
        return NextResponse.json({ error: "Valid http:// or https:// source URL is required" }, { status: 400 });
      }
      const type = ["auto", "text", "html", "geonode"].includes(body?.type) ? body.type : "auto";
      if (!getFarmProgress().running) {
        void farmProxies({
          targetCount: Number(body?.limit ?? 15),
          maxCandidates: Number(body?.maxCandidates ?? 150),
          onlySources: [{ url, type }],
        }).catch((err) => console.warn("[AutoHttpProxy] Bulk source farm failed:", err?.message || err));
      }
      return NextResponse.json({ ok: true, started: true, farm: getFarmProgress() });
    }

    if (body?.action === "apply-green") {
      if (!getApplyGreenProgress().running) {
        void applyActiveProxiesOneToOne({
          proxyIds: Array.isArray(body?.proxyIds) ? body.proxyIds : null,
          connectionIds: Array.isArray(body?.connectionIds) ? body.connectionIds : null,
          providers: Array.isArray(body?.providers) ? body.providers : null,
          onlyMissing: body?.onlyMissing === true,
        }).catch((err) => console.warn("[AutoHttpProxy] Background apply-green failed:", err?.message || err));
      }
      return NextResponse.json({
        ok: true,
        started: true,
        applyProgress: getApplyGreenProgress(),
      });
    }

    if (body?.action === "move") {
      const result = await moveProxiesToConnections({
        proxyIds: Array.isArray(body?.proxyIds) ? body.proxyIds : [],
        connectionIds: Array.isArray(body?.connectionIds) ? body.connectionIds : [],
      });
      return NextResponse.json(result, { status: result.ok ? 200 : 400 });
    }

    if (body?.action === "unbind") {
      const result = await unbindProxiesFromConnections({
        proxyIds: body?.proxyIds === "all" || Array.isArray(body?.proxyIds) ? body.proxyIds : "all",
      });
      return NextResponse.json(result);
    }

    if (body?.action === "add-source") {
      const url = typeof body?.url === "string" ? body.url.trim() : "";
      if (!isValidHttpUrl(url)) {
        return NextResponse.json({ error: "Valid http:// or https:// URL is required" }, { status: 400 });
      }
      const settings = await getSettings();
      const existing = Array.isArray(settings?.customProxySources) ? settings.customProxySources : [];
      if (existing.some((s) => s.url === url)) {
        return NextResponse.json({ error: "Source URL already exists" }, { status: 400 });
      }
      const next = [
        ...existing,
        {
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          url,
          type: body?.type === "html" || body?.type === "text" || body?.type === "geonode" ? body.type : "auto",
          createdAt: new Date().toISOString(),
        },
      ];
      await updateSettings({ customProxySources: next });
      return NextResponse.json({ ok: true, customSources: next });
    }

    if (body?.action === "delete-source") {
      const id = body?.id;
      const url = body?.url;
      const settings = await getSettings();
      const existing = Array.isArray(settings?.customProxySources) ? settings.customProxySources : [];
      const next = existing.filter((s) => (id ? s.id !== id : s.url !== url));
      await updateSettings({ customProxySources: next });
      return NextResponse.json({ ok: true, customSources: next });
    }

    // Auto Farm toggle and configuration
    if (body?.action === "auto-farm-toggle") {
      const enabled = Boolean(body.enabled);
      const intervalHours = Math.max(1, Math.min(24, Number(body?.intervalHours) || 1));
      const maxProxies = Math.max(100, Math.min(10000, Number(body?.maxProxies) || 500));

      await updateSettings({
        autoFarmEnabled: enabled,
        autoFarmIntervalHours: intervalHours,
        autoFarmMaxProxies: maxProxies,
      });

      if (enabled) {
        startAutoFarmScheduler();
        // Run immediately if not already running
        if (!getAutoFarmProgress().running) {
          void revalidateAndFarm().catch((err) =>
            console.warn("[AutoFarm] Initial farm failed:", err?.message || err)
          );
        }
      }

      return NextResponse.json({
        ok: true,
        enabled,
        intervalHours,
        maxProxies,
        autoFarm: getAutoFarmProgress(),
      });
    }

    // Manual trigger for auto farm cycle
    if (body?.action === "auto-farm-run") {
      if (getAutoFarmProgress().running) {
        return NextResponse.json({ ok: false, error: "Auto farm already running", autoFarm: getAutoFarmProgress() });
      }
      void revalidateAndFarm().catch((err) =>
        console.warn("[AutoFarm] Manual farm failed:", err?.message || err)
      );
      return NextResponse.json({ ok: true, started: true, autoFarm: getAutoFarmProgress() });
    }

    // Get auto farm status
    if (body?.action === "auto-farm-status") {
      const settings = await getSettings();
      return NextResponse.json({
        ok: true,
        autoFarm: getAutoFarmProgress(),
        autoFarmEnabled: Boolean(settings?.autoFarmEnabled),
        autoFarmIntervalHours: Number(settings?.autoFarmIntervalHours) || 1,
        autoFarmMaxProxies: Number(settings?.autoFarmMaxProxies) || 500,
        autoFarmLastRunAt: settings?.autoFarmLastRunAt || null,
        autoFarmNextRunAt: settings?.autoFarmNextRunAt || null,
      });
    }

    if (!getFarmProgress().running) {
      void runAutoHttpProxyCycle({
        forceRotate: Boolean(body?.forceRotate),
        extraStandby: Number(body?.extraStandby ?? 3),
        maxCandidates: Number(body?.maxCandidates ?? 120),
      }).catch((err) => console.warn("[AutoHttpProxy] Background rotate failed:", err?.message || err));
    }

    return NextResponse.json({ ok: true, started: true, farm: getFarmProgress() });
  } catch (error) {
    console.log("Error in auto HTTP proxy route:", error);
    return NextResponse.json({ error: "Failed to run auto HTTP proxy" }, { status: 500 });
  }
}
