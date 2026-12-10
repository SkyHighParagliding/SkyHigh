// Pure helpers for radiosonde data: parse the University of Wyoming CSV, thin
// the high-resolution ascent, interpolate at a pressure. No I/O (unit-tested).

import type { ObsLevel } from "../../shared/radiosonde.js";

const MS_TO_KT = 1.943844;

export interface ParsedAscent {
  /** Release time (first row), ISO UTC. */
  obsTime: string;
  levels: ObsLevel[];
}

/** Standard levels always kept when thinning (the model's levels live here). */
const KEEP_P = [1000, 950, 925, 900, 850, 800, 700, 600, 500, 400, 300];
/** Don't store above this — the SkewT never shows it. */
const P_MIN = 250;

function n(v: string | undefined): number | null {
  if (v == null) return null;
  const s = v.trim();
  if (!s) return null;
  const x = Number(s);
  return Number.isFinite(x) ? x : null;
}

/**
 * Parse `wsgi/sounding?...&type=TEXT:CSV`. Columns are found by header name so
 * a reordering upstream doesn't silently scramble fields. Returns null for an
 * error page / empty body.
 */
export function parseUwyoCsv(text: string): ParsedAscent | null {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 3) return null;
  const head = lines[0].split(",").map(h => h.trim().toLowerCase());
  const col = (prefix: string) => head.findIndex(h => h.startsWith(prefix));
  const iTime = col("time"), iP = col("pressure"), iZ = col("geopotential"),
    iT = col("temperature"), iTd = col("dew point"), iWd = col("wind direction"), iWs = col("wind speed");
  if ([iTime, iP, iZ, iT].some(i => i < 0)) return null;

  const raw: (ObsLevel & { time: string })[] = [];
  for (const line of lines.slice(1)) {
    const c = line.split(",");
    const p = n(c[iP]), z = n(c[iZ]), t = n(c[iT]);
    if (p === null || z === null || t === null) continue;
    const ws = iWs >= 0 ? n(c[iWs]) : null;
    raw.push({
      time: c[iTime].trim(), p, z, t,
      td: iTd >= 0 ? n(c[iTd]) : null,
      ws: ws === null ? null : Math.round(ws * MS_TO_KT * 10) / 10,
      wd: iWd >= 0 ? n(c[iWd]) : null,
    });
  }
  if (raw.length < 5) return null;
  // Release time: "2026-12-09 23:15:19" (UTC).
  const obsTime = new Date(raw[0].time.replace(" ", "T") + "Z");
  if (Number.isNaN(obsTime.getTime())) return null;

  // Pressure must fall monotonically; drop any jitter rows that don't.
  const mono: ObsLevel[] = [];
  for (const r of raw) {
    if (r.p < P_MIN) break;
    if (mono.length && r.p >= mono[mono.length - 1].p) continue;
    mono.push({ p: r.p, z: r.z, t: r.t, td: r.td, ws: r.ws, wd: r.wd });
  }
  return { obsTime: obsTime.toISOString(), levels: thin(mono) };
}

/**
 * Thin a ~2-second ascent (thousands of rows) to roughly every 5 hPa, always
 * keeping the surface, the standard levels and sharp temperature turns
 * (inversions), so the plotted line keeps its shape.
 */
export function thin(levels: ObsLevel[], stepHpa = 5): ObsLevel[] {
  if (levels.length <= 2) return levels;
  const out: ObsLevel[] = [levels[0]];
  for (let i = 1; i < levels.length - 1; i++) {
    const L = levels[i], last = out[out.length - 1];
    const prev = levels[i - 1], next = levels[i + 1];
    const std = KEEP_P.some(k => prev.p > k && L.p <= k);
    const turn = (L.t - prev.t) * (next.t - L.t) < 0 && Math.abs(L.t - last.t) >= 0.5;
    if (std || turn || last.p - L.p >= stepHpa) out.push(L);
  }
  out.push(levels[levels.length - 1]);
  return out;
}

/** Log-p interpolation of an observed field; null outside the ascent or where missing. */
export function obsAt(levels: ObsLevel[], p: number, key: "t" | "td" | "z"): number | null {
  for (let i = 0; i < levels.length - 1; i++) {
    const a = levels[i], b = levels[i + 1];
    if (p <= a.p && p >= b.p) {
      const va = a[key], vb = b[key];
      if (va == null || vb == null) return null;
      const f = a.p === b.p ? 0 : (Math.log(a.p) - Math.log(p)) / (Math.log(a.p) - Math.log(b.p));
      return va + f * (vb - va);
    }
  }
  return null;
}

/** Great-circle distance, km. */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
