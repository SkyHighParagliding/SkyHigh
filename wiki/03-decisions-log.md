---
name: Decisions Log — 10 Architectural Decisions
description: Documented architectural choices with context, options considered, rationale, and reversibility
type: wiki
---

# Decisions Log — 10 Architectural Decisions

All major architectural decisions documented using the Context → Options → Chosen → Rationale → Reversibility template.

---

## DECISION-001: Dual Database Strategy (SQLite dev, PostgreSQL prod)

**Date:** 2026-04-01  
**Owner:** Jon Pamment  
**Status:** Locked (in production use)

### Context
SkyHigh needed a development database that requires zero setup (no Docker, no local Postgres) but scales to production without code changes. Early iterations were SQLite-only; scaling to Postgres meant rewriting queries.

### Options Considered
1. **SQLite only** — Single database for dev and prod. Problems: SQLite lacks row-level locking, limited concurrent writes, no managed backups.
2. **Postgres only** — Developers run local Postgres. Problems: Setup friction (Docker or manual install), slower iteration.
3. **Unified adapter** (chosen) — SQLite in dev, Postgres in prod; same codebase via abstraction layer.

### Chosen
**Unified adapter:** `server/db.ts` detects `DATABASE_URL` env var. If present (production), uses PostgreSQL. If missing (development), falls back to SQLite.

Both databases receive identical SQL with bound parameters; queries automatically translated:
- Postgres: `$1, $2, ...` syntax
- SQLite: `?, ?, ...` syntax

### Rationale
- **Dev experience:** New developers don't install anything; `npm run dev` works immediately.
- **Confidence:** Code tested against same queries in dev that run in production.
- **Reversibility:** Easy to migrate fully to Postgres (remove SQLite driver) or stay SQLite-only if prod stays small.
- **Cost:** SQLite in dev is free; PostgreSQL in prod is managed and scaled.

### Implementation
- `server/db.ts` exports `query()` function that routes to SQLite or Postgres based on env var.
- `server/pgDb.ts` implements Postgres-specific pooling and connection logic.
- No ORM (no Prisma, TypeORM, or Sequelize) — raw SQL in parameterized queries keeps codebase lightweight.

### Reversibility
**High.** If Postgres becomes unmaintainable, revert to SQLite-only by removing `pgDb.ts` and falling back always to SQLite. If SQLite becomes a bottleneck, force Postgres by removing SQLite fallback. Zero breaking changes needed.

---

## DECISION-002: Cloudflare R2 for Production Storage

**Date:** 2026-04-05  
**Owner:** Jon Pamment  
**Status:** Locked (in production use)

### Context
Railway has an ephemeral filesystem that vanishes on restart. All media (site photos, uploaded flights, hero images) must persist outside the container. Need S3-like storage without AWS bills.

### Options Considered
1. **AWS S3** — Industry standard, expensive egress fees ($0.09/GB).
2. **Google Cloud Storage** — Flexible, pricing similar to S3.
3. **Cloudflare R2** (chosen) — S3-compatible API, zero egress fees, cheaper storage.
4. **Local disk + rsync to external drive** — Fraught with operational complexity.

### Chosen
**Cloudflare R2:** Media (images, GPX files, etc.) stored in R2 bucket with S3-compatible API.

In dev, images stored to `/uploads/` folder (local disk, good enough).  
In prod, `storage.ts` points to R2 bucket via credentials from `.env`.

### Rationale
- **Cost:** No egress fees (S3 charges per GB downloaded; R2 doesn't).
- **Compatibility:** S3 API compatibility means no vendor lock-in; code works unchanged with real S3 if needed.
- **Simplicity:** Single abstraction (`storage.ts`) hides R2 vs. local disk decision.
- **Reliability:** Managed storage with automatic backups and CDN integration.

### Implementation
- `server/storage.ts` exports `upload()` and `download()` functions.
- In dev, functions write to `/uploads/`. In prod, functions call R2 API.
- R2 bucket configured for public read (images visible on frontend).

### Reversibility
**Very high.** R2 API is S3-compatible; can swap implementations with zero code changes. Could migrate to S3, GCS, or local NAS tomorrow.

---

## DECISION-003: ECMWF Grid Caching (Pre-fetch, Daily Cycle, 7-Day Rolling Storage)

**Date:** 2026-04-10  
**Owner:** Jon Pamment  
**Status:** Locked (in production use)

### Context
Wind map needs real-time wind vectors for continental Australia. ECMWF API provides high-resolution grids but is expensive at scale (1 call per wind map load = thousands of dollars/month). Need to cache grids without stale data older than 7 days.

### Options Considered
1. **No caching** — Fetch from API on every wind map load. Problems: cost, latency (ECMWF API slow).
2. **Static cache** — Fetch once a week, serve same data. Problems: stale after 7 days; no daily refresh.
3. **Rolling 7-day cache** (chosen) — Fetch daily at fixed times; keep 7-day window in database.

### Chosen
**Daily pre-fetch with 7-day rolling cleanup:**
- Victoria grid fetched daily at **5:00am Melbourne time**
- Wide grid fetched daily at **5:13am Melbourne time**
- Data stored in `wind_grid_data` table with fetch timestamp
- Cleanup runs after each fetch: delete any grids > 7 days old
- Wind map interpolates from cached data at request time (no API call during user interaction)

### Rationale
- **Cost:** 2 API calls/day vs. 1000+ if fetching per user request.
- **Freshness:** Daily updates keep data current within 24 hours.
- **Rollback:** 7-day window means we can fall back to yesterday's data if today's fetch fails.
- **Offline:** If network down briefly, 7-day buffer absorbs disruption; still show stale data rather than nothing.

### Implementation
- `server/victoriaGrid.ts` handles fetch, caching, and cleanup.
- Scheduled job in `weather.ts` triggers at 5:00/5:13am Melbourne time.
- Startup checks if last fetch > 12 hours ago; if so, triggers fresh fetch.

### Reversibility
**High.** Can change fetch times, cache duration (7 → 14 days), or frequency (daily → every 6 hours) with config changes. Can disable caching (always fetch fresh) by commenting out storage code.

---

## DECISION-004: Canvas + D3 Wind Map Rendering (Not SVG or WebGL)

**Date:** 2026-04-15  
**Owner:** Jon Pamment  
**Status:** Locked (in production use)

### Context
Wind map displays thousands of wind vectors (arrows) across continental Australia. Options: SVG (scalable but slow at scale), WebGL (fast but complex), Canvas (fast and simple).

### Options Considered
1. **SVG** — Scalable, accessibility friendly. Problems: DOM bloat with 10000+ elements, poor performance at zoom.
2. **WebGL** — GPU-accelerated, extremely fast. Problems: steep learning curve, overkill for this use case, harder to debug.
3. **Canvas + D3** (chosen) — Single canvas element, D3 for zoom/pan math, custom render loop.

### Chosen
**Canvas-based rendering:**
- Single `<canvas>` element, redrawn on zoom/pan/update
- D3.js handles zoom transform math (translate, scale)
- Custom particle animation system for wind vectors
- Bilinear interpolation computes wind at any lat/lon from cached grid

### Rationale
- **Performance:** Thousands of vectors rendered in <50ms on modern hardware.
- **Simplicity:** No shader language, no GPU API complexity.
- **Debugging:** Canvas is just pixels; easier to inspect than WebGL.
- **Accessibility:** D3 zoom math is transparent; can add debugging overlays easily.
- **Dependencies:** D3 is lightweight and math-focused (not a full visualization framework).

### Implementation
- `src/components/windmap/WindMap.tsx` manages canvas and render loop
- `src/components/windmap/windmapUtils.ts` handles bilinear interpolation and particle animation
- `src/components/windmap/handleZoom.ts` maps D3 zoom events to canvas transforms

*(Updated 2026-10-05: these three files no longer exist. Rendering now lives in `MapCanvas.tsx` + `WindCanvas.tsx` / `ThermalCanvas.tsx`, hosted by `SitesWindMap.tsx` — see `wiki/05-file-map.md`.)*

### Reversibility
**Moderate.** Canvas + D3 is fairly standard; swapping to SVG or WebGL would require rewriting render logic but not changing data structures. Bilinear interpolation logic is reusable in any rendering backend.

---

## DECISION-005: Google Gemini for All AI Features

**Date:** 2026-04-12  
**Owner:** Jon Pamment  
**Status:** Locked (in production use)

### Context
SkyHigh uses AI for site scraping (fetch and summarize external guides), image enhancement (captions), and content moderation. Need a provider that:
- Supports images + text (multimodal)
- Allows fallback to different models
- Has generous free tier for development
- Integrates easily

### Options Considered
1. **OpenAI GPT-4** — Powerful, expensive, image support. Problems: $0.03–0.06 per request, no free tier.
2. **Claude (Anthropic)** — Excellent, but similar cost.
3. **Google Gemini** (chosen) — Multimodal, configurable, free tier (1000 req/month).
4. **Open-source (Llama, Mistral)** — Free but requires self-hosting GPU.

### Chosen
**Google Gemini API:**
- Pro model for production features (site scraping, image captions)
- Flash model for rapid iteration (moderation, drafts)
- Free tier for dev (1000 queries/month)
- Fallback logic: if Gemini fails, use empty/safe default (don't hard-fail)

### Rationale
- **Cost:** Free tier covers all dev/testing. Production costs ~$0.001 per request, acceptable for club use.
- **Multimodal:** Handles images + text in single API call (scraping + image caption).
- **Flexibility:** Can configure model per task (expensive for scraping, cheap for moderation).
- **Fallback chain:** If Gemini down, gracefully degrade to stubs.

### Implementation
- `server/services/real/geminiService.ts` calls Gemini API
- `server/services/demo/geminiService.ts` stubs responses for testing
- All AI features wrapped in error handlers that fallback to safe defaults

### Reversibility
**High.** Gemini calls are isolated in service layer. Can swap to OpenAI, Claude, or open-source models by implementing `server/services/real/openaiService.ts` or similar and routing through abstraction.

---

## DECISION-006: Railway Hosting with Managed PostgreSQL

**Date:** 2026-04-08 (initial); **Updated:** 2026-05-13 (migration complete)  
**Owner:** Jon Pamment  
**Status:** ✅ **Complete** — Deployed on Railway. Migration complete as of 2026-05-13.

### Context
SkyHigh is operated by an Australian paragliding club committee. Ops overhead must be minimal — volunteers managing it, not full-time DevOps engineers. The project originally ran on Replit but has since migrated to Railway for production-grade infrastructure and direct control over PostgreSQL.

### Options Considered
1. **AWS / GCP / Azure** — Full control, complex ops, expensive.
2. **Traditional VPS (DigitalOcean, Linode)** — Simple but still requires SSH, updates, monitoring.
3. **Vercel / Netlify** — Frontend-first, hard to run Express backend.
4. **Railway** (chosen) — Full-stack Node.js hosting, GitHub auto-deploy, managed PostgreSQL.

### Chosen (Current — 2026-05-13)
**Railway with managed PostgreSQL:**
- Auto-deploy on push to GitHub (via Railway build pipeline)
- Managed PostgreSQL database (no SQLite fallback needed in production)
- Environment variables and secrets management
- Built-in monitoring, logging, and metrics
- Docker-friendly deployment (uses Dockerfile or auto-detects Node.js)

### Rationale (Updated)
- **Reliability:** Railway provides production-grade infrastructure with uptime guarantees and auto-scaling.
- **Database:** Managed PostgreSQL removes need for SQLite fallback; direct control over prod database.
- **Ops overhead:** Minimal — GitHub integration handles CI/CD. Committee can manage via Railway dashboard.
- **Cost:** Transparent, predictable pricing; estimated $10–50/month depending on traffic.
- **Simplicity:** No SSH or Docker complexity; Railway abstracts deployment details while allowing fine-grained control.
- **Debugging:** Railway console and logs accessible from web; database backups built-in.

### Implementation (Completed Steps)
1. **Phase 1 (done):** Set up Railway project with PostgreSQL database.
2. **Phase 2 (done):** Migrated existing data to Railway PostgreSQL.
3. **Phase 3 (done):** Updated `server/db.ts` — PostgreSQL only in production.
4. **Phase 4 (done):** DNS pointed to Railway.
5. **Phase 5 (done):** Previous hosting decommissioned.

**Current production status:** ✅ **Live on Railway** — https://skyhigh-production.up.railway.app

### Reversibility
**Moderate to High.** Railway uses standard Docker/Node.js deployment, no vendor lock-in. Code is portable to Heroku, DigitalOcean App Platform, or Fly.io. Database is PostgreSQL (standard). Switching hosts requires only environment variable updates and DNS change.

---

## Migration Notes (2026-05-13)
- **Why Railway?** Simple, developer-friendly, good pricing, managed Postgres, GitHub integration.
- **Impact on code:** Minimal. `server/db.ts` adapts based on `DATABASE_URL`. In production, always PostgreSQL (no SQLite fallback). Dev still uses SQLite.

---

## DECISION-007: Cache Pagination Bypass

**Date:** 2026-05-04  
**Owner:** Jon Pamment  
**Status:** Locked (in production use)

### Context
Public sites list endpoint (`GET /api/sites?public=true`) caches results for performance. Cache was keyed only by `isPublic=true`, so when `useSites` hook requested `?limit=500` (to show all sites), cache returned the default 50-site result, making 6+ sites disappear from the list.

### Options Considered
1. **Cache by (isPublic, limit, offset)** — Separate cache entries for each limit. Problems: cache fragmentation, memory overhead, complex invalidation.
2. **No caching** — Always fetch fresh. Problems: performance regression, higher database load.
3. **Bypass if custom pagination params present** (chosen) — Cache only for default `?limit=50&offset=0`. If `?limit` or `?offset` in request, skip cache.

### Chosen
**Bypass cache for custom pagination:**
```typescript
// server/routes/sites/index.ts
if (req.query.limit || req.query.offset) {
  // Custom pagination: always fetch fresh, bypass cache
  return db.query("SELECT * FROM sites WHERE public=true LIMIT ? OFFSET ?", ...);
}
// Default pagination: use cache (keyed by isPublic only)
return cachedSites[isPublic];
```

### Rationale
- **Simplicity:** No complex cache key logic; cache is only used for common case (no pagination params).
- **Correctness:** Custom pagination always reflects actual request, never stale.
- **Performance:** 90% of requests use default pagination and hit cache. Rest hit database (acceptable).
- **No fragmentation:** Cache stays small; no explosion of cache entries.

### Implementation
- Check in `server/routes/sites/index.ts` before returning cached result
- No changes to cache storage or invalidation logic
- Database query performance acceptable for custom pagination requests

### Reversibility
**Very high.** Can switch to multi-key caching by keying cache by `(isPublic, limit, offset)` tuple; code is additive, no breaking changes. Or disable caching entirely by removing cache lookup.

---

## DECISION-008: Unified Calendar UI for Scheduled and Permanent Closures

**Date:** 2026-05-21  
**Owner:** Jon Pamment  
**Status:** Locked (implemented)

### Context
Sites can be closed in two ways: (1) permanently (`sites.status = 'closed'`), previously driven by a Status dropdown, and (2) emergency same-day via Safety Officers (`sites.temporarilyClosed`). Neither supported scheduling future closure dates with automated banners. Adding scheduled closures required a UI decision: separate widget, extend Status dropdown, or consolidate.

### Options Considered
1. **Extend Status dropdown** — Add "Closed on dates" option that reveals a calendar. Problems: dropdown semantics don't fit multi-date selection; awkward UX; permanent/scheduled overlap.
2. **Separate calendar widget alongside Status dropdown** — Keep dropdown for permanent, add calendar for scheduled. Problems: two parallel controls for the same concept (site closure) creates confusion.
3. **Replace Status dropdown with calendar + checkbox** (chosen) — Single "Closure Dates" section: a "Permanently Closed" checkbox (writes `status = 'closed'`), plus a multi-date calendar for scheduled dates. When "Permanently Closed" is checked, calendar is greyed out.

### Chosen
**Replace Status dropdown** with a unified "Closure Dates" calendar section:
- `Permanently Closed` checkbox → writes `sites.status = 'closed'` (existing field, unchanged semantics)
- Multi-date calendar → writes to new `site_closure_dates` table (admin-only, future dates selectable)
- Emergency `temporarilyClosed` system (Safety Officers) stays completely unchanged — separate feature

### Rationale
- **Single mental model:** "This site is closed" is one concept, not three. One section owns it.
- **No notes required:** Banner text is auto-generated from site name + dates. No free-text field needed.
- **Admin-only scope:** Scheduled closures require planning; restricting to admins (not Safety Officers) prevents accidental scheduling.
- **Minimum-change implementation:** Reuses existing `status = 'closed'` field for permanent closure; only adds the `site_closure_dates` table for scheduled closure.

### Implementation
- New table `site_closure_dates` (migration 020): one row per (site_id, closure_date)
- Routes in `server/routes/sites/closures.ts` handle GET/PUT closure dates and GET banner windows
- Home-page banner: 7 days before first closure date → last closure date, blue, auto-generated text
- Custom `ClosureDatePicker` component (date-fns, no new dependencies); selected dates styled red
- Badge priority: `isClosedToday` > `upcomingDates` > `temporarilyClosed` > `status=closed` > open

### Reversibility
**High.** The `site_closure_dates` table can be dropped; the Status dropdown can be restored. No existing fields were removed or renamed; `status` and `temporarilyClosed` columns are untouched.

---

## DECISION-009: Automated 1Password Lifecycle Integration (.env draw/wipe)

> **Superseded 2026-10-21:** the draw/wipe scripts (`Ai System Projects\scripts\`) were deleted. Secrets now live in a gitignored `.env` per project. Never run `wipe-env`.

**Date:** 2026-05-27  
**Owner:** Jon Pamment  
**Status:** Locked (implemented)

### Context
Committing raw API keys and passwords to version control is a major security risk. Standard local `.env` files are easily leaked if committed accidentally. Standard `.env` bypass approaches (like raw manual copy-pasting of keys or manual `op signin` session configurations) introduce high developer friction and break when servers restart or when users switch context. We need an automated, friction-free way to keep credentials stored securely in 1Password, drawing them to a local, gitignored `.env` file at session start and securely erasing them upon session end.

### Options Considered
1. **Manual copy-pasting of `.env` files** — Keeps `.env` out of Git but exposes it on disk permanently. High developer friction when credentials change.
2. **`direnv` with `op read` (`.envrc`)** — Outstanding security, variables loaded into shell memory. However, doesn't natively map to Vite/Node configurations that expect `.env` files on disk, or to development servers launched directly by non-terminal tools.
3. **Automated `.env` draw/wipe lifecycle** (chosen) — A "Zero-Config" setup where a `.env.template` with standard 1Password references (`{{ op://... }}`) resides in Git. Custom scripts draw secrets directly into a gitignored `.env` at shell startup/directory change and wipe them on exit.

### Chosen
**Automated `.env` draw/wipe lifecycle**: Centralized scripts `draw-env.ps1` and `wipe-env.ps1` handle the lifecycle:
- Draws secrets using `op inject` automatically on shell startup or agent start (`SessionStart` hook).
- Automatically draws when navigating (`cd`) into a folder with a `.env.template` using the PowerShell `$PROFILE` `LocationChangedAction` callback.
- Erases the `.env` on directory exit (`cd` out), shell exit, or agent shutdown (`SessionEnd` hook).

### Rationale
- **Frictionless:** Secrets are fetched on demand. You simply unlock 1Password Desktop, and you're ready to code.
- **Zero Raw Secrets on Disk:** Secrets are automatically drawn on demand and securely deleted on exit.
- **Vite/Node Compatibility:** Emits standard `.env` variables so Vite and Express find them natively, without requiring custom launcher commands or complex wrappers.
- **Safety First:** Gitignores are fully verified to ensure `.env` can never be committed.

### Implementation
- `C:\Users\User\Documents\CodeFolder\scripts\draw-env.ps1` (reads `.env.template` and calls `op inject -i ... -o ... --force`)
- `C:\Users\User\Documents\CodeFolder\scripts\wipe-env.ps1` (deletes local `.env`)
- `%USERPROFILE%\.claude\settings.json` (agent `SessionStart`/`SessionEnd` hooks)
- `C:\Users\User\Documents\PowerShell\Microsoft.PowerShell_profile.ps1` (dynamic shell directory change hooks)
- `SkyHigh/.env.template` (contains standard 1Password links)

### Reversibility
**High.** Can revert to manual `.env` files by deleting the template and disable automatic hooks, or fully move to `direnv` with `.envrc` by shifting from `op inject` to `op read`.

---

## DECISION-010: Davis/WeatherLink via Public Embeddable Page (not the v2 API)

**Date:** 2026-08-30  
**Owner:** Jon Pamment  
**Status:** Locked (implemented)

### Context
Mount Martha Yacht Club runs a Davis weather station, normally viewed through the WeatherLink
app. It sits ~3.3 km from the **Craigie Rd, Mt Martha** flying site, which was relying on
`livewind-94871` (Frankston Beach) ~14.5 km away across the bay. Measured side by side, the two
disagree materially — Frankston reported NW gust 9kt while MMYC reported W gust 14kt at the same
moment — so the closer station is meaningfully better data for that site and for Arthurs Seat.

### Options Considered
1. **WeatherLink v2 API** — Official, documented, stable, and offers historic series. But the
   API key and secret are issued per **WeatherLink account**, so using it would require Mount
   Martha Yacht Club to generate and hand over credentials for their own account. Blocks the
   work on third-party cooperation and creates an ongoing credential-custody obligation.
2. **Public embeddable page endpoint** (chosen) — The club already publishes a public WeatherLink
   page. Its backing endpoint `weatherlink.com/embeddablePage/getData/{token}` returns JSON with
   no authentication at all.

### Chosen
**Public embeddable page endpoint.** Verified live before committing to the approach: returns
HTTP 200 with `Content-Type: application/json` and no auth headers sent, carrying wind, gust,
direction (degrees), temperature, humidity, barometer, and a `lastReceived` epoch-ms timestamp.

### Rationale
- **No credential dependency.** Nothing to request from the club, nothing to store or rotate.
- **Already public.** We consume exactly the data the club has chosen to publish openly.
- **Zero marginal cost** and no rate-limit tier to manage.

### Trade-offs accepted
- **Undocumented endpoint** — could change without notice. Mitigated by isolating all parsing in
  `server/davisWeather.ts`; a failure degrades to "no observation", it does not break the page.
- **Current conditions only** — no history series (the v2 API would have provided this).
- **No coordinates in the payload** — station lat/lon are held in the local registry.

### Implementation
- `server/davisWeather.ts` — station registry, ID/URL parsing, fetch + normalisation.
- Registered as a peer source `davis` in `server/weather.ts` and `server/routes/weather.ts`.
- Station ID format `davis-{32-char-hex-token}`.
- **`windUnits` is honoured, not assumed** — it is a per-station display preference, so another
  club's station may report mph/km/h/m/s. An unrecognised unit is treated as a failure rather
  than guessed.
- A truthy `noAccess` field (owner made the page private) is treated as a fetch failure.

### Related fix
Adding a fifth source exposed a latent bug: Weather Underground is the **catch-all** branch in
two separate places, and both hardcoded their own list of "not WU" prefixes. The copy in
`routes/weather.ts` had never been updated for BOM, so an assigned-but-out-of-radius `bom-`
station silently failed to resolve in the admin picker. Both sites now share
`isWuStationId()` / `NON_WU_STATION_PREFIXES` in `server/weather-utils.ts`, so a future source
only has to be added in one place.

### Reversibility
**High.** Switching to the v2 API later means rewriting only `fetchDavisObservation` and adding
credentials; the station ID format and all wiring stay as-is.

---

## DECISION-011: Client-Side Terrain Sampling (not a Pre-Baked Postgres DEM Grid)

**Date:** 2026-09-13
**Owner:** Jon Pamment
**Status:** Locked (implemented, commit `8e6f39e`)

### Context
Tapping the wind or thermal map pins a readout. We added a **Ground** figure (terrain elevation
AMSL) to it so a pilot can read BL Top and Cu Base against the ground they will actually fly over
rather than against sea level. The first implementation called `GET /api/weather/elevation-at` on
every tap, which felt sluggish.

The initial hypothesis — and Jon's original proposal — was that the server-side tile fetch and
decode was the bottleneck, and that pre-baking a DEM into Postgres as a lookup grid would fix it.

**Measurement first.** Against production: `/api/health` returned in 461–465 ms; a *warm*
`/elevation-at` returned in 464–496 ms. The elevation work itself is therefore only ~5–30 ms. The
lag was almost entirely network round-trip from Australia to Railway. **A pre-baked Postgres DEM
would not have helped** — it would have removed the 5–30 ms and left the 465 ms untouched, while
adding a large table, a bake pipeline, and a resolution ceiling.

### Options Considered
1. **Pre-baked DEM grid in Postgres** — the original proposal. Rejected on the measurement above:
   it optimises the part that was already fast, and still pays the round-trip.
2. **Keep the server route, add aggressive server caching** — same problem. The round-trip is the
   cost.
3. **Sample terrarium tiles in the browser** (chosen) — fetch the same AWS Open Data terrarium
   PNGs the server already uses, decode them client-side, and read elevation locally. Removes the
   round-trip entirely rather than shrinking the small part of it.

### Chosen
**Client-side sampling with the server route retained as a fallback.**
`src/components/windmap/terrainTiles.ts` fetches z12 terrarium tiles and decodes them with the
same bilinear maths as `server/grid/elevationPoint.ts`.
`src/components/windmap/elevationPoint.ts` became a two-tier facade.

Two details that matter and should not be "tidied" away:

- **`sampleElevationSync` is three-valued.** `undefined` = tile not resident (retry after
  `ensureTileFor`); `null` = authoritative no-data (ocean); `number` = metres AMSL. Tier 1
  short-circuits on **both** `number` and `null` — treating `null` as a miss would send every
  ocean tap to the API forever.
- **The background tile warm is deliberately not awaited.** AWS tile latency from Australia is
  730–940 ms, versus ~465 ms for the API. Awaiting the tile on a cold tap would make the first tap
  *slower*, so we fire-and-forget and let the API answer this tap while the tile warms for the next.

Both canvases prefetch the 3×3 z12 block around the map centre, debounced 300 ms after pan/zoom
(~180 KB, covering ~29 × 22 km — more than any site-level view shows), so in practice the first
tap already hits the local path.

### Rationale
- **Correct target.** Chosen from a measurement, not an intuition; the rejected option addressed
  the wrong 30 ms.
- **Free.** AWS Open Data terrarium tiles need no key and no account, which the project requires.
- **Verified end to end.** A tap on a prefetched centre issues **zero** `/elevation-at` requests
  and still reads correctly; an isolated check agreed with the server to 0.01 m
  (457.0247563323889 m) in ~0.2 ms.

### Consequences / Known Limitations
- **Terrain tiles do not persist between sessions on most pages.** `public/sw.js` (registered by
  `src/main.tsx`) and `public/sw-tiles.js` (registered by `src/hooks/useXCMapState.ts`) both claim
  scope `/`; only one can own it, and `sw.js` has no fetch handler *and* clears every cache on
  activate. The terrain caching added to `sw-tiles.js` therefore only applies on the XC map. The
  in-memory LRU plus prefetch already remove the tap latency, so this is survivable — logged as
  **TASK-SW-001** rather than patched blind during a wrap-up session.
- **Attribution is now a licence obligation.** Australian data in these tiles is © Commonwealth of
  Australia (Geoscience Australia) 2017 under CC BY 4.0. The notice lives in
  `ThermalHelpModal.tsx` with a short credit in the wind map legend. **Do not remove it.**
- **An R2 mirror of the z12 pyramid is deferred** (~0.37 GB / 18,288 tiles, inside the 10 GB free
  tier) behind `VITE_TERRAIN_TILE_URL`. It would let us serve tiles with
  `Cache-Control: immutable` from a nearer edge. Not required for correctness.

**Reversibility:** Easy. `elevationPoint.ts` still contains the original API path intact; deleting
the Tier 1 block restores the previous behaviour.

---

## DECISION-012: Accept a GPL-2.0 Dependency on the Strength of Hosted-Only Distribution

**Date:** 2026-09-12 (recorded 2026-09-13 — this entry was a carry-over)
**Owner:** Jon Pamment
**Status:** Locked (implemented — `@openmeteo/file-reader` is in use in `server/grid/providers/openMeteoS3.ts`)

### Context
Grid tiers 2 and 3 read Open-Meteo's S3 archive, which needs `@openmeteo/file-reader` to decode
the `.om` format. That package is **GPL-2.0-only**. Linking it into SkyHigh's server puts the whole
server under the GPL's copyleft terms *if we ever distribute the work*.

This mattered because SkyHigh had previously been described as "white-label ready" — i.e. shippable
to other clubs — which would have been distribution, and would have forced us to release SkyHigh's
source under the GPL.

### Options Considered
1. **Write our own `.om` decoder** — avoids the licence entirely, but the format is non-trivial and
   this is a large amount of work to re-solve a solved problem, with a real risk of subtle
   decode bugs in data pilots rely on.
2. **Drop tiers 2 and 3** — leaves Open-Meteo's REST API (tier 1) with only NOAA GFS (tier 4) as
   backup, so a rate-limited tier 1 means a visible model change. This is the failure mode the
   whole provider layer exists to prevent.
3. **Accept the GPL on hosted-only grounds** (chosen).

### Chosen
**Accept the dependency.** The GPL's obligations attach to *distribution*. SkyHigh is operated as a
hosted service and is never shipped to anyone as source or binaries, so the distribution trigger
never fires and no copyleft obligation arises.

Jon confirmed in the same conversation that **white-label is no longer a project goal**, which
removes the one scenario that would have made this unsafe.

### Rationale
- Tier 2 is the only source that returns the **identical 9 km ECMWF IFS model including
  `boundary_layer_height`** — ECMWF's own free open data is 0.25° and omits BLH entirely. Losing
  tier 2 would materially degrade the thermal grid.
- The licence risk is contingent on a thing we have decided not to do.

### Consequences — read this before changing course
- **SkyHigh must not be distributed as code or binaries.** If white-label, self-hosting for another
  club, or any source release is ever back on the table, this decision has to be revisited *first*:
  either replace `@openmeteo/file-reader` or GPL the project.
- `CLAUDE.md` Section 0 and `wiki/00-overview.md` still say "white-label ready". That text is now
  **wrong** and contradicts this decision — it is an outstanding cleanup Jon has been reminded of.

**Reversibility:** Medium. Removing the dependency means either writing an `.om` decoder or dropping
two of the four grid tiers.

---

## DECISION-013: One Baked Raster Land Mask, Not Two Hand-Traced Polygon Rings

**Date:** 2026-09-14
**Owner:** Jon Pamment
**Status:** Locked (implemented — `shared/landMask.generated.ts`, built by `scripts/bake-land-mask.mjs`)

### Context
The coastline was encoded twice by hand: `COVERAGE` rings in `server/utils/gridTiles.ts` decided
which lattice points to fetch, and a near-identical copy in `src/components/windmap/landMask.ts`
decided which pixels to paint. Two copies of the same geometry, maintained independently.

They drifted, and the client copy drifted into being **the Victorian state border** — straight
verticals at lon 140.96 (SA) and 149.98 (NSW), and a straight lat −33.98 "Murray". Roughly ten
columns of South Australia and seven of the NSW far south coast were fetched, stored, and then
discarded in the browser. The wind map, which is clipped to nothing, showed that ground; the
thermal map did not.

Separately, the rings were too coarse for the geography that matters to pilots. Wilsons Promontory
was a **single vertex**. Western Port, French Island, Phillip Island and Corner Inlet did not exist
at all — the ring simply cut across them.

The client mask is not belt-and-braces. `interpolateSpatial` in `thermalInterpolation.ts` is a
*relaxed* bilinear: one non-null corner is enough to produce a value, so the field bleeds ~10 km
offshore. **The mask is what draws the visible coastline.**

### Options considered
- **A — Fix the client ring by hand.** Cheapest. Leaves two hand-maintained copies of the same
  geometry, so the same drift recurs; and no hand-traced ring resolves Western Port.
- **B — Ship a GeoJSON coastline and run point-in-polygon at runtime.** Accurate, but ~190k
  vertices in the grid box; point-in-polygon per pixel per frame is not affordable in the renderer.
- **C — Bake a raster mask at build time.** ✅ **Chosen.** Constant-time lookup, one artifact, and
  accuracy limited only by cell size.

### Chosen: C
Source is **GEODATA COAST 100K 2004** (Geoscience Australia), coastline at Mean High Water derived
from the 1:100,000 National Topographic Map Series, with islands as discrete features. Free, CC BY
4.0, and the attribution obligation was already discharged for DECISION-011, so no new obligation.
The `.prj` declares GCS_GDA_1994 — geographic degrees, differing from WGS84 by ~1 m at this epoch,
far below one cell — so no reprojection is needed.

**Shape of the artifact:** 1250 × 1100 cells at 0.01° (~1.1 km) over lon 139.0–151.5, lat −44.0 to
−33.0. Two masks: exact land, and land dilated by 0.2° for the server's fetch set. Run-length
encoded as LEB128 varints, base64'd, and **inlined as TypeScript** — 5.8 KB and 4.4 KB, small
enough that fetching them as assets would add a load-order hazard on first paint for no benefit.
Rollup tree-shakes the coverage mask out of the browser bundle, so the client ships only what it
uses.

**Why the buffer is baked rather than a parameter.** `buildLandTiles` took `buffer = 0.2` and both
call sites used the default. A runtime distance query against a raster is far more expensive than
against a polygon, so the parameter is gone. A second buffer width means baking a second mask.

### Measured outcome
- Verification: **22/22** in the bake, **39/39** against the decoded artifact.
- Fetch set at 0.09°: 7,496 → **7,653 points (+2.1%)**, tile count unchanged at **8** — so the
  number of Open-Meteo requests is identical and the volume change is negligible.
- **Zero land points lost.** 211 points dropped, all water; 24 points gained are real land the old
  17-vertex Tasmania ring cut off in the south-west.

### Two bugs this surfaced, worth remembering
1. The first `--bake` reported 18/19, failing "Corner Inlet is water" at (146.55, −38.78). That
   point is inside **Snake Island** (GA record 7635). The *check* was wrong, not the mask. Both
   points are now in `CHECKS` so the distinction stays documented.
2. The separable distance transform initially dropped the spacing term from the parabola
   intersection, comparing a term of order 1e-4 against one of order 1e6. It produced a
   plausible-looking buffer with one-cell-wide streaks trailing off the coast — visible in a PNG
   render, invisible to spot checks. The bake now verifies the dilation against brute force
   **exhaustively over all 105,420 band cells**, because random sampling across 1.375M cells would
   likely have missed it. The `--png` mode exists because of this: a wrong mask looks plausible in
   a pass/fail table and obvious in a picture.

**Reversibility:** Easy. Both consumers are one import each; the previous rings are in git history
at `37a9d18`. The 22 MB source archive is **not committed** (see `.gitignore`); the download
command is in the bake script's header.

**Confirms:** DECISION-011 — same Geoscience Australia licence and attribution, already in place.

---

## DECISION-014: Permanently Remove the Multi-Template / White-Label System

**Date:** 2026-09-15
**Owner:** Jon Pamment
**Status:** ✅ Shipped — Waves 1–4 merged to `main` and deployed 2026-09-15 (`a6e1382`)

### Context
SkyHigh shipped a runtime multi-template engine (`TemplateContext.tsx` + `templates/registry.ts`)
that injected 39 CSS custom properties onto `:root` at load, switchable between "Classic" and
"Wonderful White" via an `activeTemplate` DB setting, with per-template light/dark logo modes
(`logoMode_*`) and a Classic/Apple `variant` prop threaded through the weather components. In
practice SkyHigh is one club on Wonderful White; Classic was never used in production. The dead
engine carried real cost: doubled component branches, an `--color-orange` token remapped to blue
that already caused one visual regression (the Cross legend dot, `memory/feedback.md` 2026-09-05),
and in-app/wiki docs that falsely advertised white-label capability — contradicting DECISION-012,
which already records that white-label was dropped.

### Options considered
- **A — Leave it.** Zero effort, but keeps dead branches, the misleading docs, and the orange=blue
  trap live.
- **B — Behavioral de-brand only.** Freeze Wonderful White as static CSS and delete the engine, but
  keep the `--tmpl-*` token names, the `orange`=blue palette, and the `templates/wonderful-white/`
  tree. Working single-club site, but the code still reads as de-branded-from-a-template.
- **C — Native single-club.** ✅ **Chosen by Jon.** B plus a cosmetic normalization pass so the code
  reads as if written for one club from day one: rename `--tmpl-*` → semantic tokens, collapse the
  `orange`=blue tell, full palette rewrite (`sky`/`navy`/`sand` → `accent`/`ink`/`cream`), and move
  `Wonderful*` components into `components/`.

### Chosen: C
Executed in waves with a per-wave gate (token-diff vs `tasks/debrand/baseline-tokens.json`, `tsc`,
fresh-reviewer code review, and a live dev-server + Chrome check). Waves 1–2 (behavioral de-brand)
verified zero pixel change: 39/39 `:root` tokens match the production baseline with `TemplateContext`
deleted. Kept deliberately: club identity settings (`clubName`, tagline, logo uploads, PWA icon),
`server/routes/branding.ts`, both light and dark logo sets (WW uses the light logo over the hero and
the dark one once scrolled / in the footer), and `clubPrimaryColor` (a no-op at the time — see Outcome).

### Outcome (closed out 2026-10-05)
Shipped as planned — all four waves, merged to `main` (fast-forward) and deployed 2026-09-15
(`a6e1382`, verified on production):
- **4.1** `--tmpl-*` tokens → semantic names (28 renamed, values identical).
- **4.3** Palette renamed across ~92 files: `sky` + `orange` → `accent`, `navy` → `ink`,
  `navy-light` → `ink-muted`, `sand` → `cream`; Tailwind built-in palettes untouched. Also fixed
  8 `*-sky-dark` hover states that were silent no-ops (no such token) — they now use
  `accent-hover`; the commit flagged them for Jon's manual pass.
- **4.4** `src/templates/` removed; `WonderfulHeader`/`WonderfulFooter` → `components/SiteHeader.tsx` /
  `SiteFooter.tsx`. `clubPrimaryColor` **kept**: it gained a live consumer (the PWA `theme-color`
  meta in `Layout`), and its stale `#00a8e8` fallback became `#007aff`.
- Final sweep: no `Wonderful*`, `--tmpl-`, `activeTemplate`, `useTemplate` or `TemplateContext` left in code.

### Reversibility
Was easy while unmerged; now merged and live. Revert points still kept: tag
`pre-debrand-2026-09-15`, branch `backup/pre-debrand-2026-09-15`. Undoing it now means reverting the
de-brand commits (starting `6feed11`) on top of `main`, not `git checkout main`. Prune the revert
points once the de-brand has soaked.

**Confirms / supersedes:** Extends DECISION-012's note that white-label was dropped. The
GPL-2.0-only `@openmeteo/file-reader` acceptance in DECISION-012 still rests on SkyHigh being
hosted-only and never distributed — unchanged by this removal.

---

## DECISION-015: Base-map Legibility — Darken the Base, Don't Fade the Overlay

**Date:** 2026-09-19
**Owner:** Jon Pamment
**Status:** ✅ Locked (slider + labels shipped `e64b02f`; admin per-map band follow-up)

### Context
On both the wind and thermal maps the CARTO `light_nolabels` base is near-white,
and the translucent heat/speed overlay washes it out — pilots lose the roads,
rivers and coastline they use to orientate ("where am I / where do I want to go").
Two things were wanted: a way to bring base detail back, and town/place names.

### Options considered
- **A — Fade the overlay** so the pale base shows through. Simple, but it dims the
  thermal/wind colours, which are the whole point of the map.
- **B — Darken the base detail** with a `multiply` re-pass after the overlay. Multiply
  leaves the near-white background (the overlay colour) ~untouched but darkens the
  base's own lines back in. Keeps the data at full strength. ✅ **Chosen.**
- **Labels:** draw CARTO `light_only_labels` (transparent, text-only) **on top** of the
  overlay so names stay legible — never under it.

### Chosen: B (+ labels-on-top)
Both are ref-driven in `MapCanvas` (no React re-render per frame). Measured on a real
Melbourne tile: at full slider the base-line↔background luminance separation rose ~2.6×
while the background moved ~2%. Pilot controls live in the tapped-point readout (map
icon = names toggle, slider = detail), shared by both maps, remembered per browser
(`localStorage`). The slider is a *position* mapped into an admin-set per-map floor/
ceiling band (**Admin → Forecast → Base-map detail range**; `wind*/thermal*BasemapDetail
Floor/CeilPct`, defaults 0/100 = no-op) — separate per map because the two overlays bury
the base by different amounts. Labels have no admin default (pure pilot preference).

### Reversibility
Easy. Both levers are additive and off by default (slider position 0, labels off,
admin band 0/100 = full range); removing the readout controls + the two `MapCanvas`
passes fully reverts with no data/schema impact (settings are key/value, unset = default).

**Confirms:** Honours the [[carto-basemap]] key/attribution setup and the Canvas+D3
rendering choice (DECISION-004).

---

## DECISION-016: Rain Radar as a 3rd Peer Layer (One Segmented Selector, Not a 4th State)

**Date:** 2026-10-03
**Owner:** Jon Pamment
**Status:** ✅ Locked — **merged to `main` and live in prod** (fast-forward `d933f8c..39210c0`). Two follow-ups shipped same day (see below).

### Context
Pilots wanted live rain on the `/sites` wind/thermal map. The map already had two
modes (wind, thermal); adding radar naïvely produced *four* states (wind/thermal ×
radar on/off) with a mode pill plus a radar toggle — two controls answering what is
really one question: "what am I looking at right now?" Rain and heavy cloud also
render in similar blues, so a radar overlay *on top of* the thermal/wind overlay
clashed badly.

### Options considered
- **A — Keep radar as an overlay toggle on each mode (4 states).** Familiar, but two
  controls for one decision, the blue-on-blue colour clash, and an awkward card with
  radar controls bolted onto the wind/thermal panel.
- **B — Treat Wind | Thermal | Radar as three mutually-exclusive peers, chosen by one
  segmented pill on the map; suppress the wind/thermal overlay while radar is active
  (basemap stays).** One control, no colour clash, each layer gets a clean dedicated
  card panel. ✅ **Chosen.**

### Chosen: B
A generic `LayerSelector<T>` segmented control replaces the old mode pill. Internal
state stays `viewMode:'wind'|'thermal'` + `radarEnabled:boolean`, derived to
`activeLayer = radarEnabled ? 'radar' : viewMode`, so radar reuses whichever canvas is
already mounted (no third canvas). The wind/thermal overlay draw is gated off while
radar is on (`radarEnabledRef`), leaving only basemap + radar — which removed the
blue-on-blue clash entirely. Degrades to two segments if thermal is feature-flagged off.

Radar data is **RainViewer** (free, Victoria-covered): ~1h observed past + ~30min
nowcast, drawn in the shared `MapCanvas` d3-tile loop. RainViewer radar caps at **z7**
(z8+ returns a "not supported" placeholder) while the map zooms to z20, so tiles are
**overzoomed** from the z7 ancestor (crop sub-region). Real→Forecast is explicit: a
LIVE/FORECAST word, a two-tone timeline (sky = observed, amber = nowcast) with a "now"
tick, and a per-point `≈ X mm/hr` estimate sampled from the tile pixel colour
(Marshall-Palmer-shaped, `positionToMmhr`).

Alongside, the tapped-point card was rebuilt to a single **style system** so all three
panels look pre-designed: all text 10px; `white/75` = static, `sky-500`/`sky-400` =
tappable; legend = `h-1.5` full-width gradient + white tapped-point marker + white/75
mono labels; `border-t border-white/10` zone dividers; tap-to-cycle direction (181↔S)
and speed (Kt→MPH→Kph); tap-to-toggle 12/24h clock; shared slider style
(`SLIDER_INPUT_CLS`). The forecast-scrubber label was renamed Today → **"1 Day"/"7 Days"**
(it spans several days). Each layer's legend/scale swaps in with its layer, and every
panel has an (i) help popup.

New files: `windmap/LayerSelector.tsx`, `windmap/RadarCardControls.tsx`,
`windmap/radarTiles.ts`, `hooks/useRainviewer.ts`.

### Reversibility
Medium-easy. Radar is additive; removing the `'radar'` branch of `activeLayer`, the
selector's radar segment, and the four new files reverts to the 2-mode map with no
schema/data impact (RainViewer is a client-side fetch, nothing persisted server-side).
The card restyle is cosmetic and independent. Honour RainViewer attribution in the card.

**Confirms:** Builds on the Canvas+D3 rendering choice (DECISION-004) and the base-map
legibility passes (DECISION-015); radar reuses that same `MapCanvas` tile loop.

### Follow-ups (2026-10-03, on `main`)
- **CSP fix (`326cd2a`).** Radar showed "Radar unavailable" in prod: the frame-index
  `fetch()` to `api.rainviewer.com` was blocked because `server.ts` CSP `connect-src`
  only allowed self/s3/carto. Added `https://api.rainviewer.com` to `connect-src`.
  Radar *tiles* load as `crossOrigin` images (covered by `img-src https:`) and were
  never affected; dev worked because Vite's CSP is looser. Rule of thumb: a client
  fetch to a new host needs `connect-src`, images/tiles need `img-src`.
- **Cross-layer tapped-point carry (`61a3bc9`).** Switching Wind/Thermal/Radar no longer
  forces a re-tap. New `MapCanvas` `setPinGeoRef` drops the pin at a lat/lon through the
  live transform (symmetric with `clearPinRef`); both canvases take an `initialPinGeoRef`
  and seed the pin once on mount (rAF-retried until the projection is ready); `SitesWindMap`
  holds the last tapped lat/lon in `carriedGeoRef`, cleared on ✕. Wind↔Radar and
  Thermal↔Radar already carried (same canvas stays mounted) — this fills the Wind↔Thermal
  canvas-swap gap. Also fixed a latent bug it exposed: the per-layer readout state was
  never cleared on a swap, so a dismissed-then-switched card could linger with no pin; a
  true `viewMode` change now clears both readouts (guarded so a radar→same-mode return,
  no remount, keeps its live reading).

---

## DECISION-017: Flowerdale Camera Archive — Ingest to Our Own Storage, 90-Day Retention

**Date:** 2026-10-08
**Owner:** Jon Pamment
**Status:** ✅ Implemented, prod-verified 2026-10-16 (Ventusky fallback removed; per-camera "clock ignores daylight saving" switch added — Flowerdale North stays on AEST)

### Context
The club owns the Flowerdale cameras and the operator (airportweathercams) hosts a viewer at `.../Flowerdale/timelapse.php`. It serves 2560x1920 frames for two cameras about every 6 minutes but keeps only 8 days. The weather card showed hourly 600x450 Ventusky tiles. The viewer's JSON has no CORS and filenames are not guessable, so the browser cannot read it directly.

### Options considered
- **A — Hotlink the operator's images.** Free, but history stays at 8 days and we depend on their server staying up and unchanged.
- **B — Ingest into our own storage (R2).** We keep history and serve fast thumbnails. Costs storage and a small job. ✅ **Chosen.**
- **Retention:** keep everything forever (about 50 GB/year), keep only small sizes, or keep every size for a fixed window. ✅ **Every frame, all sizes including originals, for 90 days, then delete** (about 12 GB steady state; `webcamRetentionDays`, minimum 7).

### Chosen: B, 90 days
Per-image rows in `webcam_frames` (idempotent on the source path), three JPEG sizes per image in R2, north/south paired at read time, nightly cleanup, and an email if usage passes 25 GB. Ventusky tiles stay only as an isolated fallback until the archive is proven. All archive days are public; no operator credit line (the club owns the cameras). Weather-card tiles plus a dedicated `/cameras` page under the Community menu.

### Reversibility
Easy. `enabled` on the source stops fetching; the **Cameras** setting hides the page; retention can be raised or lowered any time. The migration is additive.

---

## DECISION-018: Move DNS from Google Cloud DNS to Cloudflare
**Date:** 2026-10-16  
**Context:** `https://skyhighparagliding.org.au` (no `www`) failed with ERR_CONNECTION_CLOSED. The bare domain used the Google Workspace naked-domain redirect, which is HTTP-only, and Google Cloud DNS cannot CNAME/flatten a bare domain to Railway.  
**Options considered:**
- A: Keep Cloud DNS, A record to Railway's current IP: unsupported by Railway; IP can change without notice.
- B: Google HTTPS load balancer as a redirect: ~US$18+/month for one redirect.
- C: Cloudflare DNS (Free) with CNAME flattening `@` → Railway: free, HTTPS on both names.

**Chosen:** C  
**Rationale:** Free, supported by Railway, and the club already has a Cloudflare account (R2). Records copied exactly (Gmail MX, DMARC, Resend, Railway verify) and Gmail SPF added. Proxy left off so Railway keeps terminating TLS.  
**Reversibility:** Easy: set the Vodien nameservers back to Google's; the Cloud DNS zone is kept until ~2026-10-23.  
**Blocked by:** None. Registrar turned out to be Vodien (not Crazy Domains or Google); see [[06-deployment]] Domain Management.  
**Confirms:** DECISION-006 (Railway hosting).

## DECISION-019: Sausage Sizzle Till — Offline-First iPad Page, Stripe Kept Outside the Till
**Date:** 2026-10-19  
**Context:** Club sausage sizzle, 31 Oct – 3 Nov 2026, at hill sites with patchy signal. Needs costed Woolworths Bright shopping lists, printable checklists, and a cash + card till on one iPad. Card payments use the club's existing Stripe account on a separate device (Tap to Pay phone or reader).  
**Options considered:**
- A: Stripe Terminal integrated in the till: one tap for volunteers, but secret keys, server code and PCI scope for a 4-day event.
- B: Till records the method only; volunteer keys the till total into the Stripe device and taps Approved/Declined: no keys, no card data ever touches SkyHigh.
- C: Paper tally: no stock depletion, no end-of-day maths.

**Chosen:** B. Plus:
- One JSON data file (`data/sizzle/sizzle-2026.json`) feeds the PDFs, the till and the tests; the maths lives in `shared/sizzle/calc.ts`.
- Card fee is costed before the ×1.10 markup: `P = 1.10·(C + s·0.25/n) / (1 − 1.10·s·0.0165)`, rounded up to $1 (s = card share, n = items per card sale).
- Sales are written to IndexedDB before anything else, then upserted to Postgres (`sizzle_sales`, `sizzle_snapshots`, migration 050) by client id, so a re-send never duplicates.
- A service worker scoped to `/admin/sizzle` (`public/sizzle-sw.js`) serves the shell and the auth checks from cache when offline. Without it, `AuthContext` treats a network error as a bad session and logs the iPad out. The site-wide `sw.js` now keeps `skyhigh-sizzle*` caches.
- iPad PDFs render the same templates in an in-page overlay and use `window.print()`; popups don't work from a home-screen app.
- PDFs on the PC use `playwright-core` with the installed Edge (dev dependency only; no browser download, no Railway impact).

**Rationale:** Smallest blast radius and zero payment-data exposure, while still giving stock depletion, a cash-only cash-up and a Stripe reconciliation.  
**Addendum (2026-10-19, Jon: "A B C D"):** Every sale and snapshot is tagged with an event id (`data.event.id`, first event `2026-ntvo` = 2026 NTVO), in IndexedDB and in a Postgres `event` column, so events never mix and can be compared. Treasurer records — purchases from receipts (with a compressed receipt photo stored in the snapshot JSON), cash banked, Stripe actual gross/fees/net — are snapshots too (latest per key wins; deletes are tombstones). The Money tab reports net result = sales − purchases − Stripe fees (actual if entered, else estimated), with leftover stock at cost shown but not netted. `planningLessons` turns actual sales into the plan's own units (`config.mix`, card share, customers per day) for the next event's data file.  
**Reversibility:** Easy. The till is self-contained: route, tile, two tables, one route file, its own service worker.  
**Blocked by:** None.  
**Confirms:** SW-001 (single root worker), DECISION-006.


## Summary Table

| # | Title | Key Outcome | Date | Status |
|---|---|---|---|---|
| 001 | Dual DB strategy | SQLite dev / PostgreSQL prod via unified adapter | 2026-04-01 | ✅ Locked |
| 002 | Cloudflare R2 | S3-compatible, zero egress fees, transparent abstraction | 2026-04-05 | ✅ Locked |
| 003 | ECMWF grid caching | Continental pre-cache, daily fetch, 7-day rolling DB storage | 2026-04-10 | ✅ Locked |
| 004 | Canvas + D3 wind map | Canvas rendering + D3 zoom math only (not SVG/WebGL) | 2026-04-15 | ✅ Locked |
| 005 | Gemini for AI | Multi-modal, configurable model chain, generous free tier | 2026-04-12 | ✅ Locked |
| 006 | Railway hosting | Managed PostgreSQL, auto-deploy, better prod infrastructure | 2026-04-08 (updated 2026-05-13) | ✅ Complete |
| 007 | Cache pagination bypass | Bypass cache if non-default limit param present | 2026-05-04 | ✅ Locked |
| 009 | 1Password Draw/Wipe | Automated .env draw on startup/cd, and wipe on exit | 2026-05-27 | ✅ Locked |
| 010 | Davis via embeddable page | Public WeatherLink endpoint, no API key; v2 API needs club's credentials | 2026-08-30 | ✅ Locked |
| 011 | Client-side terrain sampling | Browser-decoded terrarium tiles + API fallback; pre-baked Postgres DEM rejected on measurement | 2026-09-13 | ✅ Locked |
| 012 | Accept GPL-2.0 dependency | Hosted-only, never distributed, so copyleft never triggers; **blocks any future white-label/source release** | 2026-09-12 | ✅ Locked |
| 013 | Baked raster land mask | One generated artifact replaces two drifted hand-traced rings; Western Port / Phillip Is. / the Prom now real geometry; +2.1% points, same tile count | 2026-09-14 | ✅ Locked |
| 014 | Remove white-label engine | Native single-club; `TemplateContext`/template registry deleted, palette rewritten to semantic tokens | 2026-09-15 | ✅ Locked |
| 015 | Base-map legibility | Darken base via `multiply` re-pass (not fade overlay) + `light_only_labels` on top; pilot slider mapped into an admin per-map floor/ceiling band | 2026-09-19 | ✅ Locked |
| 016 | Rain radar as 3rd peer layer | Wind\|Thermal\|Radar via one segmented selector (not a 4th state); radar suppresses the overlay to kill blue-on-blue; RainViewer past+nowcast overzoomed from z7; card restyled to one style system. +CSP fix (api.rainviewer.com) +cross-layer tapped-point carry | 2026-10-03 | ✅ Locked (merged + live) |
| 017 | Flowerdale camera archive | Ingest operator frames to R2 (3 sizes per image), 90-day retention, tiles + `/cameras` page; Ventusky kept only as isolated fallback | 2026-10-08 | ✅ Done — prod-verified + Jon-checked 2026-10-16; Ventusky removed; North DST switch |
| 018 | DNS to Cloudflare | Bare domain HTTPS via CNAME flattening to Railway; Google Workspace redirect retired; Gmail SPF added | 2026-10-16 | ✅ Live, verified 2026-10-16 |
| 019 | Sausage sizzle till | Offline-first iPad till at /admin/sizzle (IndexedDB → Postgres upsert, scoped SW); Stripe on a separate device, till records method only; card fee costed before ×1.10 | 2026-10-19 | 🔄 Built, not deployed |

---

Last updated: 2026-10-08

## DECISION-020: Sizzle Till Goes Multi-Device, Server Is the Master Copy, Documents to Google Drive
**Date:** 2026-10-20  
**Context:** Jon wants customer numbers editable per day, event setup in the till, documents saved centrally (not on one person's iPad or phone), and phones selling at the same time as the iPad.  
**Options considered:**
- Phone sign-in: (A) QR pairing → till-only, event-scoped, revocable token; (B) full admin login on each phone.
- Cash on phones: (A) card only; (B) cash into one shared box; (C) a cash bag per phone.
- PDFs for Drive: (A) Chromium on Railway rendering the existing templates; (B) Apps Script HTML→PDF; (C) rewrite with a PDF library.
- Filing: (A) money → `03_Financial Records`, planning → `08_Projects`; (B) one folder.

**Chosen:** 2A, 1B, 4A (after a throwaway test build), 5A. All four tasks (TASK-038–041) before the 31 Oct event.  
**Rationale:** Admin passwords never go on volunteer phones; one cash count keeps the cash-up simple; Chromium reuses the approved PDF layouts; Drive already has the club's filing structure. Live till data stays in Postgres (Drive is too slow as a live store); devices keep a working copy so selling never needs signal.  
**Pricing rule (TASK-038):** customer re-forecasts change quantities only — `config.pricingCustomers` pins the price basis to the plan's Day 1.  
**Reversibility:** Medium.  
**Confirms:** DECISION-019 (Stripe stays outside the till — the phone page only shows and copies the amount).

## DECISION-021: Dev Safe Mode — Outside Writes Off in Dev Unless Switched Live (60 min max)
**Date:** 2026-10-23  
**Context:** Dev moved to the hub (Garage) with a real `.env` (Resend, R2, Drive via the Apps Script URL in `settings`). Jon wants to copy the production database into dev. Dev runs the same scheduled jobs as production, so dev could email real members (submission notifications, password resets, admin alerts), upload to or delete from the production R2 bucket, and write to the club's Google Drive.  
**Options considered:**
- (A) Blank the risky keys in the dev `.env`: simple, but dev can never test email/R2/Drive, and the Drive URL comes from the DB anyway.
- (B) Skip scheduled jobs outside production: misses route-triggered writes (password reset, uploads, Drive saves).
- (C) Gate every outside write at its chokepoint behind a dev switch: `DEV_LIVE=0` safe (default), `DEV_LIVE=1` live for at most 60 minutes.

**Chosen:** C.  
**How:** `server/utils/devMode.ts` re-reads `.env` on every check (no mtime cache — Windows can give two quick writes the same mtime and miss a flip back to safe), so `npm run live` / `npm run safe` take effect without a restart; an expired live window is written back to `DEV_LIVE=0` by the server (checked every minute). Gates: `sendEmail()` (logs `[SAFE] Skipped`, returns success), `saveFile()` (local `/uploads` instead of R2), `deleteFile()` (skips R2 URLs), `publicUrl()`, and `getAppScriptWriteUrl()` for the 8 Drive write sites (reads keep `getAppScriptUrl()`). Badge bottom-left on `/admin/*` (`DEV SAFE` green / `DEV LIVE until …` red) from `GET /api/dev-safety`. Backstop: the user-level Claude Code SessionEnd hook (`~\.claude\hooks\guard-suspend.ps1`) sets any project `.env` with `DEV_LIVE=1` back to 0. Production (`NODE_ENV=production`) ignores the key.  
**Not gated (read-only or paid reads):** Gemini, YouTube, Open-Meteo, TidyHQ (all GETs; the OAuth token exchange only runs from the callback). Webcam ingest keeps its own `WEBCAM_INGEST` guard.  
**Reversibility:** Easy.  
**Confirms:** DECISION-002 (R2 in prod, local `/uploads` in dev) — now enforced in dev even when R2 keys are present.


## DECISION-022: Live Stations Overlay — BOM Direct + Our Stations, On/Off Over Any Layer
**Date:** 2026-11-13  
**Context:** Jon wants WeatherWatcher-style observed wind on the Flying Sites map to compare with the forecast.  
**Options considered:**
- (A) Read BOM per-station JSON directly, plus our own site stations; community stations later from their own sources.
- (B) Use WeatherWatcher's API for everything: quicker, but depends on a third party for BOM data.
- Layer model: a 4th peer layer vs an on/off switch over any layer.

**Chosen:** A, as an on/off switch. Arrow-box markers (`9 G12`, point downwind), tap → station card + 6 h chart. Victoria only. The server polls BOM only while someone has asked for the overlay in the last 30 min; cache in memory, nothing new in the DB. WeatherWatcher is approved only as a fallback for community stations we can't parse yet (tasks 5–6). We never use WeatherWatcher's embedded Weather.com key.  
**Detail:** `wiki/future/station-overlay-plan.md`, judgement calls in `wiki/future/station-overlay-decisions.md`.  
**Reversibility:** Easy (switch off by default; self-contained module).  
**Confirms:** DECISION-016 (three peer layers unchanged).

## DECISION-023: Overnight Live-Weather Polling at One Poll an Hour
**Date:** 2026-11-14  
**Context:** Live-weather polling stopped completely outside operating hours (5 am – 9 pm) to save API calls and database growth. Jon asked whether polling once an hour overnight would be safe.  
**Options considered:**
- (A) Keep overnight polling off: no overnight readings, dawn boxes hours old.
- (B) Run continuously at the daytime rate: about 50% more calls (FreeFlightWx every 1–2 min all night).
- (C) One poll an hour per source overnight: about 72 extra WU calls/day (of 1,500), +1% FreeFlightWx, +4–5% history rows, which are deleted after 48 h anyway.

**Chosen:** C. New setting `weatherScraperNightIntervalMin` (default 60, 0 = off) on Admin → Scheduled Tasks. Overnight gap is random 55–60 min and is capped so the first daytime poll lands just after the start hour. "Run continuously" still overrides. Rule in `server/scraperSchedule.ts` (tested).  
**Detail:** Q&A and numbers in `wiki/decisions/2026-11-14-overnight-weather-polling.md`.  
**Reversibility:** Easy (set the interval to 0).  
**Confirms:** DECISION-022 (map station boxes stay fresh overnight; the 90 min fade isn't reached).

## DECISION-024: Rain Radar Recoloured into Our Own Palette
**Date:** 2026-11-16  
**Context:** Jon compared Windy and SkyHigh radar: Windy was far clearer. Checked: RainViewer now serves only "Universal Blue" whatever scheme the URL asks for (schemes 1/2/3/4/8 identical); its weak echoes are a translucent grey-beige haze; our legend and tap reading still assumed scheme 1 ("Original", chosen in session 72 simply as RainViewer's standard rainbow; no comparison was recorded). RainViewer's feed also has no nowcast frames now.  
**Options considered:**
- (A) Accept RainViewer's colours, fix the legend to match: still pale blue on white, haze stays.
- (B) Decode each pixel to dBZ with RainViewer's published table and recolour in our own palette. ✅
- (C) Change radar provider: more work, no clear free Victorian alternative.

**Chosen:** B, plus: light slate wash on the base while Radar is on (follows DECISION-015), default opacity 75% → 90%, server smoothing on (side-by-side renders: smoothed reads cleaner), mm/hr scale ticks, "radar forecast not available" when there's no nowcast. Not done (Jon): muting station boxes on Radar.  
**Detail:** `wiki/12-map-ui-style-guide.md` §13; `src/components/windmap/radarTiles.ts`.  
**Reversibility:** Easy (draw the raw tile again).  
**Confirms:** DECISION-015, DECISION-016.

### Weather maps: Map / Satellite base (2026-12-02)
- Weather maps: Map / Satellite base toggle (Esri World Imagery, keyless, same source as the XC Satellite layer, with the Esri place-labels reference layer on top). Upgrade path if Esri terms or limits become an issue: an ArcGIS Location Platform key (2M free basemap tiles/month).

## DECISION-025: Map Layer, Layers Menu, Topo Base on the Weather Maps
**Date:** 2026-12-02  
**Context:** Jon: every weather map had an overlay (no plain map); airspace and LZs could only be shown on Thermal; the CARTO light base has too little detail for LZs to be read against roads and tracks.  
**Options considered:**
- No-overlay view: A) 4th "Map" layer pill; B) overlay-fade slider (against DECISION-015); C) hold-to-peek button (hard to find on a phone).
- Airspace/LZs: one switch vs separate Airspace and Landing zones switches; chips in the top row vs one Layers menu (no room at 390 px for a 4th pill plus more chips).
- Detail: CARTO Voyager (barely more), Esri World Topo (few tracks), OpenTopoMap (contours, tracks; host already allowed), Vicmap (most tracks, Victoria only, new host → CSP change), Esri roads over Satellite.

**Chosen:** A; a Layers menu (replaces the Stations chip) with Stations, Airspace and Landing zones; base toggle Map | Topo | Satellite with Topo = OpenTopoMap and Esri World_Transportation roads drawn over Satellite. Siteguide markings show from z11 with a dark edge; the thermal airspace-conflict check now ignores them (they aren't airspace).  
**Rationale:** Map reuses radar's hide-the-overlay ref, so it's instant and keeps the tapped point; no new host or CSP change; LZs default on because they only appear zoomed in.  
**Reversibility:** Easy.  
**Blocked by:** Vicmap kept as the fallback if OpenTopoMap's tracks aren't enough (needs Jon's OK for the CSP change + a licence check).  
**Confirms:** DECISION-015, DECISION-016 (Map is a 4th peer layer).  
**Update 2026-12-07 (Jon):** the Map | Topo | Satellite choice moved into the Layers menu; the base-map detail slider (fixed at the admin ceiling) and town-names toggle (always on) were removed from the card. A 4th Layers tick, **Known power lines**, draws Vicmap Infrastructure – Power Line (CC BY 4.0, whole state, served as z12 tiles from our own server, so no CSP change). That's Vicmap *data*, not the Vicmap tile base, which is still only a fallback. Card additions: Now pill, airspace list on every layer, siteguide marking labels. See `wiki/12-map-ui-style-guide.md` rules 6, 11, 14.

## DECISION-026: Flight Planner Simulates on the Server
**Date:** 2026-12-07  
**Context:** The planner needs wind at height along the whole possible path, terrain, airspace and the thermal grid for a fan of 19 runs.  
**Options considered:**
- A: Simulate in the browser: needs the client to fetch a wind corridor and terrain itself; slow on phones.
- B: Simulate on the server with a pure shared engine (`shared/planner/engine.ts`) and a preloaded synchronous environment.

**Chosen:** B  
**Rationale:** One cached wind corridor serves every pilot in an area for 3 h (Open-Meteo cost), terrain/airspace are already server-side, and the engine stays pure and testable with synthetic environments.  
**Reversibility:** Easy: the engine is pure and could run in a worker later.  
**Confirms:** wiki/future/flight-planner-plan.md (Jon's decisions A–E).

## DECISION-027: Weather-Balloon Overlay + Model Check on the SkewT
**Date:** 2026-12-10  
**Context:** Jon asked to auto-download the Laverton (and Wagga) radiosonde to make the SkewT more accurate, using Windy's download link.  
**Options considered:**  
- A: Automate Windy's `dl.windy.com` download link: Windy's own site, not ours to scrape; could break or be blocked.
- B: NOAA IGRA2: public domain, but its year-to-date files were 6 days stale.
- C: University of Wyoming `wsgi/sounding?…&type=TEXT:CSV`: free, decoded, today's ascent within ~1 h of release. Often answers 503 "too busy", so retry.
- Use: (i) interpolate Laverton↔Wagga to each site; (ii) draw the nearest ascent as an "observed" overlay; (iii) compare model vs balloon and show the difference.

**Chosen:** C, with (ii) + (iii).  
**Rationale:** The balloons are 385 km apart with the Divide between; interpolating them to valley sites like Bright would likely be worse than the model. Shown honestly as "observed at Laverton, 10:15am, 232 km away", plus a model check (ECMWF ifs025 − balloon at 925/850/700/500 hPa) with a plain-English verdict on the 850–700 hPa band, pilots can judge the forecast. Stored history lets us later decide whether to apply a correction to nearby sites.  
**Reversibility:** Easy: one table, one hourly job, one optional overlay.  
**Confirms:** SkewT skew fix (`f461902`) — the chart is a true skew-T, so the overlay reads correctly.

## DECISION-028: Flight Planner Recalibrated Against ausrasp
**Date:** 2026-12-10  
**Context:** Side-by-side with ausrasp.com Max distance (32 launch/day/time pairs, all repeatable): our planner gave ~2× their distance (226 vs 114 km average, 39 km/h average speed).  
**Options considered:**  
- A: Copy ausrasp's model (downwind march, BL-average wind, 0.75 discount): matches them, loses our terrain, airspace, routes and sawtooth profile.
- B: Keep our simulation, recalibrate the assumptions that were optimistic: climb strength, thermal finding, usable band and top.
- C: Leave as is.

**Chosen:** B. `CORE_FACTOR` 1.45, `MIN_BAND_M` 300, `TAPER_SHARE` 0.3, `searchS` per level, and climbs keep height above rising ground (fixes Mt Emu PG2-3 = 0 km).  
**Rationale:** Each change has a physical reason and moved results toward ausrasp without cloning it. PG4-5 now 167 km average (ratio 1.51, 16/32 within ×1.5, 32 km/h); PG2-3 120 km. The remaining gap is data (ECMWF vs RASP late-day W*), the final glide, and best-of-19 headings. Details: wiki/future/flight-planner-plan.md "Calibration".  
**Reversibility:** Easy: constants in `shared/planner/gliders.ts` / `engine.ts`; `scripts/planner/calibrate.ts` re-measures.  
**Confirms:** DECISION-026 (server-side engine) — the same engine, retuned.

## DECISION-029: Planner Thermals Vary (Seeded), Plan = Typical of Several Days
**Date:** 2026-12-10  
**Context:** Jon: real flights don't show an even sawtooth; some climbs are small and some big. The engine placed thermals at a fixed 2 × BL spacing with forecast strength, so every climb looked the same and the plan was a best case.  
**Options considered:**  
- A: Unseeded randomness: each request gives a different answer; plans can't be compared or shared.
- B: Seeded randomness, one flight: uneven, repeatable, but one lucky or unlucky draw decides the answer.
- C: Seeded randomness, several "days", show the typical (median) with a range.

**Chosen:** C. Random gaps (capped by the pilot's glide reach), climb 0.6–1.4 × forecast, high pilots skip weak thermals; 3 days per heading, 9 days on the best 3 headings; routes 9 days.  
**Rationale:** Uneven climbs like real flights, an honest range instead of one exact number, still repeatable. Agreement with ausrasp improved (19/32 within ×1.5, from 16). Cost ~85 flights / ~1.5 s per plan, well under the 20 s limit.  
**Reversibility:** Easy: omitting `seed` in `fly()` gives the old even flight; constants at the top of `shared/planner/engine.ts`.  
**Confirms:** DECISION-028 (calibration), re-checked with `scripts/planner/calibrate.ts`.

## DECISION-030: Planner Pilot Allows for Drift on Route Legs
**Date:** 2026-12-10  
**Context:** On a crosswind leg the simulated pilot aimed straight at the turnpoint after every climb, so the drift in the climbs was never made up (Flowerdale task flew north instead of to TP1).  
**Options considered:**  
- A: Aim upwind of the turnpoint by the expected drift of the next climb.
- B: Leave climbs earlier on crosswind legs (less drift).
- C: Both.

**Chosen:** A, plus a warning when no heading can hold the leg, and no stopping for thermals near the top.  
**Rationale:** A is what pilots do and fixes the held cases (synthetic 11 km/h crosswind: 0/9 → 8/9 completed). B was tested at three leave heights and made every case worse. When the drift beats the glide, saying so is the honest answer.  
**Reversibility:** Easy: `MAX_AIM_OFF_DEG = 0` restores aiming direct; constants in `shared/planner/engine.ts`.  
**Confirms:** DECISION-029 (variation).

## DECISION-031: Flinders West Head and Point Lonsdale Read Directly From Ports Victoria
**Date:** 2026-12-15  
**Context:** Flinders, Portsea and five other sites lost their live wind history. LiveWind repeated one frozen reading for both Ports Victoria stations (about 9:14 to 11:14 am), then dropped them from its feed. The scraper skipped missing stations without a log line.  
**Options considered:**  
- A: Wait for LiveWind to restore them.
- B: Ports Victoria as a fallback only: would still show LiveWind's frozen readings.
- C: Ports Victoria as the source for these two stations.

**Chosen:** C (`server/portsVic.ts`). It queries the public dashboards embedded on the Ports Victoria weather page. Station ids stay `livewind-2010` / `livewind-2003`, so settings and history carry on. Each poll re-reads 12 h and saves what is missing.  
**Rationale:** Real reading times (3 min apart), no middleman, outages under 12 h fill themselves in. A LiveWind station missing from its feed now logs a warning.  
**Reversibility:** Easy: remove the entry from `PORTS_VIC_STATIONS` to go back to LiveWind. The dashboard API is undocumented and could change.  
**Confirms:** DECISION-022 (station overlay), which shows these as "Ports Victoria".

## DECISION-032: Live Wind Switches to a Backup Station by Itself
**Date:** 2026-12-15  
**Context:** After the LiveWind failure (DECISION-031) Jon asked for every feed to be checked and for an automatic backup that hands back when the main station recovers. The audit found Mt Terrible's station sending only zeros and Yarragon's gone since 3 Dec. A station up to 6 h old, or stuck, was still shown as live.  
**Options considered:**  
- A: Keep a switched/not-switched flag in the database and a job that flips it.
- B: Poll main and backup all the time and work out which to use from the saved readings on each request.
- C: Pick any nearby station automatically.

**Chosen:** B. Rules in `server/feedHealth.ts` (pure, tested), chooser and emails in `server/liveFeeds.ts`; the weather card, map tap, home cards and Smart Search all use it. The backup is the site's second station (`liveStationIdAlt`). Down = no reading for 45 min (BOM 75; overnight 2.5 h), the same wind for 75 min, or only zeros for 24 h. Back after 3 good readings. No working station = forecast, and the card says so. Admin → Weather lists every feed; one email to the maintainer after 3 h of daytime down, one on recovery.  
**Rationale:** Nothing to get out of step or lose on a restart. C was rejected because many nearby home stations read 2–5 kt low, which would make a site look safer than it is. For the same reason the 9 sites with only weak matches, plus Mt Emu and Tawonga Gap, have no backup (Jon). Station choices: `058_live_wind_backups.sql`. On 48 h of production history the rules flagged only the real outage.  
**Reversibility:** Easy: change stations in Admin → Sites; thresholds are constants in `feedHealth.ts`.  
**Confirms:** DECISION-022 (the 75 min "stuck" threshold), DECISION-023 (overnight polling).
