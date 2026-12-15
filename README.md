# 9Router-HY (`daffaajh/9r-hy`)

> Custom high-reliability AI API Gateway & Multi-Account Proxy Router built on top of 9Router — engineered for public multi-user deployments, strict 1:1 HTTP proxy isolation, Discord 2FA security, and automated failover.

**Current Version:** `v0.0.1` • **Node.js:** `>= 20.18.1` • **Database:** SQLite (`better-sqlite3` WAL)

---

## Key Features

### 1. Multi-Account Routing & Self-Healing Failover
- **2-Round Full Multi-Key Fallback:** Automatically rotates across all active API keys / OAuth accounts up to 2 full passes (`45s` per-attempt timeout, `90s` model test timeout) so broken keys never block healthy keys.
- **Built-in `9r/auto` Dynamic Model:** Automatically routes across all available active providers/models.
- **2-Strike Auto-Disable & Proxy Release:** Background health check (runs on boot + every 1 hour) requires **2 consecutive permanent failures** before disabling a dead account, and automatically releases its proxy back to the **Unused** standby pool.
- **Proxy-Scoped OAuth Refresh:** Routes background, chat, and test OAuth token refreshes through each account's own proxy via `AsyncLocalStorage`, with paced refresh intervals for Kiro & Nous to prevent IP-mismatch revocations.

### 2. Strict 1:1 Auto HTTP Proxy Pools (`/dashboard/proxy-pools`)
- **53+ Built-In Sources + Custom Web Sources:** Supports raw text, HTML tables, and JSON sources with a one-click **Bulk Now** fetcher per custom source.
- **Strict 1:1 Isolation:** Guarantees 1 proxy = 1 API key / OAuth connection (never shared across connections or providers).
- **Live Pre-Test & Continuous Self-Healing:** Tests every candidate proxy live before binding, permanently deletes dead candidates, deletes old proxies on replacement, and auto-farms when standby runs dry.
- **Background Execution + Persistent Live Progress Bar:** Both **Farm Proxy** and **Apply Green 1:1** / **Add Proxy** run in the background and survive browser refreshes without Cloudflare 524 timeouts.

### 3. Public API Key Management & Security (`/dashboard/endpoint`)
- **Discord 2FA Security Code:** Optional 6-digit one-time verification code sent to Discord Webhook with IP address & Device/User-Agent log (neutral Verification Code UI on `/login`).
- **API Key Settings Page (`/dashboard/endpoint/keys/[id]`):** Manage everything in one place — **Custom Provider / Model** access control (enforced on `/v1/models` and all `/v1/*` endpoints), **Requests / Tokens / USD Limits** + quick **Daily Spend Cap** presets, **Expiry**, **Per-IP Activity Tracking** (requests, tokens In/Out, last model, device), **SPAM RPM Detection**, and **Per-IP Block/Unblock**.
- **Fast Search & Filter:** Batched SQL queries for key list with instant search and `All / Active / Paused / Restricted / Spam & Limit` filters.

### 4. Monitoring, Alerts, Quota & Benchmarking
- **Alerts Center (`/dashboard/alerts`):** Automatic Discord Webhook alerts (with 15-min deduplication cooldown) for brute-force login lockouts, API key SPAM, low unused proxy stock, and provider outages.
- **Playground & Benchmark (`/dashboard/playground`):** Live SSE streaming test chat & **Side-by-Side 2-Model comparison** with real-time **TTFB (ms)**, **Total Time**, **tok/s**, and **In/Out tokens**.
- **Quota Tracker (`/dashboard/quota`):** Aggregated **Total Quota per Provider** summary cards across all pages (independent of pagination) with automatic recovery of stale status badges.
- **Health Monitor (`/dashboard/health-monitor`) & Changelog (`/dashboard/changelog`):** Live provider/proxy health dashboard and permanent version-by-version release history.

---

## Quick Start & Deployment

### Local Development
```bash
npm install
npm run dev
```

### Production Build (Standalone)
```bash
npm run build
npm start
```

### GitHub Releases + Node.js / KiosPanel Launcher
Every push to `main` automatically builds a prebuilt standalone bundle (`9r-hy-standalone.tar.gz`) via GitHub Actions (`.github/workflows/release-standalone.yml`) and publishes it to the `latest` release tag. The lightweight Node.js launcher (`server.js`) checks release updates via rate-limit-free CDN `HEAD` requests and auto-extracts the bundle on startup.

---

## Changelog

> Every release is preserved permanently here and in the dashboard at **`/dashboard/changelog`**.

### `v0.0.1` — 2026-12-15 (Initial 9Router-HY Release)
- **[NEW]** Auto HTTP Proxy Pools 1:1 (53+ sources + custom sources, **Bulk Now**, Used/Unused 2-table UI, Background Farm, Background **Apply Green 1:1** & **Add Proxy** with persistent live progress bar, Continuous Self-Healing Proxy).
- **[NEW]** Unified API Key Settings page (`/dashboard/endpoint/keys/[id]`) with Custom Provider/Model picker, Requests/Tokens/USD limits + Daily Spend Cap presets, `/v1/models` visibility check, per-IP usage tracking, SPAM RPM detection, and IP Block/Unblock.
- **[NEW]** Alerts Center (`/dashboard/alerts`) with Discord Webhook notifications for brute-force lockouts, SPAM, low proxy stock, and provider outages.
- **[NEW]** Playground & Benchmark (`/dashboard/playground`) with live SSE streaming and Side-by-Side 2-Model latency/speed comparison.
- **[NEW]** Total Quota per Provider summary cards in Quota Tracker (aggregated across all pages).
- **[NEW]** Built-in `9r/auto` dynamic model, Live Health Monitor (`/dashboard/health-monitor`), and permanent Changelog page (`/dashboard/changelog`).
- **[SECURITY]** Discord 2FA Security Code (6-digit one-time code + IP & Device log), full secret sanitization in `/api/providers`, and API key masking (`GHSA-vjc7`).
- **[FIX]** 2-Round multi-key fallback (`45s` attempt timeout, `90s` model test timeout), proxy-scoped OAuth token refresh via `AsyncLocalStorage`, paced Kiro/Nous refreshes, 2-Strike Auto-Disable with automatic proxy release, Z.ai GLM OAuth fixes, 7-day sliding auth session, and Provider `Healthy / Error / Cooldown / Disabled` filter bar.
- **[PERF]** OpenCode Free CLI-style prompt caching (`ephemeral cache_control` + `prompt_cache_key`), auto re-mint on spent session, and live free-model auto-update across `/v1/models` & Providers UI.
- **[PERF]** Batched SQL queries for API keys, Turbopack standalone CI build, and rate-limit-free CDN `HEAD` auto-updater.
