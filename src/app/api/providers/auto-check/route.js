import { NextResponse } from "next/server";
import { runConnectionAutoCheck, getConnectionAutoCheckStatus } from "@/lib/network/connectionAutoCheck.js";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(getConnectionAutoCheckStatus());
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const provider = typeof body?.provider === "string" && body.provider.trim() ? body.provider.trim() : null;
    if (!getConnectionAutoCheckStatus().running) {
      void runConnectionAutoCheck({ provider }).catch((err) =>
        console.warn("[AutoCheck] Manual run failed:", err?.message || err)
      );
    }
    return NextResponse.json({ ok: true, started: true, status: getConnectionAutoCheckStatus() });
  } catch (error) {
    return NextResponse.json({ error: error.message || "Failed to start auto-check" }, { status: 500 });
  }
}
