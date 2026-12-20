---
title: Flight Video Generator (Relive-style; final name TBD) — Future Option
tags: [flight-tracker, video, 3d, maps, future]
status: Planning only. Raised by Jon 2026-12-20. Nothing built; no build until Jon approves a plan.
updated: 2026-12-20
---

# Flight Video Generator (Relive-style)

"Relive" is only the reference (the Relive app turns a GPS track into a 3D flyover video). It will **not** be the name. Final name TBD.

## What Jon wants (2026-12-20)
- A Relive-style video generator for flights. No further detail yet: see questions.

## What exists today
- **3D replay plan:** `wiki/future/3d-flight-replay.md` (proposed 2026-09-19, not built): GPX/IGC upload, MapLibre 3D terrain viewer, play/chase/orbit camera. A video generator is essentially that viewer **recorded to a video file**, so build the replay first or alongside.
- **Track data:** Flight Tracker breadcrumbs with lat/lon/altitude/time (`useFlightTracker.ts`, `flightDb.ts`, `server/routes/flights.ts`); Flight History at `/xc/flights` exports IGC/GPX/KML.
- **Terrain:** terrarium DEM tiles already used in the browser (DECISION-011).
- See also `wiki/future/flight-log-plan.md` (flight log redesign, undecided).

## Questions for Jon
1. **What goes in?** Our recorded flights, uploaded IGC/GPX from varios, or both?
2. **What's in the video?** 3D flyover only, or also stats (height, climb, distance, speed), site name, club branding, photos taken during the flight (Relive places photos along the track), music?
3. **Length and format:** e.g. 30–60 s, portrait for phones/Instagram, landscape, or both?
4. **Made where?** A) in the pilot's browser (no server cost, slower phones struggle); B) on our server (headless Chromium already runs on Railway for the sizzle Docs; costs CPU time per video). B gives the same result on every phone.
5. **Shared how?** Download only, a public link page, or posted to the club's socials?
6. **Who can use it?** Members only (logged in), or anyone?
7. **Name:** suggestions welcome.

## Things to check before planning a build
- MapLibre terrain + browser video recording (`MediaRecorder` / WebCodecs) on iPhone Safari.
- Licences for any map imagery in a downloadable video (CARTO, Esri satellite, OpenTopoMap each have terms for redistribution).
- Server render time and Railway cost per video if made on the server.
