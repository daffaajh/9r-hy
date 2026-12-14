import { NextResponse } from "next/server";
import { getApiKeys, createApiKey } from "@/lib/localDb";
import {
  getApiKeyPeriodUsage,
  getAllApiKeysUsageStats,
  getAllApiKeysIpSummary,
  getAllApiKeysDailySpend,
  getApiKeySpamSummary,
} from "@/lib/db/index.js";
import { getConsistentMachineId } from "@/shared/utils/machineId";
import { keyLimitStatus, validateKeyLimitInput } from "@/shared/utils/keyLimits.js";
import { validateKeyAccessInput } from "@/shared/utils/keyAccess.js";

export const dynamic = "force-dynamic";

// GET /api/keys - List API keys
export async function GET() {
  try {
    const [keys, usageByKey, ipSummaryByKey, dailyByKey] = await Promise.all([
      getApiKeys(),
      getAllApiKeysUsageStats().catch(() => new Map()),
      getAllApiKeysIpSummary().catch(() => new Map()),
      getAllApiKeysDailySpend().catch(() => new Map()),
    ]);
    // Current-period usage for the dashboard meter; reuse batch daily query when reset === "daily".
    for (const k of keys) {
      const daily = dailyByKey.get(k.key) || { requests: 0, cost: 0, tokens: 0 };
      let usage = null;
      if (k.limit) {
        usage = k.limit.reset === "daily"
          ? daily
          : await getApiKeyPeriodUsage(k.key, k.limit.reset);
      }
      k.limitStatus = keyLimitStatus(k, usage);
      const stats = usageByKey.get(k.key);
      k.usageStats = stats || { requests: 0, promptTokens: 0, completionTokens: 0 };
      k.dailySpend = daily;
      const ipSum = ipSummaryByKey.get(k.id) || { ipCount: 0, blockedIpCount: 0 };
      const spam = getApiKeySpamSummary(k.id);
      k.monitoring = {
        ipCount: ipSum.ipCount,
        blockedIpCount: ipSum.blockedIpCount,
        isSpam: spam.isSpam,
        maxRpm: spam.maxRpm,
      };
    }
    return NextResponse.json({ keys });
  } catch (error) {
    console.log("Error fetching keys:", error);
    return NextResponse.json({ error: "Failed to fetch keys" }, { status: 500 });
  }
}

// POST /api/keys - Create new API key
export async function POST(request) {
  try {
    const body = await request.json();
    const { name } = body;

    if (!name) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    const limits = validateKeyLimitInput(body);
    if (!limits.ok) return NextResponse.json({ error: limits.error }, { status: 400 });

    let access = null;
    if (body.access !== undefined) {
      const checked = validateKeyAccessInput(body.access);
      if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 });
      access = checked.value;
    }

    // Always get machineId from server
    const machineId = await getConsistentMachineId();
    const apiKey = await createApiKey(name, machineId, limits.value, access);

    return NextResponse.json({
      key: apiKey.key,
      name: apiKey.name,
      id: apiKey.id,
      machineId: apiKey.machineId,
      access: apiKey.access,
    }, { status: 201 });
  } catch (error) {
    console.log("Error creating key:", error);
    return NextResponse.json({ error: "Failed to create key" }, { status: 500 });
  }
}
