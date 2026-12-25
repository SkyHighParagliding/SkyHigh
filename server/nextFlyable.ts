/**
 * Home page "Next Flyable" card data: every open site's next flyable spell over
 * the next 7 days, soonest first, plus how many sites are flyable each day.
 * Built from the forecasts we already store (today hourly from weather_forecasts,
 * later days 4 a day from site_extended_forecasts) via getSiteExtendedForecast.
 * Rules: server/nextFlyableRules.ts. Cached 10 minutes; one request per page view.
 */
import { query } from "./pg.js";
import { fromZonedTime } from "date-fns-tz";
import { getSiteExtendedForecast } from "./extendedForecast.js";
import { findSpells, siteHasWindSpec, idealDirections, RAIN_MM, type ForecastSample, type Spell } from "./nextFlyableRules.js";

const TZ = "Australia/Melbourne";
const DAYS = 7;
const CACHE_MS = 10 * 60_000;
const RAIN_ICON = /Rain|Drizzle|Lightning|Snow|Storm/i;

export interface NextFlyableSite {
  id: string;
  name: string;
  idealDirs: string[];
  lat: number | null;
  lon: number | null;
  /** The site's PG rating text exactly as stored, e.g. "PG4 | PG3 Supervised requires PG5". */
  pgRating: string;
  hgOnly: boolean;
  restricted: boolean;
  spell: Spell;
}
export interface NextFlyable {
  generatedAt: string;
  days: { date: string; count: number }[];
  sites: NextFlyableSite[];
}

let cache: { at: number; data: NextFlyable } | null = null;

const melbDate = (t: number) => new Date(t).toLocaleDateString("en-CA", { timeZone: TZ });
const melbHour = (t: number) => Number(new Date(t).toLocaleString("en-AU", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" }));

/** Slot times are either UTC ISO (today, hourly) or Melbourne local "YYYY-MM-DDTHH:MM" (later days). */
function slotTime(time: string): number {
  return /Z$|[+-]\d\d:\d\d$/.test(time) ? Date.parse(time) : fromZonedTime(time, TZ).getTime();
}

export function toSamples(days: { slots: any[] }[]): ForecastSample[] {
  const out: ForecastSample[] = [];
  for (const d of days) for (const s of d.slots ?? []) {
    const t = slotTime(String(s.time));
    if (!Number.isFinite(t) || !s.windDirection) continue;
    out.push({
      t, date: melbDate(t), hour: melbHour(t),
      speed: Number(s.windSpeed) || 0, gust: Number(s.windGust) || 0, dir: String(s.windDirection),
      rain: (Number(s.precipitation) || 0) >= RAIN_MM || RAIN_ICON.test(`${s.weatherIcon ?? ""} ${s.weatherSummary ?? ""}`),
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

export async function getNextFlyable(): Promise<NextFlyable> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.data;
  const now = Date.now();
  const dates = Array.from({ length: DAYS }, (_, i) => melbDate(now + i * 86_400_000));

  const sites = await query<any>(
    `SELECT id, name, lat, lon, status, "windDir", "windSpeed", "crossLeft", "crossRight", "pgRating" FROM sites WHERE status <> 'closed' ORDER BY name`
  );
  const closures = await query<{ site_id: string; closure_date: string }>(
    `SELECT site_id, closure_date FROM site_closure_dates WHERE closure_date >= $1`, [dates[0]]
  );
  const closed = new Map<string, Set<string>>();
  for (const c of closures) {
    if (!closed.has(c.site_id)) closed.set(c.site_id, new Set());
    closed.get(c.site_id)!.add(c.closure_date);
  }

  const counts = new Map(dates.map(d => [d, 0]));
  const result: NextFlyableSite[] = [];
  await Promise.all(sites.filter(siteHasWindSpec).map(async site => {
    const fc = await getSiteExtendedForecast(site.id);
    if (!fc) return;
    const spells = findSpells(site, toSamples(fc.days), now, closed.get(site.id)).filter(s => counts.has(s.date));
    if (!spells.length) return;
    for (const d of new Set(spells.map(s => s.date))) counts.set(d, counts.get(d)! + 1);
    result.push({
      id: site.id, name: site.name, idealDirs: idealDirections(site),
      lat: site.lat == null ? null : Number(site.lat), lon: site.lon == null ? null : Number(site.lon),
      pgRating: (site.pgRating ?? "").trim(),
      hgOnly: /not suitable/i.test(site.pgRating ?? ""), restricted: site.status === "restricted",
      spell: spells[0],
    });
  }));
  // Soonest first; for the same start, the longer spell first. The card re-sorts
  // by day then distance when the browser has the pilot's location.
  result.sort((a, b) => a.spell.start - b.spell.start || b.spell.hours - a.spell.hours || a.name.localeCompare(b.name));

  const data: NextFlyable = { generatedAt: new Date(now).toISOString(), days: dates.map(date => ({ date, count: counts.get(date)! })), sites: result };
  cache = { at: now, data };
  return data;
}
