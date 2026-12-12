import { NextResponse } from "next/server";
import { getUsageStats } from "@/lib/usageDb";
import { buildModelsList } from "@/app/api/v1/models/route";

const VALID_PERIODS = new Set(["today", "24h", "7d", "30d", "60d", "all"]);

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const period = searchParams.get("period") || "7d";

    if (!VALID_PERIODS.has(period)) {
      return NextResponse.json({ error: "Invalid period" }, { status: 400 });
    }

    const [stats, availableModels] = await Promise.all([
      getUsageStats(period),
      buildModelsList(["llm"], { skipDynamicFetch: true }).catch(() => []),
    ]);
    const totalModels = Array.isArray(availableModels) ? availableModels.length : 0;
    const totalModelsUsed = stats?.byModel ? Object.keys(stats.byModel).length : 0;
    return NextResponse.json({ ...stats, totalModels, totalModelsUsed });
  } catch (error) {
    console.error("[API] Failed to get usage stats:", error);
    return NextResponse.json({ error: "Failed to fetch usage stats" }, { status: 500 });
  }
}
