import { Router, type Request } from "express";
import asyncHandler from "../utils/asyncHandler.js";
import createLogger from "../utils/logger.js";
import { simulatePlan } from "../../shared/planner/engine.js";
import { normalizeLevel } from "../../shared/planner/gliders.js";
import type { PlannerRequest, Turnpoint } from "../../shared/planner/types.js";
import { buildPlannerEnv, PlannerDataError } from "./env.js";

// POST /api/planner/simulate — body: PlannerRequest, answer: PlannerResult.
// Public (no login): the planner runs for anyone looking at the weather map.
// See shared/planner/types.ts and wiki/future/flight-planner-plan.md.
const router = Router();
const log = createLogger("planner:simulate");

const TIMEOUT_MS = 20_000;
const RATE_MAX = 20;          // simulations per IP per minute
const RATE_WINDOW_MS = 60_000;
const hits = new Map<string, number[]>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter(t => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX) { hits.set(ip, recent); return true; }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) { // drop idle IPs
    for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > RATE_WINDOW_MS) hits.delete(k);
  }
  return false;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
// Australia, generously (incl. Tasmania and the Top End).
const inAus = (lat: unknown, lon: unknown) => isNum(lat) && isNum(lon) && lat >= -45 && lat <= -9 && lon >= 112 && lon <= 155;
const cleanName = (v: unknown) => (typeof v === "string" ? v.slice(0, 80) : undefined);

/** Validate + normalise the body. Returns an error message or the request. */
export function parsePlannerRequest(b: any): PlannerRequest | string {
  if (!b || typeof b !== "object") return "Body must be a JSON object";
  if (b.mode !== "max" && b.mode !== "route") return "mode must be 'max' or 'route'";
  if (!b.launch || !inAus(b.launch.lat, b.launch.lon)) return "launch must be a point in Australia";
  if (b.aircraft !== "pg" && b.aircraft !== "hg") return "aircraft must be 'pg' or 'hg'";
  let level = b.level;
  if (b.aircraft === "hg") level = "hg";
  else {
    level = normalizeLevel(level);
    if (!level || level === "hg") return "level must be 'pg23', 'pg4' or 'pg5' for a paraglider";
  }
  const now = Date.now();
  if (!isNum(b.startTime) || b.startTime < now - 6 * 3600_000 || b.startTime > now + 4 * 86400_000) {
    return "startTime must be epoch ms within the last 6 hours or the next 4 days";
  }

  let turnpoints: Turnpoint[] | undefined;
  if (b.turnpoints !== undefined) {
    if (!Array.isArray(b.turnpoints) || b.turnpoints.length > 10) return "turnpoints must be an array of at most 10 points";
    turnpoints = [];
    for (const t of b.turnpoints) {
      if (!t || !inAus(t.lat, t.lon)) return "every turnpoint must be a point in Australia";
      if (t.radiusM !== undefined && !(isNum(t.radiusM) && t.radiusM >= 50 && t.radiusM <= 50_000)) {
        return "turnpoint radiusM must be 50–50,000 m";
      }
      turnpoints.push({ lat: t.lat, lon: t.lon, name: cleanName(t.name), radiusM: t.radiusM });
    }
  }
  if (b.mode === "route" && !turnpoints?.length) return "route mode needs at least one turnpoint";

  return {
    mode: b.mode,
    launch: { lat: b.launch.lat, lon: b.launch.lon, name: cleanName(b.launch.name) },
    startTime: b.startTime,
    aircraft: b.aircraft,
    level,
    turnpoints: b.mode === "route" ? turnpoints : undefined,
    closesLoop: b.mode === "route" ? b.closesLoop === true : undefined,
  };
}

const clientIp = (req: Request) => req.ip || req.socket.remoteAddress || "unknown";

router.post("/simulate", asyncHandler(async (req, res) => {
  if (rateLimited(clientIp(req))) {
    return res.status(429).json({ error: "Too many plans in a minute. Wait a moment and try again." });
  }
  const parsed = parsePlannerRequest(req.body);
  if (typeof parsed === "string") return res.status(400).json({ error: parsed });

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS);
  });
  try {
    const { env, dataNote, stats } = await Promise.race([buildPlannerEnv(parsed), timeout]);
    const t0 = Date.now();
    const result = simulatePlan(env, parsed);
    result.dataNote = dataNote;
    log.info(`simulate ${parsed.mode}/${parsed.aircraft}/${parsed.level}: env ${stats.ms} ms (wind ${stats.windFetched}/${stats.windLocations} pts fetched, terrain ${stats.terrainFetched}/${stats.terrainTiles} tiles), sim ${Date.now() - t0} ms`);
    // Round floats (5 dp ≈ 1 m in lat/lon) — keeps the payload small for phones.
    res.type('application/json').send(JSON.stringify(result, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e5) / 1e5 : v)));
  } catch (e) {
    if (e instanceof PlannerDataError) return res.status(503).json({ error: e.message });
    if (e instanceof Error && e.message === "timeout") {
      return res.status(504).json({ error: "The forecast data took too long to load. Try again." });
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}));

export default router;
