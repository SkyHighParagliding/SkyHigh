---
title: Map UI Style Guide (Wind / Thermal / Radar / Map)
tags: [maps, ui, style-guide, wind, thermal, radar, meteogram, airspace, powerlines]
status: adopted 2026-09-16 · rewritten 2026-10-04 — one component, in-card controls · updated 2026-12-07 — Map layer, Layers menu, card labels
---

# Map UI Style Guide

The single source of truth for how **every** wind / thermal / radar map looks and
behaves — site picker, site page, admin previews, embedded and fullscreen. New map
surfaces or modifications MUST follow this.

> **2026-10-04 — the model changed.** There is now **one** map component,
> `SitesWindMap` (`SitesWindMapProto`), used everywhere. The old per-site surfaces
> (`WindMapProto`/`WindMap`, `SiteThermalPanel`) and the pull-out scrubber tray
> (`WindMapScrubberTray`, `WindMapModeToggle`, `ModeSwitchPill`) are **deleted**.
> All controls live **inside the tapped-point card** (no pull-out tray, no separate
> "Key" pill). The three data layers are **Wind | Thermal | Radar** chosen by one
> segmented `LayerSelector` pill (see DECISION-016). Rules below are rewritten to match.
>
> **2026-12-07 — Map layer + Layers menu.** The pill has a 4th peer, **Map** (the base
> map with no data overlay), and a **Layers** chip beside it holds the base-map choice
> (Map | Topo | Satellite) and the on/off overlays (Stations, Airspace, Landing zones,
> Known power lines) for every layer. The base-map detail slider and town-names toggle
> are gone. DECISION-025. See rules 1, 2, 6, 11 and 14.

## Surfaces this governs
- **Site picker** (`SitesWindMap`) — Sites page: all site markers, pan/tap freely.
- **Single-site map** (`SitesWindMap` with `focusSite` + `startFullscreen`) — reached from
  the weather-card **"Map"** button; opens fullscreen, **pre-tapped at the site**, carrying
  the same Wind|Thermal|Radar pill. No separate per-site component.
- **Admin preview** (`SitesWindMap` with `focusSite`) — AdminWeather "Preview Wind Map".
- **Meteogram / SkewT / RASP** — point-modals reached from the thermal card's actions
  (`Chart` / `SkewT` / `RASP`), not separate map surfaces.
- Out of scope: the **XC map** (`XCMap`, Leaflet) — deliberately a different stack.

## The rules

### 1. One component, four layers
`SitesWindMap` is the only map component. The layers — **Map | Wind | Thermal | Radar** —
are four mutually-exclusive peers chosen by one segmented `LayerSelector` pill
(`windmap/LayerSelector.tsx`), **top-left, always visible**. The Flying Sites page always
opens on **Map** (12 Dec 2026); a map opened at a site (weather card, admin preview)
keeps the browser's last layer. Radar and Map reuse whichever
canvas is mounted and hide its data overlay (`radarEnabledRef` / `hideOverlayRef`;
DECISION-016, DECISION-025). Map shows just the base map plus the Layers overlays
(`skyhigh.mapOnly`). The **Layers** chip sits right of the pill (rule 14); on phones it
shows only its icon + count so the row clears the fullscreen button. Thermal degrades out
of the pill when `featureThermalMap` is off. `Chart` (meteogram), `SkewT` and `RASP` are
**point-modal actions in the thermal card**, not layers.

### 2. All controls live in the tapped-point card
No pull-out tray, no separate "Key" pill. Once a point is tapped, a single dark card
(top-left, under the pill) holds everything: the forecast reading, the **in-card time
scrubber**, the layer **scale/legend**, and the point actions. Map-wide choices (base map,
overlays) live in the **Layers** menu, not the card (rule 14). Before a tap: just the map + pill. The
`LayerSelector` pill is always visible; the card appears on tap and is dismissable (✕).

### 3. Readout / data card
- **Stacked** — one value per line, never a side-by-side strip. Top-left, `bg-black/75`,
  `min-w-[232px]`, with a **✕ to dismiss** (clears pin + card + crosshair — `dismissRef`/`clearPinRef`).
- **Style system (strict):** all text **10px** (9px for helper notes). `white/75` = static,
  **`sky-500` (hover `sky-400`) = tappable**. Tap-to-cycle idioms: speed units (kt→mph→kph),
  direction (compass↔degrees), the 12/24h clock. Zone dividers = `border-t border-white/10`.
- **Lines, in order:** see the table in rule 6. Map layer: "Ground X AMSL" + lat/lon (4 dp),
  then the marking / airspace lines and the point actions; no time pills, scale or legend.
- **Attribution** (last line, small `white/40`): © RainViewer (Radar), Esri (Satellite),
  OpenTopoMap (Topo), Vicmap DEECA (Known power lines on). Licence obligations: keep them.
- The point is **carried across a layer switch** (`focusSite`/`carriedGeoRef`/`setPinGeoRef`)
  so Wind↔Thermal↔Radar never needs a re-tap; a single-site map opens **pre-tapped**.

### 4. Altitudes — always AMSL (decision 8A)
Every altitude shows **" AMSL"** and is mean-sea-level. BL Top / Cu Base are AGL
in the data, so **add ground elevation**; fall back to " AGL" only until terrain
resolves. Applies to wind mode's Ground too. Values toggle m/ft via `<Altitude>`.

### 5. Airspace warning (decision 9A)
Anywhere a thermal height / cloudbase AMSL is shown, run the airspace check
(`src/lib/airspaceConflict.ts`, `/api/sites/xc/airspace`). Conflict → a red
`(Class C)` bracket after BL Top / Cu Base; tapping it outlines that sector on the
map, tap again to hide. Skips FIR/OCA/ground-obstacles.
- **Airspace on** (Layers → Airspace, `skyhigh.map.airspace`) outlines **every** sector
  on every layer (`windmap/zonesLayer.ts`, viewport-culled, fill 0.08; the tapped
  conflict draws emphasised at 0.22) **and** lists the sectors stacked under the pin in
  the card, floor first ("Class C 4500ft – 8500ft AMSL", or "No airspace overhead"), on
  all four layers. Off = no outlines and no list on Wind / Radar / Map; Thermal keeps its
  red brackets either way. Tapping a bracket toggles Airspace.

### 6. Tapped-point card — one layout for all four layers, folded by default on phones (2026-11-07, updated 2026-12-07)
Wind, Thermal, Radar and Map use the **same card, same order**; only the contents change.

| Part | Wind | Thermal | Radar | Map |
|---|---|---|---|---|
| Line 1 (time, sky) | "Sat 2:26 pm" | same | radar frame time + LIVE / FORECAST tag | Ground 430m AMSL |
| Line 2 (main reading) | Fcst 12.0 kt / SSW | strength label (its colour) or overcast | "No rain here" / "Rain ≈ x mm/hr" | lat, lon (4 dp) |
| Line 3 | Live 4 kt S (when a station is near) | BL 1900m · Cu 1200m | Observed 9 min ago / Forecast, in 20 min | — |
| Time pills | **Now** -1h +1h -1D +1D | same | play/pause, -10m, +10m, Now | none |
| Pull tab | grabber + chevron | same | same | same |
| Details (open) | Live station, distance, gust | BL Top/Cu Base + airspace class, airspace list, rain, Wind line (wind-flow toggle) | radar loop bar (sky observed, amber nowcast) | — |
| then, on all | marking labels → Vicmap power line → airspace list (Thermal: inside its details) → Ground → Scale/Chart/SkewT/RASP → legend (+ radar opacity) → attribution | | | |

- Lines 1–3 share `READOUT_FONT_PX` (15px). No "Tapped point" title.
- **Fold:** tap the tab, or swipe down/up on the card's top part. Default folded on a phone
  with the map embedded in the page (`max-width: 639px` and not fullscreen), open in
  fullscreen and on wider screens; the choice is remembered per situation
  (`skyhigh.cardOpen.compact` / `.roomy` in localStorage). Folded ≈ 134px on a 358px phone map.
- **Forecast pills:** days 1–3 step 1 h on the hourly grid (the map opens on the nearest whole hour); stepping past it switches the
  wind map to the 7-day grid (daytime every 4 h), where the small steps jump to the next
  available time and are labelled with the real gap (+4h, +12h overnight). Thermal stops at
  its 3-day end; radar returns to the 3-day grid. 7-day times read "Wed 11, 11:00 am".
- **Now pill** (first, before -1h): jumps to the forecast hour nearest the real time, from the
  7-day grid too; greyed out when already there (`forecastIsNow`).
- **Flight planner panel** (`PlannerPanel.tsx`; card's **Plan** button): takes the card's slot while planning (no other card, no site popup). Same dark card, pills like the card's, pull tab; folded = pills + summary + warning count (default on phones). Map drawing in `plannerLayer.ts`: path coloured by height AGL (green ≥1000 m → amber 500 → red ≤250), dashed white planned track + cylinders, amber dashed 25 nm circle, green launch / red landing dots with white outlines. Spec: `wiki/future/flight-planner-plan.md`.
- **Wind height pill** (`WindHeightPill.tsx`; Wind headline, and beside Thermal's Wind line):
  left **10 m** = the grid, what the map draws, default every visit. Right = "aloft", starts
  at **100 m** above ground. **Press and hold the right side 2 s**: the height pops up left of
  the finger; slide down = higher, up = lower (28 px a step), let go to set it. Steps: 100 m
  AGL, then 1,000 ft steps to 10,000 ft AMSL, or 250 m steps to 3,000 m, following the site's
  m / ft setting like every other altitude (tap any altitude to switch; the chosen height
  snaps to the nearest step). Labels as <Altitude>: 10m | 100m, 33ft | 330ft. Only heights
  ≥ 100 m above the tapped ground are offered. A short tap
  just picks the side. Aloft is fetched for the tapped point only
  (`GET /api/weather/wind-aloft/point`, server cache 3 h per 0.01° cell): 100 m from ECMWF IFS
  9 km; feet heights interpolated (u/v, linear in height, `windAloft.ts`) between 100 m AGL
  and the 1000/925/850/700 hPa levels of ECMWF IFS 0.25° at their forecast heights for that
  hour (the only levels it serves below 10,000 ft; levels under the terrain are dropped).
  "…" while loading, "—" if unavailable. The map arrows stay 10 m; live readings unchanged.
- **Marking labels** (Layers → Landing zones on): each siteguide marking under the pin, in
  its map colour, most restrictive first — No fly zone, No landing, Power line, Hazard,
  No launching, Emergency landing only, Landing zone — then its own name and siteguide
  description (2 lines, tap for all). Shapes match when the pin is inside; siteguide power
  lines within 30 px on screen, from z11. Source: `GET /api/sites/xc/zones` (siteguide
  XCTrack JSON: class + name + description), fetched once; `src/lib/siteguideMarkings.ts`.
  Labels use siteguide's own meaning: there is no "preferred / non-preferred" LZ class, and
  orange = emergencies only.
- **Vicmap power line** (Layers → Known power lines on): "Power line: 22 kV" (or "Low
  voltage"), highest voltage first, within 30 px from z12, plus "Vicmap data, not verified:
  may be incomplete or out of date".
- **Radar pills** step one RainViewer frame (labelled with the real gap); Now = newest observed frame.
- Code: all in `SitesWindMap.tsx` (`forecastSlider`, `radarPills`, `RadarTicks.tsx` — mm/hr ticks under the rain scale. `radarTimeline`, the card
  IIFE). `RadarCardControls.tsx`, `WindMapScrubberTray`, `WindMapModeToggle` and
  `ModeSwitchPill` are deleted. The only card slider left is radar opacity (`SLIDER_INPUT_CLS`).

### 7. Fullscreen == embedded (decision 6A)
Fullscreen shows the **identical chrome** — same pill, card, scrubber, legend — just larger.
Nothing is hidden in fullscreen.
- **Fullscreen/minimize toggle is top-right**; the `LayerSelector` pill + card are top-left.
- The map owns its own fullscreen overlay (`fixed inset-0 z-[10001]`), Esc, and back-button
  close. A **single-site map opens already fullscreen** (`startFullscreen`) and routes its exit
  to `onExitFullscreen` (the parent unmounts it) — there is no embedded single-site host.

### 8. Text sizes (decision 7A) — the readable scale
The thermal-panel scale, everywhere (no more 6–8px):
- Section header (e.g. "THERMAL STRENGTH", "Tapped point"): **10px**, semibold, uppercase
- Primary value / strength label: **12px** bold
- Data lines (BL Top, Cu Base, Wind, Ground, legend descriptions): **10–11px**
- Legend W* band labels: **10px**
- ✕ / info icons: **w-3.5 h-3.5**

### 9. Legend content & glyphs
Legend marks must match what the map draws:
- Cumulus: the SVG cumulus glyph (port of `traceCumulus`), not the ☁ emoji
- Overcast: grey swatch (rgb 150,154,160) · Rain: blue swatch (rgb 56,118,209)
- Overdevelopment: drawn hollow + filled triangles (not the words "hollow/solid")
- Wind-flow ON/OFF: a control inside the collapsible panel (per 1C)

### 10. Shared bits already standardised
- Admin → Forecast opacity knobs (grey overcast wash / rain wash) apply to all.
- `getAirspaceColor`, `getThermalStrength`, `effectiveWstar`, `<Altitude>`,
  `precipDescription`, `airspaceConflict` are the shared primitives — reuse, don't fork.

### 11. Base-map legibility — darken pass + town names (2026-09-19; pilot controls removed 2026-12-07)
> **2026-12-07:** the pilot slider and town-names toggle are gone (Jon always ran the slider
> full right). Detail is fixed at the **top of the admin band** (the ceiling below) and town
> names are always on. The base map is chosen in the Layers menu: **Map** (CARTO),
> **Topo** (OpenTopoMap, z17 cap, no extra labels) or **Satellite** (Esri World Imagery +
> Esri place labels + Esri roads), `skyhigh.weatherMap.baseMap`. The mechanism below is
> unchanged.

The CARTO `light_nolabels` base is near-white and the translucent heat/speed
overlay washes it out, hiding terrain the pilot uses to orientate. Two ref-driven
levers in `MapCanvas` fix this without a React re-render of the map:
- **Base-map detail slider** — after the overlay draws, the same base tiles are
  re-composited with `globalCompositeOperation = 'multiply'` at an alpha. Multiply
  leaves the near-white background (the overlay colour) ~untouched but darkens the
  base's own roads/rivers/borders back in. Do **not** "fix" wash-out by fading the
  overlay — that dims the data; darken the base instead.
- **Town names** — CARTO's transparent `light_only_labels` tiles (`L<key>` cache
  key) drawn **last, on top** of the overlay so names stay legible over the colours
  (~1 KB/tile). Never draw labels under the overlay.
- **Admin band (per map)** — the pilot's slider is a *position* 0–1; the effective
  multiply alpha is that position mapped into an admin `[floor, ceiling]` band set
  in **Admin → Forecast → "Base-map detail range"** (`windBasemapDetailFloorPct` /
  `…CeilPct`, `thermalBasemapDetailFloorPct` / `…CeilPct`; defaults 0/100 = the
  full range). Separate per map because the wind and thermal overlays bury the base
  by different amounts. Remap: `alpha = floor + position × (ceiling − floor)`,
  bounds order-safe. Lives in `SitesWindMap`; the labels toggle has no admin default
  (pure pilot preference).
- **Future option:** CARTO also offers **vector** basemaps (MapLibre GL) which could do
  the darken-roads / hide-labels restyling natively — but they need a WebGL renderer, not
  our Canvas 2D + D3 stack, so it's a rebuild, not a swap. Deferred; see
  [[future/vector-basemaps]].

### 12. Live stations overlay (2026-11-13)
- A **Stations** row in the Layers menu (rule 14; was a chip beside the pill) turns observed-wind boxes on over any layer (remembered per browser). It is not a 4th layer (DECISION-016 stands).
- Box: rounded note box reading `9 G12` in the map's speed unit, point facing **downwind**, station at the flat tail (white dot). Text never reads upside down. Fill uses the wind-particle speed colours; stale (> 90 min) = grey dashed; possibly stuck (our site stations: same windy reading for 75+ min) = amber dashed outline plus an "Unchanged" note in the card; calm/no direction = round pill.
- Map time off "now": boxes drawn at 60% and the switch says "· Observed: now".
- Tap order: site marker (12 px) → station box (6 px slop) → map pin. A station tap opens the station card in the tapped-point slot (same layout as §6) with a 6 h chart; tapping elsewhere returns the normal card.

### 13. Rain radar colours (2026-11-16)
- Radar is drawn in **our own palette**, not RainViewer's: each RainViewer pixel is decoded to dBZ with their published Universal Blue table, converted to mm/hr (Marshall-Palmer), and recoloured. RainViewer now ignores the colour scheme in the URL, so this keeps the look under our control. Code: `windmap/radarTiles.ts` (`recolourRadarTile`, `sampleRadarAt`). DECISION-024.
- Scale: log 0.1 → 100 mm/hr, ticks 0.1 / 1 / 10 / 100 (`RadarTicks.tsx`). Blue light, green steady, yellow/orange heavy, red/purple very heavy. Under 0.1 mm/hr not drawn; 0.1–0.3 fades in.
- Tiles fetched with server smoothing on (`1_0`): clean rain areas, close to Windy. Default opacity 90% (stored as `skyhigh.radarOpacity.v2`).
- While Radar is on the base map gets a light slate wash (`RADAR_BASE_DIM` in `MapCanvas.tsx`, 18%) so colour stands out; Wind and Thermal are unchanged. Town labels stay on top.
- Station boxes keep their wind colours on Radar (Jon, 16 Nov: don't mute them).
- No RainViewer nowcast: the loop says "radar forecast not available" when the feed has none.

### 14. Layers menu (2026-12-02, updated 2026-12-07)
The chip right of the layer pill (`data-layers-menu`, Layers icon + count of ticks on;
the word "Layers" hidden below `sm`). Opens a black-glass menu (`right-0` on phones so it
never overflows; closes on an outside tap). Same on every layer; all remembered per browser.
- **Base map:** Map | Topo | Satellite segmented row at the top (rule 11). Not counted.
- **Stations** (`skyhigh.stationsOverlay`, default off): live observed-wind boxes (rule 12).
- **Airspace** (`skyhigh.map.airspace`, default off): outlines + card list (rule 5).
- **Landing zones** (`skyhigh.map.landingZones`, default on): siteguide markings drawn from
  z11 (`MARKINGS_MIN_ZOOM`), coloured by kind with a dark halo — Landing green, Emergency
  orange, No landing red, No fly dark red, Power line yellow, Hazard amber, No launching
  purple (`SITEGUIDE_MARKING_COLORS` in `xcMapUtils.ts`) — plus card labels (rule 6).
- **Known power lines** (`skyhigh.map.powerlines`, default on): Vicmap Infrastructure –
  Power Line (DEECA, CC BY 4.0), every overhead LV / HV / transmission line in Victoria (no
  service or private lines; not verified). Same yellow, dark edge, HV a touch thicker than
  LV, drawn from z12 under the siteguide markings. Served as z12 tiles
  (`GET /api/sites/powerlines/:x/:y`, ~2–5 KB each, only tiles in view) and cached as
  Path2D (`windmap/powerlinesLayer.ts`). Data baked by `scripts/bake-powerlines.mjs` from a
  free Vicmap Datashare order (Shapefile, Geographicals on GDA2020, all area) into
  `server/data/vicmap_powerlines.bin`; re-order and re-bake when Vicmap updates (twice a
  year). Not from BYDA Look Up and Live (no reuse licence). Victoria only.
- "(zoom in more)" in amber when a ticked overlay is on but the map is below its zoom.

## History
The 2026-09-16 rollout (Stages 1–3b) brought AMSL/airspace readouts and the shared
pull-out-tray chrome onto the picker, the site wind map (`WindMapProto`) and the thermal
panel (`SiteThermalPanel`). Session 72 (2026-10-03) then redesigned the **picker** —
Wind|Thermal|Radar `LayerSelector`, the scrubber moved **into the card**, radar added
(DECISION-016) — which left the per-site surfaces behind on the old tray.

**Stage 4 ✅ (2026-10-04) — unified.** The site page now uses the one `SitesWindMap`
component via `focusSite` + `startFullscreen` (opens fullscreen, pre-tapped at the site).
The weather-card **"Map"** button launches it; the buried inland "Thermal" entry is gone
(thermal is a layer in the pill). `WindMapProto`/`WindMap`, `SiteThermalPanel`,
`WindMapScrubberTray`, `WindMapModeToggle` and `ModeSwitchPill` were **deleted**. The rules
above describe the unified result; this guide is now the live state, not a rollout plan.
