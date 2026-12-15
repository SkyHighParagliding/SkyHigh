/**
 * Ports Victoria wind stations, read directly from the public dashboards that
 * Ports Victoria embeds on its own weather page:
 * https://ports.vic.gov.au/boating-and-events/tides-waves-winds-weather/
 *
 * We used to get these two through LiveWind. On 15 Dec 2026 LiveWind repeated
 * one frozen reading for two hours, then dropped both stations. The station ids
 * stay `livewind-…` so the site settings and saved history carry on unchanged.
 */
import { fetchWithRetry, degreesToDirection } from "./weather-utils.js";

export interface PortsVicStation { wmoid: string; name: string; lat: number; lon: number; sourcePath: string }
export interface PortsVicReading { timestamp: string; windSpeed: number; windGust: number; direction: string }

const QUERY_URL = "https://portweather-public.omcinternational.com/api/ds/query";
const DATASOURCE_ID = 592;
/** Each poll re-reads this much, so a missed poll or an outage fills itself in. */
const LOOKBACK_MS = 12 * 3600_000;

// Keyed by site station id. Names must match the ones already in weather_history.
export const PORTS_VIC_STATIONS: Record<string, PortsVicStation> = {
  "livewind-2010": {
    wmoid: "2010", name: "Flinders West Head", lat: -38.4664, lon: 145.0541, // see STATION_POSITION_OVERRIDES
    sourcePath: "au_vic_westernport/upstream/measured/wind/_failover_wind_flinders",
  },
  "livewind-2003": {
    wmoid: "2003", name: "Point Lonsdale", lat: -38.2919, lon: 144.614,
    sourcePath: "au_vic_portphillip/upstream/measured/wind/_failover_wind_lonsdalelighthouse",
  },
};

/**
 * Readings (oldest first) from a dashboard query response. Speed, gust and
 * direction are separate series; a time missing any of them is skipped. The
 * per-series `status` is ignored: the server sends 500 alongside good data.
 */
export function parsePortsVic(json: any): PortsVicReading[] {
  const series = (ref: string) => {
    const values = json?.results?.[ref]?.frames?.[0]?.data?.values;
    const out = new Map<number, number>();
    (values?.[0] ?? []).forEach((t: unknown, i: number) => {
      const v = values[1]?.[i];
      if (typeof t === "number" && typeof v === "number" && Number.isFinite(v)) out.set(t, v);
    });
    return out;
  };
  const speed = series("speed"), gust = series("gust"), dir = series("dir");
  return [...speed.keys()]
    .filter(t => gust.has(t) && dir.has(t))
    .sort((a, b) => a - b)
    .map(t => ({
      timestamp: new Date(t).toISOString(),
      windSpeed: Math.round(speed.get(t)!),
      windGust: Math.round(gust.get(t)!),
      direction: degreesToDirection(dir.get(t)!),
    }));
}

/** The last 12 hours of readings, oldest first. Throws if there are none. */
export async function fetchPortsVicReadings(station: PortsVicStation): Promise<PortsVicReading[]> {
  const q = (refId: string, sourceProperty: string) => ({
    refId, target: refId, sourceProperty, sourcePath: station.sourcePath,
    transformerType: "MeasuredGenericPlot", qastatus: "GOOD_DATA", type: "timeseries", datasourceId: DATASOURCE_ID,
  });
  const now = Date.now();
  const json = await fetchWithRetry(QUERY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      from: new Date(now - LOOKBACK_MS).toISOString(),
      to: new Date(now).toISOString(),
      queries: [q("speed", "speed_kn"), q("gust", "gust_kn"), q("dir", "from_deg")],
    }),
  }, 3);
  const readings = parsePortsVic(json);
  if (!readings.length) throw new Error(`Ports Victoria: no readings for ${station.name}`);
  return readings;
}
