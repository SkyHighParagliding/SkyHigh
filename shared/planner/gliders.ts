/**
 * Default glider + pilot values for the flight planner. One place to tune.
 * Speeds km/h in the tables (pilots think in km/h), converted by the engine.
 * See wiki/future/flight-planner-plan.md ("Pilot level toggle", "Assumptions").
 */
import type { PilotLevel } from './types.js';

export interface PolarPoint { speedKmh: number; sinkMs: number }

export interface GliderProfile {
  label: string;
  /** Three polar points: min sink, trim, top speed. Fitted with a parabola. */
  polar: [PolarPoint, PolarPoint, PolarPoint];
  /** Fastest speed this pilot level will use (PG2-3: half bar). */
  maxSpeedKmh: number;
  /** Sink while circling in a thermal, m/s. */
  circlingSinkMs: number;
  /** Achieved share of thermal core strength (core ≈ CORE_FACTOR × W*). */
  climbShare: number;
  /** Leave a thermal when the achieved climb drops below this, m/s. */
  leaveClimbMs: number;
  /** MacCready setting for speed-to-fly, m/s; null = use the expected climb. */
  macCready: number | null;
  /** Below this AGL with no thermal in reach → commit to landing, m. */
  landDecisionAgl: number;
  /** Terrain clearance kept on glides over high ground, m. */
  terrainClearance: number;
  /** A thermal is only usable if reached at or above this AGL, m. */
  minThermalAgl: number;
  /**
   * Time to find and centre each thermal, s: drifting with no height gain. It
   * counts in the thermal's average climb, so it also lowers the MacCready
   * speed-to-fly. Calibrated 2026-12-10 (scripts/planner/calibrate.ts): without
   * it the model found every thermal instantly and glided at ~50 km/h.
   */
  searchS: number;
}

/**
 * Thermal core updraft ≈ CORE_FACTOR × W* (cores are stronger than the BL average).
 * Calibrated 2026-12-10 against ausrasp.com (scripts/planner/calibrate.ts): 2.0
 * gave ~2× their distances; 1.45 makes PG4-5 climb ≈ W* − circling sink (their
 * model) and PG2-3 a little less.
 */
export const CORE_FACTOR = 1.45;
/** A thermal needs at least this deep a boundary layer to be usable, m AGL (ausrasp's working-band minimum). */
export const MIN_BAND_M = 300;
/** Average sinking air between thermals, m/s. */
export const AIRMASS_SINK_MS = 0.3;
/** Thermal spacing ≈ SPACING_FACTOR × boundary-layer depth, clamped. */
export const SPACING_FACTOR = 2.0;
export const SPACING_MIN_M = 1500;
export const SPACING_MAX_M = 8000;
/** Weakest thermal worth using at all, m/s achieved. */
export const MIN_USABLE_CLIMB_MS = 0.3;
/** Default turnpoint cylinder, m. */
export const DEFAULT_TP_RADIUS_M = 400;

// Paraglider polars by pilot level (Jon, 12 Dec 2026): PG2-3 fly low EN-B,
// PG4 high EN-B, PG5 EN-C/D. Typical published figures for each class, rounded;
// glide at trim (still air) ≈ 8.7, 9.6 and 10.3.
const PG_LOW_B: GliderProfile['polar'] = [
  { speedKmh: 29, sinkMs: 1.05 },
  { speedKmh: 36, sinkMs: 1.15 },
  { speedKmh: 48, sinkMs: 1.9 },
];
const PG_HIGH_B: GliderProfile['polar'] = [
  { speedKmh: 30, sinkMs: 1.0 },
  { speedKmh: 38, sinkMs: 1.1 },
  { speedKmh: 53, sinkMs: 2.1 },
];
const PG_C_D: GliderProfile['polar'] = [
  { speedKmh: 31, sinkMs: 0.95 },
  { speedKmh: 39, sinkMs: 1.05 },
  { speedKmh: 57, sinkMs: 2.2 },
];

const HG_POLAR: GliderProfile['polar'] = [
  { speedKmh: 35, sinkMs: 0.9 },
  { speedKmh: 45, sinkMs: 1.05 },
  { speedKmh: 70, sinkMs: 2.5 },
];

/** PG4 and PG5 pilot behaviour; their gliders (polar, top speed) differ. */
const PG_ADVANCED: Omit<GliderProfile, 'label' | 'polar' | 'maxSpeedKmh'> = {
  circlingSinkMs: 1.1,
  climbShare: 0.70,
  leaveClimbMs: 0.8,
  macCready: null,
  landDecisionAgl: 250,
  terrainClearance: 120,
  minThermalAgl: 125,
  searchS: 90,
};

export const GLIDERS: Record<PilotLevel, GliderProfile> = {
  pg23: {
    label: 'PG2-3 (low EN-B)',
    polar: PG_LOW_B,
    maxSpeedKmh: (36 + 48) / 2, // half bar
    circlingSinkMs: 1.1,
    climbShare: 0.55,
    leaveClimbMs: 0.5,
    macCready: 0.5,
    landDecisionAgl: 400,
    terrainClearance: 200,
    minThermalAgl: 200,
    searchS: 120,
  },
  pg4: { ...PG_ADVANCED, label: 'PG4 (high EN-B)', polar: PG_HIGH_B, maxSpeedKmh: 53 },
  pg5: { ...PG_ADVANCED, label: 'PG5 (EN-C/D)', polar: PG_C_D, maxSpeedKmh: 57 },
  hg: {
    label: 'Hang glider (mid level)',
    polar: HG_POLAR,
    maxSpeedKmh: 70,
    circlingSinkMs: 1.0,
    climbShare: 0.70,
    leaveClimbMs: 0.8,
    macCready: null,
    landDecisionAgl: 250,
    terrainClearance: 120,
    minThermalAgl: 125,
    searchS: 90,
  },
};

/** Trim speed of a profile, km/h (the middle polar point). */
export const trimKmh = (g: GliderProfile) => g.polar[1].speedKmh;

/** A level from a request or a saved plan; the old combined 'pg45' reads as PG5
 *  (those plans were made with no launch limit). null = not a level. */
export function normalizeLevel(l: unknown): PilotLevel | null {
  if (l === 'pg45') return 'pg5';
  return l === 'pg23' || l === 'pg4' || l === 'pg5' || l === 'hg' ? l : null;
}

/** PG2-3 and PG4 launch only from a flying site (Jon, 12 Dec 2026); PG5 and HG anywhere. */
export function launchMustBeSite(aircraft: 'pg' | 'hg', level: PilotLevel): boolean {
  return aircraft === 'pg' && (level === 'pg23' || level === 'pg4');
}

/** A launch this close to a listed site counts as that site (and snaps to it). */
export const LAUNCH_SITE_RADIUS_M = 2000;
