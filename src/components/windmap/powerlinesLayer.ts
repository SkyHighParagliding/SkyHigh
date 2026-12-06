import type { GeoProjection } from 'd3-geo';
import type { MapRenderContext } from './MapCanvas';

/**
 * "Known power lines": Vicmap Infrastructure – Power Line (DEECA, CC BY 4.0),
 * every overhead LV / HV / transmission line in Victoria. Not verified or
 * audited by DEECA, so the card says so. Served as z12 tiles by
 * GET /api/sites/powerlines/:x/:y (baked by scripts/bake-powerlines.mjs) and
 * fetched only for tiles in view once zoomed in, so a phone never downloads
 * the whole state. Each tile is cached as a Path2D in projected units, so a
 * frame is one transform + one stroke per tile.
 */

export const POWERLINES_TILE_Z = 12;
/** Below this the lines are a yellow smear over towns (and too many tiles). */
export const POWERLINES_MIN_ZOOM = 12;
export const POWERLINE_COLOR = '#eab308'; // same yellow as siteguide power lines
export const VICMAP_POWERLINES_ATTRIBUTION = 'Power lines © State of Victoria (DEECA), CC BY 4.0';

interface TileLine { volt: string; pts: [number, number][] } // [lon, lat]
interface Tile { lines: TileLine[]; lv: Path2D; hv: Path2D }
type Entry = Tile | 'loading' | 'error';

// Paths are in projection units, so they belong to one projection object.
const tileCache = new Map<string, Entry>();
let cacheProjection: GeoProjection | null = null;
const listeners = new Set<() => void>();
let inFlight = 0;
const MAX_IN_FLIGHT = 4;

/** Call `cb` whenever a tile finishes loading (so a tapped-point card can refresh). */
export function onPowerlineTilesLoaded(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

const n = 2 ** POWERLINES_TILE_Z;
const tileX = (lon: number) => Math.floor(((lon + 180) / 360) * n);
const tileY = (lat: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
};

function buildTile(json: { v: string[]; lines: number[][] }, projection: GeoProjection): Tile {
  const lines: TileLine[] = [];
  const lv = new Path2D(), hv = new Path2D();
  for (const enc of json.lines) {
    const volt = json.v[enc[0]] ?? '?';
    const pts: [number, number][] = [];
    let x = 0, y = 0;
    for (let i = 1; i + 1 < enc.length; i += 2) {
      x = i === 1 ? enc[i] : x + enc[i];
      y = i === 1 ? enc[i + 1] : y + enc[i + 1];
      pts.push([x / 1e5, y / 1e5]);
    }
    if (pts.length < 2) continue;
    lines.push({ volt, pts });
    const path = volt === 'LV' ? lv : hv;
    pts.forEach((p, i) => {
      const pr = projection(p);
      if (!pr) return;
      if (i === 0) path.moveTo(pr[0], pr[1]); else path.lineTo(pr[0], pr[1]);
    });
  }
  return { lines, lv, hv };
}

function requestTile(key: string, projection: GeoProjection) {
  if (tileCache.has(key) || inFlight >= MAX_IN_FLIGHT) return;
  tileCache.set(key, 'loading');
  inFlight++;
  fetch(`/api/sites/powerlines/${key}`)
    .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
    .then(json => {
      if (projection !== cacheProjection) return; // map was rebuilt meanwhile
      tileCache.set(key, buildTile(json, projection));
      listeners.forEach(cb => cb());
    })
    .catch(() => { tileCache.set(key, 'error'); })
    .finally(() => { inFlight--; });
}

/** Tiles covering the visible map, or null when zoomed out past POWERLINES_MIN_ZOOM. */
function visibleTiles(c: MapRenderContext): string[] | null {
  if (Math.log2(c.transform.k / 256) < POWERLINES_MIN_ZOOM) return null;
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const [sx, sy] of [[0, 0], [c.width, 0], [0, c.height], [c.width, c.height]] as [number, number][]) {
    const g = c.projection.invert!(c.transform.invert([sx, sy]));
    if (!g) continue;
    if (g[0] < minLon) minLon = g[0]; if (g[0] > maxLon) maxLon = g[0];
    if (g[1] < minLat) minLat = g[1]; if (g[1] > maxLat) maxLat = g[1];
  }
  if (!Number.isFinite(minLon)) return null;
  const keys: string[] = [];
  for (let x = tileX(minLon); x <= tileX(maxLon); x++) {
    for (let y = tileY(maxLat); y <= tileY(minLat); y++) keys.push(`${x}/${y}`);
  }
  return keys.length > 24 ? null : keys; // a huge canvas at the threshold: skip, don't flood
}

/** Draw the Vicmap power lines in view (fetching any missing tiles). */
export function drawPowerlines(c: MapRenderContext) {
  if (c.projection !== cacheProjection) { tileCache.clear(); cacheProjection = c.projection; }
  const keys = visibleTiles(c);
  if (!keys) return;
  const { ctx, transform: t } = c;
  ctx.save();
  ctx.translate(t.x, t.y);
  ctx.scale(t.k, t.k);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const tiles: Tile[] = [];
  for (const key of keys) {
    const e = tileCache.get(key);
    if (e === undefined) requestTile(key, c.projection);
    else if (typeof e === 'object') tiles.push(e);
  }
  // Dark edge first (all tiles), then the yellow, so crossings stay clean.
  for (const [width, color] of [[3.6, 'rgba(0,0,0,0.5)'], [2, POWERLINE_COLOR]] as const) {
    ctx.strokeStyle = color;
    for (const tile of tiles) {
      ctx.lineWidth = width / t.k;
      ctx.stroke(tile.hv);
      ctx.lineWidth = (width - 0.4) / t.k; // LV a touch thinner than HV
      ctx.stroke(tile.lv);
    }
  }
  ctx.restore();
}

/** Metres from (lat, lon) to a polyline (local flat approximation). */
function distanceM(pts: [number, number][], lat: number, lon: number): number {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180), ky = 110540;
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const ax = (pts[i - 1][0] - lon) * kx, ay = (pts[i - 1][1] - lat) * ky;
    const bx = (pts[i][0] - lon) * kx, by = (pts[i][1] - lat) * ky;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    const s = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(ax + s * dx, ay + s * dy));
  }
  return best;
}

/** "LV" → "Low voltage", "22 KV" → "22 kV". */
export function formatVoltage(v: string): string {
  if (v === 'LV') return 'Low voltage';
  return v.replace(/\s*KV$/i, ' kV');
}

/** Distinct voltages of the loaded Vicmap lines within `toleranceM` of the point, highest first. */
export function powerlinesNear(lat: number, lon: number, toleranceM: number): string[] {
  if (toleranceM <= 0) return [];
  const cx = tileX(lon), cy = tileY(lat);
  const found = new Set<string>();
  for (let x = cx - 1; x <= cx + 1; x++) {
    for (let y = cy - 1; y <= cy + 1; y++) {
      const e = tileCache.get(`${x}/${y}`);
      if (!e || typeof e !== 'object') continue;
      for (const line of e.lines) if (!found.has(line.volt) && distanceM(line.pts, lat, lon) <= toleranceM) found.add(line.volt);
    }
  }
  const kv = (v: string) => (v === 'LV' ? 0 : parseFloat(v) || 0);
  return [...found].sort((a, b) => kv(b) - kv(a));
}
