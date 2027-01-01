import crypto from "crypto";
import { NextResponse } from "next/server";
import { recordApiKeyIpActivity } from "@/lib/db/repos/apiKeysRepo.js";
import { saveRequestUsage } from "@/lib/usageDb";

export const dynamic = "force-dynamic";

function hasValidGoSecret(request) {
  const expected = process.env.GO_INTERNAL_SECRET;
  const provided = request.headers.get("x-9r-go-secret");
  if (!expected || !provided) return false;
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function normalizeStatus(status) {
  if (typeof status === "number") {
    return status >= 200 && status < 400 ? "ok" : String(status);
  }
  if (typeof status === "string" && status.trim()) {
    return status.trim();
  }
  return "ok";
}

export async function POST(request) {
  if (!hasValidGoSecret(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const events = Array.isArray(body?.events) ? body.events : [];

  for (const ev of events) {
    if (!ev || typeof ev !== "object") continue;

    const promptTokens = Math.max(0, Number(ev.promptTokens) || 0);
    const completionTokens = Math.max(0, Number(ev.completionTokens) || 0);

    if (ev.apiKeyId && ev.ip) {
      Promise.resolve()
        .then(() =>
          recordApiKeyIpActivity({
            apiKeyId: ev.apiKeyId,
            ip: ev.ip,
            requestsDelta: 1,
            promptTokens,
            completionTokens,
            model: ev.model || null,
            userAgent: ev.userAgent || null,
          })
        )
        .catch(() => {});
    }

    const connectionId = ev.connectionId || ev.accountId || null;
    const timestamp =
      typeof ev.timestamp === "number" && Number.isFinite(ev.timestamp) && ev.timestamp > 0
        ? new Date(ev.timestamp).toISOString()
        : undefined;

    Promise.resolve()
      .then(() =>
        saveRequestUsage({
          timestamp,
          provider: ev.provider || null,
          model: ev.model || null,
          connectionId,
          apiKey: ev.apiKey || null,
          endpoint: "/v1/chat/completions",
          status: normalizeStatus(ev.status),
          tokens: {
            prompt_tokens: promptTokens,
            completion_tokens: completionTokens,
          },
        })
      )
      .catch(() => {});
  }

  return NextResponse.json({ ok: true, accepted: events.length });
}
