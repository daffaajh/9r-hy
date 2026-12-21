import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { exportDb } from "@/lib/db";
import { getAdapter } from "@/lib/db/driver.js";
import { parseJson } from "@/lib/db/helpers/jsonCol.js";
import { DATA_DIR } from "@/lib/dataDir.js";
import { getSettings, updateSettings } from "@/lib/localDb";
import { getDiscordWebhookUrl } from "@/lib/alerts/alertManager.js";
import { isValidDiscordWebhookUrl } from "@/lib/auth/securityCode.js";

const BACKUPS_DIR = path.join(DATA_DIR, "backups");
const MAX_LOCAL_BACKUPS = 7;
const DISCORD_MAX_RAW_BYTES = 8 * 1024 * 1024; // 8 MB -> gzip above this to stay well under 10 MB Discord cap
const SCHEDULER_CHECK_MS = 30 * 60 * 1000;

export async function buildFullBackupPayload() {
  const db = await getAdapter();
  const mainData = await exportDb();
  const usageHistory = db.all(`SELECT * FROM usageHistory ORDER BY id ASC`);
  const usageDaily = db.all(`SELECT * FROM usageDaily ORDER BY dateKey ASC`);
  const metaRows = db.all(`SELECT key, value FROM _meta`);
  const usageMeta = {};
  for (const row of metaRows) {
    usageMeta[row.key] = row.value;
  }
  const apiKeyIpActivity = db.all(`SELECT * FROM apiKeyIpActivity ORDER BY apiKeyId ASC, ip ASC`);

  return {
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
}

export function listLocalBackups() {
  try {
    if (!fs.existsSync(BACKUPS_DIR)) return [];
    const files = fs
      .readdirSync(BACKUPS_DIR)
      .filter((name) => name.startsWith("9router-backup-") && (name.endsWith(".json") || name.endsWith(".json.gz")))
      .map((name) => {
        const fullPath = path.join(BACKUPS_DIR, name);
        const st = fs.statSync(fullPath);
        return {
          name,
          size: st.size,
          createdAt: st.mtime.toISOString(),
        };
      })
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return files;
  } catch {
    return [];
  }
}

function pruneOldLocalBackups() {
  const files = listLocalBackups();
  if (files.length <= MAX_LOCAL_BACKUPS) return 0;
  let removed = 0;
  for (const old of files.slice(MAX_LOCAL_BACKUPS)) {
    try {
      fs.unlinkSync(path.join(BACKUPS_DIR, old.name));
      removed += 1;
    } catch {
      // ignore
    }
  }
  return removed;
}

export function getBackupDiscordWebhookUrl(settings = {}) {
  const dedicated = String(settings?.autoBackupWebhookUrl || "").trim();
  if (isValidDiscordWebhookUrl(dedicated)) return dedicated;
  return getDiscordWebhookUrl(settings);
}

function isSafeBackupFilename(name) {
  return typeof name === "string" && /^9router-backup-[0-9TZ_-]+\.json(?:\.gz)?$/.test(name);
}

export function getLocalBackupFile(filename) {
  if (!isSafeBackupFilename(filename)) return null;
  const fullPath = path.join(BACKUPS_DIR, filename);
  if (!fs.existsSync(fullPath)) return null;
  return { filename, fullPath, buffer: fs.readFileSync(fullPath) };
}

export function deleteLocalBackup(filename) {
  if (!isSafeBackupFilename(filename)) return false;
  const fullPath = path.join(BACKUPS_DIR, filename);
  if (!fs.existsSync(fullPath)) return false;
  fs.unlinkSync(fullPath);
  return true;
}

export function deleteAllLocalBackups() {
  const files = listLocalBackups();
  let removed = 0;
  for (const f of files) {
    if (deleteLocalBackup(f.name)) removed += 1;
  }
  return removed;
}

function buildMultipartBody(fields, file) {
  const boundary = `----9RouterBackupBoundary${Date.now().toString(16)}${Math.random().toString(16).slice(2, 10)}`;
  const chunks = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\nContent-Type: application/json\r\n\r\n${value}\r\n`,
        "utf8"
      )
    );
  }
  if (file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
        "utf8"
      )
    );
    chunks.push(file.buffer);
    chunks.push(Buffer.from("\r\n", "utf8"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: Buffer.concat(chunks),
  };
}

export async function sendBackupToDiscord(jsonStringOrBuffer, baseFilename, stats, settings) {
  const webhookUrl = getBackupDiscordWebhookUrl(settings);
  if (!isValidDiscordWebhookUrl(webhookUrl)) {
    return { sent: false, error: "Discord webhook belum diatur (atur di sini atau di Profile > Security)" };
  }

  let fileBuf = Buffer.isBuffer(jsonStringOrBuffer)
    ? jsonStringOrBuffer
    : Buffer.from(jsonStringOrBuffer, "utf8");
  let uploadName = baseFilename;
  let mimeType = baseFilename.endsWith(".gz") ? "application/gzip" : "application/json";

  if (!baseFilename.endsWith(".gz") && fileBuf.length > DISCORD_MAX_RAW_BYTES) {
    fileBuf = zlib.gzipSync(fileBuf, { level: 6 });
    uploadName = `${baseFilename}.gz`;
    mimeType = "application/gzip";
  }

  if (fileBuf.length > 9.5 * 1024 * 1024) {
    return { sent: false, error: `Backup file too large for Discord (${(fileBuf.length / 1048576).toFixed(1)} MB > 10 MB)` };
  }

  const embed = {
    title: "9Router Auto-Backup",
    description: `Full database & usage backup (${uploadName}).`,
    color: 0x22c55e,
    fields: [
      { name: "Connections", value: String(stats?.connections ?? "-"), inline: true },
      { name: "API Keys", value: String(stats?.apiKeys ?? "-"), inline: true },
      { name: "Combos", value: String(stats?.combos ?? "-"), inline: true },
      { name: "Usage Rows", value: String(stats?.usageHistory ?? "-"), inline: true },
      { name: "File Size", value: `${(fileBuf.length / 1024).toFixed(1)} KB`, inline: true },
    ],
    timestamp: new Date().toISOString(),
  };

  // Pure Buffer multipart/form-data avoids cross-realm FormData/Blob issues with patched undici fetch
  const { contentType, body } = buildMultipartBody(
    { payload_json: JSON.stringify({ embeds: [embed] }) },
    { fieldName: "files[0]", filename: uploadName, contentType: mimeType, buffer: fileBuf }
  );

  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body,
    signal: AbortSignal.timeout(25000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return { sent: false, error: `Discord HTTP ${res.status}: ${text.slice(0, 140)}` };
  }

  return { sent: true, filename: uploadName, bytes: fileBuf.length };
}

export async function runAutoBackup({ sendToDiscord = true, manual = false } = {}) {
  if (globalThis._autoBackupInFlight) {
    return globalThis._autoBackupInFlight;
  }

  const task = (async () => {
    const settings = await getSettings().catch(() => ({}));
    const backup = await buildFullBackupPayload();
    const jsonString = JSON.stringify(backup);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const filename = `9router-backup-${stamp}.json`;

    if (!fs.existsSync(BACKUPS_DIR)) {
      fs.mkdirSync(BACKUPS_DIR, { recursive: true });
    }
    const targetPath = path.join(BACKUPS_DIR, filename);
    await fs.promises.writeFile(targetPath, jsonString, "utf8");
    const pruned = pruneOldLocalBackups();

    const stats = {
      connections: (backup.data?.providerConnections || []).length,
      apiKeys: (backup.data?.apiKeys || []).length,
      combos: (backup.data?.combos || []).length,
      usageHistory: (backup.usage?.history || []).length,
      bytes: Buffer.byteLength(jsonString, "utf8"),
    };

    let discordResult = { sent: false, skipped: true };
    const shouldSendDiscord = sendToDiscord && (manual || settings?.autoBackupDiscord !== false);
    if (shouldSendDiscord) {
      discordResult = await sendBackupToDiscord(jsonString, filename, stats, settings).catch((err) => ({
        sent: false,
        error: err?.message || "Discord upload failed",
      }));
    }

    const nowIso = new Date().toISOString();
    const lastStatus = discordResult.sent
      ? `Saved locally & sent to Discord (${discordResult.filename})`
      : discordResult.error
        ? `Saved locally (Discord failed: ${discordResult.error})`
        : `Saved locally (${filename})`;

    await updateSettings({
      autoBackupLastRunAt: nowIso,
      autoBackupLastStatus: lastStatus,
    }).catch(() => {});

    console.log(`[AutoBackup] ${lastStatus}`);
    return {
      ok: true,
      filename,
      stats,
      pruned,
      discord: discordResult,
      lastRunAt: nowIso,
      lastStatus,
      localBackups: listLocalBackups(),
    };
  })();

  globalThis._autoBackupInFlight = task;
  try {
    return await task;
  } finally {
    globalThis._autoBackupInFlight = null;
  }
}

export function startAutoBackupScheduler() {
  if (globalThis._autoBackupTimer) return;

  const tick = async () => {
    try {
      const settings = await getSettings().catch(() => ({}));
      if (settings?.autoBackupEnabled !== true) return;
      const intervalHours = Math.max(1, Math.min(168, Number(settings?.autoBackupIntervalHours) || 24));
      const lastRunMs = settings?.autoBackupLastRunAt ? Date.parse(settings.autoBackupLastRunAt) : 0;
      const due = !Number.isFinite(lastRunMs) || lastRunMs <= 0 || (Date.now() - lastRunMs >= intervalHours * 3600 * 1000);
      if (due) {
        await runAutoBackup({ sendToDiscord: settings?.autoBackupDiscord !== false, manual: false });
      }
    } catch (err) {
      console.warn("[AutoBackup] Scheduler tick failed:", err?.message || err);
    }
  };

  // Stagger initial check 120s after boot so startup stays fast
  const bootTimer = setTimeout(tick, 120 * 1000);
  if (bootTimer.unref) bootTimer.unref();

  globalThis._autoBackupTimer = setInterval(tick, SCHEDULER_CHECK_MS);
  if (globalThis._autoBackupTimer.unref) globalThis._autoBackupTimer.unref();
}
