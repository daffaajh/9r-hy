import { NextResponse } from "next/server";
import { getOpenRouterFreeModels } from "@/lib/network/openrouterFreeModels";

export const dynamic = "force-dynamic";

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const force = searchParams.get("force") === "1" || searchParams.get("force") === "true";
    const result = await getOpenRouterFreeModels({ force });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { models: [], error: `Failed to fetch OpenRouter free models: ${error?.message || error}` },
      { status: 502 }
    );
  }
}
