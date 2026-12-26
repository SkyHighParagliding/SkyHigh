/**
 * Flight planner: airspace ceilings and no-fly areas.
 *
 * Sources: the siteguide OpenAir airspace (getAirspaceData) and the siteguide
 * XCTrack zones (getZoneData, zoneType 'NoFly'), both already on the server.
 *
 * Which sectors count (judgement, documented in the endpoint report):
 *  - Skipped like the map (AIRSPACE_WARN_SKIP): FIR, OCA, OTHER (class F/G and
 *    siteguide LZ annotations), TIZ, GLIDING_SECTOR, WAVE_WINDOW; and anything
 *    whose ceiling is under 500 ft (ground obstacles).
 *  - Also skipped for the planner: DANGER (Q) areas, RMZ/TMZ/MBZ and WARNING.
 *    A pilot may legally fly through these (RMZ needs a radio call), so they
 *    neither cap a climb nor end a flight. The map still warns about them.
 *  - Siteguide pilot annotations that the OpenAir export files as R/P/Q
 *    ("Emergency Landing", "No Launching", "No Fly Zone", "Powerline",
 *    "Hazard Area"): ignored here; the real no-fly zones come from the zone
 *    data instead (same polygons).
 *  - Counted: controlled airspace (CTA/CTR; classes A, C, D, E — E because a
 *    glider without a transponder can't enter it) and real restricted /
 *    prohibited areas (names like "R306A …", "P…").
 *  - Floor above the surface → airspaceCap (AGL floors resolved with the
 *    ground at the point). Floor at the surface → noFly (all the way up).
 *  - Siteguide NoFly markings are drawn ground to 100 m AGL (their airupper;
 *    e.g. Flowerdale's "No landing or low flight"). They block flight only
 *    below that top, so a pilot passing higher overflies them (Jon, 2026-12-26). Restricted areas
 *    activated by NOTAM are still treated as no-fly (we can't see NOTAMs) and
 *    their name says "(if active, check NOTAM)".
 */

import { featureContains } from "../../src/lib/airspaceConflict.js";
import { getAirspaceData, getZoneData } from "../utils/siteguideZoneData.js";
import type { AirspaceCap } from "../../shared/planner/types.js";
import type { BBox } from "./windCorridor.js";

const FT = 0.3048;
const SKIP_TYPES = new Set([
  "FIR", "OCA", "OTHER", "TIZ", "GLIDING_SECTOR", "WAVE_WINDOW", // same as the map
  "DANGER", "RMZ", "TMZ", "MBZ", "WARNING",                      // planner: may be entered
]);
const ANNOTATION = /^(emergency landing|no launching|no landing|no fly zone|powerline|hazard area|landing)/i;
const CELL = 0.005; // result cache cell, ~500 m

interface Prepared {
  f: GeoJSON.Feature;
  bbox: [number, number, number, number]; // minLon, minLat, maxLon, maxLat
  floorFt: number;
  agl: boolean;
  label: string;
  kind: "cap" | "nofly";
  /** No-fly top in ft above ground (siteguide markings); undefined = no top. */
  topAglFt?: number;
}

function bboxOf(g: GeoJSON.Geometry | null): [number, number, number, number] | null {
  if (!g || (g.type !== "Polygon" && g.type !== "MultiPolygon")) return null;
  const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const poly of polys) for (const [x, y] of poly[0]) {
    if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y;
  }
  return Number.isFinite(a) ? [a, b, c, d] : null;
}

/** Sector name without its [H24]/[NOTAM]/[SEE AIP] tags (names already carry the class). */
function cleanName(p: any): string {
  return String(p.name ?? "Airspace").replace(/\s*\[[^\]]*\]/g, "").trim() || "Airspace";
}

let preparedFor: { air: unknown; zones: unknown; list: Prepared[] } | null = null;

function prepareAll(): Prepared[] {
  const air = getAirspaceData();
  const zones = getZoneData();
  if (preparedFor && preparedFor.air === air && preparedFor.zones === zones) return preparedFor.list;
  const list: Prepared[] = [];

  for (const f of air?.features ?? []) {
    const p: any = f.properties ?? {};
    const type = String(p.typeName ?? "");
    const name = String(p.name ?? "");
    if (SKIP_TYPES.has(type)) continue;
    if ((p.upperFt ?? Infinity) < 500) continue;
    if (ANNOTATION.test(name)) continue;
    const controlled = type === "CTA" || type === "CTR" || /^[ACDE]$/.test(p.icaoClass);
    const special = (type === "RESTRICTED" || type === "PROHIBITED") && /^[RP]\d/i.test(name);
    if (!controlled && !special) continue;
    const bbox = bboxOf(f.geometry);
    if (!bbox) continue;
    const floorFt = Number(p.lowerFt) || 0;
    const notam = /\[NOTAM\]/i.test(name);
    const base = cleanName(p);
    const label = floorFt > 0
      ? `${base} ${floorFt}ft${p.lowerRef === 0 ? " AGL" : ""}`
      : `${base}${notam ? " (if active, check NOTAM)" : ""}`;
    list.push({ f, bbox, floorFt, agl: p.lowerRef === 0, label, kind: floorFt > 0 ? "cap" : "nofly" });
  }

  for (const f of zones?.features ?? []) {
    const p: any = f.properties ?? {};
    if (p.zoneType !== "NoFly") continue;
    const bbox = bboxOf(f.geometry);
    if (!bbox) continue;
    const n = String(p.name ?? "").replace(/^NoFly:?\s*/i, "").trim();
    const top = Number(p.upperFt);
    const topAglFt = Number.isFinite(top) && top > 0 ? top : undefined;
    const below = topAglFt ? ` (below ${Math.round(topAglFt * FT)} m AGL)` : "";
    list.push({ f, bbox, floorFt: 0, agl: true, label: (n ? `No fly zone: ${n}` : "No fly zone") + below, kind: "nofly", topAglFt });
  }

  preparedFor = { air, zones, list };
  return list;
}

export interface AirspaceIndex {
  airspaceCap(lat: number, lon: number): AirspaceCap | null;
  /** No-fly area here at height zAmsl (omit it to ignore zone tops), or null. */
  noFly(lat: number, lon: number, zAmsl?: number): string | null;
  sectors: number;
}

/** Airspace + no-fly lookups for one area. `groundM` resolves AGL floors. */
export function buildAirspaceIndex(b: BBox, groundM: (lat: number, lon: number) => number | null): AirspaceIndex {
  const pad = 0.05;
  const local = prepareAll().filter(s =>
    s.bbox[2] >= b.lonMin - pad && s.bbox[0] <= b.lonMax + pad && s.bbox[3] >= b.latMin - pad && s.bbox[1] <= b.latMax + pad);
  const caps = local.filter(s => s.kind === "cap");
  const nofly = local.filter(s => s.kind === "nofly");

  const capCache = new Map<string, AirspaceCap | null>();
  const nfCache = new Map<string, Prepared[]>();
  const cellOf = (lat: number, lon: number) => {
    const i = Math.round(lon / CELL), j = Math.round(lat / CELL);
    return { key: `${j},${i}`, lat: j * CELL, lon: i * CELL };
  };
  const inBox = (s: Prepared, lat: number, lon: number) =>
    lon >= s.bbox[0] && lon <= s.bbox[2] && lat >= s.bbox[1] && lat <= s.bbox[3];

  return {
    sectors: local.length,
    airspaceCap(lat, lon) {
      const c = cellOf(lat, lon);
      if (capCache.has(c.key)) return capCache.get(c.key)!;
      let best: AirspaceCap | null = null;
      for (const s of caps) {
        if (!inBox(s, c.lat, c.lon) || !featureContains(s.f, c.lon, c.lat)) continue;
        const floorM = s.floorFt * FT + (s.agl ? (groundM(c.lat, c.lon) ?? 0) : 0);
        if (!best || floorM < best.floorM) best = { floorM, name: s.label };
      }
      capCache.set(c.key, best);
      return best;
    },
    noFly(lat, lon, zAmsl) {
      const c = cellOf(lat, lon);
      let here = nfCache.get(c.key);
      if (!here) {
        here = nofly.filter(s => inBox(s, c.lat, c.lon) && featureContains(s.f, c.lon, c.lat));
        nfCache.set(c.key, here);
      }
      for (const s of here) {
        if (s.topAglFt != null && zAmsl != null && zAmsl >= s.topAglFt * FT + (groundM(c.lat, c.lon) ?? 0)) continue;
        return s.label;
      }
      return null;
    },
  };
}
