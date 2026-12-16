import { NextResponse } from "next/server";
import { getApiKeys } from "@/lib/localDb";

export const dynamic = "force-dynamic";

// GET /api/keys/default - Get first active API key for playground auto-auth
export async function GET() {
  try {
    const keys = await getApiKeys();
    // Find first active key (not expired, isActive=true)
    const activeKey = keys.find(k => k.isActive);
    
    if (!activeKey) {
      return NextResponse.json({ error: "No active API key found" }, { status: 404 });
    }
    
    // Only return the key value, not other sensitive data
    return NextResponse.json({ key: activeKey.key });
  } catch (error) {
    console.log("Error fetching default key:", error);
    return NextResponse.json({ error: "Failed to fetch default key" }, { status: 500 });
  }
}
