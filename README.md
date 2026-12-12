# 9r-hy

Custom AI Routing Gateway & Next.js Dashboard based on [9Router](https://github.com/decolua/9router), tailored for **public/multi-user deployment**, **auto-rotating HTTP proxies**, and **clean monitoring**.

Repository: [`daffaajh/9r-hy`](https://github.com/daffaajh/9r-hy)

---

## ✨ Key Customizations in `9r-hy`

- **Built-in `9r/auto` Model** — Exposes `9r/auto` in `/v1/models` and dynamically routes across all active LLM models (active provider connections + no-auth free providers + custom models).
- **Per-API-Key Usage Tracking (`Req`, `In`, `Out`)** — Records and displays total requests, input tokens, and output tokens for every API key in `GET /api/keys` and the **Endpoint & Key** dashboard.
- **Total Models Counter** — `/api/usage/stats` and Usage **OverviewCards** show total available models alongside models used.
- **Auto 2-Day HTTP Proxy + Dead-Proxy Failover** — Automatically fetches and tests public HTTP proxies, applies active ones to all provider connections (API key / OAuth), replaces dead proxies during 30-minute health checks, rotates every **2 days**, and permanently deletes dead/used proxies.
- **Live Health Monitor (`/dashboard/health-monitor`)** — Real-time view of healthy vs. cooldown provider accounts, proxy pool status, 1-hour error breakdown (`429`, `401/403`, `5xx`), recent upstream errors, and 1-click cooldown reset.
- **Fast Account Fallback (Max 2 Attempts)** — Caps per-request account fallback at `2` attempts (configurable via `MAX_ACCOUNT_ATTEMPTS`) to prevent gateway/client timeouts on bulk API key or OAuth pools.
- **OpenCode Free Sync** — Updated live free models list, aligned `cli` v2 headers/User-Agent (`OPENCODE_UA`), and bounded `429 overloaded` retries (`OPENCODE_OVERLOAD_ATTEMPTS`, default `3`).
- **Session & Security Hardening**:
  - 7-day sliding dashboard session (`SESSION_MAX_AGE_SEC`), race-safe `jwt-secret` creation, and multi-value `x-forwarded-proto` handling.
  - Masked `byApiKey` keys in `/api/usage/stats` (`GHSA-vjc7` fix).
  - Bounded `h2c` upgrade body buffer (`10 MB` cap) + socket cleanup in `custom-server.js`.
  - Next.js 16 async `headers()` fix in `/api/shutdown`, circular nested-combo guard, retryable DB adapter initialization, and atomic `sql.js` writes.
- **GitHub Self-Updater** — `/api/version` and `/api/version/update` track and pull updates directly from `daffaajh/9r-hy` (`main`).

---

## 🚀 Quick Start

### 1. Clone & Install

```bash
git clone https://github.com/daffaajh/9r-hy.git
cd 9r-hy
npm install
```

### 2. Configure `.env`

Copy `.env.example` to `.env` and set strong secrets (especially for public deployment):

```env
PORT=20128
HOSTNAME=0.0.0.0
NEXT_PUBLIC_BASE_URL=http://localhost:20128

# Required for public deployment
INITIAL_PASSWORD=your-strong-password
JWT_SECRET=your-random-64-char-hex
API_KEY_SECRET=your-random-api-key-secret
AUTH_COOKIE_SECURE=true   # set true when behind HTTPS reverse proxy
```

### 3. Build & Run (Production)

```bash
npm run build
npm start
```

- **Dashboard:** `http://localhost:20128/dashboard`
- **OpenAI-compatible API:** `http://localhost:20128/v1`

For development:

```bash
npm run dev
```

---

## 🌐 Public Deployment Notes

- Run with **Node ≥ 22.5** (`node:sqlite`), **Bun**, or compiled `better-sqlite3` so SQLite does not fall back to `sql.js`.
- Run behind a reverse proxy (Nginx / Caddy / Cloudflare) that overwrites `X-Real-IP` / `X-Forwarded-For` with the real client IP.
- Keep `requireLogin` and `requireApiKey` enabled in Dashboard Settings.
- Run under a process manager (e.g., **PM2** or **NSSM**) so `/api/version/update` restarts the server automatically after pulling updates.

---

## 🔄 Updating from GitHub

```bash
git pull --ff-only origin main
npm install
npm run build
```

Or trigger `POST /api/version/update` when running under a process manager.

---

## 📦 Database Backup & Restore

Compatible with original **9Router** backups:
- Restore JSON via **Dashboard → Settings → Database Import**, or
- Copy `data.sqlite` into `%APPDATA%\9router\db\` (Windows) / `~/.9router/db/` (Linux/macOS) while the server is stopped.
