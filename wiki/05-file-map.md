---
name: File Map — Important Files and Their Roles
description: Curated navigation guide to key non-obvious files in the codebase
type: wiki
---

# File Map — Important Files and Their Roles

**What this is:** A guide to important files you'll touch or reference during development. Not an exhaustive file listing (that's not useful); instead, a curated map of non-obvious locations where important things happen.

**When to use it:** You're debugging a feature or want to know "where does X happen?" Check here first.

---

## Public Static Files (`public/`)

### `public/sw.js`
The single `/`-scope service worker, registered once by `src/main.tsx`. Caches map tiles (OSM / OpenTopoMap / ArcGIS + AWS terrarium elevation) into the `skyhigh-offline-tiles` cache and serves them on fetch; the flight-tracker offline prefetch (`src/lib/tileCache.ts`) writes the same cache directly. Its activate handler deletes stale caches (e.g. the legacy `carto-tiles-v1`) but **preserves `skyhigh-offline-tiles`**. **Does not intercept CARTO CDN tiles** — CARTO's CORS policy requires they load as native `<img>` elements, so the fetch predicate deliberately excludes them (WindCanvas has its own in-memory CARTO cache). Consolidated from the former `sw.js` + `sw-tiles.js` pair on 2026-09-15 (TASK-SW-001); the two used to fight for the `/` scope and `sw.js` wiped the tile cache on activate.

---

## Root Configuration & Entry

### `server.ts`
HTTP server entry point. Creates Express app, configures middleware (auth, CSRF, error handler), mounts routers, and starts listening on port 3001. **Read this first if debugging routes or middleware order.**

### `esbuild.server.mjs`
Production bundler config. Bundles `server.ts` and all dependencies into `dist/server.js` for Railway deployment. Modified for platform-specific builds if needed.

### `vite.config.ts`
Frontend build config. Configures Vite (dev server at 5173, build output, Tailwind integration). Frontend dev server auto-restarts on file changes.

### `tsconfig.json`
TypeScript compiler settings. Strict mode enabled. Paths aliased for cleaner imports (e.g., `@/components` → `src/components`).

### `package.json`
Dependencies and scripts. Key scripts: `npm run dev` (concurrent API + Vite), `npm run build` (esbuild + Vite), `npm start` (run prod bundle).

### `.env.template`
Documentation of all environment variables needed. Rename to `.env` and fill in for local dev. Committed to git (no secrets here).

---

## Server Core (`server/`)

### `server/db.ts`
**PostgreSQL migration runner.** Applies pending SQL files from `server/pg_migrations/` on startup. SQLite support was removed in session 23 (DECISION-001 history).

### `server/pg.ts`
**PostgreSQL query helper.** All backend database access goes through its exports: `query()`, `queryOne()`, `execute()`, `transaction()`. The pg pool is module-internal.

### `server/victoriaGrid.ts`
**ECMWF grid caching core.** Fetches Victoria (0.35°) and Wide (2.0°) grid data, stores to database, handles 7-day cleanup, and implements bilinear interpolation. **Read this to understand wind map data flow and DECISION-003.**

Key functions:
- `fetchAndCacheVictoriaGrid()` — fetch fresh grid, store, cleanup old
- `getWindAt(lat, lon)` — interpolate wind vector from cached grid
- `interpolateWind()` — bilinear interpolation math

### `server/weather.ts`
**Scheduled jobs orchestrator.** Cron-like scheduler checks every minute which tasks are due (grid fetch, TidyHQ sync, etc.). Stores last-run times in `settings` table. Melbourne timezone.

Key: On startup, checks `victoriaGridLastRun` and `wideGridLastRun` settings. If > 12 hours ago, triggers fresh fetch after delay.

### `server/scraperSchedule.ts`
Pure rule for the gap before each live-weather poll: daytime = random min..max per source; outside operating hours = about every `weatherScraperNightIntervalMin` (default 60, 0 = off), capped so the first daytime poll is on time. Tests: `server/scraperSchedule.test.mjs` (`npm run test:scraperschedule`). See DECISION-023.

### Live weather source modules
Each live observation source is a self-contained module exposing a station registry plus a
fetch-and-normalise function; `server/weather.ts` dispatches to them by station-ID prefix.

| File | Source | Station ID prefix |
|---|---|---|
| `server/freeflightwx.ts` | FreeFlightWx | `freeflightwx-` |
| `server/bomWeather.ts` | BOM AWS | `bom-` |
| `server/davisWeather.ts` | Davis / WeatherLink | `davis-` |
| (inline in `weather.ts`) | Live-Wind | `livewind-` |
| (inline in `weather.ts`) | Weather Underground | *(catch-all — no prefix)* |

Because Weather Underground is the **catch-all**, adding a source means registering its prefix in
`NON_WU_STATION_PREFIXES` (`server/weather-utils.ts`) or WU will try to fetch its IDs.

### Live stations overlay (2026-11-13, DECISION-022)
Observed wind boxes on the Flying Sites map. Plan: `wiki/future/station-overlay-plan.md`; review list: `wiki/future/station-overlay-decisions.md`.

| File | What |
|---|---|
| `shared/stations.ts` | Contract shared by server + client (`LiveStation`, history types, `STALE_AFTER_MIN`, `compassToDeg`) |
| `server/stations/index.ts` | Demand-driven BOM poller (10 min, idles after 30 min), `getLiveStations`, `getStationHistory` |
| `server/stations/bomParse.ts` | BOM per-station JSON → `LiveStation` + history |
| `server/stations/siteStations.ts` | Our site stations (latest saved reading per live site) |
| `server/routes/stations.ts` | `GET /api/weather/stations/live`, `GET /api/weather/stations/history?id=&hours=` (mounted before `/api/weather`) |
| `server/radiosonde/index.ts` | Weather-balloon soundings (Laverton 94865, Wagga 94910) from Univ. of Wyoming: hourly `pollRadiosondes` (only missing ascents), `computeBias` (model − observed at 925/850/700/500 hPa), `getObservedSoundings` (DECISION-027) |
| `server/radiosonde/parse.ts` | Pure: Wyoming CSV parser, thinning to ~5 hPa (keeps standard levels + inversions), log-p `obsAt`, `distanceKm` |
| `server/radiosonde/radiosonde.test.mjs` | Parser tests (`npm run test:radiosonde`); fixture `fixtures/uwyo-94865-2026120923.csv` |
| `shared/radiosonde.ts` | `ObservedSounding` / `ModelBias` types shared with the SkewT |
| `server/pg_migrations/056_radiosonde_obs.sql` | Table `radiosonde_obs` (station, obsTime, thinned levels, bias) |
| `src/hooks/useLiveStations.ts` | react-query hooks (5 min refetch) |
| `src/components/windmap/stationMarkerRenderer.ts` | Canvas arrow boxes (`9 G12`), declutter, hit test |
| `src/components/windmap/StationCard.tsx` | Station card in the tapped-point slot |
| `src/components/windmap/StationHistoryChart.tsx` | 6 h wind/gust chart with forecast line; also holds `SpeedUnit`/`SPEED_FACTOR` |

Tests: `npm run test:stations`, `test:stationmarkers`, `test:stationcard`.
**Read this to understand DECISION-010.**

### `server/storage.ts`
**Media storage abstraction.** Routes file uploads to local `/uploads/` (dev) or Cloudflare R2 (prod). In dev, R2 is only used while dev safe mode is LIVE (DECISION-021). **Read this to understand DECISION-002.**

### `server/utils/devMode.ts`  
**Dev safe mode (DECISION-021).** `getDevMode()`, `isDevLive()`, `allowOutsideWrite(what)`, `startDevModeWatch()`; pure `evaluate()`/`setKey()` for tests and `scripts/dev-mode.ts` (`npm run live / safe / devmode`). Tests: `server/utils/devMode.test.mjs`. Badge: `DevSafetyBadge` in `src/App.tsx` via `GET /api/dev-safety`.

Exports: `upload()`, `download()`, `delete()`, `getPublicUrl()`, `publicUrl(key)` (key to public URL; used by the camera archive).

### `server/grid/elevationPoint.ts`
**Server-side terrain elevation fallback.** Fetches AWS terrarium tiles via `sharp`, decodes RGB to metres AMSL, and bilinearly interpolates at the requested coordinate. Used by `GET /api/weather/elevation-at` — the fallback path when the browser tile cache in `src/components/windmap/terrainTiles.ts` does not yet have the required tile. Maintains its own LRU cache (128 decoded tiles, ~17 MB). Cross-tile bilinear sampling is handled correctly for coordinates near tile edges.

---

## Flight Planner (`shared/planner/`, `server/planner/`, `windmap/Planner*`; 2026-12-07, DECISION-026)
Overview + as-built notes: `wiki/future/flight-planner-plan.md`.
- `shared/planner/types.ts`: the contract (request, env, result, saved plan, 25 nm / 200 ft / 10,000 ft constants).
- `shared/planner/gliders.ts`: polars and PG2-3 / PG4-5 / HG behaviour values (one place to tune).
- `shared/planner/engine.ts`: `simulatePlan(env, req)` (pure); `geo.ts`, `score.ts` (FAI/flat/O&R); `xctsk.ts` (XCTrack file + QR). Tests `engine.test.mjs`, `xctsk.test.mjs`.
- `server/planner/env.ts` (+ `windCorridor.ts`, `terrain.ts`, `airspaceIndex.ts`): builds the synchronous environment for an area. `simulateRoute.ts`: `POST /api/planner/simulate`. `plansRoute.ts`: saved/shared plans. Mounted by `server/routes/planner.ts`.
- `server/pg_migrations/055_flight_plans.sql`: `flight_plans` (`shareId` unique, `pilotId` null = anonymous share).
- `src/hooks/usePlanner.ts`: planner state, runs, save/share/My plans.
- `src/components/windmap/PlannerPanel.tsx`, `PlannerProfile.tsx` (sawtooth chart + scrub), `plannerLayer.ts` (map drawing), `plannerFormat.ts`; `plannerFixture.ts` dev fixtures only.

## Sausage Sizzle (`data/sizzle/`, `shared/sizzle/`, `src/components/sizzle/`, `/admin/sizzle`)

**Purpose:** club sausage sizzle 31 Oct – 3 Nov 2026: costed Woolworths Bright shopping lists and checklists as PDFs, plus an offline-first iPad till. Decisions: DECISION-019. Task: TASK-037.

- `data/sizzle/sizzle-2026.json` — **the database**: event, Bright shelf prices (stockcode, URL, flags, fallbacks), portions, lunch mix, card-fee/float/power assumptions, equipment and compliance lists. Edit this, then regenerate the PDFs.
- `shared/sizzle/calc.ts` — all maths (costing, card-fee pricing, pack rounding, shopping plan + top-ups, depletion, change, cash-up, card reconciliation, float, power). Pure; used by PDFs, till and tests.
- `shared/sizzle/templates.ts` — A4 HTML templates for every document (shared by Node, the till and the server PDF renderer), incl. 09 Shop assistant how-to and 10 Admin how-to.
- `shared/sizzle/report.ts` — treasurer maths: `eventReport` (by day, by item, purchases, banking, Stripe actual vs estimate, net result, cash to bank, leftover stock at cost), `reportCsv`, `planningLessons` (actual mix per customer, card share, half-hour sales, leftovers, `suggestedConfig` for the next event). `reportTemplate.ts` renders the treasurer's report PDF.
- `scripts/sizzle/sample-report.ts` — `npm run sizzle:sample-report`: renders the treasurer's report from a simulated 4-day event to check its layout.
- Event key: `data.event.id` (`2026-ntvo`) tags every sale and snapshot (IndexedDB and Postgres `event` column); the till only reads its own event.
- `src/components/sizzle/MoneyScreen.tsx` — Money tab (PIN): purchases with receipt photos, cash banked, Stripe actuals, report PDF/CSV, next-event planning JSON.
- `shared/sizzle/sizzle.test.mjs` — 71 tests (`npm run test:sizzle`, also part of `npm test`).
- `scripts/sizzle/build-pdfs.ts` — `npm run sizzle:pdfs [-- --html]` → `output/sizzle/*.pdf` (gitignored), printed with the installed Edge via `playwright-core`.
- `scripts/sizzle/simulate.ts` — `npm run sizzle:simulate -- <customers> <seed>`: lunch simulation with a real cash drawer.
- `server/pg_migrations/050_sizzle.sql`, `051_sizzle_multi_device.sql`, `server/routes/sizzle.ts` — `/sync` (upsert by client id; only the originating device may change a sale), `/pull?event=&since=` (every device's changes by change number `seq`), `/export` (restore), `/devices` (admin: add phone → one-time pairing code, list, cancel) and `/pair` (phone swaps code for a `till_` token; hashes only in `sizzle_devices`). Phone tokens can only sync their own sales and read settings (PIN hash stripped) + stock (TASK-040, DECISION-020).
- `server/pg_migrations/052_sizzle_events.sql` + `/api/sizzle/event(s)` — events started from the till (`sizzle_events`, one active; none = the JSON file's event). `src/components/sizzle/EventGate.tsx` loads the event before the till mounts (cached for offline, reloads when it changes); `applyEvent` in `useTill.ts` lays it over the JSON (`EVENT_ID` is a live `export let`). `EventPanel.tsx` — Admin → Event (start / switch back).
- `server/sizzle/pdf.ts` (playwright-core → A4 PDF; JS off, all network blocked; Chromium from `SIZZLE_CHROMIUM_PATH`, system chromium, or Edge on Windows) and `server/sizzle/drive.ts` (Apps Script upload; money → `03_Financial Records`, planning → `08_Projects`, subfolder `Sizzle <event>`, names `YYYY-MM-DD HHMM <title>`). Routes `/api/sizzle/drive/status|doc|image` (admin). Client: `driveSave.ts`, `DocsScreen.tsx` (Docs tab).
- `src/pages/SizzlePhone.tsx` — `/sizzle/phone`: pairing from the QR link (`#pair=`) and the compact Sell screen (TASK-041). `src/components/sizzle/PhonesPanel.tsx` — Admin → Phones (QR via `qrcode.react`). `Forecasts.tsx` — customers-per-day boxes (TASK-038). `useTillServiceWorker.ts` registers `sizzle-sw.js` for either scope.
- `src/pages/AdminSizzle.tsx` + `src/components/sizzle/*` — the till (Sell, End of day, Admin (PIN), Data). `useTill.ts` holds state; `src/lib/sizzleStore.ts` is the IndexedDB layer + outbox; `printView.ts` prints templates in-page.
- `public/sizzle-sw.js`, `public/sizzle.webmanifest`, `public/sizzle-phone.webmanifest`, `public/images/sizzle-icon-*.png` — offline shell (registered for `/admin/sizzle` and `/sizzle/`) and add-to-home-screen. `server.ts` writes the right manifest into the HTML for both paths. Root `public/sw.js` keeps `skyhigh-sizzle*` caches.
- Route sits outside `Layout` in `src/App.tsx`; only link is the Admin dashboard tile. `server.ts` sends `X-Robots-Tag: noindex` for `/admin/sizzle`.

## Camera Archive (`server/webcams/`, `server/routes/webcams.ts`, `src/components/webcams/`)

**Purpose:** archive of the Flowerdale webcam images from the operator feed (`au2.airportweathercams.com`), every frame in three sizes, kept 90 days. Design and decisions: [[wiki/future/flowerdale-cameras-plan]] and DECISION-017 in `wiki/03-decisions-log.md`. Jobs run only in production (or with `WEBCAM_INGEST=1`); the admin "Run now" works anywhere.

### `server/pg_migrations/048_webcams.sql`
`webcam_sources` (one row per camera feed, seeded for `three-sisters-flowerdale`) and `webcam_frames` (one row per image, unique on `(sourceId, sourcePath)` so re-ingest is idempotent). No image bytes live in Postgres.

### `server/pg_migrations/049_webcam_clock_no_dst.sql`
Adds `webcam_sources."clockNoDst"` (JSONB, per camera, e.g. `{"north": true, "south": false}`): true means that camera's clock stays on standard time all year. Seeded with Flowerdale North on.

### `server/webcams/restamp.ts`
Re-times stored frames from the wall-clock time in each `keyBase` under the source's current time zone and `clockNoDst`. Idempotent (only wrong rows change). Runs at startup (`startWebcamJobs`, any environment) and after an admin save that changes the clock switches or time zone.

### `server/webcams/airportweathercams.ts`
Provider adapter. `parseDayFrames` keeps only `ok` frames whose path is `CameraN/YYYYMMDD/images/*.jpg` for the requested day; `fetchDayList` / `fetchImage` do the network calls (honest User-Agent, JPEG magic + size checks). A second provider would be a sibling file.

### `server/webcams/ingest.ts`
`runIngest(sourceId, {force})`. Lists the day, downloads new frames newest-first, writes thumb (480w) + medium (1280w) + original to storage via `sharp`/mozjpeg, then inserts the row. First run backfills the operator's 8 days. Per run: 60 frames, 150 s budget, 250 ms gap, and a path is skipped after 5 failures. Records `lastRunAt` / `lastSuccessAt` / `lastError` on the source.

### `server/webcams/cleanup.ts`, `retention.ts`
Nightly 03:30 (Melbourne) delete of frames older than `webcamRetentionDays` (default 90, minimum 7, 3000 rows per run, objects deleted before rows). `runCleanup({dryRun})` powers the admin preview.

### `server/webcams/usageAlert.ts`
Emails the admins once when the archive passes `webcamUsageAlertGb` (default 25 GB); with 90-day retention it levels off near 12 GB, so crossing it means cleanup has stopped.

### `server/webcams/jobs.ts`
`startWebcamJobs()` (called from `startScheduledJobs`): poll every 3 min inside the source's poll window, nightly cleanup + storage check, a 45 s startup poll.

### `server/webcams/status.ts`, `pairing.ts`, `keys.ts`, `timeUtil.ts`
Pure helpers (all unit-tested in `server/webcams/webcams.test.mjs`): `feedStatus` (live / overnight / stale / offline from the expected capture window), `pairByTime` (north/south pairing at read time, 90 s tolerance), storage key layout `webcams/<siteId>/<YYYYMMDD>/<camera>-<HHMMSS>-{thumb,medium,orig}.jpg`, station-local time conversion.

### `server/routes/webcams.ts` (mounted at `/api/webcams`)
Public: `GET /sites`, `/:siteId/latest`, `/:siteId/days`, `/:siteId/day/:ymd` (all days public). Admin: `GET /admin/sources`, `PUT /admin/sources/:id`, `POST /admin/sources/:id/run`, `POST /admin/cleanup` (dry run unless `dryRun:false`).

### `src/components/webcams/WebcamViewer.tsx`
Shared viewer used by the weather-card modal and the `/cameras` page: day picker, scrubber, play with 1-8x speed, Both/North/South, compare presets (1 h, 3 h, yesterday, last week), preloading, swipe/keyboard, fullscreen, URL sync (`day`, `t`, `cam`).

### `src/components/weather/SiteWebcamPanel.tsx`
Weather-card camera tiles, now served from the archive (thumb tiles with age chips). Tapping opens the viewer modal. Renders nothing when a site has no feed or the API is down (the Ventusky fallback was removed 2026-10-16).

### `src/pages/Cameras.tsx`, `src/pages/AdminWebcams.tsx`
`/cameras` (linked from the Community menu; hidden when the **Cameras** toggle in Admin → Site Options is off) and `/admin/webcams` (feed health, edit source, Run now, retention, cleanup preview, storage totals).

### `src/hooks/useWebcams.ts`, `src/lib/webcamTime.ts`
react-query hooks for the public API; client time helpers (tested in `src/lib/webcamTime.test.mjs`).

---

## Routes (`server/routes/`)

**Pattern:** Each feature (sites, flights, retrieval, admin) has a folder. `index.ts` handles GET/list endpoints; other files handle specific operations.

### `server/routes/sites/`

#### `index.ts`
`GET /api/sites` — list all sites, optionally filtered by `?public=true`. **Implements public sites cache with pagination bypass (DECISION-007).** If request has `?limit` or `?offset`, bypasses cache and fetches fresh.

#### `crud.ts`
`POST /api/sites` (create), `GET /api/sites/:id` (single site), `PUT /api/sites/:id` (update), `DELETE /api/sites/:id` (delete). Admin-only mutations, CSRF protected. Both GET endpoints include `upcomingClosureDates: string[]` (next 60 days).

#### `closures.ts`
Scheduled closure routes — registered **before** `crudRouter` in `index.ts` to prevent `/:id` matching `/closure-banners`:
- `GET /api/sites/closure-banners` — public; returns sites whose 7-day banner window is active
- `GET /api/sites/:id/closure-dates` — public; returns all future closure dates for one site
- `PUT /api/sites/:id/closure-dates` — admin-only; full-replace closure dates for a site

### `server/routes/flights/`

#### `index.ts`
`GET /api/flights` (list), `POST /api/flights` (submit). File upload handling for GPX, CSV formats.

#### `gpx.ts`
Parse GPX files (Garmin, generic). Extract lat/lon points, calculate distance, detect landing zone (where vertical speed becomes near-zero).

### `server/routes/retrieval/`

#### `sse.ts`
`GET /api/retrieval/:retrieval_id/sse` — Server-Sent Events endpoint for real-time chat. Client keeps connection open; server pushes messages and location updates. Stores conversation in database.

### `server/routes/admin/`

#### `dashboard.ts`
`GET /api/admin/dashboard` — Admin stats and scheduled job status (last grid fetch time, next scheduled fetch, TidyHQ sync status).

#### `grid-fetch.ts`
`POST /api/admin/grid-fetch-now` — Fire-and-forget manual grid fetch trigger. Returns immediately; fetch runs in background. **No blocking or infinite spinner.**

#### `sync-tidyhq.ts`
`POST /api/admin/sync-tidyhq` — Manual TidyHQ contact sync. Fetches contacts from TidyHQ API, upserts to `contacts` table, syncs role membership.

### `server/routes/auth/`

#### `login.ts`
`POST /api/auth/login` — Session token creation. Validates admin password (against `DEFAULT_ADMINS`), issues JWT or opaque token with 7-day TTL.

---

## Services (`server/services/`)

**Pattern:** `real/` folder contains actual implementations (calls Gemini API, TidyHQ webhooks, etc.). `demo/` folder contains stubbed implementations for testing without API keys. Selection via env var.

### `server/services/real/geminiService.ts`
Calls Google Gemini API. Functions:
- `scrapeAndSummarizeSiteGuide(url)` — fetch external guide, summarize
- `generateImageCaption(imageBuffer)` — caption user-submitted photo
- `moderateImage(imageBuffer)` — flag inappropriate content

Fallback to safe defaults if API fails (no throwing).

### `server/services/real/tidyhqService.ts`
Handles TidyHQ webhooks and API calls. Functions:
- `handleWebhook(payload)` — process incoming TidyHQ event (contact updated, role changed)
- `fetchContacts()` — poll TidyHQ API for all contacts

### `server/services/demo/`
Stubbed versions of `geminiService.ts`, `tidyhqService.ts`, etc. Used when `DEV_BYPASS_AUTH=true`. Return fake data; no API calls.

---

## Middleware & Utilities (`server/middleware/`, `server/utils/`)

### `server/middleware/auth.ts`
Verifies session token on protected endpoints. Extracts user_id and role from token. Aborts with 401 if missing/invalid.

### `server/middleware/csrf.ts`
CSRF token generation and validation. On first request (no session), generates token and returns in response header. On POST/PUT/DELETE, validates token from request header matches session token.

### `server/middleware/errorHandler.ts`
Global error handler. Catches exceptions, logs, and returns JSON error response (no HTML error pages).

### `server/utils/logging.ts`
Structured JSON logging. All server logs emit JSON with timestamp, level, component, message, and context (user_id, request_id). Used instead of `console.log`.

### `server/utils/validation.ts`
Zod schemas for request body validation. Applied to mutation endpoints to ensure data integrity before processing.

### `server/utils/gridTiles.ts`
Builds the Open-Meteo batch tiles for a bounding box. `buildLandTiles` keeps only lattice points on land or within the mask's baked 0.2° offshore buffer, chunked at `maxPerTile`; `buildRectangularTiles` keeps every point in the box (wind blows over water, thermals do not). The coastline used to be hand-traced polygon rings in this file — it now comes from `shared/landMask.generated.ts`. See DECISION-013.

### `server/constants.ts`
Magic numbers and config defaults. Examples: `MAX_LIMIT` (500), `DEFAULT_LIMIT` (50), `GRID_CLEANUP_AGE_DAYS` (7), `RATE_LIMIT_WINDOW_MS` (60000). **Centralized for Phase 3 cleanup.**

---

## Database Migrations (`server/pg_migrations/`)

SQL migration files for PostgreSQL schema. Run on startup if `DATABASE_URL` set. Examples:
- `0001_init.sql` — initial schema (sites, flights, contacts, wind_grid_data, settings, sessions, etc.)
- `0002_add_indexes.sql` — add indexes for production (site cluster, flight date, etc.)

**Not used in SQLite dev** — schema created on-demand by `db.ts`.

---

## Frontend (`src/`)

### `src/main.tsx`
React entry point. Mounts `<App />` to DOM.

### `src/App.tsx`
Root router and layout. Defines routes:
- `/` — home page / sites list
- `/sites/:id` — site detail + wind overlay
- `/admin` — admin dashboard (protected)
- `/flights` — XC flight history
- `/retrieval/:id` — retrieval chat
- etc.

Provides global contexts (Auth, Settings, Theme).

### `src/index.css`
Tailwind CSS imports and custom CSS variables.

---

## Contexts (`src/contexts/`)

### `src/contexts/AuthContext.tsx`
Session token and admin status. Loaded from localStorage on app start. Used to protect admin routes.

### `src/contexts/SettingsContext.tsx`
**Persists wind map settings across reloads.** Stores:
- Wind map center (lat, lon)
- Zoom level
- Theme preference
- Fetches from API on startup; reads localStorage as fallback

Used by WindMap component to restore viewport on page load.

---

## Wind Map Components (`src/components/windmap/`)

### Map architecture (current, 2026-10-05)
One map component serves every map: `src/components/SitesWindMap.tsx` (`SitesWindMapProto`) — the Flying Sites page, the weather-card "Map" button (fullscreen, pre-tapped via `focusSite`) and the AdminWeather preview. It owns the Wind | Thermal | Radar layer state and the tapped-point card, and mounts one canvas at a time:
- `MapCanvas.tsx` — shared base: the D3 tile loop (CARTO base + labels, RainViewer radar overlay with overzoom) and the tapped-point pin.
- `WindCanvas.tsx` / `ThermalCanvas.tsx` — wind-particle and thermal overlays on `MapCanvas`; both skip their overlay when radar is on.
- `LayerSelector.tsx` — segmented Wind | Thermal | Radar pill. (The radar Play/timeline used to be `RadarCardControls.tsx`; since 2026-11-07 the radar pills live in `SitesWindMap.tsx`.) `radarTiles.ts` — RainViewer tile URL, legend and point sampling. `ThermalLegend.tsx`, `ThermalHelpModal.tsx` — legends and (i) explainers.
- Renderers/maths: `particleRenderer.ts`, `windInterpolation.ts`, `thermalRenderer.ts`, `thermalInterpolation.ts`, `cumulusField.ts`, `siteMarkerRenderer.ts`, `groundRegistration.ts`, `mapExtent.ts`, `MapScaleBar.tsx`.

Removed — don't look for them: `windmap/WindMap.tsx`, `windmapUtils.ts`, `handleZoom.ts`, and (2026-10-04, `e949172`) `WindMapProto`, `WindMap`, `SiteThermalPanel`, `WindMapScrubberTray`, `WindMapModeToggle`, `ModeSwitchPill`. See `wiki/12-map-ui-style-guide.md`.

### `src/components/windmap/terrainTiles.ts`
**Client-side terrain tile sampler.** Fetches AWS Open Data "terrarium" tiles at zoom level 12 (~30 m/px) and decodes RGB pixel values to metres AMSL using bilinear interpolation. Maintains an in-memory LRU cache (64 tiles). Sampling a resident tile takes about 0.2 ms, against a ~465 ms round-trip for the server fallback. Both wind and thermal map canvases call this module to prefetch the 3×3 tile block around the map centre (debounced 300 ms after pan/zoom).

### `src/components/windmap/elevationPoint.ts`
**Two-tier elevation facade.** Tries `terrainTiles.ts` (local cache) first; falls back to `GET /api/weather/elevation-at` only when the required tile is not yet resident. On fallback it kicks off a background tile fetch. Previously this module was a direct proxy to the server route; it now uses the local sampler as the primary path.

### `src/components/windmap/landMask.ts`
Thin re-export of `isOnLand` from `shared/landMask.generated.ts`, so windmap callers need not reach across the tree. Load-bearing, not belt-and-braces: `interpolateSpatial` is a *relaxed* bilinear (one non-null corner produces a value), so the thermal field bleeds ~10 km offshore and **this mask is what draws the visible coastline**.

---

## Shared Between Server and Client (`shared/`)

### `shared/landMask.generated.ts`
**GENERATED — do not edit.** Two run-length-encoded raster masks at 0.01° (~1.1 km) over lon 139.0–151.5, lat −44.0 to −33.0: `isOnLand` (exact coastline, used by the client renderer) and `isCovered` (dilated 0.2°, used by the server to pick fetch points). Baked from Geoscience Australia COAST 100K data. Replaces two hand-traced polygon rings that had drifted apart — see DECISION-013. Regenerate with `npm run bake:landmask`.

### `shared/landMask.test.mjs`
Tests the *decoded* artifact (39 assertions) rather than the raster the bake script builds, so a fault in the RLE writer or varint reader cannot slip through. `npm run test:landmask`.

### `scripts/planner/calibrate.ts`
Flight planner calibration (DECISION-028): runs `simulatePlan` on a saved `/api/weather/thermal-overlay` against reference max-distance results (`scripts/planner/ausrasp-2026-12-11.json`, 32 ausrasp.com cases) and prints per-case and summary ratios. No database. `buildPlannerEnv(req, { overlay, fetchedAt })` takes the saved overlay.

### `scripts/bake-land-mask.mjs`
Builds the above from the GA shapefiles. Contains its own shapefile and dBASE readers, scanline rasteriser, and a separable exact Euclidean distance transform for the buffer. Modes: `--bake [--write]`, `--inspect`, `--islands`, `--map <lonMin> <latMin> <lonMax> <latMax>` (ASCII), `--png [out]`. The source archive is a ~22 MB build input and is **not committed**; the download command is in the script header.

---

## Sites Components (`src/components/sites/`)

### `src/components/sites/SitesList.tsx`
Public sites list (browse + search). Calls `GET /api/sites?public=true&limit=500` to fetch all sites. Uses pagination for display (front-end only, not API pagination).

### `src/components/sites/AdminSites.tsx`
Admin CRUD for sites. Calls `/api/sites` (POST to add, PUT to edit, DELETE to remove). Requires session token.

---

## Retrieval Components (`src/components/retrieval/`)

### `src/components/retrieval/RetrievalChat.tsx`
Real-time chat for pilot retrieval. Opens SSE connection to `GET /api/retrieval/:id/sse`. Displays messages as they arrive. Input field to send new messages.

### `src/components/retrieval/LocationShare.tsx`
Map showing pilot and retrieval team locations. Updates via SSE as team members move.

---

## Utilities (`src/utils/`)

### `src/utils/apiClient.ts`
Fetch wrapper with error handling. All API calls go through here. Adds session token to requests, parses JSON response, handles errors gracefully.

### `src/utils/validation.ts`
Client-side form validation (email format, required fields, etc.). Used in forms to provide instant feedback before submission.

### `src/utils/closureStatus.ts`
Shared closure logic used by Sites.tsx, SiteDetail.tsx, and ExtendedOutlookPanel.tsx:
- `getClosureStatus(site, today?)` — returns `{ isClosedToday, upcomingDates }` (upcomingDates = closure dates within next 7 days, not including today)
- `formatClosureDateRange(dates)` — formats date array as human string: single day "Fri 29 May", consecutive "Fri 29 – Sun 31 May", non-consecutive "Fri 29 May, Sun 31 May"

---

## Shared Utilities (extracted in code review, session 37)

### `src/lib/geomath.ts`
Canonical haversine distance: `haversineKm()` (R=6371) and `haversineMeters()` (R=6371000). Used by `lib/utils.ts` (`haversineDistance` delegates to km), `useFlightTracker`, `useXCMapState`, `useRetrievalMap`, `WindFieldLayer`.

### `src/lib/leafletIcons.ts`
`driverIcon()` and `livePilotIcon()` Leaflet divIcon factories shared by `DutyPilotMap.tsx` and `RetrievalMap.tsx`.

### `src/components/map/leafletHelpers.tsx`
`MapResizer` and `MapControlBridge` react-leaflet helper components shared by `DutyPilotMap.tsx` and `RetrievalMap.tsx`.

### `src/hooks/useToggleSelection.ts`
Generic Set-based selection hook: `{ selectedIds, setSelectedIds, toggleId, toggleSelectAll }`. Used by `AdminContacts.tsx` (×2) and `AdminXC.tsx`.

### `server/utils/settings.ts`
`getSettingNum()` — read a numeric value from the `settings` table. Used by `realFlightService` and `realRetrievalService`.

### `server/utils/openMeteo.ts`
`buildOpenMeteoParams()` — Open-Meteo request param builder (lat/lon arrays, hourly fields, forecast days). Used by `extendedForecast.ts` and both grid fetches in `victoriaGrid.ts`.

---

## UI Components (`src/components/ui/`)

### `src/components/ui/ClosureDatePicker.tsx`
Custom multi-date calendar picker for the admin site edit page. Built on date-fns (no additional dependencies):
- Month navigation with prev/next buttons
- Mon-first grid layout (using `(getDay(day) + 6) % 7` offset)
- Click to toggle individual dates on/off; selected dates highlighted in red
- Past dates greyed out and non-interactive; today highlighted with ring
- Shows "Closed: [formatted dates]" and "Banner window: [start] → [end]" summary below calendar
- "Clear all dates" button
- `disabled` prop greys entire component (used when "Permanently Closed" checkbox is checked)

Props: `selectedDates: string[]`, `onChange: (dates: string[]) => void`, `disabled?: boolean`

---

## Key File Dependencies

**Debugging wind map data stale on reload?** → Check:
1. `SettingsContext.tsx` (does it fetch from API?)
2. `weather.ts` (was grid fetch triggered on startup?)
3. `victoriaGrid.ts` (was fetch successful?)

**Debugging missing sites from list?** → Check:
1. `SitesList.tsx` (does it request `?limit=500`?)
2. `server/routes/sites/index.ts` (does cache-bypass check work?)
3. `db.ts` (does query return all rows?)

**Debugging admin mutation failing?** → Check:
1. `csrf.ts` (is CSRF token valid?)
2. `auth.ts` (is session token valid?)

**Debugging closure banners not appearing?** → Check:
1. `server/routes/sites/closures.ts` `GET /closure-banners` — is today within [firstDate-7, lastDate]?
2. `server/routes/sites/index.ts` — is `closuresRouter` registered before `crudRouter`? (prevents `/closure-banners` being matched by `/:id`)
3. `src/hooks/api/useClosureBanners.ts` — is the hook imported and called in `Home.tsx`?
3. `crud.ts` (does validation pass?)
4. `errorHandler.ts` (what's the actual error?)

---

Last updated: 2026-05-06
