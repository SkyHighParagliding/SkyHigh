// Which siteguide marking the tapped point is on, for the weather maps'
// tapped-point card. Data is GET /api/sites/xc/zones (siteguide's XCTrack JSON),
// which carries each marking's class, its name and, for most, a written
// description. Labels use siteguide's own meaning (EmgyLZ = genuine emergencies
// only; siteguide has no "preferred / non-preferred" LZ class).
// Shapes match when the point is inside; power lines (lines, no inside) match
// when the point is within a tolerance the caller sets from the zoom.
import { featureContains } from './airspaceConflict';

export type MarkingKind = 'NoFly' | 'NoLZ' | 'Powerline' | 'Haz' | 'NoLaunch' | 'EmgyLZ' | 'LZ';

/** In card order: most restrictive first. Colours match the map (xcMapUtils). */
export const MARKING_KINDS: Record<MarkingKind, { label: string; color: string }> = {
  NoFly: { label: 'No fly zone', color: '#dc2626' },
  NoLZ: { label: 'No landing', color: '#ef4444' },
  Powerline: { label: 'Power line', color: '#eab308' },
  Haz: { label: 'Hazard', color: '#f59e0b' },
  NoLaunch: { label: 'No launching', color: '#a855f7' },
  EmgyLZ: { label: 'Emergency landing only', color: '#f97316' },
  LZ: { label: 'Landing zone', color: '#22c55e' },
};
const ORDER = Object.keys(MARKING_KINDS) as MarkingKind[];

export interface MarkingHit {
  kind: MarkingKind;
  /** The marking's own name with the class prefix removed; '' when it has none. */
  name: string;
  description: string | null;
}

const EARTH_R = 6378137;

/** Metres from (lat, lon) to the nearest point of a LineString (local flat approximation). */
function distanceToLineM(coords: number[][], lat: number, lon: number): number {
  const kx = (Math.PI / 180) * EARTH_R * Math.cos((lat * Math.PI) / 180);
  const ky = (Math.PI / 180) * EARTH_R;
  let best = Infinity;
  for (let i = 1; i < coords.length; i++) {
    const ax = (coords[i - 1][0] - lon) * kx, ay = (coords[i - 1][1] - lat) * ky;
    const bx = (coords[i][0] - lon) * kx, by = (coords[i][1] - lat) * ky;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

/**
 * Siteguide markings at (lat, lon), most restrictive first. `lineToleranceM` is
 * how close a power line must be to count (pass 0 to skip lines, e.g. when
 * zoomed out past where the markings are drawn).
 */
export function markingsAt(
  lat: number, lon: number, zones: GeoJSON.FeatureCollection | null, lineToleranceM: number,
): MarkingHit[] {
  if (!zones) return [];
  const hits: MarkingHit[] = [];
  for (const f of zones.features) {
    const p = f.properties as { zoneType?: string; name?: string; description?: string | null } | null;
    const kind = p?.zoneType as MarkingKind | undefined;
    if (!kind || !(kind in MARKING_KINDS) || !f.geometry) continue;
    const g = f.geometry;
    const on = g.type === 'LineString'
      ? lineToleranceM > 0 && distanceToLineM(g.coordinates as number[][], lat, lon) <= lineToleranceM
      : featureContains(f, lon, lat);
    if (!on) continue;
    const raw = (p?.name ?? '').trim();
    // "LZ: Pod's" → "Pod's"; a bare "LZ" or "Powerline: powerline" → ''.
    let name = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1).trim() : (raw === kind ? '' : raw);
    const squash = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
    if (squash(name) === squash(MARKING_KINDS[kind].label) || squash(name) === squash(kind)) name = '';
    // A few descriptions carry markdown links: keep the link text only.
    const description = p?.description?.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim() || null;
    // Siteguide often draws one hazard as several identical pieces (e.g. the two
    // Grange Rd power lines): list each name + description once.
    if (hits.some(h => h.kind === kind && h.name === name && h.description === description)) continue;
    hits.push({ kind, name, description });
  }
  return hits.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}
