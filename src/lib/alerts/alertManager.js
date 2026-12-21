import { getAdapter } from "@/lib/db/driver.js";
import { getSettings } from "@/lib/localDb";
import { isValidDiscordWebhookUrl } from "@/lib/auth/securityCode.js";

const MAX_ALERTS = 100;
const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes per dedupeKey

if (!globalThis._alertCooldownMap) {
  globalThis._alertCooldownMap = new Map();
}

const SEVERITY_COLORS = {
  critical: 0xef4444,
  warning: 0xf59e0b,
  info: 0x22c55e,
};

const TYPE_SETTING_KEYS = {
  brute_force: "alertOnBruteForce",
  spam: "alertOnSpam",
  low_proxy: "alertOnLowProxy",
  provider_down: "alertOnProviderDown",
  key_quota: "alertOnKeyQuota",
};

// Single source of truth for the Discord webhook: the one configured in
// Security settings (Profile page). The env var and the legacy
// `alertWebhookUrl` are only fallbacks for older installs.
export function getDiscordWebhookUrl(settings = {}) {
  return String(
    settings.securityCodeWebhookUrl ||
      process.env.DISCORD_WEBHOOK_URL ||
      settings.alertWebhookUrl ||
      ""
  ).trim();
}

export function normalizeAlertSettings(settings = {}) {
  const webhookConfigured = isValidDiscordWebhookUrl(getDiscordWebhookUrl(settings));
  return {
    alertEnabled: settings.alertEnabled === true,
    webhookConfigured,
    // Kept as an alias for older clients that read this flag.
    fallbackWebhookConfigured: webhookConfigured,
    alertOnBruteForce: settings.alertOnBruteForce !== false,
    alertOnSpam: settings.alertOnSpam !== false,
    alertOnLowProxy: settings.alertOnLowProxy !== false,
    alertOnProviderDown: settings.alertOnProviderDown !== false,
    alertOnKeyQuota: settings.alertOnKeyQuota !== false,
    autoBlockSpamIp: settings.autoBlockSpamIp === true,
    spamRpmThreshold: Math.max(5, Math.min(500, Number(settings.spamRpmThreshold) || 25)),
  };
}

export async function getAlertsHistory() {
  try {
    const db = await getAdapter();
    const row = db.get(`SELECT value FROM kv WHERE scope = 'systemAlerts' AND key = 'history'`);
    if (!row?.value) return [];
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveAlertsHistory(list) {
  try {
    const db = await getAdapter();
    const trimmed = Array.isArray(list) ? list.slice(0, MAX_ALERTS) : [];
    db.run(
      `INSERT INTO kv(scope, key, value) VALUES('systemAlerts', 'history', ?)
       ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
      [JSON.stringify(trimmed)]
    );
  } catch {}
}

export async function clearAlertsHistory() {
  await saveAlertsHistory([]);
  return [];
}

async function postDiscordAlert(webhookUrl, alert) {
  if (!isValidDiscordWebhookUrl(webhookUrl)) return { sent: false, reason: "invalid_webhook" };
  const fields = [];
  if (alert.meta && typeof alert.meta === "object") {
    for (const [k, v] of Object.entries(alert.meta)) {
      if (v === undefined || v === null || v === "") continue;
      fields.push({ name: String(k), value: `\`${String(v).slice(0, 200)}\``, inline: true });
    }
  }
  const embed = {
    title: `[${String(alert.severity || "info").toUpperCase()}] ${alert.title}`,
    description: String(alert.message || "").slice(0, 1000),
    color: SEVERITY_COLORS[alert.severity] || SEVERITY_COLORS.info,
    fields: fields.slice(0, 8),
    footer: { text: `9Router Alerts • ${alert.type || "system"}` },
    timestamp: alert.createdAt || new Date().toISOString(),
  };

  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "9Router Alerts", embeds: [embed] }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`Discord webhook HTTP ${res.status}`);
  }
  return { sent: true };
}

export async function recordAndDispatchAlert({
  type = "system",
  severity = "warning",
  title = "System Alert",
  message = "",
  dedupeKey = null,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  meta = null,
} = {}) {
  const key = dedupeKey || `${type}:${title}`;
  const now = Date.now();
  const lastAt = globalThis._alertCooldownMap.get(key) || 0;
  if (cooldownMs > 0 && now - lastAt < cooldownMs) {
    return { recorded: false, skippedCooldown: true };
  }
  globalThis._alertCooldownMap.set(key, now);

  const alert = {
    id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
    type,
    severity,
    title,
    message,
    meta: meta || null,
    discordSent: false,
    createdAt: new Date(now).toISOString(),
  };

  try {
    const settings = await getSettings().catch(() => ({}));
    const cfg = normalizeAlertSettings(settings);
    const settingKey = TYPE_SETTING_KEYS[type];
    const typeAllowed = !settingKey || cfg[settingKey] === true;
    const webhookUrl = getDiscordWebhookUrl(settings);

    if (cfg.alertEnabled && typeAllowed && isValidDiscordWebhookUrl(webhookUrl)) {
      await postDiscordAlert(webhookUrl, alert).then((r) => {
        if (r?.sent) alert.discordSent = true;
      }).catch(() => {});
    }
  } catch {}

  const history = await getAlertsHistory();
  history.unshift(alert);
  await saveAlertsHistory(history);
  return { recorded: true, alert };
}

export async function sendTestAlert() {
  const settings = await getSettings().catch(() => ({}));
  // The webhook always comes from server-side settings/env, never from the client.
  const webhookUrl = getDiscordWebhookUrl(settings);
  if (!isValidDiscordWebhookUrl(webhookUrl)) {
    throw new Error(
      "Discord Webhook belum dikonfigurasi. Simpan URL webhook di menu Profile > Security (atau set env DISCORD_WEBHOOK_URL)."
    );
  }
  const testAlert = {
    id: `test-${Date.now()}`,
    type: "test",
    severity: "info",
    title: "9Router Alert Webhook Test",
    message: "Discord alert channel is connected and ready to receive notifications.",
    meta: { Source: "Dashboard Alerts" },
    discordSent: true,
    createdAt: new Date().toISOString(),
  };
  await postDiscordAlert(webhookUrl, testAlert);
  const history = await getAlertsHistory();
  history.unshift(testAlert);
  await saveAlertsHistory(history);
  return testAlert;
}
