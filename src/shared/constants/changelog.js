// Permanent version-by-version changelog for 9Router-HY.
// IMPORTANT: Always prepend new releases at the TOP of this array and NEVER delete older versions.

export const CHANGELOG_STORAGE_KEY = "9r_last_seen_changelog_version";

export const CHANGELOG_ENTRIES = [
  {
    version: "0.0.1",
    date: "2026-12-15",
    title: "Initial 9Router-HY Release",
    summary:
      "Baseline custom release of 9Router-HY with 1:1 Auto HTTP Proxy Pools, Discord 2FA Security Code, API Key Monitoring & IP Blocking, Alerts Center, Playground Benchmark, Total Quota Tracker, and hardened multi-account fallback.",
    changes: [
      {
        type: "new",
        text: "Auto HTTP Proxy Pools 1:1 (53+ built-in sources + custom web sources, Bulk Now per source, Used/Unused 2-table UI, Background Farm & Apply Green 1:1 with live persistent progress bar).",
      },
      {
        type: "new",
        text: "Add Proxy (no-proxy only, live pre-test 1:1) on Provider & Proxy Pools pages, plus Continuous Self-Healing Proxy (auto-deletes dead proxies and swaps in live ones automatically).",
      },
      {
        type: "new",
        text: "API Key Settings Page (/dashboard/endpoint/keys/[id]) with Custom Provider & Custom Model picker on Create/Edit, Requests/Tokens/USD limits + Daily Spend Cap presets, live /v1/models check, per-IP tracking, SPAM RPM detection, and per-IP Block/Unblock.",
      },
      {
        type: "new",
        text: "Alerts Center (/dashboard/alerts) with automatic Discord Webhook notifications for brute-force login lockouts, API key SPAM, low unused proxy stock, and provider outages.",
      },
      {
        type: "new",
        text: "Playground & Benchmark (/dashboard/playground) with live SSE streaming, Side-by-Side 2-Model comparison, TTFB, total latency, tok/s, and In/Out token counters.",
      },
      {
        type: "new",
        text: "Quota Tracker Total Quota summary cards per provider aggregated across all pages (no pageSize limit).",
      },
      {
        type: "new",
        text: "Built-in 9r/auto dynamic router model, Live Health Monitor (/dashboard/health-monitor), and permanent Changelog page (/dashboard/changelog).",
      },
      {
        type: "security",
        text: "Discord 2FA Security Code on Profile & Login (6-digit one-time code + IP & Device log sent to Discord webhook, neutral Verification Code UI on login).",
      },
      {
        type: "security",
        text: "Full secret sanitization in /api/providers responses (strips tokens, cookies, session keys) and GHSA-vjc7 API key masking.",
      },
      {
        type: "fix",
        text: "2-Round full multi-key fallback with 45s per-attempt timeout and 90s model test timeout so broken keys never block healthy keys.",
      },
      {
        type: "fix",
        text: "Route OAuth token refresh (background, chat, and test) through each connection's own proxy via AsyncLocalStorage and pace Kiro/Nous refreshes to prevent session revocations.",
      },
      {
        type: "fix",
        text: "2-Strike Auto-Disable (requires 2 consecutive permanent failures before disabling) with automatic proxy release back to Unused standby, plus auto-clear stale unavailable badges when re-enabled or quota succeeds.",
      },
      {
        type: "fix",
        text: "Z.ai GLM OAuth polling & project/key resolution fixes, 7-day sliding dashboard auth session, and Provider Error/Cooldown/Disabled filter bar.",
      },
      {
        type: "perf",
        text: "OpenCode Free CLI-style prompt caching (ephemeral cache_control + prompt_cache_key), auto re-mint on spent session, and 10-minute cached live free-model auto-sync across /v1/models & Providers dashboard.",
      },
      {
        type: "perf",
        text: "Fast batched SQL queries for API key list (usage, daily spend, IP counts), Turbopack standalone CI build, and rate-limit-free CDN HEAD auto-updater.",
      },
    ],
  },
];
