import { NextResponse } from "next/server";
import { testSingleConnection } from "./testUtils.js";
import { isStrictProxyFailure, healDeadProxyForConnection } from "@/lib/network/autoHttpProxy.js";

// POST /api/providers/[id]/test - Test connection (with automatic dead-proxy self-healing)
export async function POST(request, { params }) {
  try {
    const { id } = await params;
    let result = await testSingleConnection(id);

    if (result.error === "Connection not found") {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }

    let proxyHealed = false;
    let newProxyUrl = null;
    let healAttempts = 0;
    while (!result.valid && isStrictProxyFailure(502, result.error) && healAttempts < 3) {
      healAttempts += 1;
      const healed = await healDeadProxyForConnection(id, { reason: result.error }).catch(() => null);
      if (!healed?.replaced) break;
      proxyHealed = true;
      newProxyUrl = healed.newProxyUrl || null;
      // Re-test with the newly assigned live proxy
      result = await testSingleConnection(id);
    }

    return NextResponse.json({
      valid: result.valid,
      error: result.error,
      refreshed: result.refreshed || false,
      proxyHealed,
      newProxyUrl,
    });
  } catch (error) {
    console.log("Error testing connection:", error);
    return NextResponse.json({ error: "Test failed" }, { status: 500 });
  }
}
