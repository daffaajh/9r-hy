import { NextResponse } from "next/server";
import { updateProviderConnection } from "@/lib/localDb";
import { testSingleConnection } from "./testUtils.js";
import { isStrictProxyFailure, healDeadProxyForConnection } from "@/lib/network/autoHttpProxy.js";
import { isPermanentAccountFailure } from "@/lib/network/connectionAutoCheck.js";

// POST /api/providers/[id]/test - Test connection (with automatic dead-proxy self-healing & dead-account auto-disable)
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

    let autoDisabled = false;
    if (!result.valid && isPermanentAccountFailure(result.error)) {
      await updateProviderConnection(id, {
        isActive: false,
        testStatus: "unavailable",
        lastError: String(result.error || "Account unavailable").slice(0, 240),
      }).catch(() => {});
      autoDisabled = true;
    }

    return NextResponse.json({
      valid: result.valid,
      error: result.error,
      refreshed: result.refreshed || false,
      proxyHealed,
      newProxyUrl,
      autoDisabled,
    });
  } catch (error) {
    console.log("Error testing connection:", error);
    return NextResponse.json({ error: "Test failed" }, { status: 500 });
  }
}
