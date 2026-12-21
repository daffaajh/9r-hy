# 9Router-HY Update Log

## Version: Next Update
**Date:** 2026-12-21

---

## New Features

### 1. Home Dashboard Page
**Location:** `/dashboard/home` (accessible from Sidebar → **Home**)

New landing page with:
- **Top Providers Leaderboard** - Chart showing most used providers by request count
- **Top Models Leaderboard** - Chart showing most used models by request count  
- **Server Specifications Card** - Real-time system info:
  - CPU name and model
  - CPU usage percentage (live)
  - RAM usage percentage (live)
  - Platform/OS info
- **Quick Stats Overview** - Total requests, tokens, active connections

### 2. Playground Auto API Key
**Location:** `/dashboard/playground`

- Playground now automatically fetches and uses the first active API key
- No manual key input required
- Key is stored in memory only, never exposed in UI
- Seamless testing experience

### 3. Upload Proxy via .txt File
**Location:** `/dashboard/proxy-pools` → Batch Import

- Support uploading proxy list from .txt file
- Real-time progress bar with percentage
- Supported formats:
  - `ip:port` (HTTP proxy without auth)
  - `ip:port:username:password` (HTTP proxy with auth)
  - `http://ip:port` (with protocol)
  - `http://user:pass@host:port` (full URL format)
- Shows counter: X of Y proxies processed
- Status summary: success, duplicates, failed
- 150ms delay between API requests to avoid spam
- Auto deduplication (skips existing proxies)
- Auto-close modal after completion

### 4. Auto Farm Proxy (Continuous Background Worker)
**Location:** Background scheduler (`src/lib/network/autoHttpProxy.js` → `startAutoFarmScheduler`) & UI controls on `/dashboard/proxy-pools`

- Runs continuously in the background every 1 hour (default) while `autoFarmEnabled=true`
- Scheduler is idempotent (no duplicate timers), uses `setInterval`/`setTimeout` with `unref()` so it never blocks requests
- Each cycle:
  1. Collect all HTTP proxies
  2. **Skip proxies that are in use** (`providerSpecificData.proxyPoolId`, `usageState === "used"`, or `boundConnectionId`) — they are never tested or deleted, and count toward the target
  3. Live-test only STANDBY/UNUSED proxies one-by-one (concurrency `5`, timeout 5s)
  4. **Auto-delete standby proxies that fail** (with a double guard so an in-use proxy can never be removed)
  5. Calculate deficit = target − (in-use + valid standby), then farm replacements
  6. Validate and save only working proxies
  7. Wait 1 hour, repeat
- Configurable via database settings & `/dashboard/proxy-pools` UI:
  - `autoFarmEnabled` - Enable/disable auto farming
  - `autoFarmIntervalHours` - Farm interval in hours (default: `1`)
  - `autoFarmMaxProxies` - Target proxy count (default: `500`, range `100–10000`)

### 5. Extended Free Proxy Sources
- 84 built-in free proxy sources (53 priority + 31 fallback) + unlimited custom sources
- Multiple source types: raw text, HTML tables, JSON
- Auto-validation before saving
- Continuous self-healing

### 6. Settings & Backup Page
**Location:** `/dashboard/settings` (new page)

- **Backup & Restore**
  - Download full backup as JSON (connections, API keys, combos, settings, pricing)
  - Includes **usage data**: full `usageHistory`, daily aggregates (`usageDaily`), lifetime counters (`_meta`), and API key IP activity
  - Restore from backup file with validation, transaction-wrapped, and confirmation warning
- **Usage Statistics Summary**
  - Total Requests, Input Tokens, Output Tokens, Total Cost
  - Period filter: All Time / 30 Days / 7 Days
- **System Information**
  - App version, database size, uptime, connection count, data directory, Node version, platform

### 7. Auto Model Catalog Sync
**Location:** `src/lib/modelCatalog/sync.js`, API `/api/models/sync` & `/api/models/catalog-sync`

- Auto-refresh model capabilities & pricing from `models.dev/api.json` (daily, configurable)
- **Auto-delete deprecated models** - detects models removed upstream and logs/removes them
- **Context window stats** - distribution buckets: 4K, 8K, 32K, 128K, 200K+, 1M+
- Stores stats in catalog file for dashboard reporting
- Manual trigger endpoints:
  - `POST /api/models/sync` - run sync now (returns added/removed/bytes/stats)
  - `GET /api/models/sync` - status dashboard
  - `GET /api/models/catalog-sync` - detailed catalog info + stats
- Keeps large context models (200K+/1M+) up to date like OpenCode CLI

### 8. Run All Models Test
**Location:** `/dashboard/providers/[id]` (provider detail page)

- New **"Run All Models (X models)"** button in the Models section
- Flow:
  1. "Pancing" the provider's own `/models` endpoint to get the freshest catalog
  2. Merge live models with the static registry catalog (dedup by id)
  3. Test every resulting model via internal chat completions
- **Quota warning + confirmation modal** before running: testing all models consumes quota, and one API key / OAuth cannot be swapped for another of the same provider during the test
- Live progress indicator: `Testing... (5/20)`
- Summary after completion: `Total / Passed / Failed`
- Each model row shows result:
  - 🟢 Green border/icon + latency (ms) = success
  - 🔴 Red border/icon + error = failed
- API: `POST /api/providers/[id]/test-models` (uses `pingModelByKind`, warm-up call first then parallel)

### 9. Maintenance Mode on Launcher (Node.js 9r server)
**Location:** `D:/coding/hyeonrouter/9router/server.js` (launcher, not 9r-hy source)

- During auto-update, a lightweight maintenance HTTP server takes over the same port
- `/v1/*` and `/api/*` return JSON:
  ```json
  { "error": { "message": "System is updating. Please retry in a few seconds.", "type": "system_maintenance", "code": "service_unavailable" } }
  ```
  with HTTP `503`, `Retry-After: 30`, `X-Maintenance: true`
- Web requests return a dark-themed HTML "System Updating" page with spinner
- Flow: activate maintenance → stop 9r → download/extract → stop maintenance → start 9r
- Update now visible in logs: `New standalone release detected ... Updating...`

### 10. Kiro Credit Auto-Off
**Location:** `src/lib/network/kiroCreditGuard.js`, `src/lib/network/connectionAutoCheck.js`, `src/app/api/usage/[connectionId]/route.js`

- When a Kiro connection's remaining credit reaches **0%**, the connection is automatically switched **OFF** (`isActive: false`) to reduce server load
- Never auto re-enables a connection — it stays OFF until manually turned back ON
- Emits an alert/notification with a dedupe key so the same connection does not spam
- Only applies to Kiro connections

### 11. Combo Shows Every Available Provider/Model
**Location:** `/dashboard/combos`, `src/app/api/combos/route.js`, `src/lib/comboAvailableModels.js`, `src/shared/components/ModelSelectModal.js`

- Combo model picker is now built server-side from **active connections** (API key + OAuth), so every provider/model you have configured appears
- Custom models are included
- No more missing providers in the combo picker

### 12. Discord Webhook Consolidation (Alerts + Security)
**Location:** `/dashboard/alerts` (UI), `src/app/api/alerts/route.js`, `src/lib/alerts/alertManager.js`, `/dashboard/profile` (Security)

- Alerts page no longer has a webhook URL input: only **ON/OFF** toggle, status badge, and **Test** button
- Webhook URL now has a single source of truth: `securityCodeWebhookUrl` (Security settings) → env `DISCORD_WEBHOOK_URL` → legacy `alertWebhookUrl` (old installs)
- The same Discord webhook is used for both Security Code and Alerts
- `/dashboard/settings` is intentionally left unchanged

### 13. OpenCode Sync Models + Auto Anti-Limit
**Location:** `/dashboard/providers/opencode` (also available on every non-compatible provider page), `src/app/(dashboard)/dashboard/providers/[id]/page.js`

- **Sync Models button**
  - Scans the provider's live catalog: account-scoped `/api/providers/[id]/models` for every active connection plus the public `modelsFetcher` catalog (already loaded as suggested models)
  - Opens a popup with the diff:
    - 🟢 **New models** (in the live catalog, not in the current list) — tick to add as custom models
    - 🔴 **Old models** (in the current list, no longer upstream) — tick to delete (custom) / disable (built-in) / remove alias
    - Match count + live catalog size
  - Each item has its own checkbox; nothing is deleted unless ticked (destructive actions default off)
  - "Apply Selected" runs the ticked actions

- **Auto Anti-Limit toggle**
  - Stored per provider in settings: `providerStrategies[providerId].antiLimit`
  - When a request is rate-limited (`429` / `403` / `503`), the router retries with another proxy:
    - **No-auth providers** (OpenCode Free): the failed proxy pool is excluded and the next active pool is picked (up to 5 retries per request)
    - **Connection-based providers** (OpenCode Go/Zen): `rotateProxyForConnection()` binds the connection to the next verified working pool, returns the old pool to standby (not deleted), and retries the same connection (up to 5 retries)
  - Works with the existing proxy pool rotation strategy

- **Limit reset indicator**
  - Whenever an upstream returns `429` with a `Retry-After` header, the reset time is recorded in memory per provider (`src/lib/network/providerLimitState.js`)
  - Shown as a red badge next to the toggle: **"Limit reset: HH:MM · 62 mnt"** (reset time + remaining duration in minutes/hours), refreshed every 60s
  - `GET /api/providers/[id]/limit-status` returns the state (`id` = provider id, e.g. `opencode`); `DELETE` clears it
  - OpenCode Free has no usage endpoint (`/zen/v1/usage` is 404), so `Retry-After` is the only reliable source

### 14. OC CLI Bridge (`oc-cli`) - Node.js bridge server
**Location:** `D:/coding/hyeonrouter/oc-cli` (separate project with its own `README.md`)

- Standalone Node.js server (>= 22.5, **zero dependencies**, uses built-in `node:sqlite`)
- OpenAI-compatible and behaves like the OpenCode CLI:
  - `GET /v1/models` (catalog cached in SQLite)
  - `POST /v1/chat/completions` and any other `/v1/*` path (forwarded)
  - **SSE streaming passthrough** (no buffering)
- **Auto-generated access key** (`brg_...`) on first boot, stored in SQLite; `BRIDGE_API_KEY` env overrides it
- **SQLite** (`data/bridge.sqlite`, WAL): `api_keys`, `upstream_limits`, `model_cache`, `request_log`
- **Limit tracking per server**: upstream `429` + `Retry-After` is recorded; `GET /bridge/status` shows `resetsAt` / remaining; `LIMIT_GATE=true` fast-fails `429` while limited; `DELETE /bridge/limit` clears it
- CLI-mode headers: `x-opencode-client: cli`, OpenCode user-agent, `x-opencode-session`
- Full OpenCode request shaping ported from 9r: `src/fingerprint.js` (exact `read`/`shell` definitions, concealment of tool names containing `terminal`, dedupe, `tool_choice` retarget, history alias, `<env>` marker), plus prompt-caching hints (`prompt_cache_key`, `stream_options.include_usage`, `cache_control`), a `reasoning_content` echo, forced `stream: true` + `Accept: text/event-stream`, and a 429 retry with session re-mint
- **Tested after the port (2026-12-21): still `429`** with `Retry-After` ≈ 4187s. 9r's own wreq-js TLS client also answered 429 from the same machine, so the remaining gate looks like upstream quota/session attestation rather than TLS or body shape. Stop probing for ~1 hour: `Retry-After` keeps sliding with each attempt
- Console on boot prints only: bridge name, listen address, **IPv4 addresses** (like a VPS panel shows), and the **API key**; the same `ipv4` list is in `GET /bridge/status`
- Error responses follow the default OpenAI/OpenCode shape and never mention the bridge: `{"error":{"message":"Invalid API key",...}}`, `{"type":"error","error":{"type":"RateLimitError","message":"Rate limit reached. Retry after Ns."}}`
- Upstream `429` bodies are normalized too (upstream limit wording/type is replaced with `RateLimitError`, keeping status and `Retry-After`)
- Upstream is configurable: `UPSTREAM_BASE_URL` + `UPSTREAM_V1_PREFIX` (`/zen/v1` for OpenCode, `/v1` for 9Router)
- Tested against a mock upstream: SSE stream, 429 record/forward, limit gate (no upstream call), clear limit, `401` without key, auto-generated key

**Planned next:** a toggle on the OpenCode provider page ("OpenCode Combo") and combo orchestration that falls back across bridge servers when 9r's OpenCode is limited.

### 15. OpenCode Combo (9r side)
**Location:** OpenCode provider pages (`/dashboard/providers/opencode`, `opencode-zen`, `opencode-go`) and `src/app/api/opencode-combo/route.js`

- New **OpenCode Combo** card with an ON/OFF toggle
- Manage bridge servers: **name**, **base URL** (`http://` or `https://`), and **bridge API key**
  - Stored keys are masked; leaving the key field empty keeps the stored key
  - **Test** button per server: probes `<origin>/bridge/health` (public) and `<base>/v1/models` with the key; shows `OK · N models · Xms` or the failure reason (`POST /api/opencode-combo { action: "test" }`)
  - **Per-server limit badge**: reads each bridge's `/bridge/status` and shows `Limit: HH:MM · 62 mnt` (red) or `No limit` (green); runs on load/save and via the **Check limits** button (`POST /api/opencode-combo { action: "status" }`)
- On enable / **Save & Apply**:
  - Each server becomes an OpenAI-compatible provider node (`ocb-<slug>` prefix) with an API-key connection
  - The bridge's `/v1/models` is fetched server-side (no CORS) so each server's models are known
  - The managed combo **`OpenCode-Combo`** is created/updated: for every model, `oc/<model>` (9r OpenCode) comes first, then `<server-prefix>/<model>` for each bridge server → automatic fallback when 9r is limited
  - Toggle OFF removes the managed combo from the Combo page (the server config stays; re-enabling recreates it)
- Every bridge server is a separate provider connection, so usage/limits are counted per server name
- Bridge provider nodes (`ocb-` prefix) are hidden from the Providers list, so servers are managed only inside the OpenCode Combo card
- The server list shows 12 rows by default with a **Show all (N)** / **Show less** toggle
- **Model list + test** (inside the card):
  - Each model in the managed combo is listed with its members per server (`9r`, bridge names) as chips
  - Click a chip to test that member (`POST /api/models/test`), or **Test** to test every member of the model; the dot turns 🟢 ok / 🔴 error / 🟡 testing and shows latency
  - Delete (×) removes the model from the combo: it is stored in `excludedModels` (settings) and never re-added on Save & Apply; restore it from the "Dihapus dari combo" chips
  - **Test Run All System**: tick models (Select all / Clear) and run them all; every member (9r + each bridge server) is tested sequentially and the summary counts them together, e.g. `4/6 ok · 6/6 tested`
  - Note: `oc/<model>` falls back transparently through the bridge connections; the managed combo is still available when a client calls `OpenCode-Combo` directly
- **Transparent fallback (route stays `oc/<model>`)**
  - Each bridge server is also registered as an extra account of the OpenCode provider itself (`providerSpecificData.opencodeBridge: true`, `baseUrlOverride: <bridge>/v1/chat/completions`)
  - When the 9r free lane fails, the account loop moves to the next bridge account without changing the model name (`src/sse/services/auth.js` no-auth branch)
  - Bridge accounts never get a persistent model lock, so they stay usable on the next request (`src/sse/handlers/chat.js`)
  - `buildUrl` honors the per-connection URL override (`open-sse/executors/default.js`)
  - Toggle OFF removes the bridge accounts and the managed combo

**Backup coverage:** `/api/backup` uses `exportDb()`, which already includes the combo (`combos` table), bridge nodes (`providerNodes`), bridge API keys (`providerConnections`) and the card config (`settings.opencodeCombo`). Restore (`/api/backup/restore` → `importDb`) restores all of them, so the OpenCode Combo survives backup/restore.

### 16. Request Admission Queue
**Location:** `src/lib/network/requestQueue.js`, hooked in `handleChat` (`src/sse/handlers/chat.js`)

- Every API chat request goes through one shared queue, so the server accepts many requests whether they target the same or different providers
- Defaults (all configurable):
  - `REQUEST_LIMIT_PER_MINUTE` = `60` (rolling 1-minute window)
  - `REQUEST_MAX_CONCURRENCY` = `32` in flight
  - `REQUEST_QUEUE_MAX` = `200` waiting
  - `REQUEST_QUEUE_MAX_WAIT_MS` = `60000`
- Requests over the limits **wait in the queue** instead of failing immediately
- Only when the queue is full or the wait is too long, the client gets:
  ```json
  { "error": { "message": "System sedang mengantri penuh, coba lagi sebentar.", "type": "queue_full", "queue": { "...": "..." } } }
  ```
  with HTTP `503` and `Retry-After: 5`
- A streaming response keeps its slot until the stream finishes (released on close/cancel)
- An aborted client request releases its queue position

  > **Tested 2026-12-21:** OpenCode Free returned `429 FreeUsageLimitError` even through 6+ different public proxy IPs (direct request also 429; `/zen/v1/models` stays 200). Also tested with 9r's own `wreq-js` TLS client (BoringSSL cipher list, `opencodeTlsClient.js`) → still `429`, `Retry-After` ≈ 1 hour. So the limit is upstream quota/account-based, not IP- or TLS-fingerprint-only. Proxy rotation cannot bypass it. Anti-limit still helps providers whose limits are per-IP.

---

## Bug Fixes

### 1. Farm Proxy Not Saving
**Issue:** Farm proxy showed "success" but proxies weren't saved to database

**Root Cause:**
- `createProxyPool()` in `src/lib/db/repos/proxyPoolsRepo.js` had no error handling
- Always returned pool object even if database insert failed
- No verification that data was actually saved

**Fix:**
- Added try-catch block to capture database errors
- Added verification by reading back inserted data
- Return `null` on failure, return `pool` only on success
- Added console.error for debugging
- Updated `farmProxies()` and `runAutoHttpProxyCycle()` to check for null before counting

**Files Changed:**
- `src/lib/db/repos/proxyPoolsRepo.js` - createProxyPool function
- `src/lib/network/autoHttpProxy.js` - farmProxies and runAutoHttpProxyCycle functions

### 2. Auto Farm Counter Inaccuracy
**Issue:** `revalidateAndFarm()` incremented counters even when `createProxyPool()` returned `null`

**Fix:**
- Added `if (created)` guard before incrementing `farmedCount`, adding to `excludeUrls`, and decrementing `remainingToFarm`
- Failed proxies are now correctly retried on the next pass

**File Changed:**
- `src/lib/network/autoHttpProxy.js` - `revalidateAndFarm` function

### 3. Kilo Code Model Listing
**Issue:** Kilo Code had no models-listing entry, so `/api/providers/[id]/models` returned "does not support models listing" for it.

**Fix:**
- Added a `kilocode` entry pointing at `https://api.kilo.ai/api/gateway/models` (public catalog, OpenAI-shaped response)

**File Changed:**
- `src/app/api/providers/[id]/models/route.js` - `PROVIDER_MODELS_CONFIG`

### 4. Settings Page Lint Errors
**Issue:** React Compiler/purity lint errors in new settings page (`Date.now()` during render, redundant effect)

**Fix:**
- `useState(() => Date.now())` for initial time
- Interval-based time updates without synchronous setState in effect
- `formatUptime(startTime, currentTime)` receives time as parameter (pure function)
- ESLint clean, no warnings

### 5. Follow-up Fixes from Deep Audit

**Combo picker wiring**
- `providerGroups` (server-built catalog from active connections) now reaches every `ModelSelectModal`: judge, System One router, capacity adapter, and "Add Model to Combo"
- `CapacityAdapterSection` and `ComboFormModal` now accept the prop instead of ignoring it
- File: `src/app/(dashboard)/dashboard/combos/page.js`

**Auto Farm safety**
- Standby proxies get **one retry** before being considered dead (a single network blip no longer deletes them)
- Deletion is guarded by `hasDirectInternetConnectivity()`: if the machine is offline, no standby proxy is deleted that cycle
- Shared farm lock: `revalidateAndFarm` skips while a manual farm runs, and `farmProxies` / `runAutoHttpProxyCycle` skip while the background auto farm runs (no overlapping state writes / duplicate proxies)
- File: `src/lib/network/autoHttpProxy.js`

**Run All Models**
- Custom models from the DB are now included in the tested catalog
- User-disabled models are excluded
- Parallel testing is bounded (`TEST_CONCURRENCY = 3`) instead of unbounded `Promise.all`
- File: `src/app/api/providers/[id]/test-models/route.js`

**Kiro credit probe for API-key connections**
- Hourly auto check now probes quota for Kiro connections using `apiKey` (`authMethod === "api_key"`), not only OAuth `accessToken`, so 0% API-key accounts are switched OFF too
- File: `src/lib/network/connectionAutoCheck.js`

---

## Technical Changes

### API Endpoints Added
- `GET /api/keys/default` - Get first active API key
- `GET /api/system/specs` - Get server CPU/RAM info
- `GET /api/system/info` - App version, DB size, uptime, connections, node version
- `GET /api/backup` - Download full backup (JSON, includes usage stats)
- `POST /api/backup/restore` - Restore from backup file
- `GET /api/models/sync` - Model catalog sync status + stats
- `POST /api/models/sync` - Manual model catalog sync
- `GET /api/models/catalog-sync` - Detailed catalog info + context distribution
- `POST /api/providers/[id]/test-models` - Test all models of a provider
- `GET /api/providers/[id]/limit-status` - Last recorded 429 reset time for a provider (in-memory, `id` = provider id)
- `DELETE /api/providers/[id]/limit-status` - Clear the recorded limit state
- `GET /api/opencode-combo?provider=<id>` - Read OpenCode Combo config (keys masked)
- `PUT /api/opencode-combo?provider=<id>` - Save servers, enable/disable and rebuild the managed `OpenCode-Combo`
- `POST /api/opencode-combo?provider=<id>` (`action: "test"`) - Probe a bridge server (health + authenticated `/v1/models`)
- `POST /api/opencode-combo?provider=<id>` (`action: "status"`) - Read each bridge's limit state (`/bridge/status`)
- `POST /api/proxy-pools/auto-fetch` (`auto-farm-toggle`, `auto-farm-run`, `auto-farm-status`) - Manage 1-hour Auto Farm scheduler
- Client-side `.txt` batch upload posts directly to `POST /api/proxy-pools` with progress tracking & deduplication

### Database Schema
No schema changes in this update.

### UI Components
- New Home dashboard page
- New Settings page (backup/restore, usage stats, system info)
- Progress bar component for batch operations
- Server specs card component
- Leaderboard charts (reused from usage page)
- "Run All Models" button + quota warning modal + per-model status/latency in provider detail page
- Combo model picker fed from active connections (API key + OAuth)
- Alerts page simplified to ON/OFF + Test (webhook URL lives in Security settings)

---

## Configuration

Stored in SQLite `settings` (editable from `/dashboard/proxy-pools` UI):
```json
{
  "autoFarmEnabled": false,
  "autoFarmIntervalHours": 1,
  "autoFarmMaxProxies": 500
}
```
Built-in proxy sources: `84` (`53` priority + `31` fallback) + custom user sources.

Anti-limit / no-auth proxy rotation (stored in `providerStrategies`):
```json
{
  "providerStrategies": {
    "opencode": {
      "antiLimit": true,
      "rotateStrategy": "round-robin"
    }
  }
}
```

Environment (model catalog):
```env
MODEL_CATALOG_SYNC=off   # disable automatic daily sync if needed
```

Environment (request queue, optional):
```env
REQUEST_LIMIT_PER_MINUTE=60
REQUEST_MAX_CONCURRENCY=32
REQUEST_QUEUE_MAX=200
REQUEST_QUEUE_MAX_WAIT_MS=60000
```

---

## Migration Notes

1. Run `npm install` if any new dependencies
2. Restart server after update
3. Check `/dashboard/home` for new dashboard
4. Check `/dashboard/settings` for backup/restore & usage stats
5. Test playground - should work without manual API key
6. Try uploading proxy via .txt file
7. Open a provider page and click **Run All Models** — confirm the quota warning appears, then verify green/red results
8. Alerts: set the Discord webhook once in Security (`/dashboard/profile`); on `/dashboard/alerts` you only toggle ON/OFF and press Test
9. Combo: open the model picker and check that all providers/models from your active connections appear
10. Kiro: a connection at 0% credit switches itself OFF and stays OFF until re-enabled
11. OpenCode: click **Sync Models** on the provider page, review the popup, tick what to add/delete, then Apply
12. OpenCode: turn on **Auto Anti-Limit** and make sure at least 2 active proxy pools exist for rotation
13. OpenCode: after a 429, the provider page shows **Limit reset: HH:MM** (from `Retry-After`)
14. OpenCode Combo: open the OpenCode provider page, toggle ON, add each bridge server (name + base URL + bridge API key), then **Save & Apply**; `OpenCode-Combo` appears on the Combo page
15. Launcher: set `SKIP_UPDATE=false` once to force an update, then back to `true` if instant boot is preferred

---

## Next Steps

- [x] Add more proxy sources
- [x] Add proxy health monitoring dashboard (part of Home + Proxy Pools)
- [x] Model catalog auto-update with deprecated cleanup
- [x] OC CLI bridge server (`oc-cli`: SSE, SQLite, auto API key, limit tracking)
- [x] OpenCode Combo toggle + bridge orchestration in 9r (managed `OpenCode-Combo`, backed up)
- [ ] Improve proxy validation speed
- [ ] Support SOCKS5 proxies
- [ ] Add proxy geographic location
- [ ] API key encryption at rest
- [ ] Export usage to CSV/Excel

---

*Last updated: 2026-12-21*
