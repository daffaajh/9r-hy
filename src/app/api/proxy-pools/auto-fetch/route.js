import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import {
  applyActiveProxiesOneToOne,
  BUILTIN_SOURCE_COUNT,
  farmProxies,
  getFarmProgress,
  runAutoHttpProxyCycle,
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

// GET /api/proxy-pools/auto-fetch - Get Auto HTTP Proxy status, custom sources, and live farm progress
export async function GET() {
  try {
    const settings = await getSettings();
    return NextResponse.json({
      enabled: Boolean(settings?.autoHttpProxyEnabled),
      lastRunAt: settings?.autoHttpProxyLastRunAt || null,
      builtinSourcesCount: BUILTIN_SOURCE_COUNT,
      customSources: Array.isArray(settings?.customProxySources) ? settings.customProxySources : [],
      farm: getFarmProgress(),
    });
  } catch (error) {
    console.log("Error reading auto HTTP proxy settings:", error);
    return NextResponse.json({ error: "Failed to read settings" }, { status: 500 });
  }
}

// POST /api/proxy-pools/auto-fetch - Toggle 2-day auto-farm, farm proxies, apply green 1:1, or manage custom sources
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));

    if (body?.action === "toggle") {
      const enabled = Boolean(body.enabled);
      await updateSettings({ autoHttpProxyEnabled: enabled });

      if (!enabled) {
        return NextResponse.json({ ok: true, enabled: false });
      }

      const cycle = await runAutoHttpProxyCycle({
        forceRotate: false,
        extraStandby: Number(body?.extraStandby ?? 3),
        maxCandidates: Number(body?.maxCandidates ?? 120),
      });
      return NextResponse.json({ ...cycle, enabled: true });
    }

    if (body?.action === "farm") {
      const result = await farmProxies({
        targetCount: Number(body?.limit ?? 8),
        maxCandidates: Number(body?.maxCandidates ?? 100),
      });
      return NextResponse.json(result);
    }

    if (body?.action === "apply-green") {
      const result = await applyActiveProxiesOneToOne({
        proxyIds: Array.isArray(body?.proxyIds) ? body.proxyIds : null,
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

    const cycle = await runAutoHttpProxyCycle({
      forceRotate: Boolean(body?.forceRotate),
      extraStandby: Number(body?.extraStandby ?? 3),
      maxCandidates: Number(body?.maxCandidates ?? 120),
    });

    return NextResponse.json(cycle);
  } catch (error) {
    console.log("Error in auto HTTP proxy route:", error);
    return NextResponse.json({ error: "Failed to run auto HTTP proxy" }, { status: 500 });
  }
}
