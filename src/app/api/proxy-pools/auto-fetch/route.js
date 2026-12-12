import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import { runAutoHttpProxyCycle } from "@/lib/network/autoHttpProxy";

export const dynamic = "force-dynamic";

// GET /api/proxy-pools/auto-fetch - Get Auto HTTP Proxy (2-day + failover) status
export async function GET() {
  try {
    const settings = await getSettings();
    return NextResponse.json({
      enabled: Boolean(settings?.autoHttpProxyEnabled),
      lastRunAt: settings?.autoHttpProxyLastRunAt || null,
    });
  } catch (error) {
    console.log("Error reading auto HTTP proxy settings:", error);
    return NextResponse.json({ error: "Failed to read settings" }, { status: 500 });
  }
}

// POST /api/proxy-pools/auto-fetch - Toggle 2-day auto-rotation or run immediately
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
        targetCount: body?.limit || 3,
        maxCandidates: body?.maxCandidates || 60,
      });
      return NextResponse.json({ ...cycle, enabled: true });
    }

    const cycle = await runAutoHttpProxyCycle({
      forceRotate: Boolean(body?.forceRotate),
      targetCount: body?.limit || 3,
      maxCandidates: body?.maxCandidates || 60,
    });

    if (!cycle.ok && cycle.added === 0) {
      return NextResponse.json(
        { ...cycle, error: "No active HTTP proxy found from public sources" },
        { status: 502 }
      );
    }

    return NextResponse.json(cycle);
  } catch (error) {
    console.log("Error in auto HTTP proxy route:", error);
    return NextResponse.json({ error: "Failed to run auto HTTP proxy" }, { status: 500 });
  }
}
