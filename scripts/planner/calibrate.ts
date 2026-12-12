/**
 * Flight planner calibration: run our engine on a saved thermal overlay against
 * a saved set of reference max-distance results (e.g. ausrasp.com), and print
 * the comparison. No database: thermals come from the overlay file, wind from
 * Open-Meteo, terrain from AWS tiles, airspace from server/data.
 *
 *   curl --compressed https://skyhighparagliding.org.au/api/weather/thermal-overlay -o overlay.json
 *   npx tsx scripts/planner/calibrate.ts overlay.json scripts/planner/ausrasp-2026-12-11.json [pg5|pg4|pg23]
 *
 * The overlay must cover the reference dates (it holds ~3 days from its fetch).
 * See wiki/future/flight-planner-plan.md ("Calibration").
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { fromZonedTime } from "date-fns-tz";
import { buildPlannerEnv } from "../../server/planner/env.js";
import { simulatePlan } from "../../shared/planner/engine.js";
import type { PilotLevel } from "../../shared/planner/types.js";

const [overlayPath, refPath, levelArg] = process.argv.slice(2);
if (!overlayPath || !refPath) {
  console.error("usage: calibrate.ts <overlay.json> <reference.json> [pg5|pg4|pg23]");
  process.exit(2);
}
const level = (levelArg ?? "pg5") as PilotLevel;
const overlay = JSON.parse(readFileSync(overlayPath, "utf8"));
const ref = JSON.parse(readFileSync(refPath, "utf8")) as {
  launches: Record<string, [number, number]>;
  cases: { date: string; site: string; start: number; km: number; end?: string }[];
};

const melbHM = (ms: number) => new Date(ms).toLocaleTimeString("en-AU", { timeZone: "Australia/Melbourne", hour: "2-digit", minute: "2-digit", hour12: false });
const pad = (s: string | number, n: number) => String(s).padStart(n);

let sumRef = 0, sumBest = 0, sumDown = 0;
const ratios: number[] = [];
console.log(`level ${level}\n${"case".padEnd(30)} ${pad("ref", 6)} ${pad("down", 6)} ${pad("best", 6)} ${pad("hdg", 4)} ${pad("land", 6)} ${pad("refEnd", 6)} ${pad("km/h", 5)} ${pad("top", 5)}  end`);
for (const c of ref.cases) {
  const [lat, lon] = ref.launches[c.site];
  const startTime = fromZonedTime(`${c.date}T${String(c.start).padStart(2, "0")}:00:00`, "Australia/Melbourne").getTime();
  const req = { mode: "max" as const, launch: { lat, lon }, startTime, aircraft: "pg" as const, level };
  const { env } = await buildPlannerEnv(req, { overlay, fetchedAt: Date.now() });
  const res = simulatePlan(env, req);
  const b = res.best;
  const fan = res.fan ?? [];
  const down = fan[Math.floor(fan.length / 2)];
  const bestKm = b.straightDist / 1000, downKm = (down?.straightDist ?? 0) / 1000;
  const top = Math.max(0, ...b.thermals.map(t => t.topAlt));
  const kmh = b.durationS > 0 ? (b.pathDist / 1000) / (b.durationS / 3600) : 0;
  sumRef += c.km; sumBest += bestKm; sumDown += downKm;
  if (c.km > 0) ratios.push(bestKm / c.km);
  console.log(`${`${c.date.slice(5)} ${c.site} ${c.start}:00`.padEnd(30)} ${pad(c.km.toFixed(0), 6)} ${pad(downKm.toFixed(0), 6)} ${pad(bestKm.toFixed(0), 6)} ${pad(Math.round(b.heading ?? 0), 4)} ${pad(melbHM(b.landing.t), 6)} ${pad(c.end ?? "", 6)} ${pad(kmh.toFixed(0), 5)} ${pad(Math.round(top), 5)}  ${b.endReason}`);
}
const n = ref.cases.length;
ratios.sort((a, b) => a - b);
console.log(`\naverage km: ref ${(sumRef / n).toFixed(0)}, ours downwind ${(sumDown / n).toFixed(0)}, ours best ${(sumBest / n).toFixed(0)}`);
const logs = ratios.map(r => Math.log(Math.max(r, 0.01)));
const gm = Math.exp(logs.reduce((s, x) => s + x, 0) / logs.length);
const within = ratios.filter(r => r >= 1 / 1.5 && r <= 1.5).length;
const short = ratios.filter(r => r < 0.5).length;
console.log(`best/ref ratio: mean ${(sumBest / sumRef).toFixed(2)}, median ${ratios[Math.floor(n / 2)].toFixed(2)}, geometric ${gm.toFixed(2)}; within ×1.5: ${within}/${n}; under half: ${short}/${n}`);
process.exit(0);
