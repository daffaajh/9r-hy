import { NextResponse } from "next/server";
import { getSettings, updateSettings } from "@/lib/localDb";
import {
  getAlertsHistory,
  clearAlertsHistory,
  normalizeAlertSettings,
  sendTestAlert,
} from "@/lib/alerts/alertManager.js";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [settings, alerts] = await Promise.all([
      getSettings().catch(() => ({})),
      getAlertsHistory(),
    ]);
    return NextResponse.json({
      settings: normalizeAlertSettings(settings),
      alerts,
    });
  } catch (error) {
    return NextResponse.json({ error: error.message || "Failed to load alerts" }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const patch = {};
    if (body.alertEnabled !== undefined) patch.alertEnabled = Boolean(body.alertEnabled);
    if (body.alertWebhookUrl !== undefined) patch.alertWebhookUrl = String(body.alertWebhookUrl || "").trim();
    if (body.alertOnBruteForce !== undefined) patch.alertOnBruteForce = Boolean(body.alertOnBruteForce);
    if (body.alertOnSpam !== undefined) patch.alertOnSpam = Boolean(body.alertOnSpam);
    if (body.alertOnLowProxy !== undefined) patch.alertOnLowProxy = Boolean(body.alertOnLowProxy);
    if (body.alertOnProviderDown !== undefined) patch.alertOnProviderDown = Boolean(body.alertOnProviderDown);

    const updated = await updateSettings(patch);
    return NextResponse.json({ ok: true, settings: normalizeAlertSettings(updated) });
  } catch (error) {
    return NextResponse.json({ error: error.message || "Failed to update alert settings" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    if (body?.action === "clear") {
      await clearAlertsHistory();
      return NextResponse.json({ ok: true, alerts: [] });
    }
    if (body?.action === "test") {
      const alert = await sendTestAlert(body?.webhookUrl || "");
      const alerts = await getAlertsHistory();
      return NextResponse.json({ ok: true, alert, alerts });
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error.message || "Action failed" }, { status: 400 });
  }
}
