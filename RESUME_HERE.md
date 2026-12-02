# RESUME_HERE — Last updated: 2026-11-14 (session 87 cont.: overnight live-weather polling)

## Project: SkyHigh
## Status: Active. `main` pushed from Claude's shell 16 Nov (overnight polling + grid-busy retry). Railway auto-deploys `main`.

**Flight log (raised 8 Nov):** Jon wants recording to become a flight log for XC and coastal sites that records on the phone and uploads when signal returns. Needs planning, nothing built: `wiki/future/flight-log-plan.md`. Flight History and IGC/GPX/KML export already exist at XC → Flight History (`/xc/flights`).

## Satellite base map (2026-12-02)
- Weather maps (Wind / Thermal / Radar, inline and fullscreen) have a **Map | Satellite** toggle on the card's Base map row. Satellite = Esri World Imagery (keyless, same source as the XC Satellite layer, now shared in `src/lib/esriTiles.ts`) with Esri place labels on top; drawn from z17 tiles and scaled up past it; 1 px tile overlap so no seams. Choice remembered per browser (`skyhigh.weatherMap.baseMap`); switching to Satellite turns town names on. The Base map slider still runs the darkening pass on either base: around 50% reads well on imagery, 100% also dims the site markers. No CSP or `sw.js` change.
- After deploy: on a site page's wind map switch to Satellite and check DevTools → Console for `Refused to connect` / `Refused to load` (if any, it's the CSP: stop and report).

## Session 87, continued (2026-11-14)
- `5c1be99` (deployed): BOM station coordinates now come from BOM's own station list (29 of 100 hand-typed ones were >8 km off; South Channel Island was 20 km east, on land).
- `c8d4a8b` (deployed): Flinders West Head (`livewind-2010`) drawn on its beacon in Flinders Bight (-38.4664, 145.0541) from Jon's chart; Ports Victoria publishes a deliberately wrong spot. Override in `STATION_POSITION_OVERRIDES` (`server/weather-utils.ts`).
- `33bab81`: **overnight live-weather polling.** Outside 5 am – 9 pm every source polls about once an hour (random 55–60 min, first morning poll just after the start hour) instead of stopping. Setting `weatherScraperNightIntervalMin` (default 60, 0 = off) on Admin → Scheduled Tasks. About +72 WU calls/day (of 1,500), +4–5% history rows (kept 48 h). DECISION-023; Jon's Q&A kept in `wiki/decisions/2026-11-14-overnight-weather-polling.md`. Checked on prod over the night of 15–16 Nov: hourly readings 9 pm – 5 am, daytime resumed 5:00 am.
- Follow-up fix: a poll that meets a grid download (one runs about 12:02 am) now retries in 3 min instead of losing its turn; LiveWind had missed its midnight reading both nights.

## Session 87 (2026-11-13) — live stations overlay (WeatherWatcher-style)
- `8add72c` (pushed, deployed): a **Stations** switch beside Wind | Thermal | Radar shows observed wind as `9 G12` arrow boxes (point downwind, speed colours) over any layer, remembered per browser. Sources: BOM per-station JSON direct (~84–100 VIC stations) + our own site stations (~25). Tap a box → station card (Obs vs Fcst, temp/pressure, site link, attribution) + 6 h wind/gust chart with the forecast as a dotted line. Map off "now" → boxes at 60% and "· Observed: now".
- Server: `server/stations/` polls BOM only while someone has asked in the last 30 min (10 min refresh, memory only); routes `/api/weather/stations/live` + `/history`. Contract `shared/stations.ts`. DECISION-022.
- **"Possibly stuck"** (Jon's idea): LiveWind has no per-station time, so a dead mast never goes stale. A site station whose windy reading is identical for 75+ min over 4+ saved readings gets an amber dashed box + "Unchanged" in the card. Threshold from 48 h of prod history (healthy ≤ ~45–60 min; Sandringham YC 99, Fawkner Beacon 95, Mt Elliot 85). Calm is never flagged.
- Checked: tsc, 3 test suites (31 + markers + 32), build, headless E2E desktop + phone (all 10 checks pass), prod endpoint after deploy.
- **Jon to check on his phone:** Stations switch, tap a box, and tap a site that has its own station (site popup should win; that fix wasn't browser-tested). Amber "stuck" look only appears when a station is actually stuck.
- **Next (tasks 5–6 of `wiki/future/station-overlay-plan.md`):** community ("adhoc") stations: WeatherWatcher directory daily, then parsers WDL clientraw → WU (our key) → WeatherLink → Cumulus → VicPorts, WW fallback for the rest. Never use WW's embedded Weather.com key. Then task 7 (attribution/legend polish). Jon's review list: `wiki/future/station-overlay-decisions.md`.
- Uncommitted, not from this session: `BRIEF.md` (Apps Script bridge lockdown, not started), siteguide data files, `.gitignore`, `.lnk`, `.claude/settings.local.json`, `ecmwf-strip-after.png`, `wiki/future/flight-log-plan.md`.
- Resume this session: `claude --resume 5aa38b9b-fd76-4de3-8260-85dc4250090b`.

## Session 86 (2026-11-08) — RASP shows and follows the selected day
- `47a945d` (pushed and deployed 8 Nov): the RASP button ignored the map's day and always drew the first forecast day. It now takes the map's `currentTime`, shows that Melbourne day, and the header names it ("Sunday 8 November 2026"). A day outside the forecast says "No RASP for this day…" (not seen on screen; the Thermal map stops at the last day). `RaspModal.tsx`, `SitesWindMap.tsx`. Checked headless on dev with live forecast data: today, +1, +2 days all correct; tsc clean; phone-width header checked.
- **Next step: push.** Git on the hub has no login usable from Claude's shell (Credential Manager can't prompt; `gh` was logged out). Jon started `! gh auth login` on 8 Nov; not finished when the session was saved. Once `gh auth status` is OK: `git -c credential.helper= -c "credential.helper=!gh auth git-credential" push origin main` (sends `a274ff5` session 85 notes + `47a945d`), then check `git rev-list --left-right --count origin/main...HEAD` is `0 0` and `railway deployment list --service SkyHigh` shows a new SUCCESS. Jon has already approved this push.
- Live winds-aloft (`/api/weather/sounding/point`) gave 503 around 7 pm, 200 a few minutes later. When it fails, RASP silently has no barbs. Cause not looked into.
- Early morning: the grid refreshes about 5:30 am, so before that today's RASP may be missing or partial. Not tested.
- These notes are uncommitted. Still waiting: `BRIEF.md` (Apps Script bridge lockdown) not started. Uncommitted, not from this session: siteguide data files, `.gitignore`, `.lnk`, `.claude/settings.local.json`, `ecmwf-strip-after.png`.
- Resume this session: `claude --resume 2d9f0082-a7e4-4ff6-9329-8ec5c6545654`.

## Session 85 (2026-11-07) — forecast steps are hourly
- Checked: the map's 3-day grid (`fine_grid_*`, ECMWF IFS HRES 9 km from Open-Meteo S3) has 72 real hourly values (not filled in from 3-hourly). The old 15-min steps were only straight-line blends between hours (`windInterpolation.ts`, `thermalInterpolation.ts`). Lifted index is 3-hourly (0.25°), blended to hourly on the server.
- `4946731` (pushed): time pills step -1h/+1h (`SitesWindMap.tsx`); the map opens on the nearest whole hour, not the exact time (`useWindPlayback.ts`; the admin default hour still wins); play steps 1 h; the live station reading shows only on the hour nearest now (`<= timeStep/2`). Style guide §6 updated. Checked headless at 9:52 pm: card opened "Sat 10:00 pm", +1h → 11:00 pm. Phone layout not checked.
- Also pushed: `f93e888` (session 84 summary) was only local until this push.
- Still waiting: `BRIEF.md` (Apps Script bridge lockdown) not started. Uncommitted, not mine: siteguide data files, `.gitignore`, `.lnk`, `.claude/settings.local.json`, `ecmwf-strip-after.png`.
- Resume this session: `claude --resume be86eec4-7fcd-48d8-a991-94595389bf9f`.

## Session 84 (2026-11-05 to 07) — XC demo, RASP table, one tapped-point card
- `f35469d` (deployed, headers checked live): the XC Maps demo (`/xc/maps/demo`) showed no maps. Each phone is a same-origin iframe of `/xc/demo/*`, and every page sent `X-Frame-Options: DENY` + `frame-ancestors 'none'` (since the 12 Oct GitHub edit of `server.ts`). Only `/xc/demo/*` now gets `SAMEORIGIN` / `'self'`. Jon hasn't confirmed the demo by eye.
- `c1292a5` (deployed, API checked live): SkySight-style hour table under the RASP chart (`RaspTable.tsx`): soarable height AMSL/AGL (BL top capped by Cu base), W*, cloud, surface temp/dewpoint, wind, gusts, wind at soarable height. Point meteogram now returns `windGust`, `temp`, `dewPoint`.
- `03b524c` (deployed): tap the RASP chart → box with height, wind, estimated W* (same mid-BL profile as the bands), BL top, Cu base, cloud.
- `08cf50d` → `e43794f` (deployed): the forecast time slider became pills (-15m +15m -1D +1D; past day 3 the wind map switches to the 7-day grid by itself, steps show the real gap +4h/+12h; 1 Day/7 Days toggle gone). Then Wind, Thermal and Radar got **one card layout**: 15px headline (time + 2 readings), time pills (radar: ▶ -10m +10m Now), pull tab, then details → Ground → Scale/Chart/SkewT/RASP (now on all layers) → legend → base map. Folded by default on a phone with the map embedded (134 px of a 358 px map), open in fullscreen/desktop; tap the tab or swipe; remembered. 7-day time reads "Wed 11, 11:00 am". `RadarCardControls.tsx` deleted. Spec: `wiki/12-map-ui-style-guide.md` §6.
- **Jon to check on his phone:** the swipe on the card (tested only with a simulated drag), and the XC demo maps.
- Not mine, left uncommitted: `server/data/siteguide_airspace.txt` + `siteguide_zones.json` (changed by the server's daily download), `.claude/settings.local.json`, `.lnk`, `.gitignore`, `ecmwf-strip-after.png`.
- Still waiting: `BRIEF.md` (Apps Script bridge lockdown) not started.
- Resume this session: `claude --resume 2a4dbd84-e9ea-4a2d-9f4b-3b5a04037686` (named "SkyHigh").

## Session 83 (2026-10-30) — XC Maps: tiles blocked by CSP, iPhone zoom freeze
- `bd8d11a` (deployed): CSP `connect-src` now allows `tile.openstreetmap.org`, `*.tile.openstreetmap.org`, `tile.opentopomap.org`, `*.tile.opentopomap.org`, `server.arcgisonline.com`. `public/sw.js` re-fetches those tiles with `fetch()` (and `tileCache.ts` prefetches them), so they need connect-src, not just img-src.
- `06cff70` (deployed): `SW_VERSION` added to `public/sw.js`. An installed service worker keeps the CSP it was installed with until sw.js's bytes change, so Jon's browser still blocked tiles after `bd8d11a`. **Bump `SW_VERSION` whenever the CSP changes.** Jon confirmed tiles load.
- `8058094` (deployed): distance rings in `src/components/xcmap/DistanceRingsOverlay.tsx` are closed 360-point polylines, not `<Circle>`s. Leaflet doesn't clip circles; zoomed in, dashed 50–200 km rings froze iOS Safari 20–30 s. Headless test: redraw at z17 208 ms → 17 ms, flat across zooms. Jon confirmed fixed on iPhone.
- Not found: `xc-map-zoom-freeze-fix-prompt.md` (another session's brief) was not on the hub, Drives or Drive connector; Jon described the bug instead.
- Still waiting: `BRIEF.md` (Apps Script bridge lockdown) not started. Uncommitted on purpose: `.claude/settings.local.json`, `.lnk`, `ecmwf-strip-after.png`.
- Resume this session: `claude --resume ce897216-0aa9-466d-bf08-e907940f7cdd`.

## Session 82 (2026-10-26) — Weather Underground stations all failing (FGC)
- `fc422de` (deployed, Railway SUCCESS, pages 200): `normalizeStationId()` in `server/weather-utils.ts`, used by site create/update in `server/routes/sites/crud.ts`: WU IDs uppercased, prefixed IDs keep case, blank → null.
- **All WU stations fail with `401 API key is throttled`** since 22 Oct 05:19 Melbourne (last WU row in `weather_history`). Not a quota or our call volume. Jon has asked the Flinders Golf Club (FGC, IFLINDER3) station operator for help; nothing to do until he replies. Full detail + next steps: `tasks/todo.md` (FGC item).
- `da18b2f` (deployed): `server/utils/logger.ts` printed Errors as `{}` (JSON.stringify), hiding the 401. Now prints `err.message`.
- `0af64bc` (deployed): bundled SAFA site-guide zones/OpenAir refreshed (16 Oct download, 355 zones; the server re-downloads them daily anyway).
- Prod DB from the hub: `docker exec -i skyhigh-pg-dev psql <DATABASE_PUBLIC_URL from railway variables --service Postgres>`.
- **Still waiting:** `BRIEF.md` (Apps Script bridge lockdown, due before Tue 27 Oct rehearsal) not started. Left uncommitted on purpose (local only): `.claude/settings.local.json`, `.lnk`, `ecmwf-strip-after.png`.
- Resume this session: `claude --resume 11060a62-53d2-4770-bf42-3c24563343e0`.

## Session 81 (2026-10-24) — sizzle equipment: frying pan + tarps
- `1e1a64f` (deployed): equipment list gains "Frying pan (for the vegetarian sausages on the BBQ)" ×1 and "Tarps (to cover up if it rains)" ×2. Sizzle tests 97/97.
- Club Drive is **H:** on the hub (`H:/My Drive/SkyHigh Club Documents/08_Projects/Sizzle 2026 NTVO`). `01f8ec4` (deployed): the frying pan is the VEG zone (BBQ note, pan note, compliance food-safety lines). Docs 03 + 04 re-saved from the till Docs tab as `2026-10-24 2243 …` (checked); superseded 24 Oct copies (1149, 2235, 2236) are in Drive's trash.
- **Next:** rehearsal Tue 27 Oct; QR Links admin (~26 Oct); XC map simple view (due 29 Oct). Resume this session: `claude --resume 47915385-cde8-4e01-b079-02cc6fa386ca`.

## Session 80 (2026-10-24) — sizzle: mandarins replace oranges, prices step in 50c
- **Mandarins** (`22b81c3`): product/menu id `orange` → `mandarin`; Mandarin Afourer each $0.46 (Woolworths online 24 Oct, [314075](https://www.woolworths.com.au/shop/productdetails/314075); fallback Delite Seedless $0.59, [731091](https://www.woolworths.com.au/shop/productdetails/731091)). Sells at $1. Check the price at Bright when shopping.
- **50c prices** (`cfae07e`, `$` fix `082b4b7`): `priceStep` 0.5; `price()` in `shared/sizzle/templates.ts` used by the price board, costing PDF and Admin hint. Live till: only Banana moved ($2 → $1.50); everything else is an admin override (sausage + veg $3.50).
- **Drive** (club Drive: `I:` on the Surface, `H:` on the hub — `<drive>:/My Drive/SkyHigh Club Documents/08_Projects/Sizzle 2026 NTVO`): re-saved via the till Docs tab — `2026-10-24 2135` shopping list + all top-ups; `2026-10-24 2204` Price board, Float & cash-up, Costing. The `2147` copies of those three lack `$` signs: ignore/delete.
- **Railway** ([service](https://railway.com/project/ebcf7ad4-eb48-46b0-bc58-a675e82ce819/service/8f103c7a-5797-4ef8-8a4d-40fe2952be31?environmentId=a54cc7f7-c0f0-45a2-b69b-2b95240174e2)): the `082b4b7` build hung 10 min at "All aboard, next stop: builder v4" (builder queue, not our code). Jon aborted it; empty commit `4985730` built in ~1 min.
- **Not done:** Bright-store price check for mandarins; PIN-protected Admin tab hint not eyeballed (type-checked only). Local `npm run build` fails on this Surface (Vite can't resolve its config deps on Z:); Railway builds fine.
- **Next:** rehearsal Tue 27 Oct; QR Links admin (~26 Oct, gazebo banner); XC map simple view (due 29 Oct).

## 2026-10-23 — TASK-042 dev safe mode + production copy, deployed (session "Docker Transfer")
- **Dev safe mode** (DECISION-021): dev skips emails, R2 and Drive writes (`[SAFE] Skipped` in the log) unless `npm run live` (60 min, auto back to safe; `npm run safe`, `npm run devmode`). Badge bottom-left on /admin. Claude's SessionEnd hook resets `DEV_LIVE`. Production ignores it.
- **`npm run db:pull-prod`** copies production into dev (dev must be safe, dev server stopped; backs up dev first; compares row counts). First run: all 53 tables match. Railway CLI signed in again (web@) and linked to SkyHigh / production; remote sign-in: `! railway login --browserless`.
- **Dev Postgres is now 18** (matches production). Old 16 volume deleted 23 Oct; its data is in `db_backups/dev-pg16-before-upgrade-2026-10-23.dump`.
- **Deployed `60665cd`** (main and feature/sausage-sizzle both fast-forwarded). Production checked: mode `production`, sizzle pages up.
- Status line above is older: `main` = `feature/sausage-sizzle` = `60665cd` now.

## 2026-10-23 — dev Postgres moved from the Surface to this PC (session "Docker Transfer")
- Docker Desktop now runs here (autostart). `skyhigh-pg-dev` on 5432 holds the restored Surface DB (47 tables, counts match; migrations v47–v53 applied on first run). `.env` built with `op inject -i .env.template -o .env`. `npm run dev` checked: health DB connected, Vite and `/api/sites` OK. Surface Docker fully removed. Details in `tasks/todo.md`. WU scraper "Failed primary" on every station — check the WU key.

## Session 79 (2026-10-22/23) — Railway outage, sizzle phone set-up, security patches
- **Railway** paused builds (outage + security incident 21 Oct). Hobby builds back 23 Oct. Railway now advises rotating ALL env vars and checking GitHub/Google/DB access. **Jon is waiting for Railway to say who was affected** before changing keys; method (1Password → `railway variable set --stdin`) is in `tasks/todo.md`. The Railway CLI login is invalid (tokens reset) — Jon runs `! railway login` when needed.
- **Deployed and live-checked:** `f766f43` 50c change hint + float (live: $20 on $3.50 → $10+$5+$1+50c); `03bc6c8` iPad Card says "Type this amount into the Stripe phone", phones keep Copy; `993aea2`/`c250648`/`59c2693` phone set-up — 8-char codes, QR is `/sizzle/phone?pair=CODE`, the server puts the code in the manifest `start_url` (server.ts) so the home-screen icon sets itself up (**Jon confirmed on his iPhone**), Android steps, **New code** button per phone; `1412317` Phones list refreshes every 10 s and closes the QR when set up; `9a2b680` security patches (npm audit 30 → 2 build-only; sharp 0.35.5, express 4.22.3, multer 2.5 …; live: health DB 1 ms, elevation 309 m at Bright via sharp).
- **Stripe:** Jon installed and tested it — Tap to Pay phone-to-card/phone, copy/paste from the phone till works. **No dongle needed.** Unknown: several phones on one Stripe account at once (docs suggest yes) — test at the rehearsal.
- **Drive:** 08 Card guide, 09 Shop assistant, 10 Admin how-to re-saved after the deploys (save ONE at a time — parallel saves hung once).
- **Pushed at session end (`73fa95b`, live in `96c5283`):** cooking spray, food-safe sanitiser (not at Woolworths, estimate), cloths, scourers, 4× paper towel, GF loaf, oat milk, decaf, peppermint tea; 13 equipment items (fire-safety water, drinking water, fly nets, drip tray, drip mat, lighter, leak-test spray, wash-up tub, GF + spare tongs, float coins, USB cables); compliance "Total Fire Ban days" (CFA rules). GF serves are beef only (vegie sausages contain wheat/barley). Initial shop $507.25 → $539.20 (+$10 elsewhere). Docs 01, 03, 04, 09 re-saved to Drive.
- **Security report** (MUST/SHOULD/COULD) is in `tasks/todo.md`: SHOULD = X-Forwarded-For fix in `submissions.ts:168`, confirm `ALLOW_PLAINTEXT_PASSWORDS` unset on Railway, pin Node, Dependabot. `/health` "unhealthy" is a false memory alarm (pre-existing).
- **Ideas inbox:** store price check at any Woolworths/Coles + trolley list, after the event — `wiki/future/sizzle-store-prices.md`.
- **Next:** rehearsal Tue 27 Oct (iPad + 2 phones, $1 Stripe test on two phones at once); Railway key change when Railway says.

## Session 78 (2026-10-22) — PHP flaw check
- Checked the critical PHP flaws disclosed 21 Oct 2026. SkyHigh is not exposed: Node/Express on Railway, no PHP anywhere; old Google Sites is private and Google-run; the Vodien IP is only a parking page. Logged in `tasks/todo.md`. No code changes.

## Session 77 (2026-10-20) — sizzle till, all four phases live (DECISION-020)
- TASK-038 customers per day (`9fb0f0e`), TASK-040/041 phones + shared sync + `/sizzle/phone` (`6a019bd`, fix `70be5b5` migration 053), TASK-039 events + Docs tab + Google Drive saves (`0e53333`). All ✅ in `wiki/02-tasks.md`.
- Chromium on Railway: service variable `RAILPACK_DEPLOY_APT_PACKAGES=chromium` (Railpack builder). Live `pdf:true`; a real Initial shopping list PDF landed in the club Drive.
- Railway CLI logged in (web@) and linked to SkyHigh / production / SkyHigh service. gh CLI installed, not logged in.
- Jon confirmed: iPad home-screen icon opens the till; real iPhone pairs and syncs; Card copy pastes (into Notes).
- `a90f3a1`: Docs tab adds **09 Shop assistant how-to** and **10 Admin how-to** (`shared/sizzle/templates.ts`); card guide + Admin Manual updated for phones. All 14 planning docs saved to club Drive `08_Projects / Sizzle 2026 NTVO` (treasurer's report not saved — empty until after the event).
- Next: Stripe paste test + dongle quote (above); rehearsal with iPad + 2 phones Tue 27 Oct; EHO call, FoodTrader + Statements of Trade by Mon 26 Oct; gas price + Cup Day hours.

## Session 76 (2026-10-19) — sausage sizzle (TASK-037, DECISION-019)

Event Sat 31 Oct – Tue 3 Nov 2026. File map: `wiki/05-file-map.md` → Sausage Sizzle.
- **Prices:** Woolworths Bright (store 3088) shelf prices checked 19 Oct in Jon's Woolworths account, set to Direct to boot → Bright. All in `data/sizzle/sizzle-2026.json`.
- **PDFs:** `npm run sizzle:pdfs` → `output/sizzle/` (12 files: initial list, Day 2/3/4 + 2-day top-ups, equipment, compliance, price board, float & cash-up, costing & power, card guide). All opened and checked.
- **Till:** `/admin/sizzle` (admin login; dashboard tile only). Verified in Chrome against the production build with a mock API, including offline reload and later sync.
- **Tests:** 68 sizzle tests in `npm test`. The 75-customer simulation runs clean.
- **Event = 2026 NTVO** (`event.id` `2026-ntvo` tags every sale/record). Money tab (PIN): purchases with receipt photos, cash banked, Stripe actuals, treasurer report PDF/CSV, next-event planning file. Sample report: `npm run sizzle:sample-report`.
- **Admin manual v15.3** documents the till (6 sections), Cameras, and the Cloudflare DNS move.
- **Next:**
  1. Jon: phone the Alpine Shire EHO. Safe Food Victoria's fundraiser guidance covers ≤2 consecutive days and this event is 4. Then do the FoodTrader Class 4 notification and lodge both Statements of Trade **by Mon 26 Oct**.
  2. Test `/api/sizzle/*` against real Postgres (local DB or prod after merge).
  3. Jon to approve merge to `main` (deploys).
  4. On the iPad: log in, Add to Home Screen, Admin → set PIN, test print → PDF.
  5. Confirm the gas-swap price and Cup Day hours at Bright (from ~24 Oct), then re-run `sizzle:pdfs`.

## Session 75 (2026-10-16) — summary

- **Camera archive verified on prod** (live since 2 Oct, ~120 frames/day). `npm run build` + `npm test` pass locally; a stale ThermalPoint key-set test was fixed (`94879de`).
- **Ventusky fallback deleted** (`ddf7ce8`).
- **Per-camera "clock ignores daylight saving" switch** (`fb2a0d6`, migration 049, `server/webcams/restamp.ts`). Flowerdale North's clock stays on AEST and can't easily be changed; North is flagged on, South off. Existing frames were re-timed from their key bases. Prod-verified: the North and South latest frames line up.
- **DNS moved to Cloudflare** (DECISION-018). `https://skyhighparagliding.org.au` (bare domain) now works; before, it failed because of the HTTP-only Google Workspace redirect. The registrar is **Vodien** (manage.vodien.com), not Crazy Domains. Nameservers: `abdullah`/`dana.ns.cloudflare.com`. Gmail SPF + **DKIM** added and authenticating. Plain-language handover: `docs/dns-handover.md`.
- Retention is 60 days on prod (Jon's choice, not 90).

### Next
- **~2026-10-23:** delete the old Google Cloud DNS zone `skyhigh-zone` (project "Skyhigh DNS Service"); it is the rollback until then.
- ~~Jon to eyeball the Flowerdale weather card~~ — checked by Jon 2026-10-16, North/South aligned. ✅
- Uncommitted on purpose: `server/data/siteguide_airspace.txt` / `siteguide_zones.json` (newer Siteguide export, v892). Decide whether to commit. Untracked `ecmwf-strip-after.png` (old screenshot, delete?).
- Still deferred: page-clone refactors (SiteDetail↔SiteFieldView, AdminPageEdit↔Airspace), Weather School topics, knowledge-graph regen.

## Session 74 (2026-10-08) — Flowerdale camera archive (built; pushed + prod-verified 2026-10-16)

Replaced the hourly Ventusky tiles with an archive fed from the operator's feed
(`https://au2.airportweathercams.com/Flowerdale/timelapse.php`). Plan + decisions:
`wiki/future/flowerdale-cameras-plan.md`, DECISION-017. File map: `wiki/05-file-map.md` → Camera Archive.

- **Server:** migration `048_webcams.sql`; `server/webcams/*` (adapter, idempotent ingest with 8-day backfill, nightly cleanup, storage-usage email, status, jobs); `server/routes/webcams.ts` at `/api/webcams` (public latest/days/day, admin sources/run/cleanup). Jobs start from `startScheduledJobs()` and only auto-run in production or with `WEBCAM_INGEST=1`.
- **Client:** `WebcamViewer` (day picker, scrubber, 1-8x playback, Both/North/South, compare presets, URL sync), `/cameras` page in the **Community** menu, weather-card tiles served from the archive, `/admin/webcams` page, `camerasEnabled` toggle (Admin → Site Options).
- **Retention:** every frame, all three sizes (thumb 480w, medium 1280w, original) for **90 days** (`webcamRetentionDays`, min 7), about 136 MB/day, about 12 GB steady. Email alert past 25 GB.
- **Ventusky** is kept only as an isolated fallback (`src/components/weather/LegacyVentuskyWebcams.tsx`); delete it in a one-commit cleanup once the archive has run cleanly.
- **Verified here:** `tsc --noEmit` clean, 56 server + 19 client unit tests, migration lint. **Not verifiable from Cowork:** `vite build` (Windows-built node_modules), and whether **Railway can reach the camera host** (the sandbox is blocked).

### Do this after the next deploy
1. Admin → Cameras → **Run now**. Check `Last error` is empty and frames appear (first run backfills the operator's last 8 days over several runs).
2. Open `/cameras` and a weather card for Flowerdale; confirm tiles, scrubber and Community menu link.
3. If `Last error` says the host cannot be reached, Railway cannot see the operator's site: tell the developer.
4. Locally: `npm run build` and `npm test` (the Cowork sandbox cannot run `vite build`).

## Session 73 (2026-10-04) — one map everywhere, SkewT polish, live-wind radius (5 commits, pushed)

Numbered 73 here for continuity — the commits carry no session number. Written up 2026-10-05
from the git log (`11c2e28`…`e949172`); verification notes are as recorded in each commit message.

- **`e949172` — One map everywhere.** The weather-card "Map" button and the AdminWeather preview
  now open the **Flying Sites map** (`SitesWindMap.tsx`, component `SitesWindMapProto`) instead of a
  separately-styled site map. New props: `focusSite` (opens pre-tapped at the site — reuses
  `carriedGeoRef`/`setPinGeoRef`), `startFullscreen`, `onExitFullscreen`. So the Wind | Thermal | Radar
  `LayerSelector` pill + in-card scrubber now apply to every map. **Deleted (−1155/+137 lines):**
  `WindMapProto`, `WindMap`, `SiteThermalPanel`, `WindMapScrubberTray`, `WindMapModeToggle`,
  `ModeSwitchPill`. Dropped the inland-only "Thermal" entry in `ExtendedOutlookPanel` (thermal is a
  layer now) + its empty-panel guard. `wiki/12-map-ui-style-guide.md` rewritten to the unified model;
  TechSpec entry updated. Verified on dev: Portsea (coastal) + Ben More (inland).
- **`5afabec` — Live-wind radius.** The tapped-point "Live" line was easy to miss (flat 5 km ≈ 15 px at
  default zoom). Radius is now a fixed **30 px on-screen tolerance** converted to km at the live map
  scale (clamped 2–20 km), and it picks the **nearest site that actually has a live reading** (one bulk
  call over in-range ids). Base feature prod-verified earlier (Portsea "Live 13 kt SW"); **the new
  radius logic is verified on prod** (Jon, 2026-10-05; dev has no live obs).
- **`54898ae` — SkewT overheat threshold.** New admin setting `skewtOverheatC` (Admin → Forecast →
  Thermal Thresholds, default 0 °C = unchanged behaviour). SkewT thermal top = where the parcel's
  excess over the environment drops below it. Thermal map + meteogram untouched (separate grid-based
  calc). Key added to `SettingsContext.buildSettings`.
- **`47e0823` — SkewT trace splines.** New `openSpline()` in `src/lib/spline.ts` (open centripetal
  Catmull-Rom); temp + dewpoint traces drawn smooth. Parcel line stays a polyline (LCL kink is physical).
- **`11c2e28` — Flying Sites page.** Intro paragraph moved below the map; map height subtraction
  360 → 280 px so the map renders taller.

### Open / next (session 73)
- **Fixed 2026-10-05:** stale wiki refs to the deleted map components (`wiki/01`, `02`, `05`, `11`), the DECISION-014 de-brand entry (now ✅ shipped, `a6e1382`), and `memory/project.md`. The `SiteMeteogramChart.tsx` comment and the `wiki/future/meteogram-plan.md` notes were fixed in a follow-up.
- **Done 2026-10-05 (uncommitted):** removed the dead `GET /api/weather/:siteId/meteogram` route from `server/routes/weather.ts` (35 lines; `tsc --noEmit` clean). The live `/api/weather/meteogram/point` route and `buildSiteMeteogram` are untouched.
- **Knowledge graph is stale:** `wiki/graphify-knowledge-graph/` and `graphify-out/` date from 2026-06-10 and still list the deleted map components. Regenerate on Jon's machine (`graphify . --update`, needs `ANTHROPIC_API_KEY` — see `memory/graphify_obsidian_setup.md`); not run from Cowork.
- **Memory files referenced above are missing from `memory/`:** `smart-search-reeval-decisions.md`,
  `gust-tolerance-rule.md`, `meteogram-scale-and-rasp.md`, `drive-appscript-bridge` (and others named in
  sessions 66–71) are not in the project folder. The Smart Search design ruleset in the session 66
  section below may exist only in this file — check before the Smart Search build.
- Working tree: the only real uncommitted change is the siteguide data refresh
  (`server/data/siteguide_airspace.txt`, `siteguide_zones.json`), unchanged from before. (~350 other files
  show "modified" in `git status` when viewed from the Cowork sandbox — line-ending/permission noise only.)
- Local branches `feat/*`, `fix/grid-mirror-primary`, `wind-map-optimise`, `chore/remove-multi-branding`
  are all merged into `main` and can be pruned (keep `backup/pre-debrand-2026-09-15` + the tag until soaked).
- Smart Search re-evaluation **build** (session 66 design) still not started.

## Session 72 (2026-10-03) — Rain radar as a 3rd peer layer + tapped-point card redesign (`1691857` + `b603bcc`, pushed)

Added a **RainViewer rain-radar overlay** to the wind/thermal map (`/sites`) and, in the
process, reorganised the whole map into **three peer layers — Wind | Thermal | Radar —
selected by one segmented pill on the map**, plus a from-scratch style system for the
tapped-point card so all three panels read as if one style guide preceded them.
`tsc --noEmit` clean; all 3 panels + selector + (i) explainers visually verified on dev.

**MERGED to `main` and live in prod** (fast-forward `d933f8c..39210c0`). Two follow-ups
shipped same day, both on `main`:
- **`326cd2a` — CSP fix.** Radar was "Radar unavailable" in prod: the `api.rainviewer.com`
  frame-index `fetch()` was blocked by `server.ts` CSP `connect-src` (only self/s3/carto).
  Added `https://api.rainviewer.com`. Tiles load as images (`img-src https:`) — never affected.
- **`61a3bc9` — cross-layer tapped-point carry.** Switching Wind/Thermal/Radar no longer
  forces a re-tap: new `MapCanvas.setPinGeoRef` + `initialPinGeoRef` on both canvases +
  `carriedGeoRef` in `SitesWindMap` (cleared on ✕). Also cleared a stale-card-on-swap bug
  (both readouts cleared on a true `viewMode` change). Verified on dev both directions.

### What shipped
- **RainViewer overlay** — ~1h observed history + ~30min nowcast, Real→Forecast made
  explicit (LIVE/FORECAST word, two-tone timeline sky=observed / amber=nowcast, "now" tick).
  Drawn in the shared `MapCanvas` d3-tile loop; **overzoom from z7** (RainViewer radar caps
  at z7, map goes to z20 → fetch z7 ancestor, crop sub-region). Rain/cloud colour clash
  solved by **suppressing the wind/thermal overlay when radar is on** (basemap stays).
- **3-layer model** — new generic `LayerSelector<T>` segmented control replaces the old
  2-state mode pill on the map. Internal state kept as `viewMode:'wind'|'thermal'` +
  `radarEnabled:boolean`; `activeLayer = radarEnabled ? 'radar' : viewMode`. Radar reuses
  whichever canvas is mounted. Degrades to 2 segments if thermal is flagged off.
- **Tapped-point card redesign** — one style system across all 3 panels: all text 10px;
  `white/75` = static, `sky-500`/hover `sky-400` = tappable; legend = `h-1.5` full-width
  gradient + white tapped-point marker + white/75 mono labels; `border-t border-white/10`
  dividers; direction/speed are tap-to-cycle (181↔S, Kt→MPH→Kph); clock is tap-to-toggle
  12/24h; sliders share `SLIDER_INPUT_CLS`. Forecast scrubber label renamed Today→**"1 Day"/
  "7 Days"** (it spans multiple days). Rain-radar scale swaps into the legend when radar on.
  Every panel now has an (i) help popup (radar one added this session).

### New files
- `src/components/windmap/LayerSelector.tsx` — generic segmented layer selector
- `src/components/windmap/RadarCardControls.tsx` — radar status + Play + two-tone timeline
- `src/components/windmap/radarTiles.ts` — tile URL, legend CSS, `positionToMmhr`, `sampleRadarAt`
- `src/hooks/useRainviewer.ts` — react-query fetch of past+nowcast frames (5-min refetch)

### Touched
`SitesWindMap.tsx` (hub: state, card ternary, layer selector, sampling), `MapCanvas.tsx`
(radar draw + overzoom), `WindCanvas.tsx`/`ThermalCanvas.tsx` (gate overlay on radar),
`ThermalLegend.tsx` (`marks`/`wstar` props), `ThermalHelpModal.tsx` (`variant='radar'`),
`useWindPlayback.ts` (`seekTo`, `use24h`), `dateUtils.ts` (`formatClockTime`),
`windMapTypes.ts` (`SLIDER_INPUT_CLS`). See DECISION-016.

### Not touched / left as-is
`ModeSwitchPill`/`WindMapModeToggle`/`WindMapScrubberTray` kept — a review flagged them
as dead but grep confirms `WindMapProto.tsx` + `SiteThermalPanel.tsx` still use them.
**Superseded in session 73 (`e949172`):** both users and all three components were since deleted.
Pre-existing uncommitted files untouched: `server/data/siteguide_*`, `ecmwf-strip-after.png`.

## Session 71 (2026-09-28) — RASP polish from Jon's screenshots (commit `1c0dc9e`, pushed)

Two changes on the RASP / tapped-point chart family. `tsc --noEmit` clean.
**Not visually verified against live data** — API :3001 was 503 (grid not ready) at
commit time. Next time the grid is up: tap a point → RASP, eyeball the rounded
blob peaks; tune the Catmull-Rom `alpha` in `closedSpline` if a tip still looks off.

1. **Smoothed the W\* blob tips.** The side tips were cusps: each band was drawn as
   two separate splines (top via `smoothLine`, bottom via `monotoneSegments`) meeting
   at the taper vertex at an angle. Fix: new **`closedSpline(pts, alpha=0.5)`** in
   `src/lib/spline.ts` (centripetal Catmull-Rom over a non-monotone **closed loop**).
   `RaspChart.tsx` now builds each band outline as ONE loop (top L→R + bottom R→L,
   dropping the duplicated tip vertices where the ends taper) and renders it with
   `closedSpline` → tips round tangentially. Single-hour band still draws its rect;
   BL Top / Cu Base / cloud lines untouched.
2. **PG/Full toggle moved onto the displays.** Jon wanted to flip scale on the chart
   he's looking at, not the tap card. New shared **`src/components/weather/ScaleToggle.tsx`**
   (segmented PG|Full pill) added to the header of all three modals — `PointMeteogramModal`,
   `SkewTModal`, `RaspModal` — wired via a new `onToggleScale` prop from **both**
   `SiteThermalPanel.tsx` and `SitesWindMap.tsx` → same `useChartScale` state (still
   localStorage-shared across views/maps). **Tap-card toggle RETAINED** (Jon said
   "copy/move"; kept as copy — he may still ask to remove it). RASP caption updated
   to "…up top".

**Note:** botched the first commit's message (PowerShell here-string via the bash
shell left stray `@` lines) — amended + `--force-with-lease` to `main` (`0cf6364`→`1c0dc9e`).

## Session 70 (2026-09-28) — PG/Full scale toggle + RASP view first shipped
`19f609b` (TASK-METEO-001) + `afaebdb` (TASK-METEO-002). See `memory/meteogram-scale-and-rasp.md`.
Session 71 above is the polish pass on this.

## Session 69 (2026-09-27) — Flowerdale webcams
Live N/S camera panel below the 7-day outlook (Ventusky source, club owns the cameras).
See `memory/flowerdale-webcams.md`.

## Session 68 (2026-09-26) — weather-icon "sun over rain" fix + ECMWF strip enhancement

**Both shipped to prod, both prod-verified.**

**1. Weather-icon fix (`653eba4`).** Jon reported Portsea showing sun/cloud while
Windy (same ECMWF) showed rain all morning. Root cause (proven, not guessed): the
forecast icon was derived *solely* from `weather_code`. The S3 grid mirror doesn't
carry `weather_code`; it's restored by a REST-API **field top-up** that runs *after*
the pipeline's cancellation gate (`pipeline.ts:348` throws, `:354` tops up) — so a
force-cancelled fine-grid run (today's 5am cron was cancelled, `fineGridLastResult`)
leaves it absent grid-wide → `getWeatherCodeSummary(undefined)` = `{"Unknown","CloudSun"}`
for every hour of every site, even though `precipitation`+`cloud_cover` ARE present.
Proven on Portsea: grid carried 0.1–8 mm precip + 100% cloud, served forecast was all
CloudSun/Unknown.
- Fix: new `deriveWeatherCode(precip,cloud)` + `deriveWeatherPresentation(code,precip,cloud)`
  in `server/weather-utils.ts` (defers to a real code, else derives one — all through
  `getWeatherCodeSummary`). `fineGrid.ts` `buildFinePoint` now fills `weather_code` from
  precip+cloud wherever the top-up left it absent (same pattern as the `lifted_index`
  derivation). `extract.ts` (×2) + `extendedForecast.ts` (×2) icon calls use the helper.
- Verified vs authoritative Open-Meteo `weather_code`: wet morning now drizzle/rain,
  overcast afternoon Cloudy, clearing evening — zero 2-step errors. **7-day TODAY icon
  now CloudDrizzle (was CloudSun).**
- Honest limit: derived code is coarse (can't tell fog/thunder/snow — needs vis/CAPE/temp);
  the real top-up still adds value when it runs. Optional follow-up: nudge the drizzle→rain
  threshold up (currently ≥0.3 mm→light rain; ECMWF treats ≤0.5 mm as drizzle).

**2. ECMWF Forecast strip enhancement (`62f2a9c`).** The strip (above 7-Day) showed only
wind dir+speed for a fixed 7-hour window. Now shows the same rich hourly data as the 7-Day
"Today" expansion — **weather icon + dir + speed + gust (G##) + temp** — and scrolls/
drag-pans across the **full day** (auto-scrolls to current hour). Implementation: extracted
the existing `SlotStrip` (was private to `ExtendedOutlookPanel`) into
`src/components/weather/SlotStrip.tsx` and reused it for `HourlyForecastStrip`, fed the full
`forecasts` array (already carried icon/gust/temp — old strip just didn't render them).
Threaded `forecasts`+`iconMap` props. No backend/data change. Playwright-verified on prod.

**Ops facts learned this session (see memory):**
- `/health` `uptime` is **milliseconds** (`Date.now()-startTime`); a reset to a small value
  = deploy swapped in. Reliable deploy-detection signal.
- **Railway auto-deploy stalled ~1 hr** on the first push (didn't fire until Jon nudged the
  dashboard); the second push deployed in <1 min. Prod memory 95–97% "unhealthy" (memory
  check fails → `/health` 503) — the known Sept-22 incident; worth watching re: whether it
  interferes with deploy healthchecks.
- `POST /api/weather/scrape-now` is **unauthenticated** and forces `fetchFineGrid(true)` +
  forecast rebuild — a remote lever to force a grid rebuild.
- Portsea site id = `portsea`; `/api/sites` returns 50 by default, use `?limit=500`.
- `railway` CLI is installed but **not authenticated** (needs interactive `railway login`);
  no token in `.env`. `gh` not installed in the bash env.

### Open / next (session 68)
- Optional: tune `deriveWeatherCode` drizzle↔rain threshold to hug ECMWF's convention.
- The auto-deploy stall + prod memory pressure (95–97%) are worth a dedicated look.

## Session 67 (2026-09-22) — prod outage recovery + Site Logic + weather-card features

**Production incident (resolved):** Railway app crash-looped — the **500 MB Postgres
volume was 99% full** (`could not write init file: No space left on device`) during the
~5am grid write. Fixed: Jon upgraded to Pro, I **live-resized the volume 500 MB → 5 GB**
and restarted. Second symptom: **Open-Meteo free-tier daily quota exhausted (429)** →
SkewT soundings down (self-heals at daily reset). Diagnosed via Playwright on the Railway
dashboard. Full write-up: `memory/prod-volume-and-openmeteo-incident.md`.

**Shipped to prod this session (all pushed, all verified):**
- **Grid S3-mirror-primary + fine-grid API top-up** (`fix/grid-mirror-primary`, commit
  d88d1b2) — bulk grid now off the rate-limited API onto the unlimited S3 mirror; the two
  fields S3 lacks (weather_code, precip_probability) restored via a best-effort API top-up
  that degrades to absent-not-zero. Prod-verified: 3784/3784 from S3, top-up applied.
- **DB-volume email alert** (a5cbe06) — `checkDatabaseVolume` warns admins once when
  pg_database_size crosses `dbSizeAlertMb` (default 3500 MB ≈ 68% of 5 GB). Dormant now (~500 MB).
- **Gust caution pill** (`⚠ GUSTY`, c391663) — rating-scaled gust ceiling on the weather cards.
- **Site Logic doc + 474-entry catalogue + admin page** (6295be5) — `docs/site-logic.md`
  (principles/template/catalogue) + `docs/site-logic/`, `AGENTS.md`, `/admin/site-logic`.
- **Tapped-point card: forecast time line** (73af678) + **nearest live-station wind**
  (d7da584, labels `Fcst`/`Live`, b6e01f6) — `Wind Fcst 3kt N | Live 6kt NW` when the
  scrubber is at "now" and within `LIVE_WIND_RADIUS_KM` (5 km) of a live site. Prod-verified
  by Playwright at Mystic (inside → Live shows; outside → forecast only).
- **Grid Fetch-Now double-click guard** (92ef829).

## Open / not done (optional, non-urgent)
- Open-Meteo **API key** (`OPEN_METEO_API_KEY`, code already supports it) would make the
  fine-grid top-up reliably complete instead of best-effort. Jon: no paid key for now.
- **Startup-fetch guard** — deemed unnecessary (S3-primary already removes the crash-loop→API drain).
- Smart Search re-eval **build** (from session 66) still not started — design ruleset is in
  `memory/smart-search-reeval-decisions.md` + `docs/site-logic.md`.

## Session 66 (2026-09-19) — public Smart Search re-evaluation (DESIGN ONLY)

Re-examined the public Smart Search for answer safety, driven by re-reading the full
135-entry July-2026 query log (`SkyHigh — Smart Search Log.pdf` at repo root). **No code
changed this session** — output is a closed design ruleset in memory:
`memory/smart-search-reeval-decisions.md` + `memory/gust-tolerance-rule.md`.

**All decisions confirmed by Jon. Nothing built yet.** Key rulings:
- **Philosophy:** assistant builds a coarse shortlist + names what to watch; never makes
  the go/no-go call. Eligibility = hard fact; weather = options + caveats, decision to the
  pilot + the site's hourly tools.
- **Weather buckets:** hard-stop (drops the day) = wrong wind direction · sustained blown-out.
  Caution (surface, flag, never drops) = precipitation · gusts over ceiling · light wind.
- **Gust ceiling (SSO-confirmed, rating-keyed):** `top-of-range + allowance×mean`, mean =
  (low+high)/2, PG4+ 0.50 / PG2-3 0.25. Portsea 10-14 → 20 / 17 kn. Over-ceiling = strong
  "launch-in-the-lulls" caution, NOT exclusion. Compute in TS; makes RATING-FIRST a prerequisite.
- **Answer to the asker's rating; never authorise** — supervised clearance is the supervisor's call.
- **Fixed gates:** Type F flight-technique how-to → refuse/redirect to instructor; HG pilot →
  "no HG data, see an instructor" (triggers on asker's HG rating); emergency → existing `safetyGate.ts`.
- **Taxonomy:** 10 question types (A–J); each of the 135 log entries → a labelled eval case.

**Next: the build, in this order (prompt depends on the module's tag format):**
1. Gust/weather module — parse site wind range → low/high, compute per-rating ceiling,
   classify each day hard-stop/caution/ideal, emit pre-computed reasoned tags
   (extend `conditionQualifications.ts` or new module). Verify site `windSpeed` is parseable.
2. Rework the public prompt in `server/routes/search.ts` (`getDefaultPublicPrompt` +
   `getDefaultEligibilityRules`, ~line 818) around the eligibility-fact / weather-option
   split; wire Type F + HG gates alongside the emergency gate.
3. 135 labelled eval cases → `scripts/eval-smart-search-units.ts`.
Also owed: a DECISION record in `wiki/03-decisions-log.md` + tasks in `wiki/02-tasks.md`.
Open scope point: whether HG refusal is blanket (incl. plain HG facts) — Jon leaning yes.

## Session 65 (2026-09-19) — base-map legibility on the wind/thermal maps

The CARTO base map washed out under the heat/wind overlay, costing pilots their
orientation. Added two ref-driven levers in `MapCanvas` (no React re-render/frame)
plus an admin control. See DECISION-015 and `wiki/12-map-ui-style-guide.md` rule 11.

- **Base-map detail slider** (readout, both maps) — after the overlay draws, the same
  base tiles are re-composited with `multiply` at an alpha, darkening the base's
  roads/rivers/borders back in without dimming the overlay colours. Measured ~2.6×
  line↔bg contrast at full, bg moves ~2%.
- **Town-names toggle** (the map icon in front of the slider) — CARTO
  `light_only_labels` transparent tiles drawn **last, on top** of the overlay so
  names stay legible (`L<key>` cache key, ~1 KB/tile).
- Both shared by wind + thermal, remembered per browser (`skyhigh.basemapIntensity`,
  `skyhigh.showMapLabels`). **Committed + pushed `e64b02f`.**
- **Admin per-map band** (Admin → Forecast → "Base-map detail range"): the pilot's
  slider is a *position*; effective alpha = `floor + position×(ceiling−floor)`, with
  floor/ceiling set separately for Wind and Thermal (`wind*/thermal*BasemapDetailFloor
  /CeilPct`, defaults 0/100 = no-op). Fields in `AdminForecast.tsx` (existing threshold
  pattern, no migration); remap lives in `SitesWindMap.tsx`. **Committed + pushed
  `7c7f04d`.** Verified end-to-end: admin save persists to `/api/settings`, and a 30%
  wind floor darkened the base at slider-0 on the live map.
- **All work this session is committed + pushed** (`e64b02f`, `7c7f04d`, docs `88124f9`);
  `main == origin/main`. Railway auto-deploys.
- Docs updated: `wiki/12-map-ui-style-guide.md` (rule 11 + readout row),
  `wiki/03-decisions-log.md` (DECISION-015 + table), `RESUME_HERE.md`, `CLAUDE.md`
  Section 0, `AdminManual/ProductSpec/TechSpec.tsx`. New future notes:
  `wiki/future/vector-basemaps.md` and `wiki/future/3d-flight-replay.md` (cross-linked;
  both share an "adopt MapLibre GL" foundation but are independent). Memory: `carto-basemap`.

## Next / open items (session 65)
- Nothing outstanding from this session — base-map legibility + admin band shipped.
- **Optional follow-ups Jon mentioned/deferred:** admin default for the town-names
  toggle (currently a pure pilot preference); label contrast — using `light_only_labels`
  (dark text); `dark_only_labels` + a halo would read better over dark/purple overlay
  regions if names ever get lost.
- **Future candidates (noted, not scheduled):** CARTO vector basemaps (MapLibre) and a
  3D GPX flight replay — see the two `wiki/future/` notes above.

## Session 64 (2026-09-16) — thermal-map / site-panel cleanup (pushed)

All in `SiteThermalPanel` + the thermal renderer, reviewed on-device:
- Removed the pinch-to-zoom hint; legend is now a tap-to-toggle **"Key"** pill
  that expands to a readable panel and matches the map: SVG cumulus glyph (port
  of `traceCumulus`), grey swatch = overcast, blue swatch = rain, drawn hollow/
  solid OD triangles.
- Tapped-point ✕ now **fully dismisses** — added `clearPinRef` (MapCanvas) +
  `dismissRef` (ThermalCanvas) so the ✕ clears the pin, not just the box (the
  render loop was repainting it). Tapped-point box shows a **Rain** line with
  drizzle/rain/showers typing (`src/lib/precip.ts`, weather_code).
- New **Admin → Forecast** opacity knobs: `thermalHatchOpacity` (0 hides the
  screen-space hatch that "walks" on pan), `thermalOvercastOpacity`,
  `thermalRainWashOpacity` — all in `ThermalTuning`.
- Cumulus glyph **depth cap 1200 m → 600 m** so size/brightness visibly track
  cloud depth in the normal 100–400 m band (was ~1 px, imperceptible).
- Admin `admin@example.com` dev password reset to `devadmin` (dev DB only).

## ✅ Meteogram Stage 1 — committed, flag-gated (default OFF)

Reviewed with Jon on-device 2026-09-15 (dev server over LAN) and committed. Inert
in prod until `featureMeteogram` is enabled in Admin → Forecast. Full spec:
`wiki/future/meteogram-plan.md`.

- `server/grid/siteMeteogram.ts` — `buildSiteMeteogram`: thermal-grid
  ceiling/Cu-base/band + fine-grid wind/precip, no new fetch.
- `server/routes/weather.ts` — `GET /:siteId/meteogram` *(removed 2026-10-05)* (parses `launchHeight`
  display string like "798m / 2618'" to metres).
- `src/components/weather/SiteMeteogramChart.tsx` — SVG chart: BL Top + Cu Base
  lines, per-hour W* band (matches map), launch line, sky-icon row, wind row
  (speed/compass), crosshair, unit toggle (m/ft via useUnits).
- `SiteThermalPanel.tsx` — `[Map]/[Chart]` toggle + chart-variant help modal.
- `ThermalHelpModal.tsx` — `variant='chart'` explainer.
- `AdminForecast.tsx` — `featureMeteogram` switch. `SettingsContext.tsx` — expose
  the key (it uses an allow-list; forgetting this silently hides the toggle).

### Stage 1b (partial) + rain awareness — shipped to prod 2026-09-15

- **Flying-window bar** on the chart (green/amber/grey per hour) + wired the
  cumulus/overcast/storm thresholds to the existing Admin → Forecast keys.
- **Rain, chart:** softened the fly-bar rain gate — real rain (≥ `thermalRainOffMm`,
  new admin key, default 1 mm/hr) = grey; light/showery rain or high precip
  probability = amber. Trace drizzle no longer greys a good hour.
- **Rain, MAP (NOT flag-gated — live on the thermal map):** added `precipitation`
  to the **thermal grid** (thermalGrid/bounds/extract/thermalInterpolation, same
  optional-field pattern as the TASK-036 cloud fields) and a translucent blue
  **rain wash** in `thermalRenderer.ts` (fades in from 0.1 mm/hr, saturates at
  `thermalRainOffMm`). Degrades to no-wash until the thermal grid refetches.
  **⚠️ Requires a Thermal grid refetch to populate precip** (cron 5:26am or manual
  "Fetch now"). Only the thermal grid changed; wind/7-day grids untouched.

Still TODO in 1b: novice mode, tap-to-explain, 7-day strip, mobile key-stats.
Then Stage 2 (pressure-level soundings → 2D stability background + wind barbs).

Session 63 was a **fallow-driven dead-code cleanup**. PR #1 (branch
`cleanup/dead-code-session63`, now deleted) was merged to `main` (`dc809fc`)
and Railway is auto-deploying. Started at 160 fallow issues; the only
remainder is ~33 cosmetic "drop the `export` keyword" items that are NOT dead
code (see "Deferred, by choice" below).

## What shipped this session (all merged to main → deploying)

- **High-confidence dead-code removal** — deleted 3 orphaned files
  (`useAdmin.ts`, `useAdminData.ts`, `tilePrefetch.ts`), verified-dead exports
  (`parseDavisEmbedUrl`, `computeCCL` re-export), 5 dead duplicate types in
  `src/types/api.ts`, 2 dead class members. The 66 `Demo*`/`Real*` service
  methods fallow flagged were **false positives** (interface-dispatched via
  `req.services.*`) — kept.
- **Removed the dead Google Drive googleapis fallback**, kept the live Apps
  Script bridge. Drive listing/upload/etc. run entirely through
  `getAppScriptUrl()` + HTTP to the bridge (the `drive_appscript_url` setting).
  The googleapis-client half (`registerDriveClient`/`getClient`/`listFiles`…)
  was unreachable — never wired, `googleapis` not even a dependency — so it and
  the unreachable `else` branches in `documents.ts`/`projects.ts`/`ai.ts` were
  removed. **Bridge path untouched.** See [[drive-appscript-bridge]].
- **Removed 4 unused hooks** (`useFlight`, `useBulkWeather`, `useTideStations`,
  `useAdminNews`) + dead key factories; deleted 2 hand-run dev scripts
  (`check-thermal-db.mjs`, `clear-thermal-cache.mjs`).
- **Broke the `openMeteoS3 ↔ ecmwfLiftedIndex` circular dependency** by
  extracting the shared S3 read primitives (`READ_PARALLELISM`, `IO_SIZE_MAX/
  MERGE`, `makeSemaphore`, `withSlowDownRetry`) into a new leaf module
  `server/grid/providers/s3ReadCommon.ts`. Pure move, no behaviour change.
- **Wired 6 grid regression tests into `npm test`** (they were real regression
  tests, not debug throwaways; `grib2` kept separate as it hits the network).
  Wiring caught and fixed a stale assertion (`ThermalPoint.hourly` was missing
  the legitimately-added `cloud_cover`/`cloud_cover_low`).
- **Committed the siteguide airspace/zone cache refresh** (v869 → v876,
  published 2026-09-10) directly to `main` — backs the XC airspace overlay.
  This resolves the long-standing "undecided uncommitted edit" from session 62.

## Next / open items

- **Prod smoke test — DONE (Jon, 2026-09-15):** Admin → Documents verified
  working on production after deploy. The Drive refactor (Apps Script bridge,
  googleapis half removed) is confirmed live. Nothing outstanding from the
  cleanup.
- **Resolved 2026-09-15 (three small wins):**
  - `nomadsGfs.ts` `makeSemaphore` dedup was **already done** (commit `2df34da`)
    — it imports from `s3ReadCommon.js`, no local duplicate remains. Verified.
  - `TASK-036` **duplicate ID** fixed: the Closure Calendar task renamed to
    `TASK-032` (the free ID); thermal-map `TASK-036` kept its ID (memory +
    `wiki/prompts/TASK-036.md` + code comments all reference it).
  - `GridBoundsSelector.tsx` stale label fixed: "Fine 0.15°" → "Wind 0.15°".
- **SKIP (accepted):** ~33 fallow "unused-export" items are symbols used only
  inside their own file — removing the `export` keyword is pure cosmetics, not
  dead code. Deliberately not doing a blanket sweep (git-blame noise, mild
  risk, some intentional). Consciously accepted, not a TODO.
- **TASK-SW-001 DONE 2026-09-15:** consolidated the two `/`-scope service
  workers into a single `public/sw.js` (merged the tile-caching fetch handler;
  activate now preserves `skyhigh-offline-tiles` instead of wiping all caches;
  deleted `public/sw-tiles.js` and its `useXCMapState.ts` registration). The
  real bug was `sw.js`'s activate wiping the prefetched offline tile cache on
  every non-XC page. CARTO-exclusion caveat preserved.
- **TASK-REVIEW-F DONE (already):** `useWindPlayback.ts` was already extracted
  and consumed by both wind-map components — the deferred note was stale. Marked
  done in wiki, no code change needed.
- **TASK-030 DONE 2026-09-15:** siteguide version-change email. Everything but
  the email already existed (daily cron, change detection, DB log surfaced at
  `GET /api/sites/siteguide-version-check/status`, auto zone-download + import).
  Added `notifySiteguideVersionChange()` in `siteguideVersionCheck.ts` — emails
  admins + the `siteguideAlertRecipients` setting (default jonpamment@gmail.com)
  via Resend, called from the scheduled change branch. Best-effort, never
  throws. Not runtime-verified (needs `RESEND_API_KEY` + a real version bump).
- Also reconciled stale doc state: Tasks 031 (XC export) and 032 (closure
  calendar) were already implemented but still marked Backlog — now marked done.
  The backlog is empty.
- Carried smaller items (unchanged): deferred R2 terrain-tile mirror. Larger
  candidate: SkyHigh RASP meteogram (Phase 1 buildable now).
- **Never authenticate to production using `DEFAULT_ADMINS`** from the local
  `.env`. Jon performs privileged prod actions himself via the admin UI.

## Revert points (historical — de-brand, session 62)

`pre-debrand-2026-09-15` tag, `backup/pre-debrand-2026-09-15` branch. Keep until
the de-brand has soaked in prod.

## Quick context refresher

SkyHigh is permanently one club's site (native single-club — the template engine
is gone). The wind/thermal map covers 3 days with a day-labelled slider and
admin-tunable thermal thresholds (Admin → Forecast). Google Drive document
management works via the Apps Script **bridge** (`drive_appscript_url` setting),
not a googleapis client. The CC BY 4.0 Geoscience Australia attribution is a
licence obligation — do not remove it. `.env` is drawn from 1Password at session
start and wiped at end.
