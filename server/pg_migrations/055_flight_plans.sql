-- Flight planner: saved and shared flight plans (wiki/future/flight-planner-plan.md).
-- A plan is the PlannerRequest (shared/planner/types.ts) plus a short summary;
-- the result is re-simulated on open, so forecasts stay current.
-- "pilotId" NULL = an anonymous plan made only to share a link (no account).
-- No foreign key to pilots: the dev auth bypass uses pilot id "0".
CREATE TABLE IF NOT EXISTS flight_plans (
  id TEXT PRIMARY KEY,
  "shareId" TEXT UNIQUE NOT NULL,
  "pilotId" TEXT NULL,
  name TEXT NOT NULL,
  request JSONB NOT NULL,
  summary JSONB NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_flight_plans_pilot ON flight_plans ("pilotId");
