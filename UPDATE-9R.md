# 9Router-HY Update Log

## Version: Next Update
**Date:** 2026-12-17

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

### 4. Auto Farm Proxy (1 Hour Interval)
**Location:** Background scheduler (`src/instrumentation.js` → `startAutoFarmScheduler`) & UI controls on `/dashboard/proxy-pools`

- Automatic proxy farming every 1 hour (auto-starts on server boot)
- Smart revalidation flow:
  1. Test all existing proxies
  2. Remove dead proxies
  3. Calculate how many new proxies needed
  4. Farm new proxies up to target
  5. Validate new proxies
  6. Save only valid ones
- Configurable via database settings & `/dashboard/proxy-pools` UI:
  - `autoFarmEnabled` - Enable/disable auto farming
  - `autoFarmIntervalHours` - Farm interval in hours (default: `1`)
  - `autoFarmMaxProxies` - Target proxy count (default: `500`, range `100–2000`)

### 5. Extended Free Proxy Sources
- 84 built-in free proxy sources (53 priority + 31 fallback) + unlimited custom sources
- Multiple source types: raw text, HTML tables, JSON
- Auto-validation before saving
- Continuous self-healing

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

---

## Technical Changes

### API Endpoints Added
- `GET /api/keys/default` - Get first active API key
- `GET /api/system/specs` - Get server CPU/RAM info
- `POST /api/proxy-pools/auto-fetch` (`auto-farm-toggle`, `auto-farm-run`, `auto-farm-status`) - Manage 1-hour Auto Farm scheduler
- Client-side `.txt` batch upload posts directly to `POST /api/proxy-pools` with progress tracking & deduplication

### Database Schema
No schema changes in this update.

### UI Components
- New Home dashboard page
- Progress bar component for batch operations
- Server specs card component
- Leaderboard charts (reused from usage page)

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

---

## Migration Notes

1. Run `npm install` if any new dependencies
2. Restart server after update
3. Check `/dashboard/home` for new dashboard
4. Test playground - should work without manual API key
5. Try uploading proxy via .txt file

---

## Next Steps

- [ ] Add more proxy sources
- [ ] Improve proxy validation speed
- [ ] Add proxy health monitoring dashboard
- [ ] Support SOCKS5 proxies
- [ ] Add proxy geographic location

---

*Last updated: 2026-12-17*
