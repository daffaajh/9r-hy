import { NextResponse } from "next/server";
import { exportDb } from "@/lib/db";
import { getAdapter } from "@/lib/db/driver.js";
import { parseJson } from "@/lib/db/helpers/jsonCol.js";

export const dynamic = "force-dynamic";

// GET /api/backup - Download full backup
export async function GET() {
  try {
    const db = await getAdapter();

    // Export main database (connections, keys, settings, etc.)
    const mainData = await exportDb();

    // Export usage history
    const usageHistory = db.all(`SELECT * FROM usageHistory ORDER BY id ASC`);

    // Export daily usage
    const usageDaily = db.all(`SELECT * FROM usageDaily ORDER BY dateKey ASC`);

    // Export usage metadata (lifetime stats)
    const metaRows = db.all(`SELECT key, value FROM _meta`);
    const usageMeta = {};
    for (const row of metaRows) {
      usageMeta[row.key] = row.value;
    }

    // Get API key IP activity (composite primary key: apiKeyId, ip)
    const apiKeyIpActivity = db.all(`SELECT * FROM apiKeyIpActivity ORDER BY apiKeyId ASC, ip ASC`);

    // Combine into backup payload
    const backup = {
      version: "1.0",
      exportedAt: new Date().toISOString(),
      data: mainData,
      usage: {
        history: usageHistory.map((r) => ({
          ...r,
          tokens: parseJson(r.tokens, {}),
          meta: parseJson(r.meta, {}),
        })),
        daily: usageDaily.map((r) => ({
          dateKey: r.dateKey,
          data: parseJson(r.data, {}),
        })),
        meta: usageMeta,
        apiKeyIpActivity,
      },
    };

    // Return as downloadable JSON
    const json = JSON.stringify(backup, null, 2);
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

    return new NextResponse(json, {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="9router-backup-${timestamp}.json"`,
      },
    });
  } catch (error) {
    console.error("Backup failed:", error);
    return NextResponse.json(
      { error: "Failed to create backup" },
      { status: 500 }
    );
  }
}
