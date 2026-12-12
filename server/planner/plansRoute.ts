import { Router } from "express";
import crypto from "crypto";
import { query, queryOne, execute } from "../pg.js";
import asyncHandler from "../utils/asyncHandler.js";
import { requirePilotAuth, optionalPilotAuth } from "../routes/pilotAuth.js";
import type { PlannerRequest, SavedPlan, Turnpoint } from "../../shared/planner/types.js";
import { normalizeLevel } from "../../shared/planner/gliders.js";

/**
 * Saved / shared flight plans, mounted under /api/planner.
 *   POST   /plans/share            public: anonymous plan, for a share link
 *   POST   /plans                  pilot: save to my plans
 *   GET    /plans                  pilot: my plans, newest first (max 100)
 *   GET    /plans/shared/:shareId  public (mine=true if the owner's token is sent)
 *   PUT    /plans/:id              pilot, owner only: rename / update
 *   DELETE /plans/:id              pilot, owner only
 * Table: flight_plans (migration 055). wiki/future/flight-planner-plan.md
 */
const router = Router();

const MAX_NAME = 80;
const MAX_TURNPOINTS = 10;
const MAX_REQUEST_JSON = 8 * 1024;
const MAX_PLANS_LISTED = 100;

interface PlanRow {
  id: string;
  shareId: string;
  pilotId: string | null;
  name: string;
  request: PlannerRequest;
  summary: SavedPlan["summary"] | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

const COLUMNS = `id, "shareId", "pilotId", name, request, summary, "createdAt", "updatedAt"`;

class BadRequest extends Error {}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function optName(v: unknown, what: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new BadRequest(`${what} must be text`);
  const s = v.trim();
  if (s.length > MAX_NAME) throw new BadRequest(`${what} must be ${MAX_NAME} characters or fewer`);
  return s || undefined;
}

function latLon(v: any, what: string): { lat: number; lon: number } {
  if (!v || typeof v !== "object") throw new BadRequest(`${what} is missing`);
  const { lat, lon } = v;
  if (!isNum(lat) || lat < -90 || lat > 90 || !isNum(lon) || lon < -180 || lon > 180) {
    throw new BadRequest(`${what} needs a valid lat/lon`);
  }
  return { lat, lon };
}

/** Strict PlannerRequest check; returns a clean copy (unknown keys dropped). */
export function validatePlannerRequest(r: any): PlannerRequest {
  if (!r || typeof r !== "object" || Array.isArray(r)) throw new BadRequest("request is missing");
  if (JSON.stringify(r).length > MAX_REQUEST_JSON) throw new BadRequest("request is too large");
  if (r.mode !== "max" && r.mode !== "route") throw new BadRequest("request.mode must be max or route");
  if (r.aircraft !== "pg" && r.aircraft !== "hg") throw new BadRequest("request.aircraft must be pg or hg");
  const level = normalizeLevel(r.level);
  if (!level) throw new BadRequest("request.level must be pg23, pg4, pg5 or hg");
  if (!isNum(r.startTime) || r.startTime <= 0) throw new BadRequest("request.startTime must be epoch ms");

  const launch: PlannerRequest["launch"] = latLon(r.launch, "request.launch");
  const launchName = optName(r.launch.name, "Launch name");
  if (launchName) launch.name = launchName;

  const out: PlannerRequest = { mode: r.mode, launch, startTime: r.startTime, aircraft: r.aircraft, level };

  if (r.turnpoints !== undefined && r.turnpoints !== null) {
    if (!Array.isArray(r.turnpoints)) throw new BadRequest("request.turnpoints must be a list");
    if (r.turnpoints.length > MAX_TURNPOINTS) throw new BadRequest(`At most ${MAX_TURNPOINTS} turnpoints`);
    out.turnpoints = r.turnpoints.map((tp: any, i: number): Turnpoint => {
      const t: Turnpoint = latLon(tp, `Turnpoint ${i + 1}`);
      const name = optName(tp.name, `Turnpoint ${i + 1} name`);
      if (name) t.name = name;
      if (tp.radiusM !== undefined && tp.radiusM !== null) {
        if (!isNum(tp.radiusM) || tp.radiusM < 10 || tp.radiusM > 50000) {
          throw new BadRequest(`Turnpoint ${i + 1} radius must be 10–50000 m`);
        }
        t.radiusM = tp.radiusM;
      }
      return t;
    });
  }
  if (r.closesLoop !== undefined && r.closesLoop !== null) {
    if (typeof r.closesLoop !== "boolean") throw new BadRequest("request.closesLoop must be true or false");
    out.closesLoop = r.closesLoop;
  }
  return out;
}

function validateSummary(s: any): SavedPlan["summary"] | null {
  if (s === undefined || s === null) return null;
  if (typeof s !== "object" || !isNum(s.straightDist) || !isNum(s.durationS)) {
    throw new BadRequest("summary needs straightDist and durationS numbers");
  }
  const out: NonNullable<SavedPlan["summary"]> = { straightDist: s.straightDist, durationS: s.durationS };
  if (s.completed !== undefined && s.completed !== null) {
    if (typeof s.completed !== "boolean") throw new BadRequest("summary.completed must be true or false");
    out.completed = s.completed;
  }
  return out;
}

/** Parse and check a create/update body. */
function parseBody(body: any) {
  const b = body ?? {};
  const request = validatePlannerRequest(b.request);
  const summary = validateSummary(b.summary);
  const name = optName(b.name, "Plan name") ?? defaultName(request);
  return { name, request, summary };
}

function defaultName(r: PlannerRequest): string {
  const where = r.launch.name || "Flight plan";
  return (r.mode === "max" ? `${where} - max distance` : `${where} - route`).slice(0, MAX_NAME);
}

const pilotIdOf = (req: any): string | null => (req.pilot && req.pilot.id !== undefined && req.pilot.id !== null ? String(req.pilot.id) : null);

function toSaved(row: PlanRow, viewerId: string | null): SavedPlan {
  const out: SavedPlan = {
    id: row.id,
    shareId: row.shareId,
    name: row.name,
    request: row.request,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
    mine: viewerId !== null && row.pilotId === viewerId,
  };
  if (row.summary) out.summary = row.summary;
  return out;
}

/** 10-char URL-safe share id. */
const newShareId = () => crypto.randomBytes(8).toString("base64url").slice(0, 10);

async function insertPlan(pilotId: string | null, p: ReturnType<typeof parseBody>): Promise<PlanRow> {
  for (let attempt = 0; ; attempt++) {
    try {
      const row = await queryOne<PlanRow>(
        `INSERT INTO flight_plans (id, "shareId", "pilotId", name, request, summary)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
        [crypto.randomUUID(), newShareId(), pilotId, p.name, JSON.stringify(p.request), p.summary ? JSON.stringify(p.summary) : null],
      );
      return row!;
    } catch (err: any) {
      // Share id collision (unique_violation): try a new one.
      if (err?.code === "23505" && attempt < 3) continue;
      throw err;
    }
  }
}

/** Wrap a handler so BadRequest becomes a 400 with its message. */
function handle(fn: (req: any, res: any) => Promise<unknown>) {
  return asyncHandler(async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof BadRequest) return res.status(400).json({ error: err.message });
      throw err;
    }
  });
}

router.post("/plans/share", handle(async (req, res) => {
  const row = await insertPlan(null, parseBody(req.body));
  res.status(201).json(toSaved(row, null));
}));

router.post("/plans", requirePilotAuth, handle(async (req, res) => {
  const pilotId = pilotIdOf(req)!;
  const row = await insertPlan(pilotId, parseBody(req.body));
  res.status(201).json(toSaved(row, pilotId));
}));

router.get("/plans", requirePilotAuth, handle(async (req, res) => {
  const pilotId = pilotIdOf(req)!;
  const rows = await query<PlanRow>(
    `SELECT ${COLUMNS} FROM flight_plans WHERE "pilotId" = $1 ORDER BY "updatedAt" DESC LIMIT ${MAX_PLANS_LISTED}`,
    [pilotId],
  );
  res.json(rows.map((r) => toSaved(r, pilotId)));
}));

router.get("/plans/shared/:shareId", optionalPilotAuth, handle(async (req, res) => {
  const shareId = String(req.params.shareId);
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(shareId)) return res.status(404).json({ error: "Plan not found" });
  const row = await queryOne<PlanRow>(`SELECT ${COLUMNS} FROM flight_plans WHERE "shareId" = $1`, [shareId]);
  if (!row) return res.status(404).json({ error: "Plan not found" });
  res.json(toSaved(row, pilotIdOf(req)));
}));

router.put("/plans/:id", requirePilotAuth, handle(async (req, res) => {
  const pilotId = pilotIdOf(req)!;
  const p = parseBody(req.body);
  const row = await queryOne<PlanRow>(
    `UPDATE flight_plans SET name = $3, request = $4, summary = $5, "updatedAt" = NOW()
      WHERE id = $1 AND "pilotId" = $2 RETURNING ${COLUMNS}`,
    [String(req.params.id), pilotId, p.name, JSON.stringify(p.request), p.summary ? JSON.stringify(p.summary) : null],
  );
  if (!row) return res.status(404).json({ error: "Plan not found" });
  res.json(toSaved(row, pilotId));
}));

router.delete("/plans/:id", requirePilotAuth, handle(async (req, res) => {
  const pilotId = pilotIdOf(req)!;
  const { rowCount } = await execute(`DELETE FROM flight_plans WHERE id = $1 AND "pilotId" = $2`, [String(req.params.id), pilotId]);
  if (!rowCount) return res.status(404).json({ error: "Plan not found" });
  res.json({ success: true });
}));

export default router;
