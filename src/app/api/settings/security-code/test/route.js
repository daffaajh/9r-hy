import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import {
  extractRequestIp,
  extractDeviceLog,
  isValidDiscordWebhookUrl,
  sendDiscordSecurityCode,
} from "@/lib/auth/securityCode";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const settings = await getSettings();
    const webhookUrl = String(body.webhookUrl || settings.securityCodeWebhookUrl || "").trim();

    if (!isValidDiscordWebhookUrl(webhookUrl)) {
      return NextResponse.json(
        { ok: false, error: "Invalid Discord Webhook URL (must be https://discord.com/api/webhooks/...)" },
        { status: 400 }
      );
    }

    const ip = extractRequestIp(request);
    const device = extractDeviceLog(request);
    await sendDiscordSecurityCode(webhookUrl, {
      code: "123456",
      ip,
      userAgent: device.userAgent,
      host: device.host,
      isTest: true,
    });

    return NextResponse.json({ ok: true, message: "Test security notification sent successfully" });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error.message || "Failed to send test webhook" }, { status: 500 });
  }
}
