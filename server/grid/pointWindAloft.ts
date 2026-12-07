// Wind above the surface for one tapped point, for the map card's height pill
// (10 m | 100 m, press-and-hold the right side for 1,000–10,000 ft). The daily
// grid (and every arrow on the map) stays 10 m; this is fetched only when a
// pilot picks the right side with a point tapped. Cached 3 h per ~1 km cell.
//
//   100 m AGL       ECMWF IFS 9 km (same model as the grid), hourly, 7 days
//   pressure levels ECMWF IFS 0.25° — the only levels it serves below 10,000 ft
//                   are 1000, 925, 850 and 700 hPa (975/950/900/800 come back
//                   empty), each with its geopotential height (m AMSL) so the
//                   client can interpolate to any altitude.

import createLogger from "../utils/logger.js";
import { fetchWithRetry } from "../weather-utils.js";
import { OPEN_METEO_API_KEY, OPEN_METEO_URL } from "../utils/openMeteo.js";

const log = createLogger("grid:wind-aloft");

const LEVELS = [1000, 925, 850, 700] as const;

type Series = (number | null)[];
export interface PointWindAloft {
  lat: number;
  lon: number;
  /** Epoch seconds (UTC), hourly. */
  time: number[];
  /** 100 m above ground, knots / degrees FROM (ECMWF IFS 9 km). */
  speed100: Series;
  dir100: Series;
  /** Pressure levels, ECMWF IFS 0.25°, on the same time axis. z = m AMSL. */
  levels: { p: number; speed: Series; dir: Series; z: Series }[];
}

const CACHE_TTL_MS = 3 * 60 * 60 * 1000;
const CACHE_MAX = 500;
const cache = new Map<string, { t: number; data: PointWindAloft }>();

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

async function call(lat: string, lon: string, model: string, hourly: string[]): Promise<any> {
  const params = new URLSearchParams({
    latitude: lat,
    longitude: lon,
    hourly: hourly.join(","),
    models: model,
    wind_speed_unit: "kn",
    timeformat: "unixtime",
    past_days: "1",
    forecast_days: "7",
  });
  if (OPEN_METEO_API_KEY) params.set("apikey", OPEN_METEO_API_KEY);
  return fetchWithRetry(`${OPEN_METEO_URL}?${params.toString()}`);
}

export async function fetchPointWindAloft(lat: number, lon: number): Promise<PointWindAloft | null> {
  const la = lat.toFixed(2), lo = lon.toFixed(2);
  const key = `${la},${lo}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < CACHE_TTL_MS) return hit.data;

  let fine: any, coarse: any;
  try {
    [fine, coarse] = await Promise.all([
      call(la, lo, "ecmwf_ifs", ["wind_speed_100m", "wind_direction_100m"]),
      call(la, lo, "ecmwf_ifs025", LEVELS.flatMap(p => [`wind_speed_${p}hPa`, `wind_direction_${p}hPa`, `geopotential_height_${p}hPa`])),
    ]);
  } catch (e) {
    log.warn(`wind aloft fetch failed for ${key}: ${String(e)}`);
    return null;
  }
  const h = fine?.hourly;
  if (!Array.isArray(h?.time) || !h.time.length) {
    log.warn(`wind aloft empty for ${key}`);
    return null;
  }
  const time: number[] = h.time;
  // Put the 0.25° series on the 9 km time axis (both hourly, but don't assume).
  const ch = coarse?.hourly;
  const at = new Map<number, number>();
  if (Array.isArray(ch?.time)) ch.time.forEach((t: number, i: number) => at.set(t, i));
  const pick = (name: string): Series => time.map(t => {
    const i = at.get(t);
    return i === undefined ? null : num(ch[name]?.[i]);
  });

  const data: PointWindAloft = {
    lat: Number(la),
    lon: Number(lo),
    time,
    speed100: time.map((_, i) => num(h.wind_speed_100m?.[i])),
    dir100: time.map((_, i) => num(h.wind_direction_100m?.[i])),
    levels: LEVELS.map(p => ({
      p,
      speed: pick(`wind_speed_${p}hPa`),
      dir: pick(`wind_direction_${p}hPa`),
      z: pick(`geopotential_height_${p}hPa`),
    })),
  };
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { t: Date.now(), data });
  return data;
}
