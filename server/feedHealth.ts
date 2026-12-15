/**
 * Is a live wind feed working? Pure rules, no I/O (tests: feedHealth.test.mjs).
 * Worked out from the saved readings each time, so nothing is lost on a restart.
 * Checked against 48 h of production history (15 Dec 2026): the only station
 * these flagged in the daytime was the real LiveWind freeze that morning.
 */
import { UNCHANGED_MIN_READINGS, UNCHANGED_SUSPECT_MIN } from "../shared/stations.js";

export interface FeedReading { t: number; speed: number | null; gust: number | null; dir: string | null }
/** silent = no new readings · stuck = same wind over and over · zero = dead sensor sending 0 */
export type FeedFault = "silent" | "stuck" | "zero";
export interface FeedHealth {
  /** recovering = reporting again, but not yet for RECOVER_READINGS in a row. */
  state: "ok" | "recovering" | "down";
  fault?: FeedFault;
  /** When the fault began (ms). Null when the station has never reported. */
  since?: number | null;
}
export interface FeedHours { startHour: number; endHour: number; nightIntervalMin: number }

const MIN = 60_000;
export const SILENT_MIN = 45;
/** BOM publishes half-hourly and late, so its newest reading is often 35–50 min old. */
export const SILENT_BOM_MIN = 75;
export const RECOVER_READINGS = 3;
export const ZERO_MIN = 24 * 60;
const ZERO_MIN_READINGS = 20;

const hourFmt = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", hourCycle: "h23" });
export const melbourneHour = (t: number) => Number(hourFmt.format(t)) % 24;

/** Longest normal wait for a reading that is due at time t. */
export function silentLimitMin(stationId: string, t: number, h: FeedHours): number {
  const hour = melbourneHour(t);
  // The first hour of the day still carries the overnight gap.
  const day = hour >= h.startHour + 1 && hour < h.endHour;
  if (day) return stationId.startsWith("bom-") ? SILENT_BOM_MIN : SILENT_MIN;
  return h.nightIntervalMin > 0 ? h.nightIntervalMin * 2 + 30 : 12 * 60;
}

/** Minutes of daytime polling between two times: a station asleep overnight isn't an alert. */
export function daytimeMinutes(from: number, to: number, h: FeedHours): number {
  const step = 10;
  let n = 0;
  for (let t = Math.max(from, to - 3 * 24 * 60 * MIN); t < to; t += step * MIN) {
    const hour = melbourneHour(t);
    if (hour >= h.startHour && hour < h.endHour) n += step;
  }
  return n;
}

/** `rows` oldest first, about the last 26 h for one station. */
export function checkFeed(stationId: string, rows: FeedReading[], now: number, hours: FeedHours): FeedHealth {
  if (!rows.length) return { state: "down", fault: "silent", since: null };
  const last = rows[rows.length - 1];
  if (now - last.t > silentLimitMin(stationId, now, hours) * MIN) return { state: "down", fault: "silent", since: last.t };

  /** The stuck or dead-zero run that ends at rows[end], if there is one. */
  const badRun = (end: number): FeedHealth | null => {
    const e = rows[end];
    const zero = !(Number(e.speed) > 0) && !(Number(e.gust) > 0);
    let i = end;
    while (i > 0) {
      const p = rows[i - 1];
      const same = zero
        ? !(Number(p.speed) > 0) && !(Number(p.gust) > 0)
        : p.speed === e.speed && p.gust === e.gust && p.dir === e.dir;
      if (!same) break;
      i--;
    }
    const n = end - i + 1, mins = (e.t - rows[i].t) / MIN;
    if (zero) return n >= ZERO_MIN_READINGS && mins >= ZERO_MIN ? { state: "down", fault: "zero", since: rows[i].t } : null;
    // A calm average with a gust is never called stuck.
    if (!(Number(e.speed) > 0)) return null;
    return n >= UNCHANGED_MIN_READINGS && mins >= UNCHANGED_SUSPECT_MIN ? { state: "down", fault: "stuck", since: rows[i].t } : null;
  };

  const bad = badRun(rows.length - 1);
  if (bad) return bad;

  // Working now. If it only just came back, wait for enough readings in a row.
  for (let k = 1; k < RECOVER_READINGS && k < rows.length; k++) {
    const after = rows[rows.length - k], before = rows[rows.length - k - 1];
    if (after.t - before.t > silentLimitMin(stationId, after.t, hours) * MIN) return { state: "recovering", fault: "silent", since: before.t };
    const ended = badRun(rows.length - k - 1);
    if (ended) return { ...ended, state: "recovering" };
  }
  // Too few readings in the whole window: new, or back after more than a day off.
  if (rows.length < RECOVER_READINGS) return { state: "recovering", fault: "silent", since: null };
  return { state: "ok" };
}

/** Main station unless it's down (or only just back) and the backup is working. */
export function pickFeed(main: FeedHealth, backup: FeedHealth | null): "main" | "backup" | "none" {
  if (main.state === "ok") return "main";
  if (backup && backup.state !== "down") return "backup";
  return main.state === "recovering" ? "main" : "none";
}
