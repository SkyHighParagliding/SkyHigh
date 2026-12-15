/**
 * Which station each site's live wind comes from right now: the main one, or
 * its backup (liveStationIdAlt) while the main one is down. Both are polled all
 * the time, so switching back needs nothing special. Rules: feedHealth.ts.
 */
import { query, queryOne, execute } from "./pg.js";
import { checkFeed, pickFeed, daytimeMinutes, melbourneHour, type FeedHealth, type FeedHours, type FeedReading } from "./feedHealth.js";
import { DEFAULT_NIGHT_INTERVAL_MIN } from "./scraperSchedule.js";
import { maintainerRecipients } from "./utils/gridAlerts.js";
import { sendEmail } from "./utils/email.js";
import createLogger from "./utils/logger.js";

const log = createLogger("live-feeds");

export interface FeedObservation {
  stationId: string;
  windSpeed: number | null;
  windGust: number | null;
  direction: string | null;
  stationName: string | null;
  stationLat: number | null;
  stationLon: number | null;
  timestamp: string | Date;
}
export interface StationFeed { stationId: string; obs: FeedObservation | null; health: FeedHealth }
export interface SiteFeeds {
  siteId: string;
  siteName: string;
  main: StationFeed;
  backup: StationFeed | null;
  using: "main" | "backup" | "none";
}

async function feedHours(): Promise<FeedHours> {
  const rows = await query<{ key: string; value: string }>(
    "SELECT key, value FROM settings WHERE key IN ('weatherScraperStartHour', 'weatherScraperEndHour', 'weatherScraperRunContinuously', 'weatherScraperNightIntervalMin')",
  );
  const s = Object.fromEntries(rows.map(r => [r.key, r.value]));
  if (s.weatherScraperRunContinuously === "true") return { startHour: -1, endHour: 24, nightIntervalMin: 60 };
  const num = (v: string | undefined, d: number) => { const n = parseInt(v ?? "", 10); return Number.isFinite(n) ? n : d; };
  return {
    startHour: num(s.weatherScraperStartHour, 7),
    endHour: num(s.weatherScraperEndHour, 20),
    nightIntervalMin: num(s.weatherScraperNightIntervalMin, DEFAULT_NIGHT_INTERVAL_MIN),
  };
}

let cache: { at: number; feeds: Promise<Map<string, SiteFeeds>> } | null = null;

/** Every live-enabled site's feeds, by site id. Cached 30 s. */
export function getLiveFeeds(): Promise<Map<string, SiteFeeds>> {
  if (!cache || Date.now() - cache.at > 30_000) {
    const feeds = loadLiveFeeds();
    cache = { at: Date.now(), feeds };
    feeds.catch(() => { if (cache?.feeds === feeds) cache = null; });
  }
  return cache.feeds;
}

async function loadLiveFeeds(): Promise<Map<string, SiteFeeds>> {
  const [hours, sites, obsRows, hist] = await Promise.all([
    feedHours(),
    query<{ id: string; name: string; liveStationId: string; liveStationIdAlt: string | null }>(
      `SELECT id, name, "liveStationId", "liveStationIdAlt" FROM sites WHERE "useLiveWeather" = 'true' AND "liveStationId" IS NOT NULL`,
    ),
    query<Omit<FeedObservation, "stationId"> & { siteId: string }>(
      `SELECT "siteId", "windSpeed", "windGust", direction, "stationName", "stationLat", "stationLon", timestamp FROM weather_observations ORDER BY timestamp`,
    ),
    query<{ siteId: string; stationName: string; timestamp: string | Date; windSpeed: number | null; windGust: number | null; direction: string | null }>(
      `SELECT "siteId", "stationName", timestamp, "windSpeed", "windGust", direction FROM weather_history
       WHERE timestamp > NOW() - INTERVAL '26 hours' ORDER BY timestamp`,
    ),
  ]);
  const now = Date.now();
  const obsByKey = new Map(obsRows.map(o => [o.siteId, o]));
  const histByKey = new Map<string, FeedReading[]>();
  for (const h of hist) {
    const key = `${h.siteId}\u0000${h.stationName}`;
    let list = histByKey.get(key);
    if (!list) histByKey.set(key, (list = []));
    const t = new Date(h.timestamp).getTime();
    if (list.length && list[list.length - 1].t === t) continue; // the same reading saved twice
    list.push({ t, speed: h.windSpeed, gust: h.windGust, dir: h.direction });
  }
  const station = (siteId: string, stationId: string, obsKey: string): StationFeed => {
    const o = obsByKey.get(obsKey);
    if (!o) return { stationId, obs: null, health: checkFeed(stationId, [], now, hours) };
    const rows = [...(histByKey.get(`${siteId}\u0000${o.stationName ?? ""}`) ?? [])];
    // The current observation can be newer than the last saved history row.
    const t = new Date(o.timestamp).getTime();
    if (!rows.length || t > rows[rows.length - 1].t) rows.push({ t, speed: o.windSpeed, gust: o.windGust, dir: o.direction });
    const { siteId: _key, ...obs } = o;
    return { stationId, obs: { ...obs, stationId }, health: checkFeed(stationId, rows, now, hours) };
  };
  const out = new Map<string, SiteFeeds>();
  for (const s of sites) {
    const main = station(s.id, s.liveStationId, s.id);
    const backup = s.liveStationIdAlt ? station(s.id, s.liveStationIdAlt, `${s.id}:alt`) : null;
    out.set(s.id, { siteId: s.id, siteName: s.name, main, backup, using: pickFeed(main.health, backup?.health ?? null) });
  }
  return out;
}

/** The live part of a weather response, or null when no station is working. */
export function liveReading(f: SiteFeeds | undefined): Record<string, unknown> | null {
  if (!f || f.using === "none") return null;
  const shown = f.using === "main" ? f.main : f.backup;
  if (!shown?.obs) return null;
  const result: Record<string, unknown> = { siteId: f.siteId, ...shown.obs };
  if (f.using === "backup") result.mainStationDown = downInfo(f);
  else if (f.backup?.obs && f.backup.health.state !== "down") result.altObservation = f.backup.obs;
  return result;
}

/** What to tell the pilot about a main station that isn't being used. */
export function downInfo(f: SiteFeeds) {
  const { health, obs } = f.main;
  return { stationName: obs?.stationName ?? null, fault: health.fault ?? "silent", recovering: health.state === "recovering", since: health.since ? new Date(health.since).toISOString() : null };
}

// --- Email alerts: one when a station has been down 3 h of daytime, one when it's back ---

const ALERT_AFTER_MIN = 180;
const CHECK_EVERY_MS = 10 * 60_000;
const STATE_KEY = "liveFeedAlertState";
type AlertState = Record<string, { since: number; alerted: boolean }>;

const FAULT_TEXT: Record<string, string> = {
  silent: "no new readings", stuck: "stuck on one reading", zero: "sending 0 for 24 hours (dead sensor?)",
};
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const when = (t: number) => new Date(t).toLocaleString("en-AU", { timeZone: "Australia/Melbourne", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

interface StationStatus { stationId: string; name: string; health: FeedHealth; sites: string[] }

/** Pure: what to email now, and the state to keep. One station can serve several sites. */
export function planAlerts(stations: StationStatus[], state: AlertState, now: number, hours: FeedHours) {
  const next: AlertState = {}, failed: StationStatus[] = [], recovered: StationStatus[] = [];
  for (const s of stations) {
    const prev = state[s.stationId];
    if (s.health.state === "ok") { if (prev?.alerted) recovered.push(s); continue; }
    if (s.health.state === "recovering") { if (prev) next[s.stationId] = prev; continue; }
    const since = prev?.since ?? s.health.since ?? now;
    const due = !prev?.alerted && daytimeMinutes(since, now, hours) >= ALERT_AFTER_MIN;
    if (due) failed.push(s);
    next[s.stationId] = { since, alerted: !!prev?.alerted || due };
  }
  return { next, failed, recovered };
}

async function checkAlerts(): Promise<void> {
  const hours = await feedHours();
  const hour = melbourneHour(Date.now());
  if (hour < hours.startHour || hour >= hours.endHour) return;
  const feeds = await getLiveFeeds();
  const byStation = new Map<string, StationStatus>();
  for (const f of feeds.values()) {
    for (const [feed, role] of [[f.main, "main"], [f.backup, "backup"]] as const) {
      if (!feed) continue;
      let s = byStation.get(feed.stationId);
      if (!s) byStation.set(feed.stationId, (s = { stationId: feed.stationId, name: feed.obs?.stationName || feed.stationId, health: feed.health, sites: [] }));
      const now = role === "backup" ? "its backup" : f.using === "backup" ? `now on ${f.backup?.obs?.stationName}` : f.using === "none" ? "no backup, showing the forecast" : "main station";
      s.sites.push(`${f.siteName} (${now})`);
    }
  }
  const row = await queryOne<{ value: string }>("SELECT value FROM settings WHERE key = $1", [STATE_KEY]);
  let state: AlertState = {};
  try { state = row ? JSON.parse(row.value) : {}; } catch { /* start again */ }
  const { next, failed, recovered } = planAlerts([...byStation.values()], state, Date.now(), hours);

  if (failed.length || recovered.length) {
    const item = (s: StationStatus, text: string) => `<li style="margin:0 0 12px"><strong>${esc(s.name)}</strong> (${esc(s.stationId)}): ${text}<br><span style="color:#444">${s.sites.map(esc).join("<br>")}</span></li>`;
    const html = `<div style="font-family:system-ui,sans-serif;line-height:1.5;color:#111">
      ${failed.length ? `<h2 style="margin:0 0 8px">Live wind stations down</h2><ul>${failed.map(s => item(s, `${FAULT_TEXT[s.health.fault ?? "silent"]}${s.health.since ? ` since ${when(s.health.since)}` : ""}`)).join("")}</ul>` : ""}
      ${recovered.length ? `<h2 style="margin:0 0 8px">Working again</h2><ul>${recovered.map(s => item(s, "reporting normally")).join("")}</ul>` : ""}
      <p style="color:#444">Every feed: Admin → Weather → Live wind stations. You get one email when a station has been down for 3 hours of daytime, and one when it recovers.</p></div>`;
    const names = (l: StationStatus[]) => l.map(s => s.name).join(", ");
    const subject = failed.length ? `SkyHigh: wind station down: ${names(failed)}` : `SkyHigh: wind station working again: ${names(recovered)}`;
    const recipients = await maintainerRecipients();
    const sent = await Promise.all(recipients.map(async to => (await sendEmail({ to, subject, html })).success));
    log.info(`Feed alert "${subject}" sent to ${sent.filter(Boolean).length}/${recipients.length}`);
    if (!sent.some(Boolean)) return; // keep the old state and try again next time
  }
  await execute(
    "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
    [STATE_KEY, JSON.stringify(next)],
  );
}

/** Called once at startup. The first check waits until every source has been polled. */
export function startFeedAlerts(): void {
  setInterval(() => { checkAlerts().catch(err => log.error("Feed alert check failed:", err)); }, CHECK_EVERY_MS).unref();
}
