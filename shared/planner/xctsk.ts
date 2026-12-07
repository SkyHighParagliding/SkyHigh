/**
 * XCTrack task export for a planned route (pure: no IO, browser + server).
 *
 * Format: https://xctrack.org/Competition_Interfaces.html
 *   - .xctsk file = "Task definition format" version 1 (taskType CLASSIC).
 *   - QR code     = "XCTSK:" + JSON of the compact "format 2"; each turnpoint's
 *     "z" is Google-polyline-encoded [lon, lat, alt, radius]: lon/lat × 1e5,
 *     alt and radius as plain integers, each turnpoint encoded on its own (no
 *     deltas between turnpoints). XCTrack's reference encoder:
 *     https://gitlab.com/xcontest-public/xctrack-public/-/snippets/1927372
 *
 * Task shape (recreational XC, not a competition):
 *   1. Launch, type TAKEOFF (not navigated). Format 2 has no TAKEOFF code, so
 *      in the QR it is a plain cylinder the pilot is already inside at launch.
 *   2. Launch again, type SSS, ELAPSED-TIME start, EXIT direction, larger
 *      radius (default 1 km): the clock starts when the pilot leaves the launch
 *      area, whatever time that is. One time gate = the plan's launch time
 *      (an elapsed-time start only needs the window to be open).
 *   3. The turnpoints in order.
 *   4. Goal = last turnpoint (the launch again for a closed loop), marked ESS so
 *      it is identical to the goal; goal type CYLINDER.
 * XCTrack requires exactly one SSS and one ESS; the exit-start around launch
 * keeps that true even for a one-turnpoint route.
 */
import type { PlannerRequest, Turnpoint } from './types.js';

export const DEFAULT_TP_RADIUS_M = 400;
export const DEFAULT_START_RADIUS_M = 1000;
/** A closing turnpoint this close to launch is the launch (no extra goal added). */
const SAME_POINT_M = 50;

export interface XctskOptions {
  /** Launch height, m AMSL (XCTrack's altSmoothed). Default 0. */
  launchAltM?: number;
  /** Heights of request.turnpoints, m AMSL, same order. Missing = 0. */
  turnpointAltM?: (number | null | undefined)[];
  /** Exit-start cylinder radius round launch, m. Default 1000. */
  startRadiusM?: number;
}

interface TaskPoint {
  name: string;
  lat: number;
  lon: number;
  alt: number;
  radius: number;
  type?: 'TAKEOFF' | 'SSS' | 'ESS';
}

function distM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** "HH:MM:SSZ" (UTC) as XCTrack stores times. */
export function xctrackTime(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(11, 19) + 'Z';
}

function taskPoints(req: PlannerRequest, opts: XctskOptions = {}): TaskPoint[] {
  if (req.mode !== 'route') throw new Error('XCTrack export needs a planned route (max-distance plans have no turnpoints)');
  const tps: Turnpoint[] = req.turnpoints ?? [];
  if (tps.length === 0) throw new Error('XCTrack export needs at least one turnpoint');

  const launchAlt = Math.round(opts.launchAltM ?? 0);
  const launchName = req.launch.name?.trim() || 'Launch';
  const pts: TaskPoint[] = [
    { name: launchName, lat: req.launch.lat, lon: req.launch.lon, alt: launchAlt, radius: DEFAULT_TP_RADIUS_M, type: 'TAKEOFF' },
    { name: `${launchName} start`, lat: req.launch.lat, lon: req.launch.lon, alt: launchAlt,
      radius: Math.round(opts.startRadiusM ?? DEFAULT_START_RADIUS_M), type: 'SSS' },
  ];
  tps.forEach((tp, i) => {
    const isLaunch = distM(tp, req.launch) <= SAME_POINT_M;
    pts.push({
      name: tp.name?.trim() || (isLaunch ? launchName : `TP${i + 1}`),
      lat: tp.lat, lon: tp.lon,
      alt: Math.round(opts.turnpointAltM?.[i] ?? (isLaunch ? launchAlt : 0)),
      radius: Math.round(tp.radiusM ?? DEFAULT_TP_RADIUS_M),
    });
  });
  // Closed loop sent as a flag only: add the launch as the goal.
  if (req.closesLoop && distM(tps[tps.length - 1], req.launch) > SAME_POINT_M) {
    pts.push({ name: launchName, lat: req.launch.lat, lon: req.launch.lon, alt: launchAlt, radius: DEFAULT_TP_RADIUS_M });
  }
  pts[pts.length - 1].type = 'ESS';
  return pts;
}

/** XCTrack task file (.xctsk) object, format version 1. JSON.stringify it to save. */
export function buildXctsk(req: PlannerRequest, opts?: XctskOptions): object {
  const pts = taskPoints(req, opts);
  return {
    taskType: 'CLASSIC',
    version: 1,
    earthModel: 'WGS84',
    turnpoints: pts.map((p) => ({
      ...(p.type ? { type: p.type } : {}),
      radius: p.radius,
      waypoint: { name: p.name, description: p.name, lat: round6(p.lat), lon: round6(p.lon), altSmoothed: p.alt },
    })),
    sss: { type: 'ELAPSED-TIME', direction: 'EXIT', timeGates: [xctrackTime(req.startTime)] },
    goal: { type: 'CYLINDER' },
  };
}

/** XCTrack QR text: "XCTSK:" + compact format-2 JSON. */
export function buildXctskQr(req: PlannerRequest, opts?: XctskOptions): string {
  const pts = taskPoints(req, opts);
  const task = {
    taskType: 'CLASSIC',
    version: 2,
    t: pts.map((p) => {
      const t: { z: string; n: string; t?: number } = {
        z: encodeTurnpoint(p.lon, p.lat, p.alt, p.radius),
        n: p.name,
      };
      if (p.type === 'SSS') t.t = 2;
      else if (p.type === 'ESS') t.t = 3;
      return t;
    }),
    s: { g: [xctrackTime(req.startTime)], d: 2, t: 2 }, // EXIT (obsolete), ELAPSED-TIME
    g: { t: 2 }, // CYLINDER
    e: 0, // WGS84
  };
  return 'XCTSK:' + JSON.stringify(task);
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

// ─── Google polyline algorithm ───────────────────────────────────────────────
// https://developers.google.com/maps/documentation/utilities/polylinealgorithm

/** Encode one signed integer (already scaled). */
export function encodeSignedNum(num: number): string {
  // Values here fit in 32 bits; use plain arithmetic to avoid JS's 32-bit shifts.
  let v = num < 0 ? -2 * num - 1 : 2 * num; // zig-zag: same as ~(num << 1) for negatives
  let out = '';
  while (v >= 0x20) {
    out += String.fromCharCode((0x20 | (v % 32)) + 63);
    v = Math.floor(v / 32);
  }
  return out + String.fromCharCode(v + 63);
}

/** Decode a run of polyline-encoded signed integers (unscaled). */
export function decodeSignedNums(str: string): number[] {
  const out: number[] = [];
  let current = 0, factor = 1;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i) - 63;
    current += (c & 0x1f) * factor;
    factor *= 32;
    if (c < 0x20) {
      out.push(current % 2 === 1 ? -(current + 1) / 2 : current / 2);
      current = 0;
      factor = 1;
    }
  }
  return out;
}

/** Standard Google polyline of [lat, lon] points (deltas, × 1e5). */
export function encodePolyline(points: [number, number][]): string {
  let pLat = 0, pLon = 0, out = '';
  for (const [lat, lon] of points) {
    const iLat = Math.round(lat * 1e5), iLon = Math.round(lon * 1e5);
    out += encodeSignedNum(iLat - pLat) + encodeSignedNum(iLon - pLon);
    pLat = iLat;
    pLon = iLon;
  }
  return out;
}

/** XCTrack format-2 "z": lon, lat (× 1e5), alt m, radius m; no deltas. */
export function encodeTurnpoint(lon: number, lat: number, alt: number, radius: number): string {
  return encodeSignedNum(Math.round(lon * 1e5)) + encodeSignedNum(Math.round(lat * 1e5))
    + encodeSignedNum(Math.round(alt)) + encodeSignedNum(Math.round(radius));
}

/** Inverse of encodeTurnpoint. */
export function decodeTurnpoint(z: string): { lon: number; lat: number; alt: number; radius: number } {
  const [lon, lat, alt, radius] = decodeSignedNums(z);
  return { lon: lon / 1e5, lat: lat / 1e5, alt, radius };
}
