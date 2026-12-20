import { NextResponse } from "next/server";
import { importDb } from "@/lib/db";
import { getAdapter } from "@/lib/db/driver.js";
import { stringifyJson } from "@/lib/db/helpers/jsonCol.js";

export const dynamic = "force-dynamic";

// POST /api/backup/restore - Restore from backup file
export async function POST(request) {
  try {
    const formData = await request.formData();
    const file = formData.get("backup");

    if (!file || typeof file === "string") {
      return NextResponse.json(
        { error: "No backup file provided" },
        { status: 400 }
      );
    }

    const text = await file.text();
    let backup;

    try {
      backup = JSON.parse(text);
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON file" },
        { status: 400 }
      );
    }

    if (!backup.data) {
      return NextResponse.json(
        { error: "Invalid backup format: missing data section" },
        { status: 400 }
      );
    }

    const db = await getAdapter();

    // Restore main database (connections, keys, settings, etc.)
    await importDb(backup.data);

    // Restore usage data if present
    if (backup.usage) {
      db.transaction(() => {
        // Clear existing usage data
        db.run(`DELETE FROM usageHistory`);
        db.run(`DELETE FROM usageDaily`);
        db.run(`DELETE FROM apiKeyIpActivity`);

        // Restore usage history
        if (Array.isArray(backup.usage.history)) {
          for (const row of backup.usage.history) {
            db.run(
              `INSERT INTO usageHistory (id, timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, status, tokens, meta)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                row.id,
                row.timestamp,
                row.provider || null,
                row.model || null,
                row.connectionId || null,
                row.apiKey || null,
                row.endpoint || null,
                row.promptTokens || 0,
                row.completionTokens || 0,
                row.cost || 0,
                row.status || "ok",
                stringifyJson(row.tokens || {}),
                stringifyJson(row.meta || {}),
              ]
            );
          }
        }

        // Restore daily usage
        if (Array.isArray(backup.usage.daily)) {
          for (const row of backup.usage.daily) {
            db.run(
              `INSERT INTO usageDaily (dateKey, data) VALUES (?, ?)`,
              [row.dateKey, stringifyJson(row.data || {})]
            );
          }
        }

        // Restore meta counters
        if (backup.usage.meta && typeof backup.usage.meta === "object") {
          for (const [key, value] of Object.entries(backup.usage.meta)) {
            db.run(
              `INSERT INTO _meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
              [key, String(value)]
            );
          }
        }

        // Restore API key IP activity (matches schema.js columns)
        if (Array.isArray(backup.usage.apiKeyIpActivity)) {
          for (const row of backup.usage.apiKeyIpActivity) {
            if (!row?.apiKeyId || !row?.ip) continue;
            db.run(
              `INSERT INTO apiKeyIpActivity (apiKeyId, ip, requests, promptTokens, completionTokens, lastModel, lastUserAgent, lastSeenAt, isBlocked, blockedAt)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(apiKeyId, ip) DO UPDATE SET
                 requests = excluded.requests,
                 promptTokens = excluded.promptTokens,
                 completionTokens = excluded.completionTokens,
                 lastModel = excluded.lastModel,
                 lastUserAgent = excluded.lastUserAgent,
                 lastSeenAt = excluded.lastSeenAt,
                 isBlocked = excluded.isBlocked,
                 blockedAt = excluded.blockedAt`,
              [
                row.apiKeyId,
                row.ip,
                row.requests ?? row.requestCount ?? 0,
                row.promptTokens || 0,
                row.completionTokens || 0,
                row.lastModel || null,
                row.lastUserAgent ?? row.userAgent ?? null,
                row.lastSeenAt ?? row.lastRequestAt ?? null,
                row.isBlocked ? 1 : 0,
                row.blockedAt || null,
              ]
            );
          }
        }
      });
    }

    return NextResponse.json({
      success: true,
      message: "Database restored successfully",
      stats: {
        connections: (backup.data.providerConnections || []).length,
        apiKeys: (backup.data.apiKeys || []).length,
        usageHistory: (backup.usage?.history || []).length,
      },
    });
  } catch (error) {
    console.error("Restore failed:", error);
    return NextResponse.json(
      { error: error.message || "Failed to restore backup" },
      { status: 500 }
    );
  }
}
