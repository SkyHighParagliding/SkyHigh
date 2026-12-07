/**
 * Flight planner: wind in the area a flight can reach, at any height.
 *
 * ECMWF IFS 0.25° from Open-Meteo, hourly, on a 0.5° lattice of points that
 * covers the planner's bounding box. Each point carries a vertical profile per
 * hour: 10 m AGL, 100 m AGL (ground = the point's `elevation` from the
 * response), then the 1000/925/850/700 hPa levels at their geopotential
 * heights (the only pressure levels IFS serves below 10,000 ft; see
 * server/grid/pointWindAloft.ts). Levels at or below 100 m AGL are dropped as
 * model extrapolation under the terrain (same rule as windAloft.ts).
 *
 * Points are cached for 3 h, so a second simulation in the same area costs no
 * Open-Meteo calls. One multi-location request carries up to 100 points.
 * Sampling is synchronous once loaded: bilinear between the four lattice
 * corners, linear in time, linear in height (u/v), clamped at both ends.
 */

import createLogger from "../utils/logger.js";
import { fetchWithRetry } from "../weather-utils.js";
import { OPEN_METEO_API_KEY, OPEN_METEO_URL } from "../utils/openMeteo.js";
import { isCovered, MASK_BOUNDS } from "../../shared/landMask.generated.js";

const log = createLogger("planner:wind");

export interface BBox { latMin: number; latMax: number; lonMin: number; lonMax: number }

const STEP = 0.5;
const LEVELS = [1000, 925, 850, 700] as const;
const CACHE_TTL_MS = 3 * 60 * 60 * 1000;
const CHUNK = 100;
const CACHE_MAX = 2000;

const HOURLY = [
  "wind_speed_10m", "wind_direction_10m",
  "wind_speed_100m", "wind_direction_100m",
  ...LEVELS.flatMap(p => [`wind_speed_${p}hPa`, `wind_direction_${p}hPa`, `geopotential_height_${p}hPa`]),
];

/** One hour's vertical profile at a lattice point: heights ascending, m AMSL. */
interface Profile { z: number[]; u: number[]; v: number[] }
interface PointSeries {
  lat: number;
  lon: number;
  /** Epoch seconds, hourly. */
  t0: number;
  dt: number;
  profiles: (Profile | null)[];
  fetchedAt: number;
}

const cache = new Map<string, PointSeries>();
const inFlight = new Map<string, Promise<PointSeries | null>>();

const keyOf = (lat: number, lon: number) => `${lat.toFixed(2)},${lon.toFixed(2)}`;
const snapDown = (x: number) => Math.floor(x / STEP + 1e-9) * STEP;
const snapUp = (x: number) => Math.ceil(x / STEP - 1e-9) * STEP;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Wind FROM `dir` at speed s → vector the air moves along (u east, v north). */
function toUV(s: number, dir: number): [number, number] {
  const r = (dir * Math.PI) / 180;
  return [-s * Math.sin(r), -s * Math.cos(r)];
}

function parsePoint(lat: number, lon: number, r: any): PointSeries | null {
  const h = r?.hourly;
  const time: unknown = h?.time;
  if (!Array.isArray(time) || time.length < 2) return null;
  const ground = num(r.elevation) ?? 0;
  const profiles: (Profile | null)[] = time.map((_, i) => {
    const rows: [number, number, number][] = [];
    const add = (z: number | null, s: number | null, d: number | null) => {
      if (z == null || s == null || d == null) return;
      const [u, v] = toUV(s, d);
      rows.push([z, u, v]);
    };
    add(ground + 10, num(h.wind_speed_10m?.[i]), num(h.wind_direction_10m?.[i]));
    add(ground + 100, num(h.wind_speed_100m?.[i]), num(h.wind_direction_100m?.[i]));
    for (const p of LEVELS) {
      const z = num(h[`geopotential_height_${p}hPa`]?.[i]);
      if (z == null || z <= ground + 100) continue; // under the terrain: extrapolated
      add(z, num(h[`wind_speed_${p}hPa`]?.[i]), num(h[`wind_direction_${p}hPa`]?.[i]));
    }
    if (!rows.length) return null;
    rows.sort((a, b) => a[0] - b[0]);
    return { z: rows.map(r => r[0]), u: rows.map(r => r[1]), v: rows.map(r => r[2]) };
  });
  return { lat, lon, t0: time[0] as number, dt: (time[1] as number) - (time[0] as number), profiles, fetchedAt: Date.now() };
}

async function fetchChunk(pts: { lat: number; lon: number }[]): Promise<(PointSeries | null)[]> {
  const params = new URLSearchParams({
    latitude: pts.map(p => p.lat.toFixed(2)).join(","),
    longitude: pts.map(p => p.lon.toFixed(2)).join(","),
    hourly: HOURLY.join(","),
    models: "ecmwf_ifs025",
    wind_speed_unit: "ms",
    timeformat: "unixtime",
    // past_days: a launch before 10-11 am Melbourne is "yesterday" in UTC.
    past_days: "1",
    // The endpoint accepts start times up to 4 days ahead.
    forecast_days: "4",
  });
  if (OPEN_METEO_API_KEY) params.set("apikey", OPEN_METEO_API_KEY);
  const body = await fetchWithRetry(`${OPEN_METEO_URL}?${params.toString()}`, {}, 3);
  const arr: any[] = Array.isArray(body) ? body : [body];
  return pts.map((p, i) => parsePoint(p.lat, p.lon, arr[i]));
}

/** Total Open-Meteo locations fetched by this process (for logs/tests). */
export let windLocationsFetched = 0;

/** Lattice points for a bbox, minus open-sea points with no land within 0.5°. */
export function latticeFor(b: BBox): { lat: number; lon: number }[] {
  const out: { lat: number; lon: number }[] = [];
  const inMask = (lat: number, lon: number) =>
    lon >= MASK_BOUNDS.lonMin && lon <= MASK_BOUNDS.lonMax && lat >= MASK_BOUNDS.latMin && lat <= MASK_BOUNDS.latMax;
  for (let lat = snapDown(b.latMin); lat <= snapUp(b.latMax) + 1e-9; lat += STEP) {
    for (let lon = snapDown(b.lonMin); lon <= snapUp(b.lonMax) + 1e-9; lon += STEP) {
      const la = Math.round(lat * 100) / 100, lo = Math.round(lon * 100) / 100;
      // Keep the point if any of a 5×5 sample within ±0.5° is land (or the
      // land mask doesn't cover it): every cell that touches land keeps all
      // four corners. Far-offshore points (Bass Strait) are skipped to save calls.
      let keep = false;
      for (let a = -2; a <= 2 && !keep; a++) {
        for (let c = -2; c <= 2 && !keep; c++) {
          const y = la + a * 0.25, x = lo + c * 0.25;
          if (!inMask(y, x) || isCovered(x, y)) keep = true;
        }
      }
      if (keep) out.push({ lat: la, lon: lo });
    }
  }
  return out;
}

export interface WindCorridor {
  wind(lat: number, lon: number, tMs: number, zAmsl: number): { u: number; v: number };
  /** Lattice points covering the bbox. */
  locations: number;
  /** Of those, fetched from Open-Meteo for this build (rest were cached). */
  fetched: number;
  /** Latest model hour available, epoch ms. */
  lastTimeMs: number;
}

/** Load (or reuse) the wind lattice for a bbox. Throws if nothing could be loaded. */
export async function loadWindCorridor(b: BBox): Promise<WindCorridor> {
  const pts = latticeFor(b);
  const now = Date.now();
  const series = new Map<string, PointSeries>();
  const waits: Promise<void>[] = [];
  const missing: { lat: number; lon: number }[] = [];

  for (const p of pts) {
    const k = keyOf(p.lat, p.lon);
    const hit = cache.get(k);
    if (hit && now - hit.fetchedAt < CACHE_TTL_MS) { series.set(k, hit); continue; }
    const pending = inFlight.get(k);
    if (pending) { waits.push(pending.then(s => { if (s) series.set(k, s); })); continue; }
    missing.push(p);
  }

  for (let i = 0; i < missing.length; i += CHUNK) {
    const chunk = missing.slice(i, i + CHUNK);
    const req = fetchChunk(chunk).catch(e => {
      log.warn(`wind corridor fetch failed (${chunk.length} points): ${String(e)}`);
      return chunk.map(() => null);
    });
    chunk.forEach((p, j) => {
      const k = keyOf(p.lat, p.lon);
      const one = req.then(r => r[j]);
      inFlight.set(k, one);
      waits.push(one.then(s => {
        inFlight.delete(k);
        if (!s) return;
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
        cache.set(k, s);
        series.set(k, s);
      }));
    });
  }
  await Promise.all(waits);
  if (missing.length) {
    windLocationsFetched += missing.length;
    log.info(`wind corridor: fetched ${missing.length} of ${pts.length} lattice points (${Math.ceil(missing.length / CHUNK)} request(s))`);
  }
  if (!series.size) throw new Error("No wind data available for this area");

  const all = [...series.values()];
  const lastTimeMs = Math.min(...all.map(s => (s.t0 + s.dt * (s.profiles.length - 1)) * 1000));

  const nearest = (lat: number, lon: number): PointSeries => {
    let best = all[0], bd = Infinity;
    for (const s of all) {
      const d = (s.lat - lat) ** 2 + ((s.lon - lon) * 0.8) ** 2;
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  };

  /** u/v at a point series, time (epoch s) and height. */
  const atPoint = (s: PointSeries, ts: number, z: number): [number, number] | null => {
    const fi = Math.max(0, Math.min(s.profiles.length - 1, (ts - s.t0) / s.dt));
    const i0 = Math.floor(fi), i1 = Math.min(s.profiles.length - 1, i0 + 1), f = fi - i0;
    const a = vertical(s.profiles[i0], z), c = vertical(s.profiles[i1], z);
    if (!a) return c;
    if (!c) return a;
    return [a[0] + (c[0] - a[0]) * f, a[1] + (c[1] - a[1]) * f];
  };

  return {
    locations: pts.length,
    fetched: missing.length,
    lastTimeMs,
    wind(lat, lon, tMs, zAmsl) {
      const ts = tMs / 1000;
      const la0 = snapDown(lat), lo0 = snapDown(lon);
      const fy = (lat - la0) / STEP, fx = (lon - lo0) / STEP;
      const corners: [number, number, number][] = [
        [la0, lo0, (1 - fy) * (1 - fx)],
        [la0, lo0 + STEP, (1 - fy) * fx],
        [la0 + STEP, lo0, fy * (1 - fx)],
        [la0 + STEP, lo0 + STEP, fy * fx],
      ];
      let u = 0, v = 0, w = 0;
      for (const [la, lo, wt] of corners) {
        const s = series.get(keyOf(la, lo));
        if (!s || wt <= 0) continue;
        const r = atPoint(s, ts, zAmsl);
        if (!r) continue;
        u += r[0] * wt; v += r[1] * wt; w += wt;
      }
      if (w > 1e-6) return { u: u / w, v: v / w };
      const r = atPoint(nearest(lat, lon), ts, zAmsl);
      return r ? { u: r[0], v: r[1] } : { u: 0, v: 0 };
    },
  };
}

function vertical(p: Profile | null, z: number): [number, number] | null {
  if (!p) return null;
  const n = p.z.length;
  if (z <= p.z[0]) return [p.u[0], p.v[0]];
  if (z >= p.z[n - 1]) return [p.u[n - 1], p.v[n - 1]];
  for (let k = 1; k < n; k++) {
    if (z <= p.z[k]) {
      const g = (z - p.z[k - 1]) / (p.z[k] - p.z[k - 1]);
      return [p.u[k - 1] + (p.u[k] - p.u[k - 1]) * g, p.v[k - 1] + (p.v[k] - p.v[k - 1]) * g];
    }
  }
  return [p.u[n - 1], p.v[n - 1]];
}
