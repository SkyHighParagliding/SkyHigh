/**
 * Flight planner display helpers, shared by the map layer (plannerLayer.ts),
 * the profile chart (PlannerProfile.tsx) and the panel (PlannerPanel.tsx).
 * Plan: wiki/future/flight-planner-plan.md ("Display").
 */
import type { EndReason, LatLon, PathPoint, ProfileSample, WarningKind } from '../../../shared/planner/types';

const TZ = 'Australia/Melbourne';

/** "62.4 km" (1 dp below 100 km, whole km above). */
export function fmtKm(m: number): string {
  const km = m / 1000;
  return `${km < 100 ? km.toFixed(1) : Math.round(km)} km`;
}

/** "3h 40m", "45m". */
export function fmtDuration(s: number): string {
  const min = Math.max(0, Math.round(s / 60));
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`;
}

/** Melbourne clock time: "3:10 pm" or "15:10". */
export function fmtClock(t: number, use24h: boolean): string {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: !use24h,
  }).format(t);
}

/** Hour-only label for the map ticks: "1 pm" or "13:00". */
export function fmtHour(t: number, use24h: boolean): string {
  if (use24h) return fmtClock(t, true);
  return new Intl.DateTimeFormat('en-AU', { timeZone: TZ, hour: 'numeric', hour12: true }).format(t);
}

/** Average ground speed, "17 km/h". */
export function fmtSpeedKmh(distM: number, durationS: number): string {
  return durationS > 0 ? `${Math.round((distM / durationS) * 3.6)} km/h` : '—';
}

export const END_REASON_LABEL: Record<EndReason, string> = {
  'no-lift': 'No lift low down',
  terrain: 'Terrain ahead',
  'thermal-window': 'Thermals end for the day',
  'no-fly': 'Airspace / no-fly ahead',
  goal: 'Goal!',
  'outside-forecast': 'Left the forecast area',
  'max-time': 'Out of daylight / time',
  'pg-limit': 'Lands at 25 nm (PG2-3 limit)',
};

/** Warning kinds that read as red (hard) rather than amber. */
export function warningIsHard(kind: WarningKind, level: string): boolean {
  return (kind === 'pg-limit-25nm' && level === 'pg23') || kind === 'no-fly';
}

// ─── AGL colour (map path + profile) ─────────────────────────────────────────

const GREEN = [0x22, 0xc5, 0x5e], AMBER = [0xf5, 0x9e, 0x0b], RED = [0xef, 0x44, 0x44];
const mix = (a: number[], b: number[], f: number) =>
  `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * f)).join(',')})`;

/** Height above ground → path colour: ≥1000 m green, 500 m amber, ≤250 m red. */
export function aglColor(agl: number): string {
  if (agl >= 1000) return mix(GREEN, GREEN, 0);
  if (agl >= 500) return mix(AMBER, GREEN, (agl - 500) / 500);
  if (agl > 250) return mix(RED, AMBER, (agl - 250) / 250);
  return mix(RED, RED, 0);
}

// ─── Geometry ────────────────────────────────────────────────────────────────

const R = 6371000;
const rad = (d: number) => (d * Math.PI) / 180;

export function distM(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing a → b, degrees true 0-360. */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Point `d` metres from `p` on bearing `brg` (for drawing circles). */
export function destination(p: LatLon, brg: number, d: number): LatLon {
  const δ = d / R, θ = rad(brg), φ1 = rad(p.lat), λ1 = rad(p.lon);
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: (φ2 * 180) / Math.PI, lon: (λ2 * 180) / Math.PI };
}

// ─── Scrub sample (profile ↔ map) ────────────────────────────────────────────

/** A point along the flown path, interpolated: what the profile scrub reports. */
export interface PlannerScrub extends LatLon {
  t: number;
  /** m AMSL */
  alt: number;
  /** m AMSL */
  ground: number;
  /** distance along the path, m */
  dist: number;
}

function lerp(a: number, b: number, f: number) { return a + (b - a) * f; }

/** Interpolate the path at a distance along it (clamped). */
export function sampleAtDist(path: PathPoint[], d: number): PlannerScrub | null {
  if (!path.length) return null;
  if (d <= path[0].dist) return pick(path[0]);
  const last = path[path.length - 1];
  if (d >= last.dist) return pick(last);
  let lo = 0, hi = path.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (path[mid].dist <= d) lo = mid; else hi = mid; }
  const a = path[lo], b = path[hi];
  const f = b.dist > a.dist ? (d - a.dist) / (b.dist - a.dist) : 0;
  return {
    lat: lerp(a.lat, b.lat, f), lon: lerp(a.lon, b.lon, f), t: lerp(a.t, b.t, f),
    alt: lerp(a.alt, b.alt, f), ground: lerp(a.ground, b.ground, f), dist: d,
  };
}

/** Same, but at a distance along the profile (climbs have the same dist, so the path wins). */
export function sampleProfileAtDist(profile: ProfileSample[], d: number): ProfileSample | null {
  if (!profile.length) return null;
  let i = 0;
  while (i < profile.length - 1 && profile[i + 1].dist < d) i++;
  return profile[i];
}

/** Distance along the path at time t (nearest-time interpolation). */
export function distAtTime(path: PathPoint[], t: number): number {
  if (!path.length) return 0;
  if (t <= path[0].t) return path[0].dist;
  for (let i = 1; i < path.length; i++) {
    if (path[i].t >= t) {
      const a = path[i - 1], b = path[i];
      return b.t > a.t ? lerp(a.dist, b.dist, (t - a.t) / (b.t - a.t)) : b.dist;
    }
  }
  return path[path.length - 1].dist;
}

function pick(p: PathPoint): PlannerScrub {
  return { lat: p.lat, lon: p.lon, t: p.t, alt: p.alt, ground: p.ground, dist: p.dist };
}
