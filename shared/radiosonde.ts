// Observed weather-balloon (radiosonde) soundings — shared by server/radiosonde/
// and the SkewT overlay. Source: University of Wyoming sounding service.

/** One observed level. Wind in knots, direction FROM. */
export interface ObsLevel {
  p: number;          // hPa
  z: number;          // m AMSL
  t: number;          // °C
  td: number | null;  // °C (null where the sonde lost humidity, high up)
  ws: number | null;  // kt
  wd: number | null;  // deg
}

/** Forecast model minus observed at one pressure level (+ = model too warm / too moist). */
export interface BiasLevel {
  p: number;          // hPa
  z: number;          // m AMSL (observed)
  dT: number;         // °C
  dTd: number | null; // °C
}

export interface ModelBias {
  /** Model hour compared, Melbourne-local `YYYY-MM-DDTHH:mm`. */
  modelTime: string;
  model: string;
  levels: BiasLevel[];
}

export interface ObservedSounding {
  station: string;     // WMO id, e.g. "94865"
  name: string;        // "Laverton"
  lat: number;
  lon: number;
  /** Balloon release time, ISO UTC. */
  obsTime: string;
  /** Distance from the requested point, km. */
  distanceKm: number;
  levels: ObsLevel[];
  bias: ModelBias | null;
}

export interface ObservedSoundingsResponse {
  /** Latest ascent per station (≤ 30 h old), nearest first. */
  soundings: ObservedSounding[];
  attribution: string;
}
