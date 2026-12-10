/**
 * Flight planner: build the synchronous PlannerEnv for one request.
 *
 * Everything the simulation can touch is preloaded for a bounding box around
 * the launch (max mode: ±2.5° lat, ±3.5° lon; route mode: launch + turnpoints
 * padded 0.75°), then the engine samples it freely:
 *   thermal  — the server's cached thermal grid (same overlay as
 *              GET /api/weather/thermal-overlay), sampled with the map's own
 *              getThermalAt + effectiveWstar
 *   wind     — windCorridor.ts (Open-Meteo ECMWF IFS 0.25°, 0.5° lattice)
 *   terrain  — terrain.ts (terrarium z9 + coastline mask)
 *   airspace — airspaceIndex.ts (siteguide OpenAir + no-fly zones)
 * Contract: shared/planner/types.ts. Plan: wiki/future/flight-planner-plan.md.
 */

import { fromZonedTime } from "date-fns-tz";
import { getCachedThermalGrid } from "../grid/thermalGrid.js";
import { extractThermalGrid, type ThermalOverlay } from "../grid/extract.js";
import { getThermalAt, effectiveWstar, type ThermalGrid } from "../../src/components/windmap/thermalInterpolation.js";
import type { PlannerEnv, PlannerRequest, ThermalSample } from "../../shared/planner/types.js";
import { loadWindCorridor, type BBox } from "./windCorridor.js";
import { loadTerrain } from "./terrain.js";
import { buildAirspaceIndex } from "./airspaceIndex.js";

/** A data source is missing: the endpoint answers 503 with this message. */
export class PlannerDataError extends Error {
  status = 503;
}

export function plannerBBox(req: PlannerRequest): BBox {
  const { lat, lon } = req.launch;
  if (req.mode === "max" || !req.turnpoints?.length) {
    return { latMin: lat - 2.5, latMax: lat + 2.5, lonMin: lon - 3.5, lonMax: lon + 3.5 };
  }
  const pts = [req.launch, ...req.turnpoints];
  const lats = pts.map(p => p.lat), lons = pts.map(p => p.lon);
  return {
    latMin: Math.min(...lats) - 0.75, latMax: Math.max(...lats) + 0.75,
    lonMin: Math.min(...lons) - 0.75, lonMax: Math.max(...lons) + 0.75,
  };
}

// The overlay's times are Melbourne wall-clock strings ("2026-12-07T13:00").
// getThermalAt parses them with new Date(), which would use the server's own
// zone (UTC on Railway), so hand it a copy with absolute ISO times instead.
const absGrids = new WeakMap<ThermalOverlay, ThermalGrid>();
function absoluteGrid(o: ThermalOverlay): ThermalGrid {
  let g = absGrids.get(o);
  if (!g) {
    const times = o.times.map(t =>
      /Z$|[+-]\d\d:?\d\d$/.test(t) ? new Date(t).toISOString() : fromZonedTime(t, "Australia/Melbourne").toISOString());
    g = { ...(o as unknown as ThermalGrid), times };
    absGrids.set(o, g);
  }
  return g;
}

const melb = (ms: number) => new Date(ms).toLocaleString("en-AU", {
  timeZone: "Australia/Melbourne", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false,
});

export interface PlannerEnvStats {
  windLocations: number;
  windFetched: number;
  terrainTiles: number;
  terrainFetched: number;
  airspaceSectors: number;
  ms: number;
}

export async function buildPlannerEnv(
  req: PlannerRequest,
  /** Calibration only (scripts/planner/calibrate.ts): use this saved overlay instead of the DB cache. */
  override?: { overlay: ThermalOverlay; fetchedAt: number },
): Promise<{ env: PlannerEnv; dataNote: string; stats: PlannerEnvStats }> {
  const started = Date.now();
  const grid = override ? { fetchedAt: override.fetchedAt } : await getCachedThermalGrid();
  const overlay = override ? override.overlay : grid ? extractThermalGrid(grid as NonNullable<Awaited<ReturnType<typeof getCachedThermalGrid>>>) : null;
  if (!grid || !overlay) throw new PlannerDataError("Thermal forecast isn't available right now. Try again in a minute.");
  const tgrid = absoluteGrid(overlay);
  const tFirst = Date.parse(tgrid.times[0]);
  const tLast = Date.parse(tgrid.times[tgrid.times.length - 1]);

  const bbox = plannerBBox(req);
  const [wind, terrain] = await Promise.all([
    loadWindCorridor(bbox).catch(e => { throw new PlannerDataError(`Wind forecast isn't available right now (${e instanceof Error ? e.message : e}).`); }),
    loadTerrain(bbox),
  ]);
  const airspace = buildAirspaceIndex(bbox, terrain.groundM);

  const HOUR = 3600_000;
  const env: PlannerEnv = {
    groundM: terrain.groundM,
    isWater: terrain.isWater,
    thermal(lat, lon, t): ThermalSample | null {
      if (t < tFirst - HOUR || t > tLast + HOUR) return null;
      const v = getThermalAt(lon, lat, t, tgrid);
      if (!v) return null;
      return {
        wstar: effectiveWstar(v.wstar, v.cape),
        blhAgl: v.blh,
        cuBaseAgl: v.ccl,
        cloudLow: v.cloudLow,
        precip: v.precip,
      };
    },
    wind: wind.wind,
    airspaceCap: airspace.airspaceCap,
    noFly: airspace.noFly,
  };

  const dataNote = [
    `Thermals: ECMWF thermal grid fetched ${melb(grid.fetchedAt)} (Melbourne time)`,
    `wind: ECMWF IFS 0.25° via Open-Meteo, 10 m to 700 hPa`,
    `terrain: AWS terrain tiles (~240 m)`,
    `airspace and no-fly zones: siteguide.org.au`,
  ].join("; ") + ".";

  return {
    env,
    dataNote,
    stats: {
      windLocations: wind.locations,
      windFetched: wind.fetched,
      terrainTiles: terrain.tiles,
      terrainFetched: terrain.fetched,
      airspaceSectors: airspace.sectors,
      ms: Date.now() - started,
    },
  };
}
