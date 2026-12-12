import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import { farmProxies, getFarmProgress, runAutoHttpProxyCycle } from "@/lib/network/autoHttpProxy";

export const dynamic = "force-dynamic";

// GET /api/proxy-pools/auto-fetch - Get Auto HTTP Proxy status + live farm progress
export async function GET() {
  try {
    const settings = await getSettings();
    return NextResponse.json({
      enabled: Boolean(settings?.autoHttpProxyEnabled),
      lastRunAt: settings?.autoHttpProxyLastRunAt || null,
      farm: getFarmProgress(),
    });
  } catch (error) {
    console.log("Error reading auto HTTP proxy settings:", error);
    return NextResponse.json({ error: "Failed to read settings" }, { status: 500 });
  }
}

// POST /api/proxy-pools/auto-fetch - Toggle 2-day auto-farm, farm proxies, or run 1:1 cycle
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
