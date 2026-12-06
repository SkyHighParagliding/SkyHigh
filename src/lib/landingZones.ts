// Which siteguide landing marking a point is in, for the weather maps'
// tapped-point card. Data is GET /api/sites/xc/zones (siteguide's XCTrack JSON),
// which carries each zone's class (LZ / NoLZ / EmgyLZ), its name and, for most,
// a written description. Siteguide has only these three landing classes; the
// labels use siteguide's own meaning (EmgyLZ = genuine emergencies only).
import { featureContains } from './airspaceConflict';

export type LandingKind = 'LZ' | 'NoLZ' | 'EmgyLZ';

export const LANDING_KINDS: Record<LandingKind, { label: string; color: string }> = {
  LZ: { label: 'Landing zone', color: '#22c55e' },
  NoLZ: { label: 'No landing', color: '#ef4444' },
  EmgyLZ: { label: 'Emergency landing only', color: '#f97316' },
};

export interface LandingZoneHit {
  kind: LandingKind;
  /** The zone's own name with the class prefix removed; '' when it has none. */
  name: string;
  description: string | null;
}

/** Landing markings containing (lat, lon). No-landing first, then emergency, then LZ. */
export function landingZonesAt(lat: number, lon: number, zones: GeoJSON.FeatureCollection | null): LandingZoneHit[] {
  if (!zones) return [];
  const order: LandingKind[] = ['NoLZ', 'EmgyLZ', 'LZ'];
  const hits: LandingZoneHit[] = [];
  for (const f of zones.features) {
    const p = f.properties as { zoneType?: string; name?: string; description?: string | null } | null;
    const kind = p?.zoneType as LandingKind | undefined;
    if (!kind || !(kind in LANDING_KINDS) || !featureContains(f, lon, lat)) continue;
    const raw = (p?.name ?? '').trim();
    // "LZ: Pod's" → "Pod's"; a bare "LZ" → ''.
    const name = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1).trim() : (raw === kind ? '' : raw);
    hits.push({ kind, name, description: p?.description?.trim() || null });
  }
  return hits.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}
