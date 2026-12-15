import { Router } from "express";
import { query, queryOne, execute } from "../pg.js";
import { fetchWeatherData, LIVE_WIND_VIC_URL, getScraperNextRun } from "../weather.js";
import { PORTS_VIC_STATIONS } from "../portsVic.js";
import { fetchWithRetry, degreesToDirection, isWuStationId, STATION_POSITION_OVERRIDES } from "../weather-utils.js";

/** LiveWind rows with our own position where its feed gives a wrong one, plus the
 *  stations we read from Ports Victoria (so they can still be picked in Admin). */
function fixLiveWindPositions(rows: any[]): any[] {
  if (!Array.isArray(rows)) return rows;
  const portsVic = Object.values(PORTS_VIC_STATIONS);
  return [
    ...rows.filter(r => !portsVic.some(s => s.wmoid === String(r?.wmoid))),
    ...portsVic.map(s => ({ wmoid: s.wmoid, site_name: s.name, lat: String(s.lat), lon: String(s.lon) })),
  ].map(r => {
    const fixed = r && STATION_POSITION_OVERRIDES[`livewind-${r.wmoid}`];
    return fixed ? { ...r, lat: String(fixed.lat), lon: String(fixed.lon) } : r;
  });
}
import { OPEN_METEO_URL } from "../utils/openMeteo.js";
import { getFreeFlightWxStations, getStationIdFromSlug } from "../freeflightwx.js";
import { getBomStations, getBomStationId, parseBomStationId } from "../bomWeather.js";
import { getDavisStations, getDavisStationId, parseDavisStationId } from "../davisWeather.js";
import { getWdlStations, getWdlStationId, parseWdlStationId, getWportStations, getWportStationId, parseWportStationId } from "../wdlWeather.js";
import asyncHandler from "../utils/asyncHandler.js";
import createLogger from "../utils/logger.js";
import { requireAuth } from "../middleware/auth.js";
import { getGridBounds } from "../grid/bounds.js";
import { getElevationAt as getElevationAtPoint } from "../grid/elevationPoint.js";
import { fetchFineGrid, getCachedFineGrid, clearFineGridCaches, FINE_GRID_CACHE_KEY } from "../grid/fineGrid.js";
import { fetchThermalGrid, getCachedThermalGrid, THERMAL_GRID_CACHE_KEY } from "../grid/thermalGrid.js";
import { buildSiteMeteogram } from "../grid/siteMeteogram.js";
import { fetchPointSounding } from "../grid/pointSounding.js";
import { getObservedSoundings } from "../radiosonde/index.js";
import { fetchPointWindAloft } from "../grid/pointWindAloft.js";
import { getGridFetchStatus, cancelGridFetch } from "../grid/pipeline.js";
import { extractFullWindGrid, extractThermalGrid, extractWindParticles } from "../grid/extract.js";
import { runThermalGridFetch } from "../utils/scheduledJobs.js";
import { getSiteExtendedForecast, getCachedExtendedGrid, getExtendedWindGrid } from "../extendedForecast.js";
import { fetchExtendedForecast } from "../extendedForecast.js";

const router = Router();
const log = createLogger("weather");

interface SiteRow {
  id: string;
  useLiveWeather: string;
  liveStationIdAlt: string | null;
}

interface SiteCoordRow {
  id: string;
  lat: number | null;
  lon: number | null;
}

interface WeatherForecastRow {
  siteId: string;
  forecasts: string | null;
  icon: string | null;
  windSpeed: number | null;
  windGust: number | null;
  windDirection: string | null;
  timestamp: string | null;
}

interface WeatherObservationRow {
  siteId: string;
  windSpeed: number | null;
  windGust: number | null;
  direction: string | null;
  stationName: string | null;
  stationLat: number | null;
  stationLon: number | null;
  timestamp: string | null;
}

interface WindGridRow {
  siteId: string;
  gridData: string;
  gridSize: number;
  gridSpacing: number;
  updatedAt: string;
}

interface BulkWeatherRow {
  id: string;
  useLiveWeather: string;
  liveStationIdAlt: string | null;
  forecast_siteId: string | null;
  forecast_forecasts: string | null;
  forecast_icon: string | null;
  forecast_windSpeed: number | null;
  forecast_windGust: number | null;
  forecast_direction: string | null;
  forecast_timestamp: string | null;
  observation_siteId: string | null;
  windSpeed: number | null;
  windGust: number | null;
  direction: string | null;
  stationName: string | null;
  stationLat: number | null;
  stationLon: number | null;
  timestamp: string | null;
  alt_windSpeed: number | null;
  alt_windGust: number | null;
  alt_direction: string | null;
  alt_stationName: string | null;
  alt_stationLat: number | null;
  alt_stationLon: number | null;
  alt_timestamp: string | null;
}

router.get("/scraper-schedule", (_req, res) => {
  res.json(getScraperNextRun());
});

router.get("/stations/nearby", asyncHandler(async (req, res) => {
  const _radius = Array.isArray(req.query.radius) ? req.query.radius[0] : (req.query.radius || '20');
  const { lat, lon, currentStationId } = req.query;
  if (!lat || !lon) {
    return res.status(400).json({ error: "Missing lat or lon" });
  }

  const radiusKm = parseFloat(_radius as string);
  if (!Number.isFinite(radiusKm) || radiusKm <= 0) {
    return res.status(400).json({ error: "radius must be a positive number" });
  }
  const targetLat = parseFloat(lat as string);
  const targetLon = parseFloat(lon as string);

  const getDistance = (lat1: number, lon1: number, lat2: number, lon2: number) => {
    const R = 6371;
    const dLat = (lat2 - lat1) * (Math.PI / 180);
    const dLon = (lon2 - lon1) * (Math.PI / 180);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * (Math.PI / 180)) * Math.cos(lat2 * (Math.PI / 180)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  };

  const stations = [];

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    const liveWindResponse = await fetch(LIVE_WIND_VIC_URL, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
      },
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (liveWindResponse.ok) {
      const liveWindData = fixLiveWindPositions(await liveWindResponse.json());
      for (const station of liveWindData) {
        if (station.lat && station.lon) {
          const distance = getDistance(targetLat, targetLon, parseFloat(station.lat), parseFloat(station.lon));
          if (distance <= radiusKm) {
            stations.push({
              id: `livewind-${station.wmoid}`,
              name: `${station.site_name} (Live-Wind)`,
              distanceKm: distance,
              lat: parseFloat(station.lat),
              lon: parseFloat(station.lon),
              source: 'live-wind'
            });
          }
        }
      }
    }
  } catch (e) {
    log.error("Error fetching live-wind stations:", e);
  }

  try {
    const wuApiKey = process.env.WU_API_KEY;
    if (!wuApiKey) {
      throw new Error("WU_API_KEY not configured");
    }
    const wuUrl = `https://api.weather.com/v3/location/near?geocode=${lat},${lon}&product=pws&format=json&apiKey=${wuApiKey}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    const wuResponse = await fetch(wuUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
        'Accept': 'application/json'
      },
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (wuResponse.ok) {
      const wuData = await wuResponse.json();
      if (wuData.location && wuData.location.stationId) {
        const count = wuData.location.stationId.length;
        for (let i = 0; i < count; i++) {
          if (wuData.location.distanceKm[i] <= radiusKm) {
            stations.push({
              id: wuData.location.stationId[i],
              name: `${wuData.location.stationName[i]} (WU)`,
              distanceKm: wuData.location.distanceKm[i],
              lat: wuData.location.latitude[i],
              lon: wuData.location.longitude[i],
              source: 'wu'
            });
          }
        }
      }
    }
  } catch (e) {
    log.error("Error fetching WU stations:", e);
  }

  if (currentStationId && typeof currentStationId === 'string' && !stations.find(s => s.id === currentStationId)) {
    try {
      const wuApiKey = process.env.WU_API_KEY;
      if (wuApiKey && isWuStationId(currentStationId)) {
        const obsUrl = `https://api.weather.com/v2/pws/observations/current?stationId=${currentStationId}&format=json&units=m&apiKey=${wuApiKey}`;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        const obsRes = await fetch(obsUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json' },
          signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (obsRes.ok) {
          const obsData = await obsRes.json();
          const obs = obsData?.observations?.[0];
          if (obs && obs.lat != null && obs.lon != null) {
            const distance = getDistance(targetLat, targetLon, obs.lat, obs.lon);
            stations.push({
              id: currentStationId,
              name: `${obs.neighborhood || currentStationId} (WU)`,
              distanceKm: distance,
              lat: obs.lat,
              lon: obs.lon,
              source: 'wu'
            });
          }
        }
      } else if (currentStationId.startsWith('livewind-')) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        const liveWindResponse = await fetch(LIVE_WIND_VIC_URL, {
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (liveWindResponse.ok) {
          const liveWindData = fixLiveWindPositions(await liveWindResponse.json());
          const wmoid = currentStationId.replace('livewind-', '');
          const station = liveWindData.find((s: any) => String(s.wmoid) === wmoid);
          if (station && station.lat && station.lon) {
            const distance = getDistance(targetLat, targetLon, parseFloat(station.lat), parseFloat(station.lon));
            stations.push({
              id: currentStationId,
              name: `${station.site_name} (Live-Wind)`,
              distanceKm: distance,
              lat: parseFloat(station.lat),
              lon: parseFloat(station.lon),
              source: 'live-wind'
            });
          }
        }
      } else if (currentStationId.startsWith('freeflightwx-')) {
        const ffwx = getFreeFlightWxStations().find(s => getStationIdFromSlug(s.slug) === currentStationId);
        if (ffwx) {
          const distance = (ffwx.lat != null && ffwx.lon != null) ? getDistance(targetLat, targetLon, ffwx.lat, ffwx.lon) : 0;
          stations.push({
            id: currentStationId,
            name: `${ffwx.name} (FreeFlightWx)`,
            distanceKm: distance,
            lat: ffwx.lat || targetLat,
            lon: ffwx.lon || targetLon,
            source: 'freeflightwx'
          });
        }
      } else if (currentStationId.startsWith('bom-')) {
        const parsed = parseBomStationId(currentStationId);
        if (parsed) {
          const bom = getBomStations().find(s => s.stationNum === parsed.stationNum);
          if (bom) {
            const distance = getDistance(targetLat, targetLon, bom.lat, bom.lon);
            stations.push({
              id: currentStationId,
              name: `${bom.name} (BOM)`,
              distanceKm: distance,
              lat: bom.lat,
              lon: bom.lon,
              source: 'bom'
            });
          }
        }
      } else if (currentStationId.startsWith('davis-')) {
        const parsed = parseDavisStationId(currentStationId);
        if (parsed) {
          const davis = getDavisStations().find(s => s.token.toLowerCase() === parsed.token);
          if (davis) {
            const distance = getDistance(targetLat, targetLon, davis.lat, davis.lon);
            stations.push({
              id: currentStationId,
              name: `${davis.name} (Davis)`,
              distanceKm: distance,
              lat: davis.lat,
              lon: davis.lon,
              source: 'davis'
            });
          }
        }
      } else if (currentStationId.startsWith('wdl-')) {
        const parsed = parseWdlStationId(currentStationId);
        if (parsed) {
          const wdl = getWdlStations().find(s => s.id === parsed.id);
          if (wdl) {
            const distance = getDistance(targetLat, targetLon, wdl.lat, wdl.lon);
            stations.push({
              id: currentStationId,
              name: `${wdl.name} (WDL)`,
              distanceKm: distance,
              lat: wdl.lat,
              lon: wdl.lon,
              source: 'wdl'
            });
          }
        }
      } else if (currentStationId.startsWith('wport-')) {
        const parsed = parseWportStationId(currentStationId);
        if (parsed) {
          const wport = getWportStations().find(s => s.id === parsed.id);
          if (wport) {
            const distance = getDistance(targetLat, targetLon, wport.lat, wport.lon);
            stations.push({
              id: currentStationId,
              name: `${wport.name} (Wport)`,
              distanceKm: distance,
              lat: wport.lat,
              lon: wport.lon,
              source: 'wport'
            });
          }
        }
      }
    } catch (e) {
      log.error("Error looking up current station:", e);
    }
  }

  const ffwxStations = getFreeFlightWxStations();
  for (const ffwx of ffwxStations) {
    const stationId = getStationIdFromSlug(ffwx.slug);
    if (stations.find(s => s.id === stationId)) continue;
    if (ffwx.lat != null && ffwx.lon != null) {
      const distance = getDistance(targetLat, targetLon, ffwx.lat, ffwx.lon);
      if (distance <= radiusKm) {
        stations.push({
          id: stationId,
          name: `${ffwx.name} (FreeFlightWx)`,
          distanceKm: distance,
          lat: ffwx.lat,
          lon: ffwx.lon,
          source: 'freeflightwx'
        });
      }
    }
  }

  for (const bom of getBomStations()) {
    const stationId = getBomStationId(bom);
    if (stations.find(s => s.id === stationId)) continue;
    const distance = getDistance(targetLat, targetLon, bom.lat, bom.lon);
    if (distance <= radiusKm) {
      stations.push({
        id: stationId,
        name: `${bom.name} (BOM)`,
        distanceKm: distance,
        lat: bom.lat,
        lon: bom.lon,
        source: 'bom'
      });
    }
  }

  for (const davis of getDavisStations()) {
    const stationId = getDavisStationId(davis);
    if (stations.find(s => s.id === stationId)) continue;
    const distance = getDistance(targetLat, targetLon, davis.lat, davis.lon);
    if (distance <= radiusKm) {
      stations.push({
        id: stationId,
        name: `${davis.name} (Davis)`,
        distanceKm: distance,
        lat: davis.lat,
        lon: davis.lon,
        source: 'davis'
      });
    }
  }

  for (const wdl of getWdlStations()) {
    const stationId = getWdlStationId(wdl);
    if (stations.find(s => s.id === stationId)) continue;
    const distance = getDistance(targetLat, targetLon, wdl.lat, wdl.lon);
    if (distance <= radiusKm) {
      stations.push({
        id: stationId,
        name: `${wdl.name} (WDL)`,
        distanceKm: distance,
        lat: wdl.lat,
        lon: wdl.lon,
        source: 'wdl'
      });
    }
  }

  for (const wport of getWportStations()) {
    const stationId = getWportStationId(wport);
    if (stations.find(s => s.id === stationId)) continue;
    const distance = getDistance(targetLat, targetLon, wport.lat, wport.lon);
    if (distance <= radiusKm) {
      stations.push({
        id: stationId,
        name: `${wport.name} (Wport)`,
        distanceKm: distance,
        lat: wport.lat,
        lon: wport.lon,
        source: 'wport'
      });
    }
  }

  stations.sort((a, b) => a.distanceKm - b.distanceKm);

  res.json(stations);
}));

const extendedGridHandler = asyncHandler(async (_req: any, res: any) => {
  const grid = await getCachedExtendedGrid();
  if (!grid) {
    return res.status(404).json({ error: "No extended grid data available" });
  }
  res.setHeader('Cache-Control', 'public, max-age=1800');
  res.json(grid);
});
router.get("/extended-grid", extendedGridHandler);
router.get("/extended-grid/data", extendedGridHandler);

router.get("/extended-grid/wind-overlay", asyncHandler(async (_req: any, res: any) => {
  const result = await getExtendedWindGrid();
  if (!result) {
    return res.status(404).json({ error: "No extended wind grid data available" });
  }
  res.setHeader('Cache-Control', 'public, max-age=1800');
  res.json(result);
}));

router.post("/bulk", asyncHandler(async (req, res) => {
  const { siteIds } = req.body;
  if (!Array.isArray(siteIds) || siteIds.length === 0) {
    return res.status(400).json({ error: "siteIds array required" });
  }

  const ids = siteIds.slice(0, 50);
  const results: Record<string, any> = {};
  const placeholders = ids.map((_: any, i: number) => `$${i + 1}`).join(',');

  const allWeatherData = await query<BulkWeatherRow>(`
    SELECT
      s.id, s."useLiveWeather", s."liveStationIdAlt",
      wf."siteId" as "forecast_siteId", wf.forecasts as forecast_forecasts, wf.icon as forecast_icon,
      wf."windSpeed" as "forecast_windSpeed", wf."windGust" as "forecast_windGust", wf."windDirection" as forecast_direction, wf.timestamp as forecast_timestamp,
      wo."siteId" as "observation_siteId", wo."windSpeed", wo."windGust", wo.direction, wo."stationName", wo."stationLat", wo."stationLon", wo.timestamp,
      wo_alt."windSpeed" as "alt_windSpeed", wo_alt."windGust" as "alt_windGust", wo_alt.direction as alt_direction,
      wo_alt."stationName" as "alt_stationName", wo_alt."stationLat" as "alt_stationLat", wo_alt."stationLon" as "alt_stationLon", wo_alt.timestamp as alt_timestamp
    FROM sites s
    LEFT JOIN weather_forecasts wf ON s.id = wf."siteId"
    LEFT JOIN LATERAL (
      SELECT * FROM weather_observations o2 WHERE o2."siteId" = s.id ORDER BY o2.timestamp DESC LIMIT 1
    ) wo ON true
    LEFT JOIN LATERAL (
      SELECT * FROM weather_observations o3 WHERE o3."siteId" = s.id || ':alt' ORDER BY o3.timestamp DESC LIMIT 1
    ) wo_alt ON true
    WHERE s.id IN (${placeholders})
  `, ids);

  const groupedData = new Map<string, BulkWeatherRow[]>();
  for (const row of allWeatherData) {
    if (!groupedData.has(row.id)) groupedData.set(row.id, []);
    groupedData.get(row.id)?.push(row);
  }

  const MAX_OBS_AGE = 6 * 60 * 60 * 1000;

  for (const siteId of ids) {
    const siteGroup = groupedData.get(siteId);
    const site = siteGroup?.find((item) => item.id === siteId);
    if (!site) { results[siteId] = { error: true }; continue; }

    const isLiveEnabled = site.useLiveWeather === 'true';
    const forecast = siteGroup?.find((item) => item.forecast_siteId === siteId);

    if (isLiveEnabled) {
      const observation = siteGroup?.find((item) => item.observation_siteId === siteId);
      const obsAge = observation ? Date.now() - new Date(observation.timestamp as string).getTime() : Infinity;
      if (observation && obsAge < MAX_OBS_AGE) {
        const result: any = {
          ...observation,
          type: 'live',
          forecasts: forecast?.forecast_forecasts,
          icon: forecast?.forecast_icon || 'CloudSun'
        };

        if (site.liveStationIdAlt && site.alt_windSpeed != null) {
          result.altObservation = {
            windSpeed: site.alt_windSpeed,
            windGust: site.alt_windGust,
            direction: site.alt_direction,
            stationName: site.alt_stationName,
            stationLat: site.alt_stationLat,
            stationLon: site.alt_stationLon,
            timestamp: site.alt_timestamp,
          };
        }

        results[siteId] = result;
        continue;
      }
    }

    if (forecast) {
      results[siteId] = {
        forecasts: forecast.forecast_forecasts,
        icon: forecast.forecast_icon,
        type: 'forecast',
        siteId: forecast.forecast_siteId,
        windSpeed: forecast.forecast_windSpeed,
        windGust: forecast.forecast_windGust,
        direction: forecast.forecast_direction,
        timestamp: forecast.forecast_timestamp,
      };
    } else {
      results[siteId] = { error: true };
    }
  }

  res.json(results);
}));

router.get("/grid-bounds", requireAuth, asyncHandler(async (_req, res) => {
  const bounds = await getGridBounds();
  res.json(bounds);
}));

router.post("/grid-bounds", requireAuth, asyncHandler(async (req, res) => {
  const { fineLatMin, fineLatMax, fineLonMin, fineLonMax } = req.body;

  const vals = { fineLatMin, fineLatMax, fineLonMin, fineLonMax };

  for (const [k, v] of Object.entries(vals)) {
    if (!Number.isFinite(Number(v))) {
      return res.status(400).json({ error: `${k} must be a number` });
    }
  }

  const f = { latMin: Number(fineLatMin), latMax: Number(fineLatMax), lonMin: Number(fineLonMin), lonMax: Number(fineLonMax) };

  if (f.latMin >= f.latMax) return res.status(400).json({ error: "South boundary must be less than north boundary" });
  if (f.lonMin >= f.lonMax) return res.status(400).json({ error: "West boundary must be less than east boundary" });

  const FINE_DELTA = 0.15;
  const FINE_MAX_POINTS = 10000;
  const finePts = Math.ceil((f.latMax - f.latMin) / FINE_DELTA) * Math.ceil((f.lonMax - f.lonMin) / FINE_DELTA);

  if (finePts > FINE_MAX_POINTS) {
    return res.status(400).json({ error: `Grid too large: ${finePts} points exceeds limit of ${FINE_MAX_POINTS}. Reduce the area.` });
  }

  const entries = [
    ['gridFineLatMin', f.latMin], ['gridFineLatMax', f.latMax],
    ['gridFineLonMin', f.lonMin], ['gridFineLonMax', f.lonMax],
  ] as [string, number][];

  for (const [key, value] of entries) {
    await execute(
      `INSERT INTO settings (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [key, String(value)]
    );
  }

  clearFineGridCaches();

  res.json({ success: true, finePts, bounds: f });
}));

// Public point-lookup for ground elevation (AMSL) from terrarium tiles.
// No auth required — the wind/thermal map is public.
router.get("/elevation-at", asyncHandler(async (req, res) => {
  const rawLat = parseFloat(req.query.lat as string);
  const rawLon = parseFloat(req.query.lon as string);

  if (!Number.isFinite(rawLat) || !Number.isFinite(rawLon)) {
    return res.status(400).json({ error: "lat and lon must be finite numbers" });
  }

  // Constrain to the configured grid box as an abuse guard — this endpoint
  // is not a general-purpose worldwide DEM proxy.
  const bounds = await getGridBounds();
  if (
    rawLat < bounds.fineLatMin || rawLat > bounds.fineLatMax ||
    rawLon < bounds.fineLonMin || rawLon > bounds.fineLonMax
  ) {
    return res.status(400).json({ error: "Coordinates outside configured grid bounds" });
  }

  const elevation = await getElevationAtPoint(rawLon, rawLat);

  // Terrain is static, so a real answer caches for a week. A null means a tile
  // fetch failed — that must NOT be cached, or a transient upstream blip would
  // pin "no elevation" into every client cache for seven days.
  res.setHeader(
    "Cache-Control",
    elevation !== null ? "public, max-age=604800, immutable" : "no-store",
  );
  res.json({
    lat: rawLat,
    lon: rawLon,
    elevation: elevation !== null ? Math.round(elevation) : null,
  });
}));

router.get("/thermal-overlay", asyncHandler(async (_req, res) => {
  const grid = await getCachedThermalGrid();
  if (!grid) {
    // Serve from the DB cache only — the morning download + startup catch-up keep
    // it warm. Never block a user request on a ~30s Open-Meteo fetch: warm the
    // cache in the background and fail fast so the client can retry in a moment.
    void fetchThermalGrid().catch(e => log.error("Thermal grid background warm failed:", e));
    return res.status(503).json({ error: "Thermal data temporarily unavailable" });
  }
  const result = extractThermalGrid(grid);
  if (!result) return res.status(503).json({ error: "Thermal data temporarily unavailable" });
  // no-cache (not no-store): always revalidate before reuse. The Express ETag
  // makes an unchanged payload a cheap 304, so we keep the bandwidth saving on
  // this large (~25 MB uncompressed) response. Without revalidation, a schema
  // change (e.g. new fields added in TASK-036) would be pinned into every client
  // cache for up to 30 minutes with no server-side escape hatch.
  res.setHeader('Cache-Control', 'no-cache');
  res.json(result);
}));

router.get("/:siteId", asyncHandler(async (req, res) => {
  const site = await queryOne<SiteRow>(
    `SELECT "useLiveWeather", "liveStationIdAlt" FROM sites WHERE id = $1`,
    [req.params.siteId]
  );

  const isLiveEnabled = site && site.useLiveWeather === 'true';
  const forecast = await queryOne<WeatherForecastRow>(
    `SELECT * FROM weather_forecasts WHERE "siteId" = $1`,
    [req.params.siteId]
  );

  if (isLiveEnabled) {
    const observation = await queryOne<WeatherObservationRow>(
      `SELECT * FROM weather_observations WHERE "siteId" = $1 ORDER BY timestamp DESC LIMIT 1`,
      [req.params.siteId]
    );
    const obsAge = observation ? Date.now() - new Date(observation.timestamp as string).getTime() : Infinity;
    const MAX_OBS_AGE = 6 * 60 * 60 * 1000;
    if (observation && obsAge < MAX_OBS_AGE) {
      const result: any = {
        ...observation,
        type: 'live',
        forecasts: forecast?.forecasts,
        icon: forecast?.icon || 'CloudSun'
      };

      if (site!.liveStationIdAlt) {
        const altObs = await queryOne<WeatherObservationRow>(
          `SELECT * FROM weather_observations WHERE "siteId" = $1 ORDER BY timestamp DESC LIMIT 1`,
          [`${req.params.siteId}:alt`]
        );
        if (altObs) {
          result.altObservation = {
            windSpeed: altObs.windSpeed,
            windGust: altObs.windGust,
            direction: altObs.direction,
            stationName: altObs.stationName,
            stationLat: altObs.stationLat,
            stationLon: altObs.stationLon,
            timestamp: altObs.timestamp,
          };
        }
      }

      return res.json(result);
    }
  }

  if (forecast) {
    return res.json({ ...forecast, type: 'forecast' });
  }

  res.status(404).json({ error: "No weather data found for this site" });
}));

router.get("/:siteId/wind-grid", asyncHandler(async (req, res) => {
  const site = await queryOne<SiteCoordRow>(
    `SELECT id, lat, lon FROM sites WHERE id = $1`,
    [req.params.siteId]
  );
  if (!site || !site.lat || !site.lon) {
    return res.status(404).json({ error: "Site not found or missing coordinates" });
  }

  const gridSize = parseInt(req.query.gridSize as string) || 10;
  const gridSpacing = parseFloat(req.query.gridSpacing as string) || 0.025;

  const cached = await queryOne<WindGridRow>(
    `SELECT * FROM wind_grid_data WHERE "siteId" = $1`,
    [req.params.siteId]
  );
  if (cached) {
    const age = Date.now() - new Date(cached.updatedAt).getTime();
    if (age < 30 * 60 * 1000 && cached.gridSize === gridSize && Math.abs(cached.gridSpacing - gridSpacing) < 0.001) {
      try {
        return res.json(JSON.parse(cached.gridData));
      } catch {
        // Corrupted cached data, proceed to regenerate
      }
    }
  }

  const gridBounds = await getGridBounds();
  const inFine = site.lat >= gridBounds.fineLatMin && site.lat <= gridBounds.fineLatMax && site.lon >= gridBounds.fineLonMin && site.lon <= gridBounds.fineLonMax;
  const baseGridCacheKey = inFine ? "fine_grid" : null;

  if (baseGridCacheKey) {
    const today = new Date().toISOString().split('T')[0];
    let gridCache = await queryOne<{ gridData: string }>(
      `SELECT "gridData" FROM wind_grid_data WHERE "siteId" = $1`,
      [`${baseGridCacheKey}_${today}`]
    );
    if (!gridCache) {
      const rows = await query<{ gridData: string }>(
        `SELECT "gridData" FROM wind_grid_data WHERE "siteId" ILIKE $1 ORDER BY "siteId" DESC LIMIT 1`,
        [`${baseGridCacheKey}_%`]
      );
      if (rows.length > 0) gridCache = rows[0];
    }
    if (gridCache) {
      try {
        const cachedGrid = JSON.parse(gridCache.gridData);
        const gridPoints = (cachedGrid.points || []).sort((a: any, b: any) => {
          const distA = Math.hypot(a.lat - site.lat!, a.lon - site.lon!);
          const distB = Math.hypot(b.lat - site.lat!, b.lon - site.lon!);
          return distA - distB;
        }).slice(0, gridSize * gridSize);

        if (gridPoints.length >= 10) {
          const result = {
            siteId: site.id,
            centerLat: site.lat,
            centerLon: site.lon,
            gridSize,
            gridSpacing,
            points: gridPoints,
            generatedAt: new Date().toISOString()
          };
          await execute(
            `INSERT INTO wind_grid_data ("siteId", "gridData", "gridSize", "gridSpacing", "updatedAt")
             VALUES ($1, $2, $3, $4, NOW())
             ON CONFLICT ("siteId") DO UPDATE SET "gridData" = EXCLUDED."gridData", "gridSize" = EXCLUDED."gridSize", "gridSpacing" = EXCLUDED."gridSpacing", "updatedAt" = NOW()`,
            [site.id, JSON.stringify(result), gridSize, gridSpacing]
          );
          return res.json(result);
        }
      } catch (e) {
        // Fall through to fresh fetch
      }
    }
  }

  const halfGrid = Math.floor(gridSize / 2);
  const lats: number[] = [];
  const lons: number[] = [];

  for (let row = -halfGrid; row <= halfGrid; row++) {
    for (let col = -halfGrid; col <= halfGrid; col++) {
      lats.push(parseFloat((site.lat + row * gridSpacing).toFixed(6)));
      lons.push(parseFloat((site.lon + col * gridSpacing).toFixed(6)));
    }
  }

  const latParam = lats.join(",");
  const lonParam = lons.join(",");
  const url = `${OPEN_METEO_URL}?latitude=${latParam}&longitude=${lonParam}&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&models=ecmwf_ifs025&wind_speed_unit=kn&timezone=Australia%2FMelbourne&forecast_days=1`;

  const data = await fetchWithRetry(url);
  if (!data) {
    return res.status(502).json({ error: "Failed to fetch grid data from Open-Meteo" });
  }

  const isArray = Array.isArray(data);
  const entries = isArray ? data : [data];

  const firstEntry = entries[0];
  let startIdx = 0;
  if (firstEntry?.hourly?.time) {
    const now = new Date();
    const nowLocal = new Date(now.toLocaleString('en-US', { timeZone: 'Australia/Melbourne' }));
    const currentHourStr = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}T${String(nowLocal.getHours()).padStart(2, '0')}:00`;
    const foundIdx = firstEntry.hourly.time.indexOf(currentHourStr);
    startIdx = foundIdx >= 0 ? foundIdx : 0;
  }

  const gridPoints = entries.map((entry: any, i: number) => {
    const hourly = entry.hourly;
    if (!hourly) return null;

    const hours: any[] = [];
    for (let h = 0; h < 6; h++) {
      const idx = startIdx + h;
      if (idx < hourly.time.length) {
        hours.push({
          time: hourly.time[idx],
          windSpeed: hourly.wind_speed_10m[idx],
          windDirection: hourly.wind_direction_10m[idx],
          windGust: hourly.wind_gusts_10m[idx]
        });
      }
    }

    return {
      lat: lats[i],
      lon: lons[i],
      hours
    };
  }).filter(Boolean);

  const result = {
    siteId: site.id,
    centerLat: site.lat,
    centerLon: site.lon,
    gridSize,
    gridSpacing,
    points: gridPoints,
    generatedAt: new Date().toISOString()
  };

  await execute(
    `INSERT INTO wind_grid_data ("siteId", "gridData", "gridSize", "gridSpacing", "updatedAt")
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT ("siteId") DO UPDATE SET "gridData" = EXCLUDED."gridData", "gridSize" = EXCLUDED."gridSize", "gridSpacing" = EXCLUDED."gridSpacing", "updatedAt" = NOW()`,
    [site.id, JSON.stringify(result), gridSize, gridSpacing]
  );

  res.json(result);
}));

router.get("/:siteId/wind-particles", asyncHandler(async (req, res) => {
  const site = await queryOne<SiteCoordRow>(
    `SELECT id, lat, lon FROM sites WHERE id = $1`,
    [req.params.siteId]
  );
  if (!site || !site.lat || !site.lon) {
    return res.status(404).json({ error: "Site not found or missing coordinates" });
  }

  const grid = await getCachedFineGrid();
  if (!grid) {
    // DB-only serve — never block a user request on Open-Meteo. Warm in background.
    void fetchFineGrid().catch(e => log.error("Fine grid background warm failed:", e));
    return res.status(503).json({ error: "Wind data temporarily unavailable" });
  }

  const particles = extractWindParticles(grid, site.lat, site.lon);
  if (!particles) {
    return res.status(404).json({ error: "No wind data available for this location" });
  }

  res.setHeader('Cache-Control', 'public, max-age=1800');
  res.json(particles);
}));

router.get("/wind-overlay/full", asyncHandler(async (req, res) => {
  const grid = await getCachedFineGrid();
  if (!grid) {
    // DB-only serve — never block a user request on Open-Meteo. Warm in background.
    void fetchFineGrid().catch(e => log.error("Fine grid background warm failed:", e));
    return res.status(503).json({ error: "Wind data temporarily unavailable" });
  }

  const result = extractFullWindGrid(grid);
  if (!result) {
    return res.status(503).json({ error: "Wind data temporarily unavailable" });
  }

  res.setHeader('Cache-Control', 'public, max-age=1800');
  res.json(result);
}));

router.get("/:siteId/history", asyncHandler(async (req, res) => {
  const siteId = req.params.siteId;
  const station = typeof req.query.station === 'string' ? req.query.station : null;

  const rows = await query<{ timestamp: string; windSpeed: number | null; windGust: number | null; direction: string | null }>(
    station
      ? `SELECT timestamp, "windSpeed", "windGust", direction
         FROM weather_history
         WHERE "siteId" = $1 AND ("stationName" = $2 OR "stationName" = '') AND timestamp >= NOW() - INTERVAL '6 hours'
         ORDER BY timestamp ASC`
      : `SELECT timestamp, "windSpeed", "windGust", direction
         FROM weather_history
         WHERE "siteId" = $1 AND timestamp >= NOW() - INTERVAL '6 hours'
         ORDER BY timestamp ASC`,
    station ? [siteId, station] : [siteId]
  );

  // Deduplicate by timestamp — duplicate rows create zero-width bezier segments
  // which render as vertical stubs (or loops in unpatched Catmull-Rom)
  const seen = new Set<string>();
  const dedupedRows = rows.filter(r => {
    if (seen.has(r.timestamp)) return false;
    seen.add(r.timestamp);
    return true;
  });

  const now = Date.now();

  const DIR_DEG: Record<string, number> = {
    N:0, NNE:22.5, NE:45, ENE:67.5, E:90, ESE:112.5, SE:135, SSE:157.5,
    S:180, SSW:202.5, SW:225, WSW:247.5, W:270, WNW:292.5, NW:315, NNW:337.5,
  };
  const DEG_DIR = Object.fromEntries(Object.entries(DIR_DEG).map(([k, v]) => [v, k]));

  function circularMeanDir(pts: typeof rows): string | null {
    const valid = pts.map(p => p.direction).filter((d): d is string => d != null && DIR_DEG[d] !== undefined);
    if (!valid.length) return null;
    let sinSum = 0, cosSum = 0;
    for (const d of valid) {
      const rad = (DIR_DEG[d] * Math.PI) / 180;
      sinSum += Math.sin(rad);
      cosSum += Math.cos(rad);
    }
    let deg = (Math.atan2(sinSum / valid.length, cosSum / valid.length) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    // Snap to nearest 16-point compass label
    const snapped = Math.round(deg / 22.5) * 22.5 % 360;
    return DEG_DIR[snapped] ?? null;
  }

  function aggregate(pts: typeof rows) {
    if (!pts.length) return null;
    const maxGust = Math.max(...pts.map(p => p.windGust ?? 0));
    const avgWind = Math.round(pts.reduce((s, p) => s + (p.windSpeed ?? 0), 0) / pts.length);
    return { maxGust, avgWind, avgDir: circularMeanDir(pts) };
  }

  const dayRows = await query<{ timestamp: string; windSpeed: number | null; windGust: number | null; direction: string | null }>(
    station
      ? `SELECT timestamp, "windSpeed", "windGust", direction
         FROM weather_history
         WHERE "siteId" = $1 AND ("stationName" = $2 OR "stationName" = '')
         AND timestamp >= DATE_TRUNC('day', NOW() AT TIME ZONE 'Australia/Melbourne') AT TIME ZONE 'Australia/Melbourne'
         ORDER BY timestamp ASC`
      : `SELECT timestamp, "windSpeed", "windGust", direction
         FROM weather_history
         WHERE "siteId" = $1
         AND timestamp >= DATE_TRUNC('day', NOW() AT TIME ZONE 'Australia/Melbourne') AT TIME ZONE 'Australia/Melbourne'
         ORDER BY timestamp ASC`,
    station ? [siteId, station] : [siteId]
  );

  const buckets = [
    { label: '0–15m',   pts: dedupedRows.filter(r => now - new Date(r.timestamp).getTime() < 15 * 60 * 1000) },
    { label: '15–30m',  pts: dedupedRows.filter(r => { const age = now - new Date(r.timestamp).getTime(); return age >= 15 * 60 * 1000 && age < 30 * 60 * 1000; }) },
    { label: '30–60m',  pts: dedupedRows.filter(r => { const age = now - new Date(r.timestamp).getTime(); return age >= 30 * 60 * 1000 && age < 60 * 60 * 1000; }) },
    { label: '60–120m', pts: dedupedRows.filter(r => { const age = now - new Date(r.timestamp).getTime(); return age >= 60 * 60 * 1000 && age < 120 * 60 * 1000; }) },
    { label: 'Day',     pts: dayRows },
  ].map(b => ({ label: b.label, ...aggregate(b.pts) }));

  res.setHeader('Cache-Control', 'no-cache');
  res.json({ points: dedupedRows, buckets });
}));

router.get("/:siteId/extended-forecast", asyncHandler(async (req, res) => {
  const forecast = await getSiteExtendedForecast(req.params.siteId);
  if (!forecast) {
    return res.status(404).json({ error: "No extended forecast available for this site" });
  }
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json(forecast);
}));

// Point meteogram: the same series as the site meteogram but for an arbitrary
// tapped point (lat/lon), with an optional ground elevation (m AMSL) for the
// ceiling axis. Powers the thermal map's tap-a-point → Chart popup (the launch
// is just a point). buildSiteMeteogram samples purely by lat/lon, so no site row
// is needed. Public.
router.get("/meteogram/point", asyncHandler(async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return res.status(400).json({ error: "Valid lat and lon query params are required" });
  }
  const groundRaw = Number(req.query.ground);
  const ground = Number.isFinite(groundRaw) ? groundRaw : null;

  const meteogram = await buildSiteMeteogram("point", lat, lon, ground);
  if (!meteogram) return res.status(503).json({ error: "Meteogram data temporarily unavailable" });
  res.setHeader('Cache-Control', 'no-cache');
  res.json(meteogram);
}));

// Per-point vertical sounding (pressure-level temp/dewpoint/wind/height) for the
// interactive SkewT. One Open-Meteo ecmwf_ifs025 call, cached. Public.
router.get("/sounding/point", asyncHandler(async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return res.status(400).json({ error: "Valid lat and lon query params are required" });
  }
  const sounding = await fetchPointSounding(lat, lon);
  if (!sounding) return res.status(503).json({ error: "Sounding data temporarily unavailable" });
  res.setHeader("Cache-Control", "no-cache");
  res.json(sounding);
}));

// Latest observed weather-balloon ascents (Laverton, Wagga), nearest first, with
// the forecast model's error against each. Drawn on the SkewT. Public.
router.get("/sounding/observed", asyncHandler(async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return res.status(400).json({ error: "Valid lat and lon query params are required" });
  }
  res.setHeader("Cache-Control", "public, max-age=300");
  res.json(await getObservedSoundings(lat, lon));
}));

// Wind above the surface for one tapped point (the map card's height pill: 100 m
// AGL, or 1,000–10,000 ft from the 1000/925/850/700 hPa levels).
// The map itself stays 10 m. Two Open-Meteo calls (ifs 9 km + ifs025), cached. Public.
router.get("/wind-aloft/point", asyncHandler(async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return res.status(400).json({ error: "Valid lat and lon query params are required" });
  }
  const wind = await fetchPointWindAloft(lat, lon);
  if (!wind) return res.status(503).json({ error: "Wind aloft temporarily unavailable" });
  res.setHeader("Cache-Control", "public, max-age=900");
  res.json(wind);
}));

router.post("/scrape-now", asyncHandler(async (req, res) => {
  const result = await fetchWeatherData(true);
  res.json({
    success: true,
    message: "Weather data updated successfully",
    diagnostics: result ?? null,
  });
}));

router.post("/extended-forecast/fetch-now", requireAuth, asyncHandler(async (_req, res) => {
  // Respond immediately — fetch runs in background (can take minutes)
  res.json({ success: true, message: "Extended forecast fetch started" });
  const ts = new Date().toISOString();
  try {
    await fetchExtendedForecast();
    await execute(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, ["extendedForecastLastRun", ts]);
    await execute(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, ["extendedForecastLastResult", "ok"]);
  } catch (e: any) {
    await execute(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, ["extendedForecastLastRun", ts]);
    await execute(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, ["extendedForecastLastResult", e.message || "Unknown error"]);
    log.error("Manual extended forecast fetch failed:", e);
  }
}));

/**
 * Message describing what a "Fetch Now" click actually did, so the admin panel
 * can say whether it displaced a run that was already going. Must be called
 * BEFORE the new fetch starts, while the previous run's state is still readable.
 */
function fetchNowMessage(cacheKey: string, label: string): string {
  const prev = getGridFetchStatus(cacheKey);
  if (!prev.running || prev.startedAt === null) return `${label} fetch started`;

  const mins = Math.floor((Date.now() - prev.startedAt) / 60_000);
  const age = mins > 0 ? `running for ${mins}min` : "just started";
  return `Cancelled the previous run (${age}), starting fresh`;
}

router.post("/fine-grid/fetch-now", requireAuth, asyncHandler(async (_req, res) => {
  // Capture status before starting, so the response message is accurate.
  // The fetch itself runs in the background — HTTP responds immediately.
  const message = fetchNowMessage(FINE_GRID_CACHE_KEY, "Wind grid");
  // fetchFineGrid(true) below cancels the in-flight run itself; this makes the
  // abort happen now rather than after the await chain re-enters the pipeline.
  cancelGridFetch(FINE_GRID_CACHE_KEY);

  res.json({ success: true, message });

  const ts = new Date().toISOString();
  try {
    await fetchFineGrid(true);
    await execute(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, ["fineGridLastRun", ts]);
    await execute(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, ["fineGridLastResult", "ok"]);
  } catch (e: any) {
    await execute(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, ["fineGridLastRun", ts]);
    await execute(`INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, ["fineGridLastResult", e.message || "Unknown error"]);
    log.error("Manual fine grid fetch failed:", e);
  }
}));

router.post("/thermal-grid/fetch-now", requireAuth, asyncHandler(async (_req, res) => {
  // Capture status before starting, so the response message is accurate.
  // The fetch + auto-retries run in the background — HTTP responds immediately.
  const message = fetchNowMessage(THERMAL_GRID_CACHE_KEY, "Thermal grid");
  // runThermalGridFetch reaches fetchGrid(force=true), which cancels and restarts
  // on its own; aborting here just starts the wind-down a moment sooner.
  cancelGridFetch(THERMAL_GRID_CACHE_KEY);

  res.json({ success: true, message });

  runThermalGridFetch(0).catch(e => log.error("Manual thermal grid fetch chain failed:", e));
}));

export default router;
