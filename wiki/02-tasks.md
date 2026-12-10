---
name: Task List — All Phases and Acceptance Criteria
description: 35 tasks across 5 phases + code review remediation. Security, wind map, hardening, production, backlog, code quality.
type: wiki
---

# Task List — 39 Items Across 7 Phases + Code Review

---

## Phase 0: Account Setup (✅ COMPLETE — May 2026)

**Purpose:** Establish institutional ownership of all critical infrastructure accounts under club identity before deployment.  
**Owner:** web@skyhighparagliding.org.au (club Google Workspace)  
**Credential Storage:** Club password manager (web@ account) + encrypted file in Google Drive (backup)  
**Status:** All 4 tasks complete. Phase 4 deployment unblocked.

### TASK-ACCT-001 ✅ Create GitHub Organization for Club
- **Completed:** 2026-05-15
- **What was done:** Created GitHub org `SkyHighParagliding` (email: web@skyhighparagliding.org.au). Made SkyHigh repo public (Free plan requirement). Transferred repo from `jonpamment-prog/SkyHigh` → `SkyHighParagliding/SkyHigh`. Updated local remote: `git remote set-url origin https://github.com/SkyHighParagliding/SkyHigh.git`

### TASK-ACCT-002 ✅ Create Railway Project for Club
- **Completed:** 2026-05-15
- **What was done:** Created Railway project under SkyHighParagliding org (trial account). Linked to GitHub repo with auto-deploy on `main`. Created PostgreSQL database service (online, Railway-hosted). DATABASE_URL auto-injected by Railway. App deployed and running at https://skyhigh-production.up.railway.app

### TASK-ACCT-003 ✅ Create Cloudflare R2 Account for Club
- **Completed:** 2026-05-15
- **What was done:** Created Cloudflare account (web@skyhighparagliding.org.au). Created R2 bucket `skyhigh-media`. Enabled Public Development URL. Generated API token (Object Read & Write). All credentials stored in `.env` and club password manager.

### TASK-ACCT-004 ✅ Obtain Gemini API Key from Club Google Workspace
- **Completed:** 2026-05-16
- **What was done:** Obtained Gemini API key via Google AI Studio (web@skyhighparagliding.org.au). Key installed in `.env` as `GEMINI_API_KEY`. Stored in club password manager.

---

## Code Review Remediation (Sonnet — 2026-05-07)

Identified by running the code-simplifier plugin with Sonnet 4.6. Plan file: `C:\Users\User\.claude\plans\make-a-plan-to-sleepy-biscuit.md`

### TASK-REVIEW-A ✅ Constants & Utilities (Foundation)
- **Status:** ✅ DONE — commit `673fa74`
- **What:** Added `PLAY_SPEEDS`, `PlaySpeed`, `nextSpeed()`, `TRAY_HANDLE_HEIGHT_PX` to `windMapTypes.ts`. Added `formatWindMapTime()` to `dateUtils.ts`.
- **Acceptance Criteria:** Both utilities exported and consumed by wind map components.

### TASK-REVIEW-B ✅ React.memo + useCallback Stabilisation
- **Status:** ✅ DONE — commit `673fa74`
- **What:** `WindCanvas` wrapped in `React.memo`. `cycleSpeed` wrapped in `useCallback` using `nextSpeed()`. `onTransformChange` inline arrow extracted to stable `handleTransformChange`. `formattedTime` uses shared utility.
- **Acceptance Criteria:** Tray toggle does not trigger `WindCanvas` re-render (verify via React DevTools Profiler).

### TASK-REVIEW-C ✅ Accessibility Batch (Critical fix)
- **Status:** ✅ DONE — commit `673fa74`
- **What:** `inert={!trayOpen}` on tray content. `aria-hidden` on all decorative icons. `aria-label` on play/speed buttons. `aria-label` + `aria-valuetext` on timeline slider.
- **Acceptance Criteria:** Tab through closed tray — focus must not land on hidden controls. Screen reader announces slider as human time string, not Unix ms.

### TASK-REVIEW-D ✅ Tray + Mode Toggle Extraction
- **Status:** ✅ DONE — commit `9b324fe`
- **Prerequisites:** A, B, C
- **Estimated effort:** M (~27% daily / ~5.5% weekly at Sonnet)
- **What:** Extract ~47-51 LOC tray JSX into `src/components/windmap/WindMapScrubberTray.tsx`. Extract 17-line modeToggle JSX into `src/components/windmap/WindMapModeToggle.tsx`. Eliminates all current duplication between the two wind map components. *(Superseded 2026-10-04, `e949172`: both extracted components were later deleted when site maps were unified onto `SitesWindMap.tsx`.)*
- **Acceptance Criteria:** Both wind map views render identically. `tsc --noEmit` clean for changed files. Tray and mode toggle function correctly.

### TASK-REVIEW-E ✅ Remove backdrop-blur from Tray Body
- **Status:** ✅ DONE — commit `036a8bc`
- **Prerequisites:** D (targets the extracted component)
- **Estimated effort:** XS (~5% daily / ~1% weekly at Sonnet)
- **What:** Replace `backdrop-blur-md` on tray body with `bg-black/60`. Eliminates GPU compositor pressure during 300ms Canvas animation on Android.
- **Acceptance Criteria:** Animation smooth on mobile emulation. Visual appearance preserved (dark tray over dark canvas).

### TASK-REVIEW-G ✅ Admin grid fetch-now routes: await result, update status keys
- **Status:** ✅ DONE — commits `b0edb5b`, `9621169`
- **What:** Manual "Fetch Now" buttons were fire-and-forget — `xGridLastRun` settings keys were never updated after manual fetches, and errors were silently swallowed. Fixed: routes now await the fetch and write `LastRun`/`LastResult` on success/failure. Settings endpoint now derives grid last-run timestamps directly from `wind_grid_data.updatedAt` and `extended_wind_grids.computedAt` — the definitive source of truth regardless of trigger type.
- **Acceptance Criteria:** Admin panel timestamps update after manual fetch. Errors surface as red toast.

### TASK-REVIEW-F ✅ useWindPlayback Hook (Optional)
- **Status:** ✅ DONE — verified 2026-09-15 (already implemented in an earlier session; the deferred note was stale)
- **Prerequisites:** A, B, C, D
- **Estimated effort:** M-L (~40% daily / ~8% weekly at Sonnet)
- **What:** Extract playback state (`isPlaying`, `speed`, `currentTime`, interval effect) into `src/hooks/useWindPlayback.ts`. Further reduces duplication between the two wind map components.
- **Acceptance Criteria:** Playback and scrubber function correctly. `tsc --noEmit` clean.
- **Outcome:** `src/hooks/useWindPlayback.ts` exists and is consumed by both `WindMapProto.tsx` and `SitesWindMap.tsx` (identical destructure of `currentTime/isPlaying/playSpeed/togglePlay/cycleSpeed/…`). The `setInterval`/`nextSpeed`/`formatWindMapTime` internals live only in the hook — no duplication remains. *(`WindMapProto.tsx` was deleted 2026-10-04 in `e949172`; `SitesWindMap.tsx` is now the sole consumer.)*

## Phase 1: Security Hardening (✅ All Complete)

Completed 2026-04-30 after security audit. Focus: OWASP Top 10 coverage.

### TASK-001 ✅ SQL Injection Prevention
Parameterize all dynamic SQL queries. Use bound parameters for user input.
- **Acceptance Criteria:** No string interpolation in SQL; all inputs passed as `$1, $2, ...` in parameterized queries.
- **Completed:** 2026-04-15. All `server/routes/` use parameterized queries via pg/sqlite3 drivers.

### TASK-002 ✅ Plaintext Password Guard
Add console warning on startup if admin password is plaintext.
- **Acceptance Criteria:** Server logs warning if `DEFAULT_ADMINS` contains plaintext passwords; no hardcoded secrets in code.
- **Completed:** 2026-04-16. Warning logs on startup if password is plaintext.

### TASK-003 ✅ CSRF Token Protection
Implement CSRF tokens for all POST/PUT/DELETE mutations.
- **Acceptance Criteria:** Every mutation endpoint validates CSRF token. GET requests exempt. Token stored in-memory (dev) or Redis (production, TBD).
- **Completed:** 2026-04-17. CSRF middleware on all mutation routes. Token validation enforced.

### TASK-004 ✅ SSRF Prevention
Validate all external API URLs to prevent Server-Side Request Forgery.
- **Acceptance Criteria:** Gemini, Open-Meteo, and TidyHQ requests use allowlisted domains only. No user-controlled URLs passed to fetch.
- **Completed:** 2026-04-18. All external API calls hard-coded; no user-controlled URLs.

### TASK-005 ✅ Hardcoded Secret Removal
Remove all hardcoded API keys, tokens, and credentials from source code.
- **Acceptance Criteria:** All secrets in `.env` or `.env.example`; no plaintext keys in code. `.env` in `.gitignore`.
- **Completed:** 2026-04-19. All secrets moved to `.env.template` with documentation.

### TASK-006 ✅ Rate Limiting
Implement rate limiting on public endpoints to prevent abuse.
- **Acceptance Criteria:** GET /api/sites limited to 100 req/min per IP. POST endpoints (login, submit flight) limited to 10 req/min per IP.
- **Completed:** 2026-04-25. Rate limiter middleware on all public routes.

### TASK-007 ✅ PostgreSQL Connection Pooling
Configure PostgreSQL connection pool for production.
- **Acceptance Criteria:** Pool size = 10 in production, 2 in dev. Idle timeout = 30s. Connection timeout = 5s.
- **Completed:** 2026-04-26. `pgDb.ts` configures pool with correct limits.

---

## Phase 2: Wind Map & Weather Infrastructure (✅ All Complete)

Completed 2026-05-05. Focus: Real-time wind data, scheduled jobs, grid caching.

### TASK-008 ✅ Grid Caching (Core)
Fetch and cache ECMWF continental wind grids (Victoria 0.35°, Wide 2.0°) in database.
- **Acceptance Criteria:** Grids fetched daily at 5:00am (Victoria) and 5:13am (Wide) Melbourne time. Cached in `wind_grid_data` table. 7-day rolling cleanup (delete > 7 days old).
- **Completed:** 2026-04-28. `victoriaGrid.ts` handles fetch and cleanup. Runs on schedule.

### TASK-009 ✅ Scheduled Jobs Infrastructure
Set up cron-like scheduler for daily grid fetch, TidyHQ sync, and other periodic tasks.
- **Acceptance Criteria:** Scheduler runs every minute, checks which tasks are due (Melbourne time). No polling loop; event-driven.
- **Completed:** 2026-04-28. Cron-like scheduler in `weather.ts`. Runs on startup and every minute thereafter.

### TASK-010 ✅ Startup Catch-Up
On server restart, if grid was never fetched or last fetch > 12 hours ago, trigger fresh fetch with delay.
- **Acceptance Criteria:** Startup detects stale grid (using fetch timestamp, not data age). If stale, schedules fetch after 60s (Victoria) / 3min (Wide) to allow server initialization.
- **Completed:** 2026-05-01. Startup check looks at `victoriaGridLastRun` and `wideGridLastRun` settings. Fetches if > 12 hours ago.

### TASK-011 ✅ Open-Meteo API Key Support
Add optional Open-Meteo API key to speed up weather queries.
- **Acceptance Criteria:** `OPENMETEO_API_KEY` env var recognized. If set, queries use paid tier (1000 req/day). If not, uses free tier (100 req/day).
- **Completed:** 2026-05-01. `weather.ts` checks for key and configures tier accordingly.

### TASK-012 ✅ Manual Grid Fetch Trigger
Admin dashboard button to manually trigger grid fetch immediately.
- **Acceptance Criteria:** Admin-only endpoint POST /api/admin/grid-fetch-now. Returns 200 with fetch status. No blocking (fire-and-forget).
- **Completed:** 2026-05-02. Endpoint returns immediately; fetch runs in background. No infinite spinner.

### TASK-013 ✅ 7-Day Rolling Cache
Database cleanup removes grids older than 7 days every fetch cycle.
- **Acceptance Criteria:** After each grid fetch, delete all `wind_grid_data` rows where fetch_time < NOW() - 7 days.
- **Completed:** 2026-04-28. Cleanup runs in `victoriaGrid.ts` after each fetch.

### TASK-014 ✅ Bulk Hero Image Upload
Admin can upload multiple hero images at once for sites.
- **Acceptance Criteria:** Admin dashboard file picker (multi-select). Images validated (magic bytes, Gemini moderation). Stored to R2 or `/uploads/`. Site associations created/updated.
- **Completed:** 2026-05-02. Bulk upload in admin panel. Images validated and stored.

### TASK-015 ✅ Admin Default Wind Map Center + Zoom Button
Admin button sets default viewport (center lat/lon, zoom level) for wind map.
- **Acceptance Criteria:** Admin panel has "Set Default View" button. Clicking stores current map center + zoom to database. On page load, wind map opens at that viewport.
- **Completed:** 2026-05-03. Button saves to database. Frontend reads on load via SettingsContext.

### TASK-016 ✅ Settings Context Fix (Frontend)
Wind map viewport settings (center, zoom) persisted across page reloads.
- **Acceptance Criteria:** SettingsContext reads from database and localStorage. Wind map viewport restored on page load.
- **Completed:** 2026-05-03. Frontend loads settings from API and localStorage on mount.

### TASK-017 ✅ Public Sites Cache Pagination Fix
Public sites list cache now respects pagination parameters.
- **Acceptance Criteria:** If request includes `?limit=500` or `?offset=...`, bypass cache and fetch fresh. Cache only for default pagination (no limit/offset params).
- **Completed:** 2026-05-04. Cache check in `server/routes/sites/index.ts` bypasses if custom pagination params present.

### TASK-018 ✅ Open-Meteo Integration + Fallback
Wind data sourced from pre-cached ECMWF grids; Open-Meteo available as fallback.
- **Acceptance Criteria:** Wind map uses cached ECMWF first. If cache miss, falls back to Open-Meteo API. Bilinear interpolation at render time.
- **Completed:** 2026-05-05. Interpolation in `windmapUtils.ts` uses cached grid data; API fallback available. *(`windmapUtils.ts` no longer exists; interpolation now lives in `windInterpolation.ts`.)*

---

## Phase 3: Short-Term Hardening (✅ All Complete)

Completed 2026-05-07. Security and code quality improvements.

### TASK-019 ✅ JSON.parse Guards
Add try-catch guards to all JSON.parse() calls.
- **Acceptance Criteria:** Guards implemented in:
  - Server: `server/routes/sites/crud.ts` (safeJsonParse), `server/routes/sites/archive.ts`, `server/routes/sites/media.ts`, `server/routes/procedures.ts`, `server/routes/sites/helpers.ts`
  - All guards return safe fallback (empty array, empty object, or default value)
- **Completed:** 2026-05-07. All JSON.parse calls protected.

### TASK-020 ✅ Proper Pagination for 6 List Endpoints
Add limit/offset validation and X-Total-Count header.
- **Acceptance Criteria:** 6 endpoints (GET /api/sites, /contacts, /contacts/search, /procedures, /news, /pageviews) validate `?limit` (1–500, default 50) and `?offset` (≥0, default 0). Return `X-Total-Count` header with total results. Pagination params returned in response body (total, limit, offset, hasMore).
- **Completed:** 2026-05-07. All 6 endpoints return X-Total-Count header + pagination response body.

### TASK-021 ✅ Structured Logging
Replace all `console.log/warn/error` with structured JSON logging.
- **Acceptance Criteria:** All server-side logs emit JSON with timestamp, level, context, message, and optional data. Implemented in `server/utils/logger.ts`. Used throughout codebase via `createLogger()` factory.
- **Completed:** 2026-04-30. Structured JSON logging implemented and in use.

### TASK-022 ✅ Input Validation Middleware
Add input validation to mutation endpoints.
- **Acceptance Criteria:** POST/PUT/DELETE endpoints validate request body. Return 400 with field-level error messages. Custom validation middleware in `server/middleware/validation.ts` (not Zod, but functional equivalent).
- **Completed:** 2026-05-07. Custom validation middleware with sanitizeString, validateEmail, validateUrl, phoneNumber rules.

### TASK-023 ✅ constants.ts for Magic Numbers
Centralize all hardcoded configuration values.
- **Acceptance Criteria:** Create `server/constants.ts` with: DEFAULT_LIMIT (50), MAX_LIMIT (500), SESSION_TTL_MS, CSRF_TOKEN_EXPIRY_MS, cache TTLs, rate limit windows, API limits, database pool config. Replace hardcoded numbers.
- **Completed:** 2026-05-07. `server/constants.ts` created with 40+ constants. Imported by: pagination.ts, sessionTokens.ts, csrf.ts.

### TASK-024 ✅ Database Indexes for Production
Add indexes to PostgreSQL for production performance.
- **Acceptance Criteria:** Indexes on sites, contacts, news, pages, weather, sessions, and more. Created as migration `server/migrations/050_add_performance_indexes.ts` with 20+ indexes.
- **Completed:** 2026-04-28. Migration 050 creates all production indexes.

### TASK-025 ✅ Session Token Hardening
Extend token TTL logic and add cleanup.
- **Acceptance Criteria:** Session tokens have 24-hour TTL (not 7 days as originally planned). Automatic cleanup scheduler removes expired tokens every hour. IP/userAgent tracking for session validation.
- **Completed:** 2026-04-30. SessionManager in `server/utils/sessionTokens.ts` with TTL, cleanup scheduler, and activity tracking.

---

## Phase 4: Production Deployment Prep (✅ 3 of 4 Complete)

Infrastructure and configuration hardening. Status: 2026-05-07.

### TASK-026 ✅ PostgreSQL Provisioning
Set up PostgreSQL instance on Railway.
- **Acceptance Criteria:** PostgreSQL accessible via `DATABASE_URL` env var. Connection pooling configured with pool size, idle/connection timeouts, statement timeout.
- **Completed:** 2026-04-30. `server/pgDb.ts` fully configured with:
  - Connection pool max=20, idle timeout=60s, connection timeout=10s, statement timeout=30s
  - Pool monitoring and error logging
  - Automatic param conversion (? → $1, @param → $1, etc.) for compatibility with SQLite codebase

### TASK-027 ✅ Cloudflare R2 Configuration
Set up R2 bucket and credentials.
- **Acceptance Criteria:** R2 bucket created. Credentials (account_id, access_key_id, secret_access_key) in `.env`. `storage.ts` configured to use R2 in production with fallback to local `/uploads/` in dev.
- **Completed:** 2026-04-30. `server/storage.ts` with:
  - Full R2 S3 client support via AWS SDK
  - Env vars: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME, R2_PUBLIC_URL
  - Fallback to local filesystem if R2 not configured
  - Consistent key namespace (images/, branding/, attachments/, submissions/)

### TASK-028 ⬜ CSRF Redis Store for Multi-Instance
Move CSRF tokens from in-memory to Redis for multi-instance support.
- **Acceptance Criteria:** CSRF tokens stored in Redis (24-hour TTL). Works across multiple server instances. Fallback to in-memory if Redis unavailable (dev mode).
- **Status:** Deferred — single-instance Railway deployment does not require Redis. CSRF currently in-memory (`server/utils/csrf.ts`). Can implement if multi-instance scaling needed.

### TASK-029 ⚠️ Harden DEFAULT_ADMINS for Production
Ensure no hardcoded admins in production.
- **Acceptance Criteria:** `DEFAULT_ADMINS` documented as dev-only. Production admin created via one-time setup script. No plaintext passwords in code or config.
- **Status:** Partial — DEFAULT_ADMINS loaded from env var in `server/routes/auth.ts`. Passwords not in code, but no setup script yet. Recommend: document env var format in .env.template.

---

## Phase 5: Feature Backlog (⬜ All TODO)

Long-term feature requests. No timeline committed.

### TASK-030 ✅ Siteguide Version Change Email Notification
Email admin when site guide version changes on siteguide.org.au.
- **Acceptance Criteria:** Cron job checks siteguide.org.au every day. On version change, send email to site contacts. Log notification in admin dashboard.
- **Status:** ✅ DONE — 2026-09-15
- **Outcome:** The daily cron (`scheduledJobs.ts`, `schedSiteguideHour/Minute`, default 05:00 Melbourne), change detection, and DB logging (`siteguide_version_checks`, surfaced via `GET /api/sites/siteguide-version-check/status`) already existed. The **missing email** was added: `notifySiteguideVersionChange()` in `server/utils/siteguideVersionCheck.ts` emails admins (from `contacts.isAdmin`) plus the configurable `siteguideAlertRecipients` setting (default `jonpamment@gmail.com`) via Resend, called from the scheduled change branch before the auto zone-download + re-import. Best-effort — a send failure is logged, never throws. `tsc --noEmit` clean.
- **Not runtime-verified:** no real email sent (needs `RESEND_API_KEY` + a live version change); mirrors the proven `gridAlerts.ts` send path.

### TASK-031 ✅ Pilot XC Flight History Export
Pilots can export their XC flight history as CSV or GPX.
- **Acceptance Criteria:** Pilot page with download button. Exports all flights submitted by that pilot. CSV includes distance, date, landing zone. GPX includes track (if available).
- **Status:** ✅ DONE — 2026-06-03. `GET /api/flights/export?format=csv|gpx` in `server/routes/flights.ts`; "Export All" menu in `src/pages/FlightHistory.tsx`.

### TASK-036 ✅ Thermal map — distinguish overcast from cumulus
The thermal map drew cumulus glyphs almost everywhere, including under solid
overcast. The cumulus gate (`ccl != null && blh - ccl >= 50`) is purely
thermodynamic: it answers "if thermals are the cloud-maker, will they mark?" but
is blind to advected stratiform cloud. Worse, its failure mode is *inverted* —
`ccl = (T − Td) × 125`, so humid overcast gives a small spread, a low CCL, a
large `blh − ccl`, and therefore the biggest, brightest glyphs exactly where the
sky is solid grey. Spec: `wiki/prompts/TASK-036.md`.
- **What changed:** Fetch `cloud_cover` + `cloud_cover_low` into the thermal grid
  (free on the tiers already in use; both added as THERMAL_OPTIONAL so a NaN run
  cannot veto the forecast axis, and as *optional* fields on `ThermalPoint` per
  the persisted-shape rule). Two new overlay rasters drive three mutually
  exclusive map states: plain = genuinely blue, white glyphs = cumulus (density
  now encodes areal coverage, size/brightness still encode `blh − ccl` depth),
  dark diagonal hatch = stratiform sheet. Overdevelopment triangles are
  deliberately NOT suppressed by overcast. Help modal and both legends rewritten
  — the shipped text claimed "plain areas are typically blue days", which was
  false while plain meant "blue OR overcast".
- **Acceptance Criteria:** Three states render distinctly from real grid data;
  no cell is both hatched and stippled; a grid cached without cloud fields
  degrades to pixel-identical output.
- **Verified:** 2026-09-14 against real ECMWF data at 2026-09-14 13:00 Melbourne
  (clear 1523 / cumulus 3240 / sheet 2733 cells). Hatch + zero glyphs confirmed
  over the East Gippsland sheet; `tsc --noEmit` clean. Hatch was white at α 0.18
  in the first revision — measured 1.15:1 against the sheet and needed a 6×
  contrast stretch to see at all; changed to slate `90,96,106` at α 0.35 (~1.44:1).
- **Follow-up fixes (2026-09-15, commit `2e3950f`):** Jon reported no visible
  change on his phone. The feature was correct and deployed; the cause was
  `Cache-Control: public, max-age=1800` on `/api/weather/thermal-overlay`, which
  let his home-screen PWA serve a pre-`cloudLow` payload from disk cache for 30
  minutes without revalidating — new renderer, old schema, `overcast` 0. Changed
  to `no-cache` (the existing ETag makes an unchanged ~25 MB body a cheap 304).
  Separately, the acceptance criterion "no cell is both hatched and stippled" was
  **not actually met**: the glyph pass selected by block-MAX of `cumulusDepth`
  over a 5×3 neighbourhood while suppression was per-cell, so 331 of 1371 glyphs
  (24.1 %) drew on hatched cells. Now guarded on the anchor cell with the shared
  `HATCH_MIN`. Both verified on live production at Mon 1 pm.
- **Status:** ✅ DONE

### TASK-035 ✅ Add cross-env to package.json dependencies
`cross-env` is invoked via `npx` in the start script, causing Railway to download it fresh on every cold start.
- **Completed:** 2026-05-20. Added `cross-env: ^7.0.3` to devDependencies. Changed both `npx cross-env` → `cross-env` in start and analyze scripts. Verified resolution via `node -e "require('cross-env')"`.
- **Status:** ✅ DONE

---

## Phase 6: Grid Configurability (✅ Complete)

### TASK-033 ✅ Configurable Grid Bounds with Visual Map Selector
Rename grid identifiers from location-specific to purpose-descriptive, and make grid coverage areas configurable via admin UI.
- **Acceptance Criteria:** All `victoria`/`wide` grid naming replaced with `fine`/`coarse`. Grid bounds stored in settings table, read at fetch time with fallback to hardcoded defaults. Admin panel has map-based selector with two draggable bounding boxes, live point count / fetch time indicators, containment enforcement (fine must be within coarse), and legend. POST endpoint validates bounds + point limits.
- **Completed:** 2026-05-07. Commits d953a05, 77a454a.

---

## Phase 7: UX Refinements (✅ Complete)

### TASK-034 ✅ Wind Map Scrubber Retractable Tray
Convert the static bottom scrubber bar on both wind map variants into a slide-up tray with a pull-tab.
- **Acceptance Criteria:** Tab (24 × 100 px, centred at bottom edge) and tray move as one unit. Default state: retracted (tab only visible). Click tab to pull tray up; click again to retract. Chevron rotates to indicate direction. Both `SitesWindMap` and `WindMapProto` updated.
- **Completed:** 2026-05-07. `src/components/SitesWindMap.tsx`, `src/components/WindMapProto.tsx`. *(Superseded 2026-10-04, `e949172`: the pull-up tray (`WindMapScrubberTray`) and `WindMapProto.tsx` were deleted; scrubber controls now live in the tapped-point card of `SitesWindMap.tsx`.)*

---

## Phase 9: Closure Calendar (✅ Complete)

### TASK-032 ✅ Site Scheduled Closure Calendar

- **Status:** ✅ DONE — 2026-05-21
- **Prerequisites:** Phase 1–3 (security hardening complete)
- **Estimated effort:** L
- **Description:** Multi-date calendar picker in admin site edit page. Admins select specific future closure dates; the system auto-generates a home-page banner 7 days before the first closure date, shows red badges on site cards and detail pages, and flags closure days in the 7-day weather outlook.
- **Acceptance Criteria:**
  - DB migration `020_site_closure_dates.sql` runs on both SQLite and PostgreSQL
  - `GET /api/sites/closure-banners` returns active banner windows; `PUT /api/sites/:id/closure-dates` is admin-only
  - Status dropdown replaced by calendar + "Permanently Closed" checkbox in AdminSiteEdit
  - Selected dates turn red in calendar; banner window preview shown live
  - Home page shows blue banner for each active closure window
  - Site cards and detail show green Open + red upcoming-closure pill; red Closed pill on day of closure
  - 7-day outlook flags closure days with small red "Closed" label
  - Emergency `temporarilyClosed` system unchanged alongside new scheduled closure system
- **Files changed:**
  - `server/pg_migrations/020_site_closure_dates.sql` (NEW)
  - `server/routes/sites/closures.ts` (NEW)
  - `server/routes/sites/index.ts` (register closures router before crud)
  - `server/routes/sites/crud.ts` (join closure dates into GET responses)
  - `src/types/api.ts` (add `upcomingClosureDates` to Site)
  - `src/utils/closureStatus.ts` (NEW — shared closure helper)
  - `src/components/ui/ClosureDatePicker.tsx` (NEW — custom multi-date picker)
  - `src/hooks/useSiteForm.ts` (add closureDates state, load, save)
  - `src/hooks/api/useClosureBanners.ts` (NEW — react-query hook)
  - `src/hooks/api/index.ts` (export useClosureBanners)
  - `src/pages/AdminSiteEdit.tsx` (replace Status dropdown)
  - `src/pages/Sites.tsx` (updated badge priority logic)
  - `src/pages/SiteDetail.tsx` (updated badge + upcoming closure strip)
  - `src/components/weather/ExtendedOutlookPanel.tsx` (red "Closed" label on closure days)
  - `src/pages/Home.tsx` (blue closure banner rows)

---

## Phase 10: Infrastructure — Postgres Dev + SQLite Removal (✅ Complete)

### TASK-PGDEV ✅ Postgres Dev Setup
- **Completed:** 2026-05-27 (session 22)
- **What was done:** Docker Compose for local Postgres 16 (`docker-compose.dev.yml`). `DATABASE_URL` set in `.env`. All 37 migrations applied to local PG. New quote-aware SQL splitter in `server/db.ts` (handles single-quoted strings, dollar-quoted blocks, `--` line comments). `scripts/lint-migrations.mjs` pre-commit lint hook for unquoted camelCase columns and duplicate version numbers.

### TASK-TIDYHQ-REDESIGN ✅ TidyHQ Flow Redesign (SO/SSO Fix)
- **Completed:** 2026-05-27 (session 22)
- **What was done:** Root cause found — TidyHQ group labels `"S.O."` / `"S.S.O."` never matched `"SO"` / `"SSO"` in group_mappings. `safetyOfficerType` was never set. Migration 035 dropped dead `isSO`/`isSSO` columns. Migration 036 fixed group_mappings. `server/routes/tidyhq.ts` webhook handler fixed. `server/routes/contacts.ts` new `POST /tidyhq-smart-import` endpoint. `src/pages/AdminContacts.tsx` Quick Import button. Committee data re-imported (commit 724dfe7).

### TASK-SQLITE-REMOVAL ✅ Complete SQLite → PostgreSQL Migration
- **Completed:** 2026-05-27 (session 23)
- **What was done:** Removed `better-sqlite3` entirely. Converted all server code (routes, services, utils, middleware, seed.ts, server.ts) to use `query`/`queryOne`/`execute`/`transaction` from `server/pg.ts`. Deleted 28 migration files, 4 dead utility files, `sqliteDb.ts`, `pgDb.ts`, `migrate_storage.ts`, `api.test.ts`. Stripped `server/db.ts` to PG-only migration runner. Zero `db.prepare`/`import db from` references in codebase.
- **Bug caught during dev test:** `seed.ts` passed JS boolean `true` for `safety_sections.enabled` (INTEGER column) — fixed to `1`.

---

## Phase 8: Future / Low Priority

### TASK-THERMAL-001 ⬜ Thermal Overlay — W* Strength + CCL Ceiling Height
- **Status:** ⬜ BACKLOG
- **Prerequisites:** Existing ECMWF IFS thermal grid (CAPE + BLH already fetched and stored)
- **Estimated effort:** L
- **Description:** Upgrade the thermal heatmap from a CAPE proxy to a dual-field system showing both thermal *strength* (W* — how fast you climb) and thermal *ceiling* (CCL height — how high you can go). Both are needed for a complete picture of flying conditions; a pilot needs to know whether the air is lifting AND whether the ceiling is high enough to use it. Comparative analysis against Windy's Thermals layer (CCL-based) and AusRASP's W* layer (2026-09-10) confirmed that CAPE misses both dimensions, especially in shoulder-season conditions where thermals form but CAPE stays near-zero.
- **Why — W*:** Raw CAPE is a thunderstorm metric, not a thermal metric. AusRASP's Thermal Updraft Velocity (W*) shows meaningful differentiation even when CAPE ≈ 0 (e.g. early spring), because it captures BL mixing driven by surface heating. SkyHigh's CAPE overlay failed to show weak-but-flyable thermals that W* correctly identifies.
- **Why — CCL:** Windy's dedicated Thermals layer uses Convective Condensation Level (CCL) height — the altitude at which rising thermals condense into cumulus cloud. This is the thermal *ceiling* — what pilots actually call "cloud base." A low CCL means restricted flying even if thermals are strong. This dimension is entirely absent from the current overlay.
- **Why — colour scheme:** Current blue→green→yellow→orange→red ramp starts with blue for "weak thermals" which reads as *cold/inactive* — counterintuitive. Windy's grey→amber→orange scheme reads immediately as cold=grey, warm=orange with no legend required. New scheme should use a warm ramp: transparent/grey (none) → light amber → amber → orange → deep orange/red (very strong).
- **ECMWF fields needed:**
  - `ishf` — instantaneous surface sensible heat flux (W/m²) → used to compute W*; in IFS open API
  - `blh` — boundary layer height → already fetched
  - `2d` / `t2m` — 2m temperature → already fetched (needed for CCL calculation)
  - `2r` / `r2` — 2m dewpoint or relative humidity → available in IFS API; needed for CCL
- **W* formula:** `W* = (g/Θ × BLH × H_s / (ρ × Cp))^(1/3)` where Θ ≈ 288K, ρ ≈ 1.2 kg/m³, Cp = 1005 J/kg/K
- **CCL formula:** `CCL_height ≈ (T2m - Tdew) / 8 × 1000` metres AGL (empirical dry-adiabatic lift rate: 1°C spread ≈ 125m). Surface pressure → convert to metres via hypsometric equation.
- **Colour scheme — W* primary driver:**
  - 0–0.3 m/s → transparent (no overlay)
  - 0.3–0.8 m/s → light amber `rgba(210, 160, 60, 100)` — weak
  - 0.8–1.5 m/s → amber `rgba(220, 130, 30, 160)` — moderate
  - 1.5–2.5 m/s → orange `rgba(210, 90, 20, 190)` — good
  - 2.5+ m/s → deep orange/red `rgba(190, 50, 20, 210)` — strong/XC
- **Tap-to-read readout (both values):** Tapping the map should show:
  - `W* 1.4 m/s  |  Ceiling 1,850 m` (primary line)
  - Strength label: Moderate / Good / Strong / XC
  - If CCL is low (< 600m): show amber warning "Low ceiling"
  - If W* < 0.3: show "No thermals"
- **Acceptance Criteria:**
  - `ishf`, `r2` (or dewpoint) fetched alongside existing thermal grid fields in the daily 5:26am cron job.
  - `wstar` and `ccl_height` computed server-side and stored in the thermal grid JSON blob.
  - Heatmap colour driven by W* using new warm ramp (transparent → amber → orange → red).
  - Legend bar updated to warm ramp with m/s labels and pilot-friendly strength names.
  - Tap-to-read badge shows both W* (m/s) and CCL height (m AGL), plus low-ceiling warning when < 600m.
  - CAPE retained in storage for reference but not used as primary colour or readout.
  - Backward-compatible: falls back to CAPE-based render if `wstar` absent in older cached grids.

### TASK-MIG-001 ⬜ Railway → Fly.io Migration
- **Status:** ⬜ DEFERRED — Pending future need
- **Description:** Migrate SkyHigh hosting from Railway to Fly.io for potential cost savings.
- **Reference:** `wiki/future/08-flyio-migration-plan.md`
- **Estimated effort:** ~2 hours active work, ~2 days calendar time

---

## Phase 11: Ground Readout & Terrain Tile Sampling (✅ Complete)

### TASK-TERRAIN-001 ✅ Ground elevation readout on wind and thermal maps
- **Status:** ✅ DONE — 2026-09-13 (commits 572834c, 83940cb, 0a4ccd9, 6bdaf84, 8e6f39e)
- **Prerequisites:** None
- **Estimated effort:** M
- **Description:** Tapping any point on the all-sites wind map, the all-sites thermal map, the per-site wind map, or the per-site thermal map (inline and fullscreen) now shows a "Ground" readout: the terrain elevation AMSL at the tapped point. Tapping the Ground value toggles the app between metres and feet, the same as the other altitude values (BL Top, Cu Base). On the thermal map the tapped-point panel shows thermal strength label, BL Top, Cu Base, and Ground. On the wind map the readout row shows speed, direction, compass point, an arrow, Ground, and the zoom level indicator.
- **Acceptance Criteria:**
  - Ground value appears in the readout on all four map surfaces.
  - Tapping Ground toggles metres/feet app-wide.
  - On phones, the readout wraps to two rows below the `lg` breakpoint; desktop keeps single-row layout.
  - The INFO button on phones cycles through three states: everything on → gradient legend hidden (data bar rises) → everything off.

### TASK-TERRAIN-002 ✅ Client-side terrain tile sampling (performance)
- **Status:** ✅ DONE — 2026-09-13 (commits 572834c, 83940cb, 0a4ccd9, 6bdaf84, 8e6f39e)
- **Prerequisites:** TASK-TERRAIN-001
- **Estimated effort:** M
- **Description:** Ground elevation is resolved in the browser from AWS Open Data terrarium tiles (z12, ~30 m/px) rather than via a server round-trip. `src/components/windmap/terrainTiles.ts` fetches and decodes tiles and holds an in-memory LRU cache of 64 tiles. `src/components/windmap/elevationPoint.ts` is now a two-tier facade: local tile cache first, `GET /api/weather/elevation-at` server fallback when the tile is not yet resident. Both map canvases prefetch the 3×3 z12 tile block around the map centre (debounced 300 ms). Tile source is overridable via `VITE_TERRAIN_TILE_URL`.
- **Acceptance Criteria:**
  - Tapping a prefetched point issues zero `/elevation-at` requests.
  - Local sampler agrees with server endpoint to within 0.01 m on a spot check.
  - Sampling a cached point resolves in ≤0.2 ms.
  - Server route `GET /api/weather/elevation-at` retained as fallback; unchanged.

### TASK-TERRAIN-003 ✅ Terrain data attribution notice (CC BY 4.0)
- **Status:** ✅ DONE — 2026-09-13 (commits 572834c, 83940cb, 0a4ccd9, 6bdaf84, 8e6f39e)
- **Prerequisites:** TASK-TERRAIN-001
- **Estimated effort:** XS
- **Description:** Australian terrain data in the terrarium tiles is © Commonwealth of Australia (Geoscience Australia) 2017 under CC BY 4.0 and requires an attribution notice. Full notice added to `ThermalHelpModal.tsx`; short "Terrain © GA / USGS" credit with full notice on hover added to the wind map legend.
- **Acceptance Criteria:**
  - Full attribution notice visible in the thermal map help panel.
  - Short credit visible in the wind map legend, with full notice on hover.

### TASK-SW-001 ✅ Consolidate sw.js and sw-tiles.js into a single service worker
- **Status:** ✅ DONE — 2026-09-15
- **Prerequisites:** TASK-TERRAIN-001
- **Estimated effort:** S
- **Description:** `public/sw.js` (registered by `src/main.tsx` at scope `/`) and `public/sw-tiles.js` (registered by `src/hooks/useXCMapState.ts` at the same scope `/`) competed for the same service worker scope. Only one can be active at a time; on pages where `sw.js` won, its activate handler cleared **all** caches — wiping the `skyhigh-offline-tiles` cache that the flight-tracker prefetch (`src/lib/tileCache.ts`) had populated. So offline tiles silently re-downloaded once per session on most pages.
- **Resolution:** Merged the tile-caching fetch handler into `public/sw.js` and changed its activate handler to preserve `skyhigh-offline-tiles` while still deleting the legacy `carto-tiles-v1` (and any other stale) cache. Removed the `/sw-tiles.js` registration from `useXCMapState.ts` and deleted `public/sw-tiles.js`. `sw.js` is now the single `/`-scope worker registered once in `main.tsx`. The CARTO-exclusion caveat is preserved (CARTO tiles must load as `<img>`, never intercepted). `tsc --noEmit` clean.
- **Acceptance Criteria:**
  - ✅ Single service worker registered at scope `/` in `src/main.tsx`.
  - ✅ All tile-caching logic from `sw-tiles.js` merged into `sw.js`.
  - ✅ `src/hooks/useXCMapState.ts` no longer registers `sw-tiles.js`.
  - ✅ Offline map tiles continue to work on XC Maps.
  - ✅ Terrain tiles persist in the service worker cache across page loads (activate no longer wipes the tile cache).

---

## Phase 12: Meteogram / Sounding Enhancements (Backlog)

Added 2026-09-28. Context: the Thermal Forecast meteogram now has a per-hour
winds-aloft column (dir + speed at each altitude gridline, ground wind at the
foot) and smooth (monotone-spline) BL Top / Cu Base / band-top lines. SkewT
sounding is at `SkewTChart.tsx`; meteogram at `SiteMeteogramChart.tsx`. See also
`wiki/future/meteogram-plan.md` and the RASP plan in memory.

### TASK-METEO-001 ✅ Dual altitude-scale ranges for SkewT, thermal chart + meteogram
- **Status:** ✅ DONE — 2026-09-28
- **Prerequisites:** None
- **Estimated effort:** M
- **Description:** A **"Scale" PG ↔ Full toggle** (before Chart in the tapped-point box on `SitesWindMap.tsx`; originally also on `SiteThermalPanel.tsx`, deleted 2026-10-04 in `e949172`) switches the SkewT and Thermal Forecast meteogram between the PG working band (auto-zoomed to the day's thermals) and the full profile (surface → top of the sounding). Shared + persisted via `useChartScale` (localStorage). In Full mode the meteogram axis extends to the sounding top and the winds-aloft column shows the whole profile; the SkewT extends `pTop` to the top data level. Resolved the open question as a toggle (not side-by-side), per the user.
- **Implementation:** `src/hooks/useChartScale.ts`; `fullScale` prop threaded through `PointMeteogramModal`→`SiteMeteogramChart` (full `yTopM` from sounding max z) and `SkewTModal`→`SkewTChart` (`axisTopZ = maxLevelZ`). The future RASP view (TASK-METEO-002) consumes the same `fullScale`.
- **Acceptance Criteria:**
  - ✅ A single toggle switches both chart types between working-band and full ranges.
  - ✅ Axis gridlines, BL Top / Cu Base lines, band, and winds column all rescale correctly in both ranges.
  - ✅ Choice persists across the SkewT / chart views (localStorage) and both map surfaces.

### TASK-METEO-002 ✅ Alternate RASP-style time×altitude chart view
- **Status:** ✅ DONE — 2026-09-28
- **Prerequisites:** TASK-METEO-001 (shares the full-range scale); reuses the pressure-level sounding + thermal grid already fetched.
- **Estimated effort:** L
- **Description:** RASP-style time (x) × altitude (y) chart: wind barbs on a regular altitude lattice (interpolated per hour from the sounding); **smooth splined W\* thermal-strength contour bands** (region {W≥grade} per grade, boundaries splined + tapered to a point at the ends, colours clipped to the spline, nested darkest-on-top); splined **cloud-cover** regions (light + overcast); BL Top + Cu-base lines. Reuses `/api/weather/meteogram/point` + `/api/weather/sounding/point` (joined by hour) — no new endpoint.
- **Entry point:** a **"RASP"** button in the tapped-point box, peer of Chart / SkewT / Airspace (`SitesWindMap.tsx`; originally also `SiteThermalPanel.tsx`, deleted 2026-10-04 in `e949172`), opening `RaspModal` (full-screen, like the others). Honours the PG/Full scale toggle (METEO-001).
- **Implementation:** `src/components/weather/RaspChart.tsx` (chart + `WSTAR_BANDS` + barb glyph), `RaspModal.tsx` (fetch/join + legends); spline helpers extracted to `src/lib/spline.ts` (`smoothLine`/`monotoneSegments`/`windAtAltitude`).
- **Legends:** bottom = W\* grade colours with their m/s values + cloud swatch; right column = wind-barb key (calm/5/10/25/50 kt + two "dir (from)" direction samples).
- **Known approximation:** W\* has one value per hour (surface peak); the vertical profile shape is synthesised (peak ~0.4 of BL depth) — contour shapes are model-plausible, not measured per level.
- **Acceptance Criteria:**
  - ✅ "RASP" button in the tapped-point box opens the RASP view for the tapped point.
  - ✅ Wind barbs per level per hour; W\* contours match the thermal-map colour mapping; BL Top, Cu-base + cloud overlays with legends.
  - ✅ Readable on mobile; consistent with the other charts; PG/Full scale honoured.

---

## Summary

| Phase | Name | Tasks | Status | Completion Date |
|---|---|---|---|---|
| 0 | Account Setup | 4 | ✅ Complete | 2026-05-16 |
| 1 | Security Hardening | 7 | ✅ Complete | 2026-04-30 |
| 2 | Wind Map & Weather | 11 | ✅ Complete | 2026-05-05 |
| 3 | Short-Term Hardening | 7 | ✅ Complete | 2026-05-07 |
| 6 | Grid Configurability | 1 | ✅ Complete | 2026-05-07 |
| 7 | UX Refinements | 1 | ✅ Complete | 2026-05-07 |
| 9 | Closure Calendar | 1 | ✅ Complete | 2026-05-21 |
| 10 | Postgres Dev + SQLite Removal | 3 | ✅ Complete | 2026-05-27 |
| 4 | Production Deployment | 4 | ✅ Complete | 2026-05-30 |
| 5 | Hardening & Audit | 1 | ✅ Complete | 2026-06-02 |
| 11 | Ground Readout & Terrain Tiles | 4 | 3✅ / 1⬜ | 2026-09-13 |
| 8 | Future / Low Priority | 2 | ⬜ DEFERRED/BACKLOG | — |
| 12 | Meteogram / Sounding Enhancements | 2 | ✅ Complete | 2026-09-28 |
| Code Review | Sonnet Review | 7 | 6✅ / 1⬜ | — |

---

## Phase 13: Club Sausage Sizzle — 31 Oct–3 Nov 2026 (✅ Till live; multi-device work in progress)

### TASK-037: Sausage sizzle costing, PDFs and iPad till
- **Status:** ✅ DONE — deployed to production 2026-10-20 (`dd090de`); live check passed (dummy sale synced to Postgres with event `2026-ntvo`, then voided). iPad home-screen icon fixed (`ec6fc90`, server injects the till manifest) and confirmed by Jon; Help popups on Admin/Money (`452bc1e`).
- **Prerequisites:** None
- **Estimated effort:** L
- **Description:** Costed Woolworths Bright shopping lists (initial, Day 2/3/4 top-ups, 2-day versions), equipment/compliance/float/costing/card-guide PDFs, and an offline-first iPad till at `/admin/sizzle` (cash + card via a separate Stripe device), backed up to Postgres.
- **Acceptance criteria:** 49 unit tests pass (`npm run test:sizzle`); 75-customer simulation runs clean; every PDF opened and checked; till verified in Chrome against the production build (sale/cash/card/declined/void/end-of-day/top-up/print view/PIN/price override/offline reload + later sync). Still to verify: `/api/sizzle/*` against a real Postgres, and on a real iPad (add to home screen, print → PDF).
- **Treasurer + history (added 2026-10-19):** event id `2026-ntvo` on every record; Money tab (purchases with receipt photos, cash banked, Stripe actuals, net result, treasurer report PDF/CSV, next-event planning JSON). 68 sizzle tests.
- **Details:** data `data/sizzle/sizzle-2026.json`; logic `shared/sizzle/`; PDFs `npm run sizzle:pdfs` → `output/sizzle/`; simulation `npm run sizzle:simulate -- 75 1`; DECISION-019.

> **Plan agreed 2026-10-20 (Jon: 1B, 2A, all four phases before the event; 4A/5A taken as recommended):** build order 038 → 040 → 041 → 039, all live before a rehearsal (iPad + 2 phones) on Tue 27 Oct. Phones take cash too, into one shared cash box. See DECISION-020.

### TASK-038: Editable customer numbers per day
- **Status:** ✅ DONE 2026-10-20 (`9fb0f0e`, deployed)
- **Prerequisites:** TASK-037
- **Estimated effort:** S
- **Description:** Customers per day are editable in the till (Admin → Customers per day; End of day shows today's served count and edits later days, top-up recalculates live). Sell prices stay pinned to the plan (`config.pricingCustomers`). Admin can print the initial shopping list from the iPad.
- **Acceptance criteria:** 71 sizzle tests pass (3 new: re-forecast keeps prices, raises top-up; unpinned basis moves price); browser check on the production build with a mock API (Admin save → reload persists; End of day Day 2 = 100 → $12 top-up, 200 → 5 packs sausages / $119.50).

### TASK-039: Event setup + documents saved to Google Drive
- **Status:** ✅ DONE 2026-10-20 — events (start / switch back), Docs tab, Drive saves (manual + End of day + receipts + treasurer report) verified: 52-check API scenario on PGlite with real PDFs from Edge (fake Apps Script; renderer makes no network requests) and the till in the browser. Chromium on Railway via service variable `RAILPACK_DEPLOY_APT_PACKAGES=chromium` (Railpack 0.41 → `/usr/bin/chromium`, Chromium 155; deploy `8bf2f143`). Live: `/api/sizzle/drive/status` → `pdf:true`; real save `2026-10-20 1930 Initial shopping list.pdf` (7 pages, landscape) landed in the club Drive.
- **Prerequisites:** TASK-038
- **Estimated effort:** L
- **Description:** "New event" screen (name, start date, days, day labels, customers per day) stored on the server (new `sizzle_events` table) so every device uses it; event id derived from it. Documents page rendering every PDF from the server's event data; "Save to Drive" (and automatic save at End of day) through the existing Apps Script bridge (`server/googleDrive.ts`, `/api/documents/upload`, one subfolder level). PDFs rendered server-side with Chromium on Railway — test build first (4A). Filing (5A): money records → `03_Financial Records/Sizzle <event>`, planning docs → `08_Projects/Sizzle <event>`; receipt photos to Drive too.
- **Acceptance criteria:** a new event can be created and its documents land in Drive with dated names; NTVO unaffected.

### TASK-040: Multi-device sync + phone pairing
- **Status:** ✅ DONE 2026-10-20 — verified: 31-check API scenario against the real router on PGlite (Postgres in WASM; pairing single-use/expiry, phone scope, PIN hash stripped, void sticky + only the originating device can change a sale, paging past seq 1000 — caught a text-sort bug), and iPad + phone end to end in the browser. Live fix `70be5b5` (migration 053: `createdBy` TEXT — admin ids are `con-…`); real iPhone pairing + sync confirmed by Jon 2026-10-20.
- **Prerequisites:** TASK-038
- **Estimated effort:** L
- **Description:** Server is the master copy: devices pull every device's sales/snapshots (`GET /api/sizzle/pull?event=&since=`, change numbers from `sizzle_change_seq`) every 15 s and on reconnect; settings/prices/PIN shared; "void last sale" is per device; cash-up and stock cover all devices (one shared cash box). Phones join by scanning a QR on the iPad Admin tab → one-time code (10 min) → till-only, event-scoped, revocable `till_` token (SHA-256 hashes only, `sizzle_devices`).
- **Acceptance criteria:** iPad + phones show the same totals and stock within ~15 s; offline device catches up; a phone token can't reach any other admin API; tokens can be cancelled.

### TASK-041: Phone till page
- **Status:** ✅ DONE 2026-10-20 — compact Sell screen checked at 390×844; Card copies the amount inside the tap (Safari only allows clipboard writes during the tap). Jon to test pasting into the Stripe app.
- **Prerequisites:** TASK-040
- **Estimated effort:** M
- **Description:** `/sizzle/phone`: portrait page with no top menus — item cards, void card, order list (−/+), Cash and Card, plus a slim status line (phone name, day, synced). Configuration comes from the iPad via the server.
- **Acceptance criteria:** usable one-handed on an iPhone; sales reach the iPad's totals; rehearsal on 27 Oct.

### TASK-042: Dev safe mode + copy production DB into dev
- **Status:** ✅ DONE 2026-10-23 — deployed in `60665cd` (production unchanged: `/api/dev-safety` → `production`; sizzle pages 200). Production copied into dev: all 53 tables match. Dev Postgres moved 16 → 18 to match production.
- **Prerequisites:** dev Postgres on the hub (done 2026-10-23)
- **Estimated effort:** M
- **Description:** DECISION-021 dev safe mode (`DEV_LIVE`, `npm run live/safe/devmode`, admin badge, session-end reset), then a repeatable command that copies the production database into dev and refuses to run while dev is live.
- **Acceptance criteria:** in safe mode no email, R2 or Drive write leaves dev (tests prove no network call); live expires after 60 min without a restart; dev opens with the same data as production.

---

### TASK-043: QR Links — general redirectable QR codes
- **Status:** 🔄 Built and tested locally 2026-10-24; deploy for the NTVO gazebo banner
- **Prerequisites:** None
- **Estimated effort:** S
- **Description:** Admin → QR Links (`/admin/qr-links`). Named links in table `qr_links` (migration 054). Each printed QR encodes `/go/<slug>`, and the server redirects it to the link's destination (an in-site path or an https address). The slug is fixed once created; the destination, title, note and on/off can change at any time. Off or unknown links go to the home page. Each link counts its scans and has SVG/PNG QR downloads (encoded with the live domain even on dev). Seeded `banner-left` → `/` and `banner-right` → `/sites/mystic` for the gazebo banner. Separate from the per-site QR redirects (migration 047), which are unchanged. Route: `server/routes/qrLinks.ts`; page: `src/pages/AdminQrLinks.tsx`.
- **Acceptance criteria:** both banner links redirect; editing a destination changes the redirect with no reprint; switching a link off sends scans to the home page; new links (e.g. Voyager) can be added from Admin.

---

### TASK-044: Weather-balloon overlay + model check on the SkewT
- **Status:** ✅ DONE 2026-12-10. Verified locally: parser tests, a live Wyoming → parse → Open-Meteo model check (Laverton 9 Dec 23:15Z: model within 1°C at all levels), and the modal on a test page with live data. **After deploy:** check the Railway log for `radiosonde: Laverton … levels stored` within ~2 min of startup.
- **Prerequisites:** None
- **Estimated effort:** M
- **Description:** DECISION-027. Hourly job fetches missing Laverton/Wagga ascents from the University of Wyoming, stores them thinned in `radiosonde_obs` (migration 056) with model − observed per level. `GET /api/weather/sounding/observed?lat&lon` returns the latest ascent per station (≤ 30 h), nearest first. SkewT draws it dotted (by pressure) and the modal shows a "Weather balloon" box: station pills/Off, time + distance, model check and verdict. Same change: SkewT time labels fixed for daylight saving (were an hour late).
- **Acceptance criteria:** a SkewT within 450 km shows this morning's balloon; the model check shows per-level differences; Off hides it; no balloon data never breaks the SkewT.

---

### TASK-045: Recalibrate the flight planner against ausrasp
- **Status:** ✅ DONE 2026-12-10. Verified locally with `scripts/planner/calibrate.ts` on the production thermal overlay (32 pairs, PG4-5 and PG2-3); planner tests pass. **After deploy:** spot-check one launch on the live planner.
- **Prerequisites:** None
- **Estimated effort:** M
- **Description:** DECISION-028. Side-by-side with ausrasp.com in Chrome (32 pairs, ×3 each, both repeatable), causes found, engine constants recalibrated, Mt Emu PG2-3 0 km bug fixed, calibration script + reference data committed.
- **Acceptance criteria:** PG4-5 average within ~1.5× of ausrasp with no run under half; PG2-3 close to ausrasp; no launch gives 0 km on a usable day.

---

### TASK-046: Uneven thermals in the flight planner
- **Status:** ✅ DONE 2026-12-10. Engine test 9 (varies, repeatable, range brackets the typical); ausrasp comparison re-run (PG4-5 19/32 within ×1.5); client builds. **After deploy:** check the panel shows "Typical of 9 days · range".
- **Prerequisites:** TASK-045
- **Estimated effort:** M
- **Description:** DECISION-029. Seeded random thermal gaps and strengths, pilot passes up weak thermals when high, plan flown on several days and shown as typical + range; "How it's worked out" text in the panel.
- **Acceptance criteria:** climbs visibly differ in size; same request gives the same plan; the panel shows a range; agreement with ausrasp no worse than TASK-045.

---

### TASK-047: Crosswind route legs: allow for drift
- **Status:** 🔄 Code done 2026-12-10 (engine tests 1–10 pass, incl. new test 10). **Still to verify:** the ausrasp comparison and Jon's Flowerdale task on real forecasts (Open-Meteo daily limit was hit locally on 10 Dec).
- **Prerequisites:** TASK-046
- **Estimated effort:** S
- **Description:** DECISION-030. Aim upwind of the turnpoint by the next climb's expected drift; warn when a leg can't be held; no top-up thermals near the top; ground reaching the ceiling during a climb lands (ridge-crossing bug).
- **Acceptance criteria:** held crosswind legs completed and close to the line; unholdable legs warned; no crossing terrain at 0 m AGL.

---

**Task Summary:**
- **Completed:** Phases 0, 1, 2, 3, 6, 7, 9, 10, 11 (TERRAIN-001–003) + Tasks 026, 027, 035, 036 from Phase 4/5 + Review A–E, G
- **Partial (1):** Task 029 (env var loaded, no setup script yet)
- **Deferred (2):** Task 028 (single-instance, no Redis needed), Task MIG-001 (Fly.io migration)
- **Backlog (0):** none outstanding — Task 030 (siteguide email) done 2026-09-15; Task 031 (XC export, `GET /api/flights/export`) done 2026-06-03; Task 032 (closure calendar) done 2026-05-21
- **Done 2026-09-15:** TASK-030 (siteguide version-change email), TASK-SW-001 (service worker consolidation), TASK-REVIEW-F (useWindPlayback hook — was already implemented)
- **Done 2026-09-28:** TASK-METEO-001 (PG/Full altitude-scale toggle), TASK-METEO-002 (RASP-style time×altitude chart view)

Last updated: 2026-09-28
