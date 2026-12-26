/**
 * Flight planner — shared contract between the simulation engine
 * (shared/planner/engine.ts), the server (server/planner/, POST
 * /api/planner/simulate) and the map UI (src/components/windmap/planner*).
 * Plan + decisions: wiki/future/flight-planner-plan.md.
 *
 * UNITS everywhere: metres, metres/second, degrees, epoch milliseconds (UTC).
 * Heights are AMSL unless the name says Agl.
 */

export type Aircraft = 'pg' | 'hg';
/** Pilot level. PG only; hang gliders have one set of values ('hg').
 *  PG2-3 and PG4 launch only from a flying site; PG5 anywhere they judge safe.
 *  Saved plans from before 12 Dec 2026 may say 'pg45': read it with normalizeLevel. */
export type PilotLevel = 'pg23' | 'pg4' | 'pg5' | 'hg';
export type PlanMode = 'max' | 'route';

export interface LatLon { lat: number; lon: number }

export interface Turnpoint extends LatLon {
  name?: string;
  /** Cylinder radius, m (XCTrack style). Default 400. */
  radiusM?: number;
}

export interface PlannerRequest {
  mode: PlanMode;
  /** Launch point (the tapped point). Launch height = ground there. */
  launch: LatLon & { name?: string };
  /** Launch time, epoch ms (the map's current time). */
  startTime: number;
  aircraft: Aircraft;
  /** Ignored for hang gliders (always 'hg'). */
  level: PilotLevel;
  /**
   * Route mode only: turnpoints in order, NOT including the launch. If the last
   * one is the launch (closed loop), the client sends it with `closesLoop`.
   */
  turnpoints?: Turnpoint[];
  /** Route mode: true when the route returns to the launch (goal = launch). */
  closesLoop?: boolean;
}

// ─── Environment the engine samples (built by the server) ────────────────────

export interface ThermalSample {
  /** Convective velocity scale W*, m/s (already effectiveWstar-ed). */
  wstar: number;
  /** Boundary-layer depth, m AGL. */
  blhAgl: number;
  /** Cumulus (condensation) level, m AGL; undefined = blue (no cu). */
  cuBaseAgl?: number;
  /** Low cloud cover %, if known. */
  cloudLow?: number;
  /** Precipitation mm/h, if known. */
  precip?: number;
}

export interface AirspaceCap {
  /** Floor of the lowest relevant sector above the ground here, m AMSL. */
  floorM: number;
  name: string;
}

/**
 * Synchronous environment. The server preloads everything the run can touch
 * (thermal grid, wind corridor, terrain tiles, airspace) and then the engine
 * samples it freely.
 */
export interface PlannerEnv {
  /** Ground height m AMSL; null = no data (treat as sea level water). */
  groundM(lat: number, lon: number): number | null;
  /** Sea or large water body (not landable, no thermals). */
  isWater(lat: number, lon: number): boolean;
  /** Thermal conditions at a place/time; null = outside the thermal grid. */
  thermal(lat: number, lon: number, t: number): ThermalSample | null;
  /** Wind vector at a place/time/height: u = east, v = north, m/s (the way the air MOVES). */
  wind(lat: number, lon: number, t: number, zAmsl: number): { u: number; v: number };
  /** Lowest airspace floor that caps flight here (already AGL-resolved), or null. */
  airspaceCap(lat: number, lon: number): AirspaceCap | null;
  /** Name of a no-fly area here at height zAmsl, or null. Siteguide no-fly marks
   *  stop at their top (100 m AGL), so a pilot above it overflies; airspace from
   *  the surface has no top. Omit zAmsl to count every mark (e.g. at launch). */
  noFly(lat: number, lon: number, zAmsl?: number): string | null;
}

// ─── Result ──────────────────────────────────────────────────────────────────

export type Phase = 'launch' | 'climb' | 'glide' | 'land';

export interface PathPoint extends LatLon {
  t: number;
  /** m AMSL */
  alt: number;
  /** m AMSL (0 over water / no data) */
  ground: number;
  phase: Phase;
  /** Cumulative distance flown over the ground along the path, m. */
  dist: number;
}

export interface ThermalUse extends LatLon {
  /** Where the climb ended (drifted with the wind). */
  exit: LatLon;
  tStart: number;
  tEnd: number;
  /** Average achieved climb, m/s. */
  climb: number;
  /** m AMSL */
  baseAlt: number;
  topAlt: number;
  /** What capped the climb. */
  cappedBy: 'thermal-top' | 'cloud' | 'airspace' | 'max-altitude' | 'weakening';
}

export interface ProfileSample {
  /** Distance along the path, m. */
  dist: number;
  t: number;
  alt: number;
  ground: number;
  /** Usable ceiling here (lowest of thermal top / cloud rule / airspace − buffer / 10,000 ft), m AMSL. */
  ceiling: number;
  /** Airspace floor here (before buffer), m AMSL, or null. */
  airspaceFloor: number | null;
}

export type WarningKind =
  | 'pg-limit-25nm'      // goes beyond 25 nm from launch (PG2-3 hard warning, HG info; none for PG4-5)
  | 'airspace'           // a climb was capped by airspace
  | 'no-fly'             // path/leg enters a no-fly area
  | 'water'              // landing (or long glide) over water
  | 'no-thermals'        // no usable thermals at launch time
  | 'thermal-window'     // flight ended because thermals finished for the day
  | 'terrain'            // couldn't clear terrain ahead
  | 'into-wind'          // a leg is into a wind above ~70% of trim speed
  | 'outside-forecast'   // left the forecast area (thermal grid / wind corridor)
  | 'strong-wind'        // wind at launch above the level's comfortable limit
  | 'info';

export interface PlanWarning { kind: WarningKind; message: string; at?: LatLon }

export type EndReason =
  | 'no-lift'            // below decision height with no thermal in reach
  | 'terrain'
  | 'thermal-window'
  | 'no-fly'
  | 'goal'               // route completed
  | 'outside-forecast'
  | 'max-time'
  | 'pg-limit';          // PG2-3: lands at 25 nm from launch (their limit)

export interface FlightRun {
  /** Max mode: the heading flown (deg true). Route mode: undefined. */
  heading?: number;
  path: PathPoint[];
  thermals: ThermalUse[];
  profile: ProfileSample[];
  landing: PathPoint;
  endReason: EndReason;
  /** Straight-line launch → landing, m. */
  straightDist: number;
  /** Ground distance flown along the path, m. */
  pathDist: number;
  durationS: number;
}

export interface TurnpointResult {
  index: number;
  name: string;
  lat: number;
  lon: number;
  radiusM: number;
  status: 'reached' | 'marginal' | 'not-reached';
  eta?: number;
  arrivalAlt?: number;
  arrivalAgl?: number;
}

export interface RouteScore {
  kind: 'free' | 'flat-triangle' | 'fai-triangle' | 'out-and-return';
  /** Task distance (through the turnpoints), m. */
  distM: number;
  /** XContest-style points ≈ km × multiplier (approximate). */
  points: number;
  multiplier: number;
  /** For triangles: shortest leg as a share of the total (FAI needs ≥ 0.28). */
  minLegShare?: number;
}

export interface PlannerResult {
  request: PlannerRequest;
  /** The run shown as the answer (max mode: the farthest heading). */
  best: FlightRun;
  /** Max mode: every heading tried (for the fan / possible-reach area). */
  fan?: FlightRun[];
  /** Max mode: polygon (launch + fan landing points in heading order). */
  reach?: LatLon[];
  /** Route mode: per-turnpoint results (in flown order). */
  turnpoints?: TurnpointResult[];
  /** Route mode, closed loops: the same route flown the other way round. */
  reverse?: { completed: boolean; durationS: number; straightDist: number; pathDist: number; endReason: EndReason };
  score?: RouteScore;
  /**
   * Thermals vary (random spacing and strength, seeded by the request), so the
   * plan is flown on several "days" and `best` is the typical one. lowM/highM:
   * 2nd shortest / 2nd longest (max mode: straight distance; route: distance flown).
   * Route mode: goals = days that completed the route.
   */
  spread?: { lowM: number; highM: number; days: number; goals?: number };
  warnings: PlanWarning[];
  /** Settings used (so the UI can show its assumptions). */
  assumptions: Record<string, string | number>;
  /** Forecast run the data came from (for display). */
  dataNote?: string;
}

// ─── Saved / shared plans ─────────────────────────────────────────────────────

export interface SavedPlan {
  id: string;
  shareId: string;
  name: string;
  request: PlannerRequest;
  /** Short summary at save time (distance, duration), for lists. */
  summary?: { straightDist: number; durationS: number; completed?: boolean };
  createdAt: string;
  updatedAt: string;
  /** True when the requesting pilot owns it. */
  mine?: boolean;
}

/** 25 nautical miles in metres: PG2–PG4 limit from launch (SAFA). */
export const PG_LIMIT_M = 25 * 1852;
/** Fixed buffer below airspace floors: 200 ft. */
export const AIRSPACE_BUFFER_M = 200 * 0.3048;
/** Planner's maximum altitude: 10,000 ft AMSL (Jon, 2026-12-07). */
export const MAX_ALT_M = 10000 * 0.3048;
