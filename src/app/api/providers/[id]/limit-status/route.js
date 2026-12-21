import { NextResponse } from "next/server";
import { getProviderLimitState, clearProviderLimitState } from "@/lib/network/providerLimitState.js";

/**
 * GET /api/providers/[id]/limit-status
 * id = provider id (e.g. "opencode"), not a connection id.
 * Returns the last recorded 429 reset time for that provider (in-memory).
 */
export async function GET(request, { params }) {
  const { id } = await params;
  const state = getProviderLimitState(id);
  return NextResponse.json({ provider: id, ...(state || { limited: false }) });
}

// DELETE clears the recorded state (e.g. after the user knows the limit reset).
export async function DELETE(request, { params }) {
  const { id } = await params;
  clearProviderLimitState(id);
  return NextResponse.json({ provider: id, cleared: true });
}
