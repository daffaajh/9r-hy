import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/db/driver.js";
import { getProviderConnections } from "@/models";
import { DATA_DIR } from "@/lib/dataDir.js";
import fs from "node:fs";
import path from "node:path";

export const dynamic = "force-dynamic";

// Track server start time
if (!global._serverStartTime) {
  global._serverStartTime = new Date().toISOString();
}

// GET /api/system/info - Get system information
export async function GET() {
  try {
    const db = await getAdapter();

    // Get database file size
    const dbPath = path.join(DATA_DIR, "db", "data.sqlite");
    let dbSize = 0;
    try {
      const stats = fs.statSync(dbPath);
      dbSize = stats.size;
    } catch {
      // Database might not exist yet
    }

    // Get connection count
    let connections = 0;
    try {
      const conns = await getProviderConnections();
      connections = conns.length;
    } catch {
      // Ignore
    }

    // Read version from package.json
    let version = "0.0.1";
    try {
      const packagePath = path.join(process.cwd(), "package.json");
      const packageJson = JSON.parse(fs.readFileSync(packagePath, "utf-8"));
      version = packageJson.version || version;
    } catch {
      // Ignore
    }

    return NextResponse.json({
      version,
      dbSize,
      uptime: formatUptime(global._serverStartTime),
      dataDir: DATA_DIR,
      connections,
      nodeVersion: process.version,
      platform: process.platform,
    });
  } catch (error) {
    console.error("Failed to get system info:", error);
    return NextResponse.json(
      { error: "Failed to get system info" },
      { status: 500 }
    );
  }
}

function formatUptime(startTime) {
  if (!startTime) return "N/A";
  const diff = Date.now() - new Date(startTime).getTime();
  const days = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  const minutes = Math.floor((diff % 3600000) / 60000);
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}
