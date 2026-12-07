// 100 m wind for one tapped point, for the map card's "10 m | 100 m" switch.
// The daily grid (and every arrow on the map) stays 10 m; this is fetched only
// when a pilot picks 100 m with a point tapped. Same model as the grid
// (ECMWF IFS 9 km, hourly, 7 days), one Open-Meteo REST call, cached 3 h per
// ~1 km cell.

import createLogger from "../utils/logger.js";
import { fetchWithRetry } from "../weather-utils.js";
import { OPEN_METEO_API_KEY, OPEN_METEO_URL } from "../utils/openMeteo.js";

const log = createLogger("grid:wind100");

export interface PointWind100 {
  lat: number;
  lon: number;
  /** Epoch seconds (UTC), hourly. */
  time: number[];
  /** Knots; null where the model has no value. */
  speed: (number | null)[];
  /** Degrees FROM. */
  dir: (number | null)[];
  source: "ecmwf_ifs";
}

const CACHE_TTL_MS = 3 * 60 * 60 * 1000;
const CACHE_MAX = 500;
const cache = new Map<string, { t: number; data: PointWind100 }>();

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export async function fetchPointWind100(lat: number, lon: number): Promise<PointWind100 | null> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < CACHE_TTL_MS) return hit.data;

  const params = new URLSearchParams({
    latitude: lat.toFixed(2),
    longitude: lon.toFixed(2),
    hourly: "wind_speed_100m,wind_direction_100m",
    models: "ecmwf_ifs",
    wind_speed_unit: "kn",
    timeformat: "unixtime",
    past_days: "1",
    forecast_days: "7",
  });
  if (OPEN_METEO_API_KEY) params.set("apikey", OPEN_METEO_API_KEY);

  let raw: any;
  try {
    raw = await fetchWithRetry(`${OPEN_METEO_URL}?${params.toString()}`);
  } catch (e) {
    log.warn(`100 m wind fetch failed for ${key}: ${String(e)}`);
    return null;
  }
  const h = raw?.hourly;
  if (!Array.isArray(h?.time) || !h.time.length) {
    log.warn(`100 m wind empty for ${key}`);
    return null;
  }

  const data: PointWind100 = {
    lat: Number(lat.toFixed(2)),
    lon: Number(lon.toFixed(2)),
    time: h.time,
    speed: h.time.map((_: unknown, i: number) => num(h.wind_speed_100m?.[i])),
    dir: h.time.map((_: unknown, i: number) => num(h.wind_direction_100m?.[i])),
    source: "ecmwf_ifs",
  };
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { t: Date.now(), data });
  return data;
}
