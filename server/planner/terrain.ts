/**
 * Flight planner: ground height and water for the area a flight can reach.
 *
 * AWS terrarium tiles at zoom 9 (~240 m/px in Victoria), the same source and
 * sharp decoding as server/grid/elevationPoint.ts (which uses z12 for single
 * points). height = R·256 + G + B/256 − 32768. Decoded tiles sit in an LRU
 * (96 tiles ≈ 25 MB as Float32); each loaded area also keeps its own snapshot
 * of the tiles it needs, so sampling stays synchronous and an eviction during
 * a simulation can't pull a tile out from under it.
 *
 * Water = outside the coastline (shared land mask, Mean High Water) or ground
 * ≤ 0 m. The mask covers 139–151.5°E, 33–44°S; outside it only height counts.
 */

import sharp from "sharp";
import createLogger from "../utils/logger.js";
import { isOnLand, MASK_BOUNDS } from "../../shared/landMask.generated.js";
import type { BBox } from "./windCorridor.js";

const log = createLogger("planner:terrain");

const ZOOM = 9;
const TILE = 256;
const N = 2 ** ZOOM;
const LRU_MAX = 96;
const CONCURRENCY = 12;
const TILE_URL = (x: number, y: number) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${ZOOM}/${x}/${y}.png`;
const USER_AGENT = "SkyHigh/1.0 (paragliding club weather platform)";

/** Decoded tile, metres; NaN = nodata. */
type Tile = Float32Array;

const lru = new Map<string, Tile>();
const inFlight = new Map<string, Promise<Tile | null>>();

function lruGet(k: string): Tile | undefined {
  const v = lru.get(k);
  if (v) { lru.delete(k); lru.set(k, v); }
  return v;
}
function lruSet(k: string, v: Tile) {
  lru.delete(k);
  lru.set(k, v);
  while (lru.size > LRU_MAX) lru.delete(lru.keys().next().value!);
}

/** Absolute pixel position (fractional) in the z9 world. */
function worldPx(lat: number, lon: number): [number, number] {
  const x = ((lon + 180) / 360) * N * TILE;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * N * TILE;
  return [x, y];
}

async function fetchTile(x: number, y: number): Promise<Tile | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, 400 * 2 ** (attempt - 1)));
    try {
      const res = await fetch(TILE_URL(x, y), { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(10000) });
      if (res.status === 404) return null;
      if (!res.ok) continue;
      const { data, info } = await sharp(Buffer.from(await res.arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
      const ch = info.channels;
      const out = new Float32Array(TILE * TILE);
      for (let i = 0; i < TILE * TILE; i++) {
        const b = i * ch;
        const r = data[b], g = data[b + 1], bl = data[b + 2];
        out[i] = r === 0 && g === 0 && bl === 0 ? NaN : r * 256 + g + bl / 256 - 32768;
      }
      return out;
    } catch (e) {
      log.warn(`terrain tile ${ZOOM}/${x}/${y} attempt ${attempt + 1} failed: ${e instanceof Error ? e.message : e}`);
    }
  }
  log.error(`terrain tile ${ZOOM}/${x}/${y} unavailable`);
  return null;
}

function loadTile(x: number, y: number): Promise<Tile | null> {
  const k = `${x}/${y}`;
  const hit = lruGet(k);
  if (hit) return Promise.resolve(hit);
  const pending = inFlight.get(k);
  if (pending) return pending;
  const p = fetchTile(x, y).then(t => {
    inFlight.delete(k);
    if (t) lruSet(k, t);
    return t;
  });
  inFlight.set(k, p);
  return p;
}

export interface Terrain {
  /** Ground m AMSL (bilinear, sea clamped to 0); null = no tile / nodata. */
  groundM(lat: number, lon: number): number | null;
  isWater(lat: number, lon: number): boolean;
  tiles: number;
  /** Tiles fetched over the network for this build. */
  fetched: number;
  failed: number;
}

/** Preload every z9 tile covering the bbox, then sample synchronously. */
export async function loadTerrain(b: BBox): Promise<Terrain> {
  const [x0, y0] = worldPx(b.latMax, b.lonMin);
  const [x1, y1] = worldPx(b.latMin, b.lonMax);
  const tx0 = Math.floor(x0 / TILE), tx1 = Math.floor(x1 / TILE);
  const ty0 = Math.floor(y0 / TILE), ty1 = Math.floor(y1 / TILE);
  const want: [number, number][] = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) want.push([tx, ty]);

  const snap = new Map<string, Tile>();
  let fetched = 0, failed = 0, next = 0;
  const worker = async () => {
    while (next < want.length) {
      const [tx, ty] = want[next++];
      const k = `${tx}/${ty}`;
      if (!lru.has(k) && !inFlight.has(k)) fetched++;
      const t = await loadTile(tx, ty);
      if (t) snap.set(k, t); else failed++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, want.length) }, worker));
  if (fetched || failed) log.info(`terrain: ${want.length} z${ZOOM} tiles (${fetched} fetched, ${failed} failed)`);

  /** Raw height at absolute pixel centre (X, Y); NaN when unknown. */
  const px = (X: number, Y: number): number => {
    const tx = Math.floor(X / TILE), ty = Math.floor(Y / TILE);
    const t = snap.get(`${tx}/${ty}`);
    if (!t) return NaN;
    return t[(Y - ty * TILE) * TILE + (X - tx * TILE)];
  };

  const raw = (lat: number, lon: number): number | null => {
    const [x, y] = worldPx(lat, lon);
    // Pixel centres sit at +0.5.
    const fx = x - 0.5, fy = y - 0.5;
    const X = Math.floor(fx), Y = Math.floor(fy);
    const dx = fx - X, dy = fy - Y;
    const v00 = px(X, Y), v10 = px(X + 1, Y), v01 = px(X, Y + 1), v11 = px(X + 1, Y + 1);
    const vals = [v00, v10, v01, v11];
    if (vals.every(Number.isNaN)) return null;
    if (vals.some(Number.isNaN)) {
      // Edge of data: nearest valid pixel.
      const nearest = dx < 0.5 ? (dy < 0.5 ? v00 : v01) : (dy < 0.5 ? v10 : v11);
      return Number.isNaN(nearest) ? vals.find(v => !Number.isNaN(v))! : nearest;
    }
    return (v00 * (1 - dx) + v10 * dx) * (1 - dy) + (v01 * (1 - dx) + v11 * dx) * dy;
  };

  const inMask = (lat: number, lon: number) =>
    lon >= MASK_BOUNDS.lonMin && lon < MASK_BOUNDS.lonMax && lat > MASK_BOUNDS.latMin && lat <= MASK_BOUNDS.latMax;

  return {
    tiles: want.length,
    fetched,
    failed,
    groundM(lat, lon) {
      const h = raw(lat, lon);
      return h == null ? null : Math.max(0, h);
    },
    isWater(lat, lon) {
      if (inMask(lat, lon) && !isOnLand(lon, lat)) return true;
      const h = raw(lat, lon);
      return h == null || h <= 0;
    },
  };
}
