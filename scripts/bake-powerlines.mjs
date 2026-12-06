/**
 * Bakes Vicmap Infrastructure – Power Line into map tiles for the weather maps'
 * "Known power lines" layer.
 *
 * SOURCE. Vicmap Infrastructure – Power Line (DEECA), CC BY 4.0. All of
 * Victoria's overhead distribution (LV + HV) and transmission lines; no service
 * lines or private lines. Not verified or audited: the map says so.
 * Ordered free from Vicmap Datashare (Shapefile, Geographicals on GDA2020, all
 * area available); the order arrives as an emailed zip. Update twice a year.
 * https://discover.data.vic.gov.au/dataset/vicmap-infrastructure-power-line
 *
 * The source is a build input and is NOT committed (data/vicmap-powerline/ is
 * gitignored). Unzip the order into data/vicmap-powerline/, then:
 *   node scripts/bake-powerlines.mjs
 *
 * OUTPUT. server/data/vicmap_powerlines.bin: every line bucketed into the Web
 * Mercator z12 tiles its bounding box touches (a line can sit in two),
 * simplified to 2 m (Douglas–Peucker; drops ~64% of points, invisible at the
 * zooms drawn), coordinates as integer 1e-5 degrees (~1 m), delta-encoded.
 * Each tile is its own gzipped JSON body, so the server can send it as-is:
 *   [u32 LE header length][header JSON][tile gzip blobs...]
 *   header = { z, q, voltages, source, baked, tiles: { "x/y": [offset, length] } }
 *   tile body (gunzipped) = { v: voltages, lines: [[vIdx, x0, y0, dx, dy, ...], ...] }
 * GDA2020 vs WGS84 differs by under 2 m here, far below what's drawn.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const BASE = new URL('../data/vicmap-powerline/ll_gda2020/esrishape/whole_of_dataset/victoria/VMFEAT/POWER_LINE', import.meta.url);
const OUT = new URL('../server/data/vicmap_powerlines.bin', import.meta.url);
const Z = 12;
const Q = 1e5;
const SIMPLIFY_M = 2;

/** Douglas–Peucker on [x, y] in 1e-5 degree units; kx scales x to ground distance. */
function simplify(pts, tol, kx) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop();
    const ax = pts[i0][0] * kx, ay = pts[i0][1], dx = pts[i1][0] * kx - ax, dy = pts[i1][1] - ay;
    const len = Math.hypot(dx, dy) || 1;
    let best = -1, bestD = 0;
    for (let i = i0 + 1; i < i1; i++) {
      const d = Math.abs((pts[i][0] * kx - ax) * dy - (pts[i][1] - ay) * dx) / len;
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best >= 0 && bestD > tol) { keep[best] = 1; stack.push([i0, best], [best, i1]); }
  }
  return pts.filter((_, i) => keep[i]);
}

if (!existsSync(new URL(BASE.href + '.shp'))) {
  console.error('Missing source: unzip the Datashare order into data/vicmap-powerline/');
  process.exit(1);
}

// ─── dBASE: just the VOLTAGE column ───────────────────────────────────────────
const dbf = readFileSync(new URL(BASE.href + '.dbf'));
const nRec = dbf.readUInt32LE(4), headerLen = dbf.readUInt16LE(8), recLen = dbf.readUInt16LE(10);
let vPos = -1, vLen = 0;
for (let o = 32, pos = 1; dbf[o] !== 0x0d; o += 32) {
  const name = dbf.toString('latin1', o, o + 11).replace(/\0.*$/, '');
  const len = dbf[o + 16];
  if (name === 'VOLTAGE') { vPos = pos; vLen = len; }
  pos += len;
}
if (vPos < 0) throw new Error('No VOLTAGE column');
const voltageOf = (i) => dbf.toString('latin1', headerLen + i * recLen + vPos, headerLen + i * recLen + vPos + vLen).trim() || '?';

// ─── Tiles ────────────────────────────────────────────────────────────────────
const n = 2 ** Z;
const tileX = (lon) => Math.floor(((lon + 180) / 360) * n);
const tileY = (lat) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
};

const voltages = [];
const vIndex = new Map();
const tiles = new Map();
let lines = 0, points = 0;

// ─── Shapefile: PolyLine (type 3) records, each part a line ───────────────────
const shp = readFileSync(new URL(BASE.href + '.shp'));
let off = 100, rec = 0;
while (off < shp.length) {
  const contentLen = shp.readInt32BE(off + 4) * 2;
  const body = off + 8;
  const type = shp.readInt32LE(body);
  if (type === 3) {
    const numParts = shp.readInt32LE(body + 36);
    const numPoints = shp.readInt32LE(body + 40);
    const partsAt = body + 44;
    const ptsAt = partsAt + numParts * 4;
    const volt = voltageOf(rec);
    if (!vIndex.has(volt)) { vIndex.set(volt, voltages.length); voltages.push(volt); }
    for (let p = 0; p < numParts; p++) {
      const start = shp.readInt32LE(partsAt + p * 4);
      const end = p + 1 < numParts ? shp.readInt32LE(partsAt + (p + 1) * 4) : numPoints;
      const raw = [];
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let k = start; k < end; k++) {
        const lon = shp.readDoubleLE(ptsAt + k * 16), lat = shp.readDoubleLE(ptsAt + k * 16 + 8);
        const x = Math.round(lon * Q), y = Math.round(lat * Q);
        const last = raw[raw.length - 1];
        if (last && last[0] === x && last[1] === y) continue;
        raw.push([x, y]);
        if (lon < minX) minX = lon; if (lon > maxX) maxX = lon;
        if (lat < minY) minY = lat; if (lat > maxY) maxY = lat;
      }
      if (raw.length < 2) continue; // fewer than two distinct points
      const kx = Math.cos(((minY + maxY) / 2) * Math.PI / 180);
      const pts = simplify(raw, SIMPLIFY_M * Q / 111320, kx);
      const enc = [vIndex.get(volt), pts[0][0], pts[0][1]];
      for (let k = 1; k < pts.length; k++) enc.push(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
      lines++; points += (enc.length - 1) / 2;
      for (let tx = tileX(minX); tx <= tileX(maxX); tx++) {
        for (let ty = tileY(maxY); ty <= tileY(minY); ty++) {
          const key = `${tx}/${ty}`;
          let list = tiles.get(key);
          if (!list) tiles.set(key, (list = []));
          list.push(enc);
        }
      }
    }
  }
  rec++;
  off = body + contentLen;
}

const blobs = [];
const index = {};
let at = 0;
for (const [key, list] of tiles) {
  const blob = gzipSync(JSON.stringify({ v: voltages, lines: list }), { level: 9 });
  index[key] = [at, blob.length];
  blobs.push(blob);
  at += blob.length;
}
const header = Buffer.from(JSON.stringify({
  z: Z,
  q: Q,
  voltages,
  source: 'Vicmap Infrastructure – Power Line, © State of Victoria (DEECA), CC BY 4.0. Not verified or audited.',
  baked: new Date().toISOString().slice(0, 10),
  tiles: index,
}));
const lenBuf = Buffer.alloc(4);
lenBuf.writeUInt32LE(header.length);
const gz = Buffer.concat([lenBuf, header, ...blobs]);
writeFileSync(OUT, gz);

let biggest = 0, biggestKey = '';
for (const [k, list] of tiles) { const pts = list.reduce((a, e) => a + (e.length - 1) / 2, 0); if (pts > biggest) { biggest = pts; biggestKey = k; } }
console.log(`records ${rec} · lines ${lines} · points ${points} · tiles ${tiles.size} · biggest tile ${biggestKey} (${biggest} pts)`);
console.log(`voltages ${voltages.join(', ')}`);
console.log(`wrote ${OUT.pathname} (${(gz.length / 1e6).toFixed(1)} MB total)`);
