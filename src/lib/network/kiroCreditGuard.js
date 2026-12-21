/**
 * Kiro credit guard
 *
 * Kiro accounts whose credit is exhausted (0%) must be switched OFF instead of
 * staying active: the router keeps selecting them for every request and hammers
 * the upstream quota/auth endpoints for an account that cannot serve anything.
 *
 * This module is intentionally defensive:
 * - it only ever writes `isActive: false` (never re-enables a connection);
 * - it ignores empty / unlimited / 0-total quota rows so a noisy response can
 *   never disable a healthy account;
 * - it records a Discord/alert-history notification when it flips a connection.
 */

import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";

const ZERO_CREDIT_REASON =
  "Kiro credit exhausted (0%) — auto-disabled to reduce server load";

/**
 * Summarize the effective remaining credit from a provider quota map.
 * Only finite, non-unlimited buckets with total > 0 are considered: a `0/0`
 * row is noise, and `unlimited: true` means there is nothing to exhaust.
 *
 * @param {Record<string, any>} quotas
 * @returns {{ remainingPercentage: number, exhausted: boolean } | null}
 */
export function getCreditSummary(quotas) {
  if (!quotas || typeof quotas !== "object") return null;

  const buckets = Object.values(quotas).filter((q) => (
    q
    && q.unlimited !== true
    && Number.isFinite(Number(q.total))
    && Number(q.total) > 0
  ));
  if (buckets.length === 0) return null;

  let minRemainingPercentage = Infinity;
  let allExhausted = true;

  for (const q of buckets) {
    const total = Number(q.total);
    const used = Number.isFinite(Number(q.used)) ? Number(q.used) : 0;
    const remaining = q.remaining !== undefined && q.remaining !== null && Number.isFinite(Number(q.remaining))
      ? Number(q.remaining)
      : total - used;

    const percentage = Math.max(0, Math.min(100, (remaining / total) * 100));
    if (percentage < minRemainingPercentage) minRemainingPercentage = percentage;
    if (remaining > 0) allExhausted = false;
  }

  return {
    remainingPercentage: minRemainingPercentage,
    exhausted: allExhausted && minRemainingPercentage <= 0,
  };
}

/**
 * True when every meaningful Kiro quota bucket is at 0% credit.
 */
export function isKiroCreditExhausted(quotas) {
  const summary = getCreditSummary(quotas);
  return Boolean(summary?.exhausted);
}

/**
 * Disable a Kiro connection whose credit is exhausted.
 *
 * @param {string|object} connOrId connection row or id
 * @param {Record<string, any>} quotas usage quotas returned by getKiroUsage
 * @returns {Promise<{disabled: boolean, reason?: string}>}
 */
export async function guardKiroZeroCredit(connOrId, quotas, { reason } = {}) {
  const conn = typeof connOrId === "string"
    ? await getProviderConnectionById(connOrId).catch(() => null)
    : connOrId;
  if (!conn || conn.provider !== "kiro") return { disabled: false };

  // Already OFF — never auto-ON. Also avoids duplicate alerts on repeated polls.
  if (conn.isActive === false) return { disabled: false };
  if (!isKiroCreditExhausted(quotas)) return { disabled: false };

  const finalReason = reason || ZERO_CREDIT_REASON;
  const disabledAt = new Date().toISOString();
  const label = conn.name || conn.email || String(conn.id).slice(0, 8);

  // `testStatus: "unavailable"` deliberately avoids `resetHealthStateOnActivation`
  // (which only triggers on "active"), so health state stays disabled.
  await updateProviderConnection(conn.id, {
    isActive: false,
    testStatus: "unavailable",
    lastError: String(finalReason).slice(0, 240),
    lastErrorAt: disabledAt,
  }).catch(() => {});

  console.warn(
    `[KiroCreditGuard] Auto-disabled Kiro connection at 0% credit: ${label} (${conn.id}) — ${finalReason}`
  );

  // Fire-and-forget: alerts must never block the usage/health-check path.
  import("@/lib/alerts/alertManager.js")
    .then(({ recordAndDispatchAlert }) => recordAndDispatchAlert({
      type: "provider_down",
      severity: "warning",
      title: "Kiro connection auto-disabled (0% credit)",
      message: `${label} was switched OFF because its Kiro credit is exhausted (0%). It stays OFF until re-enabled manually.`,
      dedupeKey: `kiro_credit_exhausted:${conn.id}`,
      meta: {
        Provider: "kiro",
        Connection: label,
        RemainingCredit: "0%",
        Action: "isActive=false",
      },
    }))
    .catch(() => {});

  return { disabled: true, reason: finalReason };
}

export default guardKiroZeroCredit;
