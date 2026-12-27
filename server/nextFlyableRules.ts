/**
 * Home page "Next Flyable" card: which sites have a flyable spell coming up.
 * Pure (no I/O) so it can be tested. Data and caching: server/nextFlyable.ts.
 *
 * A forecast hour is flyable when the site's own wind rules (shared/windStatus.ts,
 * the same code as the weather cards) give "Good" or "Cross" and the speed is in
 * the site's range, in daylight, with no rain. Gusts never rule an hour out;
 * they only add a GUSTY flag, as on the weather cards. A spell is a run of flyable hours on one day: at least 2 hours
 * in a row where the forecast is hourly (today), or one sample where it is only
 * 7 am / 11 am / 3 pm / 7 pm (later days). Documented in
 * docs/site-logic/02-weather-flyability.md ("Next Flyable home card").
 */
import { getWindStatus, getIdealDirections } from "../shared/windStatus.js";

export interface ForecastSample {
  t: number;            // epoch ms
  date: string;         // Melbourne date YYYY-MM-DD
  hour: number;         // Melbourne hour 0-23
  speed: number;        // kn
  gust: number;         // kn
  dir: string;          // 16-point compass
  rain: boolean;
}

export interface Spell {
  date: string;
  start: number;        // epoch ms of the first flyable sample
  fromHour: number;
  toHour: number;
  startsNow: boolean;
  dir: string;          // most common direction in the spell
  speedMin: number;
  speedMax: number;
  gustMax: number;
  gusty: boolean;
  cross: boolean;
  hours: number;        // flyable samples in the spell
}

/** Daylight for spells: 6 am to 8 pm Melbourne (summer evenings fly late). */
export const DAY_FIRST_HOUR = 6;
export const DAY_LAST_HOUR = 20;
/** Rain that rules an hour out (mm in the hour), same as the phone widget. */
export const RAIN_MM = 0.2;
/** Samples closer than this are hourly data, which needs 2 hours in a row. */
const HOURLY_GAP_MS = 90 * 60_000;

export interface SampleVerdict { flyable: boolean; cross: boolean; gusty: boolean }

export function judgeSample(site: any, s: ForecastSample): SampleVerdict {
  if (s.rain || s.hour < DAY_FIRST_HOUR || s.hour > DAY_LAST_HOUR) return { flyable: false, cross: false, gusty: false };
  const st = getWindStatus(s.speed, s.dir, site, s.gust);
  // getWindStatus labels a light cross wind "Cross", which hides the speed.
  const flyable = (st.label === "Good" || st.label === "Cross") && st.speedStatus.label === "Good";
  return { flyable, cross: st.label === "Cross", gusty: flyable && st.gustStatus.label === "Caution" };
}

/** Can the site be judged at all (wind direction and speed range set)? */
export function siteHasWindSpec(site: any): boolean {
  return getWindStatus(10, "N", site).label !== "N/A";
}

function mostCommon(xs: string[]): string {
  const n = new Map<string, number>();
  for (const x of xs) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

/**
 * Every flyable spell from `now` on, in time order. `samples` must be sorted by time.
 * Samples on `closedDates` (scheduled closures) never count.
 */
export function findSpells(site: any, samples: ForecastSample[], now: number, closedDates: Set<string> = new Set()): Spell[] {
  const spells: Spell[] = [];
  let run: { s: ForecastSample; v: SampleVerdict }[] = [];
  const close = () => {
    if (!run.length) return;
    const hourly = run.length > 1 ? run[1].s.t - run[0].s.t <= HOURLY_GAP_MS : isHourlyAround(samples, run[0].s);
    if (!hourly || run.length >= 2) {
      const speeds = run.map(r => r.s.speed);
      spells.push({
        date: run[0].s.date, start: run[0].s.t,
        fromHour: run[0].s.hour, toHour: run[run.length - 1].s.hour,
        startsNow: run[0].s.t <= now,
        dir: mostCommon(run.map(r => r.s.dir)),
        speedMin: Math.round(Math.min(...speeds)), speedMax: Math.round(Math.max(...speeds)),
        gustMax: Math.round(Math.max(...run.map(r => r.s.gust))),
        gusty: run.some(r => r.v.gusty), cross: run.some(r => r.v.cross),
        hours: run.length,
      });
    }
    run = [];
  };
  for (const s of samples) {
    // The current hour still counts; anything earlier is past.
    if (s.t < now - 60 * 60_000) continue;
    const v = closedDates.has(s.date) ? { flyable: false, cross: false, gusty: false } : judgeSample(site, s);
    if (run.length && (!v.flyable || s.date !== run[0].s.date)) close();
    if (v.flyable) run.push({ s, v });
  }
  close();
  return spells;
}

function isHourlyAround(samples: ForecastSample[], s: ForecastSample): boolean {
  const i = samples.indexOf(s);
  const near = [samples[i - 1], samples[i + 1]].filter(x => x && x.date === s.date);
  return near.some(x => Math.abs(x.t - s.t) <= HOURLY_GAP_MS);
}

/** Site's ideal directions, for the arc drawn on the card's compass. */
export const idealDirections = (site: any): string[] => getIdealDirections(site);
