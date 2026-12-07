/**
 * Flight planner geometry helpers (spherical earth). Pure, no deps.
 * Distances in metres, bearings in degrees true (0 = north, clockwise).
 */
import type { LatLon } from './types.js';

export const EARTH_R = 6371008.8;
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;

/** Normalise an angle to 0 ≤ x < 360. */
export function normDeg(x: number): number {
  const r = x % 360;
  return r < 0 ? r + 360 : r;
}

/** Great-circle (haversine) distance, m. */
export function distanceM(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * D2R;
  const dLon = (b.lon - a.lon) * D2R;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * D2R) * Math.cos(b.lat * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Initial great-circle bearing a → b, degrees 0..360. */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const f1 = a.lat * D2R;
  const f2 = b.lat * D2R;
  const dl = (b.lon - a.lon) * D2R;
  const y = Math.sin(dl) * Math.cos(f2);
  const x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return normDeg(Math.atan2(y, x) * R2D);
}

/** Point reached from p after d metres on initial bearing brg (great circle). */
export function destination(p: LatLon, brg: number, d: number): LatLon {
  const dr = d / EARTH_R;
  const th = brg * D2R;
  const f1 = p.lat * D2R;
  const l1 = p.lon * D2R;
  const sinF2 = Math.sin(f1) * Math.cos(dr) + Math.cos(f1) * Math.sin(dr) * Math.cos(th);
  const f2 = Math.asin(Math.max(-1, Math.min(1, sinF2)));
  const l2 = l1 + Math.atan2(
    Math.sin(th) * Math.sin(dr) * Math.cos(f1),
    Math.cos(dr) - Math.sin(f1) * sinF2,
  );
  return { lat: f2 * R2D, lon: ((l2 * R2D + 540) % 360) - 180 };
}

/** Local flat-earth step: move p by `east` and `north` metres (fine for steps ≲ a few km). */
export function offsetM(p: LatLon, east: number, north: number): LatLon {
  const lat = p.lat + (north / EARTH_R) * R2D;
  const lon = p.lon + (east / (EARTH_R * Math.cos(p.lat * D2R))) * R2D;
  return { lat, lon };
}

/** Unit vector (east, north) for a bearing. */
export function unitFromBearing(brg: number): { e: number; n: number } {
  return { e: Math.sin(brg * D2R), n: Math.cos(brg * D2R) };
}

/** Bearing (deg) a vector (east, north) points to. */
export function bearingOfVector(e: number, n: number): number {
  return normDeg(Math.atan2(e, n) * R2D);
}

/** Linear interpolation between two points (fine for short segments). */
export function lerpLatLon(a: LatLon, b: LatLon, f: number): LatLon {
  return { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f };
}
