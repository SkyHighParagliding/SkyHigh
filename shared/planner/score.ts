/**
 * XContest-style route score for the flight planner (approximate).
 *
 * - Closed loop with exactly 3 distinct vertices (launch + 2 TPs): triangle on them.
 * - Closed loop of launch + 3 TPs: triangle on the 3 TPs (launch is start/finish).
 *   Triangle: FAI when the shortest leg ≥ 28% of the perimeter (×1.4), else flat (×1.2).
 * - Closed loop with 1 TP: out-and-return, ×1.0 (XContest has no separate
 *   out-and-return multiplier we can be sure of, so it is scored as free distance).
 * - Anything else: free distance through the turnpoints, ×1.0.
 */
import type { LatLon, RouteScore } from './types.js';
import { distanceM } from './geo.js';

/** Points closer than this are treated as the same vertex, m. */
const SAME_POINT_M = 100;

const round1 = (x: number) => Math.round(x * 10) / 10;

function pathLength(pts: LatLon[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) d += distanceM(pts[i - 1], pts[i]);
  return d;
}

function dedupe(pts: LatLon[]): LatLon[] {
  const out: LatLon[] = [];
  for (const p of pts) if (!out.some(q => distanceM(p, q) < SAME_POINT_M)) out.push(p);
  return out;
}

function triangle(a: LatLon, b: LatLon, c: LatLon): RouteScore {
  const legs = [distanceM(a, b), distanceM(b, c), distanceM(c, a)];
  const total = legs[0] + legs[1] + legs[2];
  const minLegShare = total > 0 ? Math.min(...legs) / total : 0;
  const fai = minLegShare >= 0.28;
  const multiplier = fai ? 1.4 : 1.2;
  return {
    kind: fai ? 'fai-triangle' : 'flat-triangle',
    distM: total,
    points: round1((total / 1000) * multiplier),
    multiplier,
    minLegShare,
  };
}

/**
 * @param turnpoints in flown order, NOT including a final return to launch.
 * @param closesLoop the route returns to the launch.
 */
export function scoreRoute(launch: LatLon, turnpoints: LatLon[], closesLoop: boolean): RouteScore {
  // Drop a trailing turnpoint that is the launch itself.
  const tps = turnpoints.slice();
  if (closesLoop && tps.length && distanceM(tps[tps.length - 1], launch) < SAME_POINT_M) tps.pop();

  if (closesLoop) {
    const verts = dedupe([launch, ...tps]);
    if (verts.length === 2) {
      const d = 2 * distanceM(verts[0], verts[1]);
      return { kind: 'out-and-return', distM: d, points: round1(d / 1000), multiplier: 1 };
    }
    if (verts.length === 3) return triangle(verts[0], verts[1], verts[2]);
    if (verts.length === 4 && dedupe(tps).length === 3) return triangle(tps[0], tps[1], tps[2]);
    const d = pathLength([launch, ...tps, launch]);
    return { kind: 'free', distM: d, points: round1(d / 1000), multiplier: 1 };
  }
  const d = pathLength([launch, ...tps]);
  return { kind: 'free', distM: d, points: round1(d / 1000), multiplier: 1 };
}
