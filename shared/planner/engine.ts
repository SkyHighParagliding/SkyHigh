/**
 * Flight planner simulation engine — pure, synchronous, no IO.
 *
 * Step integration (dt = 5 s) of a sawtooth flight: launch → climb in a thermal
 * (drifting with the wind) → glide to the next thermal (MacCready speed-to-fly,
 * crabbing to hold the course) → … until a landing is forced.
 * Plan + decisions: wiki/future/flight-planner-plan.md. Contract: ./types.ts.
 *
 * Path point `phase` describes the segment that ENDS at that point
 * (first point 'launch', climb tops 'climb', thermal entries 'glide', last 'land').
 */
import type {
  AirspaceCap, EndReason, FlightRun, LatLon, PathPoint, Phase, PilotLevel, PlannerEnv,
  PlannerRequest, PlannerResult, PlanWarning, ProfileSample, ThermalSample, ThermalUse,
  TurnpointResult, WarningKind,
} from './types.js';
import { AIRSPACE_BUFFER_M, MAX_ALT_M, PG_LIMIT_M } from './types.js';
import {
  AIRMASS_SINK_MS, CORE_FACTOR, DEFAULT_TP_RADIUS_M, GLIDERS, MIN_BAND_M, MIN_USABLE_CLIMB_MS,
  SPACING_FACTOR, SPACING_MAX_M, SPACING_MIN_M, trimKmh,
  type GliderProfile,
} from './gliders.js';
import { bearingDeg, bearingOfVector, destination, distanceM, lerpLatLon, normDeg, offsetM, unitFromBearing } from './geo.js';
import { scoreRoute } from './score.js';

const DT = 5;                       // s, integration step
const REC_S = 30;                   // s, path recording interval
const MAX_FLIGHT_S = 12 * 3600;     // stop the sim after 12 h
const LOOKAHEAD_M = 1500;           // terrain look-ahead along course
const LOOK_STEP_M = 250;
const PROFILE_STEP_M = 250;         // ground sampled at least this often in the profile
const MAX_PATH = 800;
const MAX_FAN_PATH = 60;
const MAX_PROFILE = 600;
const OUTSIDE_WARN_M = 5000;        // thermal grid missing for this much track ⇒ warning
const TAPER_SHARE = 0.3;            // climb tapers to 0 over the top 30% of the BL (calibrated 2026-12-10, was 20%: tops end nearer RASP hglider)
const SAME_POINT_M = 50;
const KMH = 1 / 3.6;

type CappedBy = ThermalUse['cappedBy'];

// ─── Glider polar ────────────────────────────────────────────────────────────

interface Polar { vMin: number; vMax: number; sink(v: number): number }

/** Parabola through the 3 polar points (Lagrange form), speeds in m/s. */
function fitPolar(g: GliderProfile): Polar {
  const [p0, p1, p2] = g.polar;
  const x0 = p0.speedKmh * KMH, x1 = p1.speedKmh * KMH, x2 = p2.speedKmh * KMH;
  const y0 = p0.sinkMs, y1 = p1.sinkMs, y2 = p2.sinkMs;
  const sink = (v: number) =>
    y0 * ((v - x1) * (v - x2)) / ((x0 - x1) * (x0 - x2)) +
    y1 * ((v - x0) * (v - x2)) / ((x1 - x0) * (x1 - x2)) +
    y2 * ((v - x0) * (v - x1)) / ((x2 - x0) * (x2 - x1));
  return { vMin: x0, vMax: Math.max(x0, g.maxSpeedKmh * KMH), sink };
}

// ─── Context ─────────────────────────────────────────────────────────────────

interface Ctx {
  env: PlannerEnv;
  req: PlannerRequest;
  level: PilotLevel;
  g: GliderProfile;
  polar: Polar;
  launch: LatLon;
}

interface NamedTp extends LatLon { name: string; radiusM: number }

class Warnings {
  private map = new Map<string, PlanWarning>();
  add(kind: WarningKind, message: string, at?: LatLon, key: string = kind) {
    if (!this.map.has(key)) this.map.set(key, at ? { kind, message, at: { lat: at.lat, lon: at.lon } } : { kind, message });
  }
  list(): PlanWarning[] { return [...this.map.values()]; }
}

const groundAt = (env: PlannerEnv, lat: number, lon: number) => env.groundM(lat, lon) ?? 0;
const waterAt = (env: PlannerEnv, lat: number, lon: number) => env.isWater(lat, lon) || env.groundM(lat, lon) === null;

// ─── Thermals and ceiling ────────────────────────────────────────────────────

interface ThermalEval {
  sample: ThermalSample | null;
  /** Achieved climb in the lower BL (before taper), m/s. */
  base: number;
  usable: boolean;
  reason: 'ok' | 'outside' | 'water' | 'rain' | 'weak';
}

function evalThermal(ctx: Ctx, lat: number, lon: number, t: number): ThermalEval {
  const s = ctx.env.thermal(lat, lon, t);
  if (!s) return { sample: null, base: 0, usable: false, reason: 'outside' };
  if (waterAt(ctx.env, lat, lon)) return { sample: s, base: 0, usable: false, reason: 'water' };
  if ((s.precip ?? 0) >= 1) return { sample: s, base: 0, usable: false, reason: 'rain' };
  const w = s.wstar * ((s.cloudLow ?? 0) >= 80 ? 0.5 : 1);
  const base = CORE_FACTOR * w * ctx.g.climbShare - ctx.g.circlingSinkMs;
  const usable = base >= MIN_USABLE_CLIMB_MS && s.blhAgl >= MIN_BAND_M;
  return { sample: s, base, usable, reason: usable ? 'ok' : 'weak' };
}

interface Ceiling { alt: number; by: CappedBy; airspace: AirspaceCap | null }

function ceilingAt(ctx: Ctx, lat: number, lon: number, s: ThermalSample | null, ground: number): Ceiling {
  const airspace = ctx.env.airspaceCap(lat, lon);
  let alt = MAX_ALT_M;
  let by: CappedBy = 'max-altitude';
  const consider = (a: number, b: CappedBy) => { if (a < alt) { alt = a; by = b; } };
  if (s) {
    consider(ground + s.blhAgl, 'thermal-top');
    if (s.cuBaseAgl != null) {
      const base = ground + s.cuBaseAgl;
      // VMC: above 3,000 ft AMSL and 1,000 ft AGL ⇒ 1,000 ft below cloud; else just clear of it.
      consider(base > 914.4 && s.cuBaseAgl > 304.8 ? base - 304.8 : base - 30, 'cloud');
    }
  }
  if (airspace) consider(airspace.floorM - AIRSPACE_BUFFER_M, 'airspace');
  return { alt, by, airspace };
}

/** Achieved climb at height z (tapering over the top 20% of the BL). */
function climbRate(e: ThermalEval, ground: number, z: number): number {
  if (!e.usable || !e.sample) return 0;
  const top = ground + e.sample.blhAgl;
  const f = Math.max(0, Math.min(1, (top - z) / (TAPER_SHARE * e.sample.blhAgl)));
  return e.base * f;
}

/** Leave when climb drops below this (never above the thermal's own lower-BL climb). */
const leaveThreshold = (ctx: Ctx, e: ThermalEval) => Math.min(ctx.g.leaveClimbMs, e.base * 0.999);

function spacingM(s: ThermalSample | null): number {
  const blh = s?.blhAgl ?? 1000;
  return Math.max(SPACING_MIN_M, Math.min(SPACING_MAX_M, SPACING_FACTOR * blh));
}

// ─── Speed to fly ────────────────────────────────────────────────────────────

interface Stf { v: number; gs: number; sinkT: number }

/** MacCready speed-to-fly holding course `brg` over the ground in wind w. null = course can't be held. */
function speedToFly(polar: Polar, brg: number, w: { u: number; v: number }, mc: number): Stf | null {
  const c = unitFromBearing(brg);
  const wa = w.u * c.e + w.v * c.n;          // tail component
  const wc = w.u * c.n - w.v * c.e;          // crosswind (to the right of course)
  let best: Stf | null = null;
  let bestScore = -Infinity;
  const step = 0.5 * KMH;
  for (let v = polar.vMin; v <= polar.vMax + 1e-9; v += step) {
    if (Math.abs(wc) >= v) continue;
    const gs = Math.sqrt(v * v - wc * wc) + wa;
    if (gs <= 0.5) continue;
    const sinkT = polar.sink(v) + AIRMASS_SINK_MS;
    const score = gs / (sinkT + mc);
    if (score > bestScore) { bestScore = score; best = { v, gs, sinkT }; }
  }
  return best;
}

// ─── One simulated flight ────────────────────────────────────────────────────

interface FlyOpts {
  heading?: number;          // max mode: constant course bearing
  tps?: NamedTp[];           // route mode
}

interface FlyOut {
  run: FlightRun;
  warnings: Warnings;
  tpResults?: TurnpointResult[];
  /** Time flying ended (goal crossing or touchdown). */
  endT: number;
}

function fly(ctx: Ctx, opts: FlyOpts): FlyOut {
  const { env, req, g, polar } = ctx;
  const warn = new Warnings();
  const t0 = req.startTime;
  let lat = ctx.launch.lat, lon = ctx.launch.lon, t = t0;
  let ground = groundAt(env, lat, lon);
  let z = ground;
  let dist = 0;
  const path: PathPoint[] = [];
  const thermals: ThermalUse[] = [];
  let lastRec = t;
  const push = (phase: Phase) => { path.push({ lat, lon, t, alt: z, ground, phase, dist }); lastRec = t; };
  push('launch');

  let endReason = 'no-lift' as EndReason; // mutated in closures
  let endT = t;
  let done = false;

  // Route state
  const tps = opts.tps;
  let tpIdx = 0;
  const tpResults: TurnpointResult[] | undefined = tps?.map((p, i) => ({
    index: i, name: p.name, lat: p.lat, lon: p.lon, radiusM: p.radiusM, status: 'not-reached' as const,
  }));
  const courseBrg = () => opts.heading ?? bearingDeg({ lat, lon }, tps![tpIdx]);

  const checkIntoWind = () => {
    if (!tps || tpIdx >= tps.length) return;
    const brg = courseBrg();
    const w = env.wind(lat, lon, t, z);
    const c = unitFromBearing(brg);
    const head = -(w.u * c.e + w.v * c.n);
    if (head > 0.7 * trimKmh(g) * KMH) {
      warn.add('into-wind', `Leg to ${tps[tpIdx].name} is into a ${Math.round(head * 3.6)} km/h headwind (over 70% of trim speed)`,
        { lat, lon }, `into-wind:${tpIdx}`);
    }
  };
  /** Returns true when the route is complete. */
  const checkTp = (): boolean => {
    if (!tps) return false;
    while (tpIdx < tps.length && distanceM({ lat, lon }, tps[tpIdx]) <= tps[tpIdx].radiusM) {
      const r = tpResults![tpIdx];
      r.status = 'reached'; r.eta = t; r.arrivalAlt = z; r.arrivalAgl = z - ground;
      tpIdx++;
      checkIntoWind();
    }
    return tpIdx >= tps.length;
  };

  // Landing: spiral / S-turn down at the current spot.
  const land = (reason: EndReason, spiral = true) => {
    endReason = reason;
    endT = t;
    if (spiral && z > ground) t += 1000 * (z - ground) / (polar.sink(polar.vMin) + AIRMASS_SINK_MS);
    z = ground;
    push('land');
    if (waterAt(env, lat, lon)) warn.add('water', 'Likely landing is over water', { lat, lon });
    done = true;
  };
  const goal = () => {
    endReason = 'goal';
    endT = t;
    z = Math.max(ground, z);
    push('land');
    done = true;
  };

  // No-fly at launch
  const nfLaunch = env.noFly(lat, lon);
  if (nfLaunch) {
    warn.add('no-fly', `Launch is inside ${nfLaunch}`, { lat, lon });
    land('no-fly');
  }
  checkIntoWind();

  // Thermal state
  let mode = 'glide' as 'climb' | 'glide' | 'final' | 'drift'; // mutated in closures
  let nextCand = 0;
  let lastClimb = 0;
  let windowFlag = false;
  let outsideFlag = false;
  let outsideStart: number | null = null;
  let cur: { lat: number; lon: number; tStart: number; baseAlt: number } | null = null;

  let searchUntil = 0;
  const startClimb = () => {
    cur = { lat, lon, tStart: t, baseAlt: z };
    searchUntil = t + g.searchS * 1000;
    if (path[path.length - 1].t !== t) push('glide');
    mode = 'climb';
    windowFlag = false;
    outsideFlag = false;
    outsideStart = null;
  };
  const endClimb = (by: CappedBy, cap: Ceiling) => {
    const c = cur!;
    const dur = (t - c.tStart) / 1000;
    const avg = dur > 0 ? (z - c.baseAlt) / dur : 0;
    if (dur > 0) {
      thermals.push({
        lat: c.lat, lon: c.lon, exit: { lat, lon }, tStart: c.tStart, tEnd: t,
        climb: avg, baseAlt: c.baseAlt, topAlt: z, cappedBy: by,
      });
      if (avg > 0) lastClimb = avg;
      if (by === 'airspace' && cap.airspace) {
        warn.add('airspace', `Climb capped by ${cap.airspace.name} (floor ${Math.round(cap.airspace.floorM)} m AMSL, 200 ft buffer)`,
          { lat, lon }, `airspace:${cap.airspace.name}`);
      }
      push('climb');
    }
    cur = null;
    mode = 'glide';
    nextCand = dist + spacingM(env.thermal(lat, lon, t));
  };
  /** Could this (failed) spot have worked earlier in the day? */
  const usableEarlier = (la: number, lo: number): boolean => {
    for (let tt = t - 3600e3; tt >= t0 - 1; tt -= 3600e3) if (evalThermal(ctx, la, lo, tt).usable) return true;
    return evalThermal(ctx, la, lo, t0).usable;
  };
  /** Can the pilot start climbing here, now? */
  const climbableHere = (e: ThermalEval): boolean => {
    if (!e.usable) return false;
    const cap = ceilingAt(ctx, lat, lon, e.sample, ground);
    if (z >= cap.alt - 10) return false;
    return climbRate(e, ground, z) >= Math.max(MIN_USABLE_CLIMB_MS, leaveThreshold(ctx, e));
  };

  // Launch: work launch lift first.
  if (!done) {
    const e = evalThermal(ctx, lat, lon, t);
    if (climbableHere(e)) startClimb();
    else {
      warn.add('no-thermals', e.reason === 'outside'
        ? 'No thermal forecast at the launch point'
        : 'No usable thermals at launch at this time: glide only', { lat, lon });
      nextCand = spacingM(e.sample);
    }
  }

  const mc0 = g.macCready;
  const expectedClimb = () => (lastClimb > 0 ? lastClimb : 1);

  while (!done) {
    if (t - t0 >= MAX_FLIGHT_S * 1000) { land('max-time'); break; }

    if (mode === 'climb') {
      const e = evalThermal(ctx, lat, lon, t);
      const cap = ceilingAt(ctx, lat, lon, e.sample, ground);
      if (z >= cap.alt - 0.01) { z = Math.min(z, cap.alt); endClimb(cap.by, cap); continue; }
      // Finding and centring the thermal: drift, no height gain yet.
      const searching = t < searchUntil && e.usable;
      const rate = searching ? 0 : climbRate(e, ground, z);
      if (!searching && (!e.usable || rate < leaveThreshold(ctx, e) || rate <= 0)) { endClimb('weakening', cap); continue; }
      let dt = DT;
      let capped = false;
      if (rate > 0 && z + rate * dt >= cap.alt) { dt = Math.max(0.01, (cap.alt - z) / rate); capped = true; }
      const w = env.wind(lat, lon, t, z);
      const np = offsetM({ lat, lon }, w.u * dt, w.v * dt);
      if (env.groundM(np.lat, np.lon) === null) {
        warn.add('outside-forecast', 'Reaches the edge of the area the planner has data for', np);
        endClimb('weakening', cap);
        land('outside-forecast');
        break;
      }
      const nf = env.noFly(np.lat, np.lon);
      if (nf) {
        warn.add('no-fly', `Drift enters ${nf}`, np);
        endClimb('weakening', cap);
        land('no-fly');
        break;
      }
      const ng = groundAt(env, np.lat, np.lon);
      let nz = capped ? cap.alt : z + rate * dt;
      // Drifting up a windward slope: the air rises with the ground, so the
      // pilot keeps at least their height above it (never past the ceiling).
      // Without this a slow climb from a launch with rising ground downwind
      // "landed" a few metres out (Mt Emu, PG2-3, 0 km).
      if (ng > ground) nz = Math.min(Math.max(nz, ng + (z - ground)), cap.alt);
      if (ng > nz) {
        endClimb('weakening', cap);
        warn.add('terrain', 'Drifted into rising terrain while climbing', { lat, lon });
        land('terrain');
        break;
      }
      lat = np.lat; lon = np.lon; z = nz; ground = ng; t += dt * 1000;
      dist += Math.hypot(w.u, w.v) * dt;
      if (checkTp()) { endClimb(capped ? cap.by : 'weakening', cap); goal(); break; }
      if (capped) { endClimb(cap.by, cap); continue; }
      if (t - lastRec >= REC_S * 1000) push('climb');
      continue;
    }

    // ── Gliding (normal, committed landing, or drifting when the course can't be held)
    const brg = courseBrg();

    if (mode === 'glide' && dist >= nextCand) {
      const e = evalThermal(ctx, lat, lon, t);
      if (climbableHere(e) && z - ground >= g.minThermalAgl) { startClimb(); continue; }
      if (!e.usable) {
        if (e.reason === 'outside' && !env.thermal(lat, lon, t0)) {
          outsideFlag = true;
          if (outsideStart == null) outsideStart = dist;
          if (dist - outsideStart > OUTSIDE_WARN_M) warn.add('outside-forecast', 'Path leaves the thermal forecast area', { lat, lon });
        } else {
          outsideStart = null;
          outsideFlag = false;
          if (e.reason !== 'water' && usableEarlier(lat, lon)) windowFlag = true;
        }
      }
      nextCand = dist + spacingM(e.sample) / 2;
    }

    const w = env.wind(lat, lon, t, z);
    const mc = mc0 ?? expectedClimb();
    let ve: number, vn: number, sinkT: number, gs: number;
    const stf = mode === 'drift' ? null : speedToFly(polar, brg, w, mc);
    if (stf) {
      const c = unitFromBearing(brg);
      ve = c.e * stf.gs; vn = c.n * stf.gs; sinkT = stf.sinkT; gs = stf.gs;
    } else {
      if (mode !== 'drift') {
        if (tps) warn.add('into-wind', `Can't hold the course to ${tps[tpIdx].name} against the wind`, { lat, lon });
        mode = 'drift';
      }
      // Fly the course heading through the air at trim; the wind takes the pilot where it will.
      const c = unitFromBearing(brg);
      const v = trimKmh(g) * KMH;
      ve = c.e * v + w.u; vn = c.n * v + w.v;
      sinkT = polar.sink(v) + AIRMASS_SINK_MS;
      gs = Math.hypot(ve, vn);
    }

    if (mode === 'glide') {
      // Terrain ahead (only rising ground can block).
      let blocked = false;
      for (let d = LOOK_STEP_M; d <= LOOKAHEAD_M; d += LOOK_STEP_M) {
        const p = destination({ lat, lon }, brg, d);
        const ga = groundAt(env, p.lat, p.lon);
        const predicted = z - (d / gs) * sinkT;
        if (ga > ground + 30 && ga + g.terrainClearance > predicted) { blocked = true; break; }
      }
      if (blocked) {
        warn.add('terrain', 'Can’t clear the terrain ahead with the safety margin: lands short', { lat, lon });
        land('terrain');
        break;
      }
      // Land decision.
      if (z - ground < g.landDecisionAgl) {
        const dC = Math.max(0, nextCand - dist);
        const p = destination({ lat, lon }, brg, dC);
        const gC = groundAt(env, p.lat, p.lon);
        if (z - (dC / gs) * sinkT - gC < g.minThermalAgl) mode = 'final';
      }
    }

    const np = offsetM({ lat, lon }, ve * DT, vn * DT);
    if (env.groundM(np.lat, np.lon) === null) {
      warn.add('outside-forecast', 'Reaches the edge of the area the planner has data for', np);
      land('outside-forecast');
      break;
    }
    const nf = env.noFly(np.lat, np.lon);
    if (nf) {
      warn.add('no-fly', `Path reaches ${nf}`, np);
      land('no-fly');
      break;
    }
    const ng = groundAt(env, np.lat, np.lon);
    const nz = z - sinkT * DT;
    if (nz <= ng) {
      if (ng > z) {
        // A wall higher than we are: stop before it.
        if (mode === 'glide') warn.add('terrain', 'Can’t clear the terrain ahead: lands short', { lat, lon });
        land(mode === 'glide' ? 'terrain' : reasonForNoLift());
        break;
      }
      const f = Math.max(0, Math.min(1, (z - ng) / (z - nz)));
      const p = lerpLatLon({ lat, lon }, np, f);
      lat = p.lat; lon = p.lon; t += f * DT * 1000; dist += gs * f * DT;
      ground = groundAt(env, lat, lon); z = Math.max(ground, z - sinkT * f * DT);
      if (checkTp()) { goal(); break; }
      land(reasonForNoLift(), false);
      break;
    }
    lat = np.lat; lon = np.lon; z = nz; ground = ng; t += DT * 1000; dist += gs * DT;
    if (checkTp()) { goal(); break; }
    if (t - lastRec >= REC_S * 1000) push('glide');
  }

  function reasonForNoLift(): EndReason {
    if (windowFlag) {
      warn.add('thermal-window', 'Thermals have finished for the day along the path', { lat, lon });
      return 'thermal-window';
    }
    if (outsideFlag) return 'outside-forecast';
    return 'no-lift';
  }

  const finalPath = decimatePath(path, MAX_PATH);
  const landing = finalPath[finalPath.length - 1];
  const run: FlightRun = {
    heading: opts.heading,
    path: finalPath,
    thermals,
    profile: buildProfile(ctx, finalPath),
    landing,
    endReason,
    straightDist: distanceM(ctx.launch, landing),
    pathDist: landing.dist,
    durationS: ((endReason === 'goal' ? endT : landing.t) - t0) / 1000,
  };
  return { run, warnings: warn, tpResults, endT };
}

// ─── Path / profile helpers ──────────────────────────────────────────────────

/** Keep first, last and phase-change points; thin the rest evenly to ≤ max. */
function decimatePath(path: PathPoint[], max: number): PathPoint[] {
  if (path.length <= max) return path;
  const keep = new Set<number>([0, path.length - 1]);
  for (let i = 1; i < path.length - 1; i++) if (path[i].phase !== path[i + 1].phase) keep.add(i);
  if (keep.size >= max) {
    const idx = [...keep].sort((a, b) => a - b);
    const stride = idx.length / (max - 1);
    const out: PathPoint[] = [];
    for (let k = 0; k < max - 1; k++) out.push(path[idx[Math.floor(k * stride)]]);
    out.push(path[path.length - 1]);
    return out;
  }
  const room = max - keep.size;
  const stride = (path.length - 2) / room;
  for (let k = 0; k < room; k++) keep.add(1 + Math.floor(k * stride));
  return [...keep].sort((a, b) => a - b).map(i => path[i]);
}

function buildProfile(ctx: Ctx, path: PathPoint[]): ProfileSample[] {
  const total = path[path.length - 1].dist;
  const base = decimatePath(path, Math.floor(MAX_PROFILE / 2));
  const step = Math.max(PROFILE_STEP_M, total / (MAX_PROFILE - base.length));
  const sample = (p: LatLon, t: number, alt: number, dist: number, ground?: number): ProfileSample => {
    const gr = ground ?? groundAt(ctx.env, p.lat, p.lon);
    const s = ctx.env.thermal(p.lat, p.lon, t);
    const cap = ceilingAt(ctx, p.lat, p.lon, s, gr);
    return { dist, t, alt, ground: gr, ceiling: cap.alt, airspaceFloor: cap.airspace ? cap.airspace.floorM : null };
  };
  const out: ProfileSample[] = [];
  for (let i = 0; i < base.length; i++) {
    const a = base[i];
    out.push(sample(a, a.t, a.alt, a.dist, a.ground));
    const b = base[i + 1];
    if (!b) break;
    const gap = b.dist - a.dist;
    const n = Math.floor(gap / step);
    for (let k = 1; k <= n; k++) {
      const f = (k * step) / gap;
      if (f >= 1) break;
      const p = lerpLatLon(a, b, f);
      out.push(sample(p, a.t + (b.t - a.t) * f, a.alt + (b.alt - a.alt) * f, a.dist + gap * f));
    }
  }
  return out;
}

function stripForFan(run: FlightRun): FlightRun {
  return { ...run, path: decimatePath(run.path, MAX_FAN_PATH), profile: [] };
}

// ─── 25 nm rule ──────────────────────────────────────────────────────────────

const PG_LIMIT_TEXT: Record<PilotLevel, string> = {
  pg23: 'Beyond 25 nm from launch: not allowed for PG2-3 pilots',
  pg45: 'Beyond 25 nm from launch: PG4 needs prior PG5 Safety Officer approval of the flight path',
  hg: 'Goes beyond 25 nm from launch',
};

function check25nm(ctx: Ctx, pts: LatLon[], warn: Warnings) {
  const far = pts.find(p => distanceM(ctx.launch, p) > PG_LIMIT_M);
  if (far) warn.add('pg-limit-25nm', PG_LIMIT_TEXT[ctx.level], far);
}

// ─── Public API ──────────────────────────────────────────────────────────────

function assumptions(ctx: Ctx): Record<string, string | number> {
  const { g, polar } = ctx;
  const p = g.polar;
  return {
    glider: g.label,
    polar: `${p[0].speedKmh} km/h @ ${p[0].sinkMs} m/s, ${p[1].speedKmh} km/h @ ${p[1].sinkMs} m/s, ${p[2].speedKmh} km/h @ ${p[2].sinkMs} m/s`,
    maxSpeed: `${Math.round(polar.vMax / KMH)} km/h`,
    climbShare: `${Math.round(g.climbShare * 100)}% of thermal core (core ≈ ${CORE_FACTOR} × W*), minus ${g.circlingSinkMs} m/s circling sink`,
    leaveClimb: `${g.leaveClimbMs} m/s`,
    macCready: g.macCready == null ? 'expected climb (last thermal)' : `${g.macCready} m/s`,
    landDecision: `${g.landDecisionAgl} m AGL with no thermal in reach`,
    minThermalAgl: `${g.minThermalAgl} m AGL`,
    terrainClearance: `${g.terrainClearance} m`,
    thermalSpacing: `${SPACING_FACTOR} × boundary-layer depth (${SPACING_MIN_M / 1000}–${SPACING_MAX_M / 1000} km)`,
    airmassSink: `${AIRMASS_SINK_MS} m/s`,
    airspaceBuffer: '200 ft',
    maxAltitude: '10,000 ft AMSL',
    cloudRule: '1,000 ft below cu base above 3,000 ft AMSL and 1,000 ft AGL, else just below base',
    pgLimit: '25 nm from launch (PG2-3 limit, PG4 needs PG5 SO approval)',
  };
}

function makeCtx(env: PlannerEnv, req: PlannerRequest): Ctx {
  const level: PilotLevel = req.aircraft === 'hg' ? 'hg' : (req.level === 'hg' ? 'pg45' : req.level);
  const g = GLIDERS[level];
  return { env, req, level, g, polar: fitPolar(g), launch: { lat: req.launch.lat, lon: req.launch.lon } };
}

function maxMode(ctx: Ctx): PlannerResult {
  const { env, req } = ctx;
  const g0 = groundAt(env, ctx.launch.lat, ctx.launch.lon);
  const w = env.wind(ctx.launch.lat, ctx.launch.lon, req.startTime, g0 + 500);
  const speed = Math.hypot(w.u, w.v);
  const headings: number[] = [];
  const allRound = speed < 2;
  if (allRound) for (let h = 0; h < 360; h += 10) headings.push(h);
  else {
    const down = bearingOfVector(w.u, w.v);
    for (let o = -90; o <= 90; o += 10) headings.push(normDeg(down + o));
  }
  const outs = headings.map(h => fly(ctx, { heading: h }));
  let bi = 0;
  outs.forEach((o, i) => { if (o.run.straightDist > outs[bi].run.straightDist) bi = i; });
  const best = outs[bi];
  check25nm(ctx, best.run.path, best.warnings);
  const reach: LatLon[] = outs.map(o => ({ lat: o.run.landing.lat, lon: o.run.landing.lon }));
  return {
    request: req,
    best: best.run,
    fan: outs.map(o => stripForFan(o.run)),
    reach: allRound ? reach : [{ ...ctx.launch }, ...reach],
    warnings: best.warnings.list(),
    assumptions: { ...assumptions(ctx), fan: allRound ? '36 headings all round (light wind)' : '19 headings, downwind ±90°' },
  };
}

function routeMode(ctx: Ctx): PlannerResult {
  const { req } = ctx;
  const inner: NamedTp[] = (req.turnpoints ?? []).map((p, i) => ({
    lat: p.lat, lon: p.lon, name: p.name ?? `TP${i + 1}`, radiusM: p.radiusM ?? DEFAULT_TP_RADIUS_M,
  }));
  const closes = !!req.closesLoop;
  if (closes && inner.length && distanceM(inner[inner.length - 1], ctx.launch) < SAME_POINT_M) inner.pop();
  const goalTp: NamedTp = { ...ctx.launch, name: 'Launch (goal)', radiusM: DEFAULT_TP_RADIUS_M };
  const fwdTps = closes ? [...inner, goalTp] : inner;

  if (fwdTps.length === 0) {
    // Nothing to fly to: treat as a downwind-free single run at launch (no course).
    const res = maxMode(ctx);
    return { ...res, fan: undefined, reach: undefined, turnpoints: [] };
  }

  const fwd = fly(ctx, { tps: fwdTps });
  const tpResults = fwd.tpResults!;
  const runEnd = fwd.run.landing.t;
  for (const r of tpResults) {
    if (r.status !== 'reached') continue;
    const low = (r.arrivalAgl ?? 0) < 2 * ctx.g.landDecisionAgl;
    const late = fwd.run.endReason === 'thermal-window' && runEnd - (r.eta ?? 0) <= 30 * 60 * 1000;
    if (low || late) r.status = 'marginal';
  }
  check25nm(ctx, [...fwd.run.path, ...inner], fwd.warnings);

  let reverse: PlannerResult['reverse'];
  if (closes && inner.length > 0) {
    const rev = fly(ctx, { tps: [...inner.slice().reverse(), goalTp] });
    reverse = {
      completed: rev.run.endReason === 'goal',
      durationS: rev.run.durationS,
      straightDist: rev.run.straightDist,
      pathDist: rev.run.pathDist,
      endReason: rev.run.endReason,
    };
  }
  return {
    request: req,
    best: fwd.run,
    turnpoints: tpResults,
    reverse,
    score: scoreRoute(ctx.launch, inner, closes),
    warnings: fwd.warnings.list(),
    assumptions: { ...assumptions(ctx), turnpointRadius: `${DEFAULT_TP_RADIUS_M} m default` },
  };
}

/** Run the flight planner. Pure and synchronous; all times come from req.startTime. */
export function simulatePlan(env: PlannerEnv, req: PlannerRequest): PlannerResult {
  const ctx = makeCtx(env, req);
  const res = req.mode === 'route' ? routeMode(ctx) : maxMode(ctx);
  // Strong wind at launch (about 100 m above the ground): the sim still flies it,
  // but the pilot should know most of the distance is drift on a day few would launch.
  const g0 = groundAt(env, ctx.launch.lat, ctx.launch.lon);
  const w = env.wind(ctx.launch.lat, ctx.launch.lon, req.startTime, g0 + 100);
  const kmh = Math.hypot(w.u, w.v) * 3.6;
  const limit = STRONG_WIND_KMH[ctx.level];
  if (kmh > limit) {
    res.warnings.unshift({
      kind: 'strong-wind',
      message: `Strong wind at launch: about ${Math.round(kmh)} km/h at 100 m (above ${limit} km/h for ${ctx.g.label.split(' (')[0]}). Most of this distance is wind drift; check it's launchable.`,
      at: { ...ctx.launch },
    });
  }
  return res;
}

/** Wind at launch (100 m AGL) above which the plan warns, km/h, by level. */
const STRONG_WIND_KMH: Record<PilotLevel, number> = { pg23: 20, pg45: 30, hg: 40 };
