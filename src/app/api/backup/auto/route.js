import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import { isValidDiscordWebhookUrl } from "@/lib/auth/securityCode.js";
import {
  deleteAllLocalBackups,
  deleteLocalBackup,
  getBackupDiscordWebhookUrl,
  getLocalBackupFile,
  listLocalBackups,
  runAutoBackup,
  sendBackupToDiscord,
  startAutoBackupScheduler,
} from "@/lib/backup/autoBackup.js";

export const dynamic = "force-dynamic";

function normalizeAutoBackupSettings(settings = {}) {
  const effectiveWebhook = getBackupDiscordWebhookUrl(settings);
  return {
    autoBackupEnabled: settings.autoBackupEnabled === true,
    autoBackupDiscord: settings.autoBackupDiscord !== false,
    autoBackupIntervalHours: Math.max(1, Math.min(168, Number(settings.autoBackupIntervalHours) || 24)),
    autoBackupLastRunAt: settings.autoBackupLastRunAt || null,
    autoBackupLastStatus: settings.autoBackupLastStatus || null,
    autoBackupWebhookUrl: settings.autoBackupWebhookUrl || "",
    webhookConfigured: isValidDiscordWebhookUrl(effectiveWebhook),
  };
}

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const downloadName = searchParams.get("download");
    if (downloadName) {
      const file = getLocalBackupFile(downloadName);
      if (!file) {
        return NextResponse.json({ error: "Backup file not found" }, { status: 404 });
      }
      const contentType = file.filename.endsWith(".gz") ? "application/gzip" : "application/json";
      return new NextResponse(file.buffer, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Content-Disposition": `attachment; filename="${file.filename}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    const settings = await getSettings().catch(() => ({}));
    return NextResponse.json({
      settings: normalizeAutoBackupSettings(settings),
      localBackups: listLocalBackups(),
    });
  } catch (error) {
    return NextResponse.json({ error: error.message || "Failed to load auto-backup config" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));

    if (body?.action === "settings") {
      const patch = {};
      if (body.autoBackupEnabled !== undefined) patch.autoBackupEnabled = Boolean(body.autoBackupEnabled);
      if (body.autoBackupDiscord !== undefined) patch.autoBackupDiscord = Boolean(body.autoBackupDiscord);
      if (body.autoBackupIntervalHours !== undefined) {
        patch.autoBackupIntervalHours = Math.max(1, Math.min(168, Number(body.autoBackupIntervalHours) || 24));
      }
      if (body.autoBackupWebhookUrl !== undefined) {
        const raw = String(body.autoBackupWebhookUrl || "").trim();
        if (raw && !isValidDiscordWebhookUrl(raw)) {
          return NextResponse.json({ ok: false, error: "Invalid Discord webhook URL" }, { status: 400 });
        }
        patch.autoBackupWebhookUrl = raw;
      }
      const updated = await updateSettings(patch);
      if (updated?.autoBackupEnabled) startAutoBackupScheduler();
      return NextResponse.json({
        ok: true,
        settings: normalizeAutoBackupSettings(updated),
        localBackups: listLocalBackups(),
      });
    }

    if (body?.action === "run-now") {
      const sendToDiscord = body.sendToDiscord !== false;
      const result = await runAutoBackup({ sendToDiscord, manual: true });
      const settings = await getSettings().catch(() => ({}));
      return NextResponse.json({
        ...result,
        settings: normalizeAutoBackupSettings(settings),
      });
    }

    if (body?.action === "send-file" && body.filename) {
      const file = getLocalBackupFile(body.filename);
      if (!file) return NextResponse.json({ ok: false, error: "Backup file not found" }, { status: 404 });
      const settings = await getSettings().catch(() => ({}));
      let stats = {};
      try {
        if (!file.filename.endsWith(".gz")) {
          const parsed = JSON.parse(file.buffer.toString("utf8"));
          stats = {
            connections: (parsed.data?.providerConnections || []).length,
            apiKeys: (parsed.data?.apiKeys || []).length,
            combos: (parsed.data?.combos || []).length,
            usageHistory: (parsed.usage?.history || []).length,
          };
        }
      } catch {}
      const discord = await sendBackupToDiscord(file.buffer, file.filename, stats, settings);
      return NextResponse.json({ ok: discord.sent, discord });
    }

    if (body?.action === "delete" && body.filename) {
      const deleted = deleteLocalBackup(body.filename);
      return NextResponse.json({ ok: deleted, deleted, localBackups: listLocalBackups() });
    }

    if (body?.action === "delete-all") {
      const removed = deleteAllLocalBackups();
      return NextResponse.json({ ok: true, removed, localBackups: listLocalBackups() });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error.message || "Auto-backup action failed" }, { status: 500 });
  }
}
