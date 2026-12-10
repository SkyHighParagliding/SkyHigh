-- Observed weather-balloon (radiosonde) ascents near Victoria, fetched from the
-- University of Wyoming sounding service (server/radiosonde/). Drawn on the
-- SkewT as an "observed" overlay, and compared with the forecast model's
-- profile at the same place/time ("bias": model minus observed, per level).
-- levels: thinned [{p, z, t, td, ws, wd}] ascending in altitude.
CREATE TABLE IF NOT EXISTS radiosonde_obs (
  station TEXT NOT NULL,
  "obsTime" TIMESTAMPTZ NOT NULL,
  levels JSONB NOT NULL,
  bias JSONB NULL,
  "fetchedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (station, "obsTime")
);
