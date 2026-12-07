/**
 * DEV ONLY: fake PlannerResults (max + route) for rendering the planner UI
 * without the server. Flowerdale launch, SW wind drifting the flight NE, a
 * sawtooth of ~8 thermals. Nothing here is real forecast data.
 */
import type {
  FlightRun, LatLon, PathPoint, PlannerResult, ProfileSample, ThermalUse, Turnpoint, TurnpointResult,
} from '../../../shared/planner/types';
import { AIRSPACE_BUFFER_M, MAX_ALT_M } from '../../../shared/planner/types';
import { bearingDeg, destination, distM } from './plannerFormat';

export const FIXTURE_LAUNCH: LatLon & { name: string } = { lat: -37.33, lon: 145.30, name: 'Flowerdale' };
/** 11:30 am AEDT, Tue 8 Dec 2026. */
export const FIXTURE_START = Date.UTC(2026, 11, 8, 0, 30);

function rng(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
}

/** Rolling fake terrain, 150–900 m. */
export function fixtureGround(lat: number, lon: number): number {
  return Math.max(150, 420 + 260 * Math.sin(lat * 47) * Math.cos(lon * 31) + 140 * Math.sin(lon * 40 + lat * 20));
}

/** Fake airspace: a 7,500 ft floor NE of Yea (lat > -37.20, lon > 145.48). */
function airspaceFloor(p: LatLon): number | null {
  return p.lat > -37.2 && p.lon > 145.48 ? 7500 * 0.3048 : null;
}

const WIND = { u: 2.4, v: 1.0 }; // m/s, air moving ENE (WSW wind, ~9 km/h)

function ceilingAt(p: LatLon, t: number): number {
  const hrs = (t - FIXTURE_START) / 3.6e6;
  const bl = 1500 + Math.min(hrs, 3) * 280 - Math.max(0, hrs - 4.5) * 400; // grows, then decays
  const floor = airspaceFloor(p);
  return Math.min(bl + fixtureGround(p.lat, p.lon) * 0.3, floor != null ? floor - AIRSPACE_BUFFER_M : Infinity, MAX_ALT_M);
}

interface GenOpts {
  /** Fixed heading (max mode) or targets to fly through (route mode). */
  heading?: number;
  targets?: Turnpoint[];
  maxThermals: number;
  seed: number;
}

function generate(launch: LatLon, start: number, o: GenOpts): FlightRun & { reached: { idx: number; t: number; alt: number; ground: number }[] } {
  const r = rng(o.seed);
  let p: LatLon = { ...launch };
  let t = start, dist = 0;
  let ground = fixtureGround(p.lat, p.lon);
  let alt = ground;
  const path: PathPoint[] = [];
  const thermals: ThermalUse[] = [];
  const profile: ProfileSample[] = [];
  const reached: { idx: number; t: number; alt: number; ground: number }[] = [];
  let tIdx = 0;
  const push = (phase: PathPoint['phase']) => {
    ground = fixtureGround(p.lat, p.lon);
    path.push({ lat: p.lat, lon: p.lon, t, alt, ground, phase, dist });
    profile.push({ dist, t, alt, ground, ceiling: ceilingAt(p, t), airspaceFloor: airspaceFloor(p) });
  };
  push('launch');
  let endReason: FlightRun['endReason'] = 'no-lift';
  const step = (brg: number, metres: number) => {
    const np = destination(p, brg, metres);
    dist += distM(p, np);
    p = np;
  };

  for (let n = 0; n <= o.maxThermals; n++) {
    // ── climb (not before the first glide off launch when n = 0 it's the launch thermal)
    if (n < o.maxThermals) {
      const climb = 0.9 + r() * 1.6;
      const top = ceilingAt(p, t) - r() * 150;
      const entry = { ...p }, tStart = t, base = alt;
      while (alt < top) {
        const dt = 60;
        alt = Math.min(top, alt + climb * dt);
        t += dt * 1000;
        step(Math.atan2(WIND.u, WIND.v) * 180 / Math.PI, Math.hypot(WIND.u, WIND.v) * dt);
        push('climb');
      }
      thermals.push({
        lat: entry.lat, lon: entry.lon, exit: { ...p }, tStart, tEnd: t, climb: Math.round(climb * 10) / 10,
        baseAlt: base, topAlt: alt, cappedBy: airspaceFloor(p) != null ? 'airspace' : 'thermal-top',
      });
      if (t - start > 5.5 * 3.6e6) { endReason = 'thermal-window'; }
    }
    // ── glide
    const glideAgl = n === o.maxThermals ? 0 : 350 + r() * 450; // where the next thermal is found
    for (;;) {
      let brg = o.heading ?? 40;
      if (o.targets) {
        const tg = o.targets[tIdx];
        if (!tg) { endReason = 'goal'; break; }
        brg = bearingDeg(p, tg);
        if (distM(p, tg) <= (tg.radiusM ?? 400)) {
          reached.push({ idx: tIdx, t, alt, ground });
          tIdx++;
          continue;
        }
      }
      const air = 37 / 3.6, sink = 1.15, dt = 45;
      const b = (brg * Math.PI) / 180;
      const gx = air * Math.sin(b) + WIND.u, gy = air * Math.cos(b) + WIND.v;
      alt -= sink * dt;
      t += dt * 1000;
      step((Math.atan2(gx, gy) * 180) / Math.PI, Math.hypot(gx, gy) * dt);
      push('glide');
      const agl = alt - ground;
      if (agl <= 0) { alt = ground; break; }
      if (n < o.maxThermals && agl < glideAgl) break;
    }
    if (endReason === 'goal') break;
    if (alt <= ground + 1) break;
    if (endReason === 'thermal-window') {
      // final glide out
      while (alt - ground > 0) { alt -= 1.15 * 45; t += 45000; step(o.heading ?? 40, 12 * 45); push('glide'); }
      alt = ground;
      break;
    }
  }
  if (endReason !== 'goal' && endReason !== 'thermal-window' && thermals.length >= o.maxThermals) endReason = 'no-lift';
  const last = path[path.length - 1];
  last.alt = Math.max(last.alt, last.ground);
  last.phase = 'land';
  return {
    heading: o.heading,
    path, thermals, profile,
    landing: last,
    endReason,
    straightDist: distM(launch, last),
    pathDist: last.dist,
    durationS: (last.t - start) / 1000,
    reached,
  };
}

const ASSUMPTIONS = {
  Glider: 'EN-B paraglider (placeholder polar)',
  'Climb achieved': '55% of forecast W*',
  'Leave thermal below': '0.5 m/s',
  'Land decision': '400 m AGL',
  'Terrain clearance': '200 m',
  'Airspace buffer': '200 ft below floors',
  'Max altitude': '10,000 ft AMSL',
  'Thermal spacing': '2 × boundary-layer depth',
};

function stripReached(run: ReturnType<typeof generate>): FlightRun {
  const { reached: _r, ...rest } = run;
  return rest;
}

export function makeMaxFixture(): PlannerResult {
  const fan: FlightRun[] = [];
  for (let h = -60; h <= 60; h += 10) {
    const heading = (40 + h + 360) % 360;
    const n = Math.max(2, 8 - Math.round(Math.abs(h) / 12));
    fan.push(stripReached(generate(FIXTURE_LAUNCH, FIXTURE_START, { heading, maxThermals: n, seed: 7 + h })));
  }
  const best = fan.reduce((a, b) => (b.straightDist > a.straightDist ? b : a));
  const reach: LatLon[] = [{ lat: FIXTURE_LAUNCH.lat, lon: FIXTURE_LAUNCH.lon }, ...fan.map(f => ({ lat: f.landing.lat, lon: f.landing.lon }))];
  return {
    request: { mode: 'max', launch: FIXTURE_LAUNCH, startTime: FIXTURE_START, aircraft: 'pg', level: 'pg23' },
    best, fan, reach,
    warnings: [
      { kind: 'pg-limit-25nm', message: 'Lands beyond 25 nm (46 km) from launch: outside the PG2-3 limit.' },
      { kind: 'airspace', message: 'Climbs capped north-east of Yea by Class C from 7,500 ft (200 ft buffer).' },
    ],
    assumptions: ASSUMPTIONS,
    dataNote: 'ECMWF IFS 9 km, run 00Z 8 Dec (fixture)',
  };
}

export const FIXTURE_TURNPOINTS: Turnpoint[] = [
  { lat: -37.21, lon: 145.43, name: 'Yea', radiusM: 400 },
  { lat: -37.42, lon: 145.42, name: 'Glenburn', radiusM: 1000 },
  { lat: -37.33, lon: 145.30, name: 'Flowerdale', radiusM: 400 },
];

export function makeRouteFixture(): PlannerResult {
  const run = generate(FIXTURE_LAUNCH, FIXTURE_START, { targets: FIXTURE_TURNPOINTS, maxThermals: 9, seed: 42 });
  const tps: TurnpointResult[] = FIXTURE_TURNPOINTS.map((tp, i) => {
    const hit = run.reached.find(x => x.idx === i);
    return {
      index: i, name: tp.name ?? `TP${i + 1}`, lat: tp.lat, lon: tp.lon, radiusM: tp.radiusM ?? 400,
      status: hit ? (hit.alt - hit.ground < 400 ? 'marginal' : 'reached') : 'not-reached',
      eta: hit?.t, arrivalAlt: hit?.alt, arrivalAgl: hit ? hit.alt - hit.ground : undefined,
    };
  });
  let task = 0;
  let prev: LatLon = FIXTURE_LAUNCH;
  for (const tp of FIXTURE_TURNPOINTS) { task += distM(prev, tp); prev = tp; }
  return {
    request: {
      mode: 'route', launch: FIXTURE_LAUNCH, startTime: FIXTURE_START, aircraft: 'pg', level: 'pg45',
      turnpoints: FIXTURE_TURNPOINTS, closesLoop: true,
    },
    best: stripReached(run),
    turnpoints: tps,
    reverse: { completed: false, durationS: 3 * 3600 + 5 * 60, straightDist: 9000, pathDist: 41000, endReason: 'no-lift' },
    score: { kind: 'flat-triangle', distM: task, points: (task / 1000) * 1.2, multiplier: 1.2, minLegShare: 0.27 },
    warnings: [
      { kind: 'into-wind', message: 'Leg 1 → 2 has a 9 km/h crosswind; leg 3 is into wind.' },
    ],
    assumptions: { ...ASSUMPTIONS, 'Climb achieved': '70% of forecast W*', 'Land decision': '250 m AGL', 'Terrain clearance': '120 m' },
    dataNote: 'ECMWF IFS 9 km, run 00Z 8 Dec (fixture)',
  };
}
