---
title: Flight planner (max distance + planned route)
status: built on dev 2026-12-07 (not pushed)
created: 2026-12-07
tags: [future, weather-map, xc, planner]
---

# Flight planner

Discussed with Jon 2026-12-07 and **built the same day on dev (not pushed)**: see
"As built" at the end. Two versions:

1. **Max possible distance** from a launch point: how far a flight could go.
2. **Planned route**: the pilot sets turnpoints; the planner says whether and when
   each is reachable and where a landing is likely.

Both run the same step-by-step flight simulation and draw a **sawtooth profile**:
launch → climb in a thermal (drifting with the wind) → glide to the next thermal →
climb … until a landing is forced.

## Decisions (Jon, 2026-12-07)

| # | Decision |
|---|---|
| A | **Paragliders and hang gliders.** HG: **no level toggle**, one set of values for a mid-level glider. |
| B | **Pilot level is a toggle pill: PG2-3 \| PG4-5** (both offered; defaults differ, see below). |
| C | **Airspace = hard ceiling, fixed 200 ft buffer** below the floor (60 m when the site shows metres). |
| D | **Starts from a tapped point** on the weather map (not only sites): a PG5 can launch anywhere with permission. Launch height = ground at the point; launch time = the map's current time. |
| E | **Saving and sharing in the first version** (per member, share link), plus XCTrack export. |

## Data we already have

- Thermal grid (hourly, 9 km): thermal strength (W*), boundary-layer top, cu base,
  CAPE, lifted index, rain → climb rate, ceiling, thermal start/end of day,
  overdevelopment cut-off.
- Wind: 10 m grid everywhere; 100 m and 1,000–10,000 ft at a point
  (`GET /api/weather/wind-aloft/point`, built 2026-12-07). The planner needs it
  **along the path**: Open-Meteo takes many coordinates per call, so fetch a
  corridor of points (or add pressure-level wind to the daily grid).
- Terrain: terrarium tiles sampled in the browser (`terrainTiles.ts`).
- Airspace: sector floors/ceilings (`airspaceConflict.ts`).
- Siteguide markings: no-fly, no-landing, landing zones, power lines; Vicmap power lines.
- Flight History IGC files (`/xc/flights`): to calibrate the model against real flights.

## Still needed

1. **Glider polar** (sink at speed), 3 points to start. Placeholder defaults:
   - PG (EN-B): min sink ~1.0 m/s @ 30 km/h; trim 37 km/h @ 1.1 m/s (L/D ~9);
     full bar 50 km/h @ 2.0 m/s.
   - HG (intermediate kingpost/topless): min sink ~0.9 m/s @ 35 km/h; best L/D ~12 @
     ~45 km/h; 70 km/h @ ~2.5 m/s. *(placeholders, to be checked)*
2. **Thermal day window**: usable from W* ≳ 1 m/s; from the hourly grid.
3. **Conditions at the pilot's position and arrival time**, not just at launch.
4. **Where landing is possible**: terrain gives height, not landability. Start with
   "anywhere except water, no-fly, (later) towns/forest"; a land-cover dataset later.
5. **Rules (from Jon's PG4 study, `Ai Coding Projects\SafaTraining\js\data\pg4.js`,
   "VMC Criteria & Airspace", Ops Manual 7.1.9):**
   - **Above 3,000 ft AMSL and above 1,000 ft AGL**: 1,500 m horizontal and 1,000 ft
     (≈300 m) vertical from cloud → ceiling = cu base − 1,000 ft.
   - **At or below 3,000 ft AMSL or 1,000 ft AGL (whichever is higher)**: clear of cloud,
     in sight of ground or water, 5 km visibility → ceiling = just below cu base.
   - Visibility 5 km below 10,000 ft AMSL.
   - **Class G (OCTA): no height limit; VMC applies.** Airspace floors usually cap first.
   - **Minimum 1,000 ft AGL over cities, towns or populous areas** (except launch and
     landing): keep glides over towns above that, or route round.
   - Within 10 NM of a controlled aerodrome, controlled-airspace rules apply.
   - **Maximum altitude: 10,000 ft AMSL (Jon, 2026-12-07).** Also the top of the wind
     data (700 hPa).
   - PG2–PG4: 25 nm from launch (see below).

## Pilot level toggle (PG2-3 | PG4-5) — suggested defaults

| Setting | PG2-3 | PG4-5 |
|---|---|---|
| Climb achieved (share of forecast W*) | 55% | 70% |
| Leave a thermal when climb drops below | 0.5 m/s | MacCready value |
| MacCready (speed to fly) | 0.5 m/s (cautious) | expected climb |
| Speed bar use | up to half bar | full polar |
| Decide to land below | 400 m AGL with no thermal in reach | 250 m AGL |
| Terrain clearance on glides | 200 m | 120 m |
| Max wind at launch / drift tolerated | lower | higher |

**Hang gliders: no toggle (Jon).** One set of values for a mid-level glider: the HG polar
above with the PG4-5 column's behaviour. The 25 nm circle still shows, as information.

## Assumptions (all adjustable later)

- **Ceiling** = lowest of: boundary-layer top; cu base − cloud clearance (1,000 ft when
  above 3,000 ft AMSL and 1,000 ft AGL, else just below base); airspace floor − 200 ft;
  10,000 ft AMSL.
- **Climb** = W* × level share − glider sink while circling (~1.1 m/s PG).
- **Thermal spacing** ≈ 2 × boundary-layer depth (deterministic first; good / likely /
  bad variants later).
- **Drift while climbing** uses the wind at the current height. On a windy day this
  is a large part of the distance.
- **Glides**: speed-to-fly from the polar + MacCready, adjusted for headwind or
  tailwind; crab angle for crosswind.
- **Flight ends** when: below the level's land-decision height with no thermal in
  reach; a ridge can't be cleared with the terrain margin; or the thermal window closes.

## Calculation

- **Max distance**: run the simulation for a fan of headings (e.g. every 10°) around
  downwind, because airspace or terrain often makes a slight angle go further. Show the
  fan / "possible reach" area on the map with the best line highlighted. A smarter
  route search that steers round airspace comes later.
- **Planned route**: simulate leg by leg through the turnpoints. Gives arrival time
  and height at each turnpoint, flags each leg as possible or not, shows the likely
  landing, and can export an XCTrack task.
- **Outputs**: distance, time, average speed; the line on the map; the profile chart
  (sawtooth over terrain, with airspace floors and ceilings drawn); a confidence rating.

## Risks

- A 9 km forecast can't see sea breezes, valley winds, convergence or ridge lift,
  which often decide real flights.
- Must be labelled clearly as **planning only**, never a promise.
- Without calibration against real IGC flights the numbers look precise but may be wrong.

## Suggested phases

1. Max distance downwind only, sawtooth profile, default PG polar, PG2-3 | PG4-5 pill,
   airspace ceiling with 200 ft buffer, from a tapped point.
2. Heading fan + possible-reach area; terrain clearance; HG polar.
3. Planned route with turnpoints + XCTrack export.
4. Per-glider settings (own polar or pick a model), good/bad-case versions,
   calibration against Flight History.

## PG2 limit (Jon, 2026-12-07)

PG2 pilots are limited to a distance from launch. With PG2-3 selected, draw that
radius round the launch and **warn** when the max-distance line or any planned
turnpoint/leg goes outside it.

**The limit is 25 nautical miles (≈ 46 km) from the place the pilot launched**, a
straight-line radius. It applies to PG2 ("Operations being limited to within 25
nautical miles of the place at which the pilot launched") and PG3 (same wording).
**PG4 and PG5 have no limit**: passing the cross-country exam for PG4 permits flights
beyond 25 nm (Jon, 2026-12-10). So:
- PG2-3: 25 nm circle + hard warning outside it.
- PG4-5: no circle, no warning.
- HG: circle + information note (unchanged).

**Corrected 2026-12-10:** this section first said PG4 also needed prior PG5 Safety
Officer approval beyond 25 nm, from the 2016 copy below. Jon: wrong; removed.
Current rule, SAFA Operations Manual V3.0 (4 Jun 2025) §6.2.9 *Cross Country (XC)
Operations* (103 MOS 5.19): no pilot beyond 25 nm of the initial launch point unless
(1) they hold a **Cross Country endorsement** for the aircraft type, or (2) it is a
training flight approved in advance by a SAFA SSO, Level 2 FI or CFI. Per-level detail
is in the Qualifications Manual (not checked). §6.2 also requires a serviceable GPS (or
equivalent) beyond 25 nm. So the limit lifts with the XC endorsement (the XC exam,
"Cross Country (HG/PG) – Navigation and Understanding Airspace", then the endorsement
application), which Jon says PG4 requires.

Source: a club copy of the SAFA Operations Manual privileges (as at 14 Oct 2016),
https://npc.tidyhq.com/public/pages/beginner-student--pg1--advanced-pg5 . Jon's PG4
notes (`Ai Coding Projects\SafaTraining`) agree on 25 nm from launch (compass needed
beyond it, Ops Manual 6.2). The 25 nm PG2-3 limit was confirmed by Jon on 2026-12-07;
the 2016 copy's PG4 wording is out of date (see the correction above).

## Planned route (Jon, 2026-12-07)

**Flow.** The tapped-point card gets a **Plan** button → choose **Max Dist | Planned**.
In Planned mode the tapped point is the launch; each further tap adds a turnpoint and
a line joins them on the map: a near-straight line of points, an out-and-return, a
closed loop or a triangle. **If the last tap is within ~30 px (on screen) of the
launch, it is the launch** and the route closes. Banner "Planning: tap to add
turnpoints" + Done / ✕ Exit while in the mode (taps don't open the card meanwhile).

**Also to handle (suggested 2026-12-07):**
- Editing: undo last, drag a point, tap a point to delete, tap a leg to insert, reverse
  direction, clear. Snap to sites / landing zones / towns so turnpoints get names.
- Live leg distance + bearing while placing; running total.
- **Direction matters**: simulate both ways round a loop/triangle and say which is
  faster (into-wind legs early, while the climbs are high).
- Per-leg wind component at the time each leg is flown; treat legs into a wind above
  ~70% of trim speed as impractical.
- Thermal window: does the whole route fit? Suggest the latest start time.
- Turnpoint cylinders (XCTrack style, default 400 m); goal cylinder or line.
- Per-leg flags: airspace floor under the ceiling (200 ft buffer), no-fly zones, water
  crossings, long unlandable stretches, outside the PG2 radius.
- Outputs per turnpoint: ETA, arrival height, reachable / marginal / no. Whole route:
  sawtooth profile across legs with turnpoints marked; distance, time, average speed;
  if it can't be completed, the likely landing and how far round.
- Triangles: FAI check (every leg ≥ 28% of total); XContest-style score (flat / FAI
  triangle / out-and-return).
- Take it flying: **XCTrack task as a QR code** to scan off the screen, plus `.xctsk`
  download and GPX/KML. Later: save per member, share link, compare with the flown IGC
  in Flight History.

## Display (Jon, 2026-12-07)

**On the map** (one new canvas layer, drawn like airspace / power lines):

| Element | Look |
|---|---|
| Launch | Green dot, white outline (distinct from green LZ polygons), launch time label |
| Landing | Red dot, white outline, time + distance label; chequered goal flag if the route completes |
| Planned track | Dashed white line through turnpoints; cylinders as thin numbered circles (TP1, TP2 …) |
| Probable path | Solid line **coloured by height above ground** (Jon: yes): green high → amber low → red near the land-decision height |
| Thermals | Small ring at each assumed thermal with the climb rate ("1.8"); a short line from entry to exit shows the drift |
| Time ticks | Hourly ticks on the path ("12:00", "13:00") |
| 25 nm limit | Dashed amber circle round the launch (PG2-3 warning; PG4-5 approval note) |
| Airspace | Only sectors that cap the path, outlined, with where they force you lower marked |
| Max Dist | Faint fan of heading lines ending in dots, shaded possible-reach area, best line bold |

Zoomed out, thermal rings become plain dots and labels hide.

**Panel** (in place of the point card): Max Dist | Planned and PG2-3 | PG4-5 pills; summary
(distance, time, average speed, landing time); warnings; **profile chart**: sawtooth height vs
distance, terrain filled underneath, airspace floors as red bands, ceiling (cu base / BL top)
dashed, turnpoints as vertical lines, launch/landing dots matching the map. Planned mode
also lists each turnpoint with ETA, arrival height and ✓ / ~ / ✗.

**Map ↔ profile link (Jon: yes).** Dragging along the profile moves a marker on the map and
the reverse, showing height, time and wind at that spot; **the map's forecast time follows
it**, so the wind and thermal layers show conditions as they'd be when the pilot gets there.

Later: good / likely / bad band; XCTrack QR button in the panel.

## Open questions

- None open (2026-12-07).

## As built (2026-12-07, dev)

**Use:** tap a point on Wind or Thermal → card → **Plan** (point tools row). The panel replaces
the card: Max Dist | Planned, PG | HG, PG2-3 | PG4-5 (PG only), ✕. Launch = the tapped point,
start = the map's time. Planned: taps add turnpoints (400 m cylinders); a tap within 30 px of the
launch, or **Back to launch**, closes the loop; Undo / Clear / Reverse / Done / Edit route. The
panel folds like the card (folded by default on phones; remembered). Each result refits the map
into the part the panel leaves clear. Drag the profile, or tap the path on the map, to move the
marker; the map's forecast time follows (nearest hour). Save (pilot login) / My plans (open,
delete) / Share link (`/sites?plan=<shareId>`, works without login) / XCTrack QR / .xctsk.

**Where:**
- Engine (pure, sync): `shared/planner/engine.ts` (+ `geo.ts`, `score.ts`, `gliders.ts` values,
  `types.ts` contract, `xctsk.ts` XCTrack v1 file + v2 QR). Tests: `npm run test:planner`,
  `npm run test:xctsk`.
- Server: `POST /api/planner/simulate` (`server/planner/simulateRoute.ts`), data in
  `server/planner/env.ts`: thermal grid (same as the map), wind corridor (Open-Meteo
  ecmwf_ifs025 on a 0.5° lattice, 10 m/100 m + 1000/925/850/700 hPa, cached 3 h per point, ~120
  locations for a cold max-mode area), z9 terrain tiles, airspace index + siteguide no-fly.
  Plans: `server/planner/plansRoute.ts`, table `flight_plans` (migration 055).
  Live env test (costs Open-Meteo calls): `npm run test:planner-env`.
- Client: `src/hooks/usePlanner.ts`, `windmap/PlannerPanel.tsx`, `PlannerProfile.tsx`,
  `plannerLayer.ts` (drawn via `zonesRef.extra`), `plannerFormat.ts`; map hooks
  `mapTapRef` / `fitBoundsRef` on MapCanvas. `plannerFixture.ts` = dev fixtures only.

**Choices made while building (Claude, within the brief):**
- Max mode fans 19 headings (downwind ±90°, every 10°), or 36 all round below 2 m/s.
- Max-mode data area: launch ±2.5° lat, ±3.5° lon. A run that reaches its edge stops there
  ("Reaches the edge of the area the planner has data for").
- Airspace caps: controlled (A/C/D/E), real R/P areas. Surface-floor sectors = no-fly
  (NOTAM-activated R areas labelled "if active, check NOTAM"). Danger areas, RMZ/TMZ/MBZ and
  siteguide notes are not caps.
- Siteguide NoFly markings are no-fly only below their top (100 m AGL in the data, e.g. the
  Flowerdale paddock "No landing or low flight"): a path above that overflies them (Jon, 2026-12-26).
- **Strong-wind warning** when the wind 100 m above launch exceeds 20 km/h (PG2-3), 30 (PG4-5),
  40 (HG): most of the distance is then drift.
- Out-and-return scored ×1.0 (XContest rule not confirmed); flat triangle ×1.2, FAI ×1.4.
- The simulate endpoint is exempt from the shared 100-POSTs/hour limit; it has its own 20/min/IP.

**Known limits / next:** not calibrated against Flight History IGCs (phase 4): distances on
strong-wind days look generous (e.g. 240+ km from Flowerdale on 8 Dec 2026, mostly drift).

## Calibration (2026-12-10, against ausrasp.com)

Jon asked for a side-by-side with ausrasp.com's Max distance (RASP/WRF, "reasonably
accurate"). 8 launches × Fri 11 / Sat 12 Dec × 11:00 / 13:00 = 32 pairs, each run 3× on
both sites: both were exactly repeatable. ausrasp's model (`viewer2/app/flight.js`):
straight downwind 5-min march, ground speed = (MacCready XC airspeed × 0.75 + RASP
BL-average wind) × band efficiency × wind gate; climb = W* − 1.1; usable while climb ≥
0.25 and working band (hglider − terrain) ≥ 300 m; stops when lift ends (no final glide).

**Before:** ours (PG4-5, best of 19 headings) averaged 226 km vs their 114; geometric ratio
2.03; 5/32 within ×1.5; 39 km/h average. Causes: climb 2 × W* × 70% − 1.1 (≈ 70% stronger
than theirs); every thermal found and centred instantly, so glides ran at ~50 km/h ground
speed (full-MacCready + tailwind); climbs to ~90% of the BL; plus a PG2-3 bug (Mt Emu 0 km:
a slow climb drifting up a windward slope "landed").

**Changes (DECISION-028):** `CORE_FACTOR` 2.0 → 1.45 (PG4-5 climb ≈ W* − 1.1);
`MIN_BAND_M` 300 (BL must be ≥ 300 m to use); `TAPER_SHARE` 0.2 → 0.3; per-level `searchS`
(PG2-3 120 s, PG4-5/HG 90 s) of drifting with no gain at each thermal, which also lowers
the MacCready speed; climbs drifting up rising ground keep their height above it.
Tried and dropped: taper 0.4 (shallow morning BLs then failed: 5–29 km from 11:00); BL-
average wind instead of wind at height (didn't reduce speed; raised distances).

**After:** PG4-5 averages 167 km (geometric ratio 1.51, 16/32 within ×1.5, 32 km/h, none
under half); PG2-3 averages 120 km (ratio 1.05). What remains is mostly not physics: ECMWF
keeps W* ~1.8 at 18:00 where RASP drops to ~1 (later end of day), ours includes the final
glide, and ours shows the best of 19 headings (ours straight downwind: 96 km vs their 114).
ausrasp is not ground truth either: the next check is Flight History IGCs.

### Thermal variation (2026-12-10, DECISION-029)

Jon: real flights are not an even sawtooth; there are small and big climbs. Each simulated
flight now draws its thermals from a seeded random sequence (seed = launch, start time,
aircraft, level, heading, day number), so the same request always gives the same plan:
- **Gap** to the next thermal: spacing × an exponential draw clipped to 0.25–3, but never
  more than 60% of the glide down to landing-decision height (low down they search close by).
- **Strength:** each thermal climbs at 0.6–1.4 × the forecast climb (triangular). Where the
  forecast says thermals work they stay usable; a weak one may be too weak to take.
- **Pilot's choice:** above 35% of the BL (and over 2 × landing-decision height) a thermal
  under 80% of the expected climb is passed up; fully picky from 80% of the BL / 4 × height.
  Launch lift is not varied.
- **Several days:** max mode flies each heading on 3 days, the best 3 headings on 9; the
  shown flight is the typical (median) of the best heading, with the range (2nd shortest to
  2nd longest) as `PlannerResult.spread`. Routes fly 9 days and show how many completed.
  ~85 flights a plan, about 1.5 s.

First try (varying W* itself, gaps capped by share of the BL) collapsed to 0.39× ausrasp:
early shallow-BL flights decked. Varying the achieved climb and capping gaps by real height
fixed it. **After:** PG4-5 152 km average vs ausrasp 114 (geometric ratio 1.33, **19/32
within ×1.5**, 1 under half); PG2-3 116 km (ratio 0.88, 19/32 within ×1.5). The panel
shows "Typical of 9 days · range …" and a plain "How it's worked out" explanation.

### Crosswind legs (2026-12-10, DECISION-030)

Jon's Flowerdale → Great Missenden → Mt Broughton task (3 pm, ~17 km/h SW wind): the plan
flew due north into Mt Broughton. Every glide pointed at TP1, but each ~14 min climb
drifted ~3 km NE: 57 min climbing drifted 16.5 km NE, 26 min gliding gained 16.1 km NW, so
the net track was north. Changes:
- **Aim upwind of the line** (route legs, `aimBrg`): pick the glide heading so that the
  glide to the next thermal (the usual spacing S) plus the drift while climbing back the
  height it loses (S ÷ still-air L/D ÷ expected climb + search time) points at the
  turnpoint. At most 60° off the direct bearing; direct once within S of the cylinder.
- **Warning** (`into-wind`): "Wind drift in the climbs is more than the glides can make up:
  can't hold the leg to …" after 5 min of gliding in a row where no heading can hold it.
- **No top-ups:** no stopping for a thermal above 55% of the BL (climbs taper out from 70%).
- **Fix:** drifting up rising ground in a climb lands (terrain) once the ground reaches the
  climb ceiling. The Mt Emu rule (keep height over a windward slope) let a pilot cross a
  2,000 m ridge at 0 m AGL.
- **Tried and dropped:** leaving climbs early on crosswind/into-wind legs (at 40/50/60% of
  the BL): every case got worse (6–19 km and down).

Synthetic 20 km leg due north (engine test 10): 11 km/h crosswind on a W* 1.8 day was 0/9
completed (10 km off the line); now 8/9, within 6 km. At ~1 m/s climbs an 18 km/h
crosswind can't be held by any heading (4.2 km of drift per 3.8 km of glide): the plan now
says so. Not yet re-checked on real forecasts (Open-Meteo daily limit hit on 10 Dec):
re-run the ausrasp comparison and the Flowerdale task.

Re-run: `npx tsx scripts/planner/calibrate.ts <overlay.json> scripts/planner/ausrasp-2026-12-11.json [pg45|pg23]`
(save `/api/weather/thermal-overlay` while it still covers the reference dates).
No towns (1,000 ft AGL rule), no landability data, no drag-to-edit turnpoints or snap-to-site
names yet, no GPX/KML export.

### Coast stops (2026-12-12)

Jon: a Flowerdale max-distance plan ended in Western Port. A flight that would end over
water (coastline mask or ground ≤ 0) is now cut back to where its path last left land
(shoreline by bisection) and lands there, with the warning "Stops at the coast: the glide
would have carried on over water". Turnpoints reached after that point revert to not
reached. Max mode ranks headings by straight distance, so headings that run out to sea now
score less. Engine test 4b.

### Airspace from the side or above (2026-12-12)

Jon: climbs stopped under a floor, but glides ran straight into sectors with lower
floors (R360 East Sale, C5) at the previous sector's height. Now nothing enters airspace
from any side. Gliding: a 3 km look-ahead along the track finds any lower floor the glide
would reach above its limit (floor − 200 ft) and the pilot loses height on the way (up to
3 m/s, big ears + bar); still too high at the boundary, they spiral down (5 m/s) first.
Climbing: a drift that would carry the pilot under a lower floor stops the climb at it.
Warning "Descends to stay under …". Engine test 2b. Prod data 12 Dec 12:00 Flowerdale:
before, a fan flight was 399 m inside R360E; after, 0 m over any floor.

### Plan pill (2026-12-12)

Jon: pressing Plan ran Max Dist straight away, with no chance to pick Planned or the time.
Now the panel opens with nothing run: choose Max Dist / Planned, PG / HG, level and ±1h,
then press **Plan max distance** (or **Plan this route**, which replaces Done while
placing the first time). After that first run, changes re-run as before. Shared plan links
run at once. State: `armed` + `go()` in `usePlanner`.

### PG2-3 | PG4 | PG5, and site-only launches (2026-12-12)

Jon: separate PG5 from PG4; PG2-4 launch only from sites, PG5 anywhere they judge safe.
- Levels are now `pg23 | pg4 | pg5 | hg`. PG4 and PG5 share pilot behaviour, the thermal seed
  of the old `pg45` and no 25 nm limit.
- Gliders by level (Jon, same day): PG2-3 low EN-B (29/1.05, 36/1.15, 48/1.9; half bar 42 km/h),
  PG4 high EN-B (30/1.0, 38/1.1, 53/2.1), PG5 EN-C/D (31/0.95, 39/1.05, 57/2.2). km/h / m/s,
  typical class figures. The 10 Dec calibration (DECISION-028) used one EN-B polar
  (30/1.0, 37/1.1, 50/2.0) for all PG: PG4/PG5 now go a little further than calibrated.
- Old saved/shared plans and old browsers say `pg45`: `normalizeLevel` reads it as PG5
  (those plans had no launch limit); they now fly the PG5 glider.
- PG2-3 / PG4: the launch must be within `LAUNCH_SITE_RADIUS_M` (2 km) of a site on the
  Flying Sites map, and the plan launches from the site's own point and name. Otherwise
  the panel says so in place of the Plan pill and nothing runs. PG5 and HG launch from
  the tapped point. The site popup has its own Plan button.
- The rule is in the browser only (the server doesn't know the site list).
- **PG2-3 land at 25 nm** (Jon, same day): a PG2-3 flight that reaches the 25 nm circle
  stops on it and spirals down there (end reason `pg-limit`, "Lands at 25 nm (PG2-3 limit)"),
  instead of flying on with a red warning. HG still only gets the 25 nm note.
