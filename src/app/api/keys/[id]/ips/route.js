import { NextResponse } from "next/server";
import { getApiKeyById } from "@/lib/localDb";
import {
  getApiKeyIpActivities,
  setApiKeyIpBlocked,
  deleteApiKeyIpActivity,
} from "@/lib/db/index.js";

export const dynamic = "force-dynamic";

// GET /api/keys/[id]/ips - List IP activity & block status for an API key
export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const key = await getApiKeyById(id);
    if (!key) return NextResponse.json({ error: "Key not found" }, { status: 404 });
    const ips = await getApiKeyIpActivities(id);
    return NextResponse.json({ ips });
  } catch (error) {
    return NextResponse.json({ error: error.message || "Failed to fetch IP activity" }, { status: 500 });
  }
}

// POST /api/keys/[id]/ips - Block or unblock an IP for this API key
export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const key = await getApiKeyById(id);
    if (!key) return NextResponse.json({ error: "Key not found" }, { status: 404 });

    const body = await request.json().catch(() => ({}));
    const ip = String(body.ip || "").trim();
    if (!ip || ip.length > 100) {
      return NextResponse.json({ error: "Valid IP address is required" }, { status: 400 });
    }
    const blocked = body.blocked !== false;
    const ips = await setApiKeyIpBlocked(id, ip, blocked);
    return NextResponse.json({ ok: true, ips });
  } catch (error) {
    return NextResponse.json({ error: error.message || "Failed to update IP block status" }, { status: 500 });
  }
}

// DELETE /api/keys/[id]/ips?ip=... - Remove an IP activity record
export async function DELETE(request, { params }) {
  try {
    const { id } = await params;
    const key = await getApiKeyById(id);
    if (!key) return NextResponse.json({ error: "Key not found" }, { status: 404 });

    const ip = new URL(request.url).searchParams.get("ip") || "";
    if (!ip.trim()) {
      return NextResponse.json({ error: "ip query parameter is required" }, { status: 400 });
    }
    await deleteApiKeyIpActivity(id, ip.trim());
    const ips = await getApiKeyIpActivities(id);
    return NextResponse.json({ ok: true, ips });
  } catch (error) {
    return NextResponse.json({ error: error.message || "Failed to delete IP record" }, { status: 500 });
  }
}
