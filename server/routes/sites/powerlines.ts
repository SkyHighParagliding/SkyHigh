import { Router } from "express";
import fs from "fs";
import path from "path";
import { gunzipSync } from "zlib";
import createLogger from "../../utils/logger.js";

const log = createLogger("powerlines");

// Vicmap Infrastructure – Power Line (DEECA, CC BY 4.0), baked into z12 tiles
// by scripts/bake-powerlines.mjs. Each tile is a ready-gzipped JSON body, so a
// request is a slice of one file: nothing is parsed or re-compressed per call.
// GET /api/sites/powerlines/meta      → { z, voltages, source, baked }
// GET /api/sites/powerlines/:x/:y     → { v: voltages, lines: [[vIdx, x0, y0, dx, dy, ...]] } (1e-5 deg)

const FILE = path.join(process.cwd(), "server", "data", "vicmap_powerlines.bin");

interface Store {
  buf: Buffer;
  dataStart: number;
  meta: { z: number; q: number; voltages: string[]; source: string; baked: string };
  tiles: Record<string, [number, number]>;
}
let store: Store | null | undefined;

function load(): Store | null {
  if (store !== undefined) return store;
  try {
    const buf = fs.readFileSync(FILE);
    const headerLen = buf.readUInt32LE(0);
    const header = JSON.parse(buf.toString("utf8", 4, 4 + headerLen));
    const { tiles, ...meta } = header;
    store = { buf, dataStart: 4 + headerLen, meta, tiles };
    log.info(`Loaded ${Object.keys(tiles).length} power-line tiles (baked ${meta.baked})`);
  } catch (e) {
    log.warn(`Power lines unavailable: ${e instanceof Error ? e.message : e}`);
    store = null;
  }
  return store;
}

const EMPTY = JSON.stringify({ v: [], lines: [] });
const router = Router();

router.get("/powerlines/meta", (_req, res) => {
  const s = load();
  if (!s) return res.status(503).json({ error: "Power line data not available" });
  res.set("Cache-Control", "public, max-age=86400");
  res.json(s.meta);
});

router.get("/powerlines/:x/:y", (req, res) => {
  const s = load();
  if (!s) return res.status(503).json({ error: "Power line data not available" });
  const x = Number(req.params.x), y = Number(req.params.y);
  if (!Number.isInteger(x) || !Number.isInteger(y)) return res.status(400).json({ error: "Bad tile" });
  res.set("Cache-Control", "public, max-age=86400");
  const entry = s.tiles[`${x}/${y}`];
  if (!entry) return res.type("application/json").send(EMPTY);
  const blob = s.buf.subarray(s.dataStart + entry[0], s.dataStart + entry[0] + entry[1]);
  res.type("application/json");
  if (/\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
    res.set("Content-Encoding", "gzip");
    res.set("Vary", "Accept-Encoding");
    return res.end(blob);
  }
  res.send(gunzipSync(blob));
});

export default router;
