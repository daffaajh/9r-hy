import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import { getDiscordWebhookUrl } from "@/lib/alerts/alertManager.js";
import { isValidDiscordWebhookUrl } from "@/lib/auth/securityCode.js";
import {
  listLocalBackups,
  runAutoBackup,
  startAutoBackupScheduler,
} from "@/lib/backup/autoBackup.js";

export const dynamic = "force-dynamic";

function normalizeAutoBackupSettings(settings = {}) {
  return {
    autoBackupEnabled: settings.autoBackupEnabled === true,
    autoBackupDiscord: settings.autoBackupDiscord !== false,
    autoBackupIntervalHours: Math.max(1, Math.min(168, Number(settings.autoBackupIntervalHours) || 24)),
    autoBackupLastRunAt: settings.autoBackupLastRunAt || null,
    autoBackupLastStatus: settings.autoBackupLastStatus || null,
    webhookConfigured: isValidDiscordWebhookUrl(getDiscordWebhookUrl(settings)),
  };
}

export async function GET() {
  try {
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

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error.message || "Auto-backup action failed" }, { status: 500 });
  }
}
