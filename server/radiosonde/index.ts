// Observed weather-balloon (radiosonde) ascents for the SkewT.
//
// The Bureau releases balloons at Laverton (twice a day, ~23:15Z and ~11:15Z)
// and Wagga Wagga (~23:15Z). We fetch the decoded ascent from the University of
// Wyoming sounding service (free, near-real-time; Windy's download link is
// Windy's own site and not ours to automate), thin it, and store it. At fetch
// time we also compare it with the forecast model (Open-Meteo ecmwf_ifs025, the
// same model the SkewT plots) at the balloon's place and hour, and store the
// difference per level — the "model check" pilots see under the SkewT.
//
// Polling is hourly and only asks for ascents we don't have yet, so it's a
// handful of small requests a day.

import createLogger from "../utils/logger.js";
import { query, execute } from "../pg.js";
import { fetchPointSounding } from "../grid/pointSounding.js";
import { toMelbourneLocal } from "../grid/time.js";
import type { BiasLevel, ModelBias, ObsLevel, ObservedSounding, ObservedSoundingsResponse } from "../../shared/radiosonde.js";
import { distanceKm, obsAt, parseUwyoCsv } from "./parse.js";

const log = createLogger("radiosonde");

export const RADIOSONDE_STATIONS = [
  { id: "94865", name: "Laverton", lat: -37.8564, lon: 144.7567 },
  { id: "94910", name: "Wagga Wagga", lat: -35.1583, lon: 147.4572 },
] as const;

const UWYO = "https://weather.uwyo.edu/wsgi/sounding";
const ATTRIBUTION = "Balloon soundings: Bureau of Meteorology, via University of Wyoming";
const SYNOPTIC_UTC_HOURS = [23, 11];   // Australian release slots (nominal 00Z/12Z, released ~45 min early)
const LOOKBACK_H = 30;                 // ascents older than this aren't fetched or served
const AVAILABLE_AFTER_MIN = 45;        // don't ask before the balloon has had time to fly
const MISS_RETRY_MS = 3 * 3600_000;    // a "not there yet" is re-asked after this
const ATTEMPTS = 3;                    // Wyoming often answers 503 "too busy"
const BIAS_LEVELS = [925, 850, 700, 500];
const HEADERS = { "User-Agent": "SkyHigh paragliding club SkewT (hourly radiosonde fetch)" };

const misses = new Map<string, number>(); // `${station}|${slotIso}` → when it last failed

async function fetchText(url: string): Promise<{ status: number; body: string } | null> {
  for (let i = 0; i < ATTEMPTS; i++) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(40_000) });
      const body = await res.text();
      if (res.status === 503) { await new Promise(r => setTimeout(r, 10_000 * (i + 1))); continue; }
      return { status: res.status, body };
    } catch (e) {
      if (i === ATTEMPTS - 1) log.warn(`fetch failed ${url}: ${String(e)}`);
    }
  }
  return null;
}

/** Synoptic slots in the look-back window that a balloon could have flown in by now. */
function candidateSlots(nowMs: number): Date[] {
  const out: Date[] = [];
  const start = new Date(nowMs - LOOKBACK_H * 3600_000);
  start.setUTCMinutes(0, 0, 0);
  for (let t = start.getTime(); t <= nowMs; t += 3600_000) {
    const d = new Date(t);
    if (SYNOPTIC_UTC_HOURS.includes(d.getUTCHours()) && nowMs - t >= AVAILABLE_AFTER_MIN * 60_000 + 15 * 60_000) out.push(d);
  }
  return out;
}

/** Forecast model minus observed at the standard levels the model has. */
export async function computeBias(lat: number, lon: number, obsTimeIso: string, levels: ObsLevel[]): Promise<ModelBias | null> {
  const model = await fetchPointSounding(lat, lon, 2, 2);
  if (!model) return null;
  // Compare with the model hour the balloon is mostly in (release + ~10 min, rounded).
  const hourMs = Math.round((Date.parse(obsTimeIso) + 10 * 60_000) / 3600_000) * 3600_000;
  const key = toMelbourneLocal(hourMs / 1000).slice(0, 13);
  const hour = model.hours.find(h => h.time.slice(0, 13) === key);
  if (!hour) return null;
  const out: BiasLevel[] = [];
  for (const p of BIAS_LEVELS) {
    const m = hour.levels.find(l => l.p === p);
    const ot = obsAt(levels, p, "t"), oz = obsAt(levels, p, "z");
    if (!m || ot === null || oz === null) continue;
    const otd = obsAt(levels, p, "td");
    out.push({
      p, z: Math.round(oz),
      dT: Math.round((m.t - ot) * 10) / 10,
      dTd: otd === null ? null : Math.round((m.td - otd) * 10) / 10,
    });
  }
  return out.length ? { modelTime: hour.time, model: model.source, levels: out } : null;
}

/** Fetch + store any ascents in the look-back window we don't have yet. */
export async function pollRadiosondes(nowMs = Date.now()): Promise<number> {
  const since = new Date(nowMs - (LOOKBACK_H + 2) * 3600_000).toISOString();
  const have = await query<{ station: string; obsTime: Date }>(
    `SELECT station, "obsTime" FROM radiosonde_obs WHERE "obsTime" >= $1`, [since]);
  let stored = 0;
  for (const st of RADIOSONDE_STATIONS) {
    for (const slot of candidateSlots(nowMs)) {
      // Already have a release within 2 h of this slot?
      if (have.some(h => h.station === st.id && Math.abs(new Date(h.obsTime).getTime() - slot.getTime()) < 2 * 3600_000)) continue;
      const missKey = `${st.id}|${slot.toISOString()}`;
      if (nowMs - (misses.get(missKey) ?? 0) < MISS_RETRY_MS) continue;

      const dt = slot.toISOString().slice(0, 19).replace("T", " ");
      const res = await fetchText(`${UWYO}?datetime=${encodeURIComponent(dt)}&id=${st.id}&type=TEXT:CSV`);
      const parsed = res?.status === 200 ? parseUwyoCsv(res.body) : null;
      // The service may answer with a nearby earlier ascent; only accept this slot's.
      if (!parsed || Math.abs(Date.parse(parsed.obsTime) - slot.getTime()) > 2 * 3600_000) {
        misses.set(missKey, nowMs);
        continue;
      }
      const bias = await computeBias(st.lat, st.lon, parsed.obsTime, parsed.levels).catch(() => null);
      await execute(
        `INSERT INTO radiosonde_obs (station, "obsTime", levels, bias) VALUES ($1, $2, $3, $4)
         ON CONFLICT (station, "obsTime") DO NOTHING`,
        [st.id, parsed.obsTime, JSON.stringify(parsed.levels), bias ? JSON.stringify(bias) : null]);
      misses.delete(missKey);
      stored++;
      log.info(`${st.name} ${parsed.obsTime}: ${parsed.levels.length} levels stored` +
        (bias ? `; model−obs ${bias.levels.map(b => `${b.p}hPa ${b.dT > 0 ? "+" : ""}${b.dT}°`).join(", ")}` : "; no model check"));
    }
  }
  if (stored) cache = null;
  return stored;
}

// Latest ascent per station, cached briefly (every SkewT open asks).
let cache: { at: number; rows: { station: string; obsTime: Date; levels: ObsLevel[]; bias: ModelBias | null }[] } | null = null;

export async function getObservedSoundings(lat: number, lon: number): Promise<ObservedSoundingsResponse> {
  if (!cache || Date.now() - cache.at > 5 * 60_000) {
    const since = new Date(Date.now() - LOOKBACK_H * 3600_000).toISOString();
    const rows = await query<{ station: string; obsTime: Date; levels: ObsLevel[]; bias: ModelBias | null }>(
      `SELECT DISTINCT ON (station) station, "obsTime", levels, bias FROM radiosonde_obs
        WHERE "obsTime" >= $1 ORDER BY station, "obsTime" DESC`, [since]);
    cache = { at: Date.now(), rows };
  }
  const soundings: ObservedSounding[] = cache.rows.flatMap(r => {
    const st = RADIOSONDE_STATIONS.find(s => s.id === r.station);
    if (!st) return [];
    return [{
      station: st.id, name: st.name, lat: st.lat, lon: st.lon,
      obsTime: new Date(r.obsTime).toISOString(),
      distanceKm: Math.round(distanceKm(lat, lon, st.lat, st.lon)),
      levels: r.levels, bias: r.bias,
    }];
  }).sort((a, b) => a.distanceKm - b.distanceKm);
  return { soundings, attribution: ATTRIBUTION };
}
