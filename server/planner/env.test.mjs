/**
 * Flight planner environment: live sanity test (network + dev database).
 *
 * Run with:  npm run test:planner-env
 *
 * Builds the env for a max-mode request at Flowerdale (cold, then warm) and
 * sanity-checks ground, water, wind, airspace and thermals. Costs one wind
 * corridor of Open-Meteo calls when the 3 h cache is cold (printed below).
 * The thermal part needs a cached thermal grid in the dev DB; if there isn't
 * one, the env can't be built (the endpoint answers 503) and the env-level
 * checks are skipped, but terrain, wind and airspace are still tested directly.
 */

import "dotenv/config";
import { fromZonedTime } from "date-fns-tz";
import { buildPlannerEnv, plannerBBox, PlannerDataError } from "./env.ts";
import { loadWindCorridor, latticeFor, windLocationsFetched } from "./windCorridor.ts";
import { loadTerrain } from "./terrain.ts";
import { buildAirspaceIndex } from "./airspaceIndex.ts";

let passed = 0, failed = 0;
function check(cond, msg) {
  if (cond) { passed++; console.log(`  ok   ${msg}`); }
  else { failed++; console.log(`  FAIL ${msg}`); }
}

// Next 1 pm Melbourne.
function next1pm() {
  const now = new Date();
  for (let d = 0; d < 3; d++) {
    const day = new Date(now.getTime() + d * 86400_000).toLocaleDateString("en-CA", { timeZone: "Australia/Melbourne" });
    const t = fromZonedTime(`${day}T13:00:00`, "Australia/Melbourne").getTime();
    if (t > now.getTime()) return t;
  }
}

const startTime = next1pm();
const req = { mode: "max", launch: { lat: -37.33, lon: 145.30, name: "Flowerdale" }, startTime, aircraft: "pg", level: "pg45" };
const bbox = plannerBBox(req);
console.log(`Launch -37.33, 145.30 at ${new Date(startTime).toISOString()} (1 pm Melbourne)`);
console.log(`bbox lat ${bbox.latMin.toFixed(2)}..${bbox.latMax.toFixed(2)}, lon ${bbox.lonMin.toFixed(2)}..${bbox.lonMax.toFixed(2)}; wind lattice ${latticeFor(bbox).length} points`);

let env = null;
let t = Date.now();
try {
  const r = await buildPlannerEnv(req);
  env = r.env;
  console.log(`\nCold env build: ${Date.now() - t} ms`, r.stats);
  console.log(`dataNote: ${r.dataNote}`);
  t = Date.now();
  const r2 = await buildPlannerEnv(req);
  console.log(`Warm env build: ${Date.now() - t} ms`, r2.stats);
  check(r2.stats.windFetched === 0 && r2.stats.terrainFetched === 0, "warm build fetches nothing");
} catch (e) {
  if (e instanceof PlannerDataError) console.log(`\nSKIP env build: ${e.message} (no cached thermal grid in the dev DB?)`);
  else throw e;
}

// Pieces directly (works with or without the thermal grid).
t = Date.now();
const terrain = await loadTerrain(bbox);
const wind = await loadWindCorridor(bbox);
const air = buildAirspaceIndex(bbox, terrain.groundM);
console.log(`\nPieces (cached now): ${Date.now() - t} ms; terrain ${terrain.tiles} tiles (${terrain.failed} failed); airspace sectors in area ${air.sectors}`);
console.log(`Open-Meteo locations fetched by this process: ${windLocationsFetched}`);

const E = env ?? {
  groundM: terrain.groundM, isWater: terrain.isWater, wind: wind.wind,
  airspaceCap: air.airspaceCap, noFly: air.noFly, thermal: () => null,
};

console.log("\nTerrain / water");
const gF = E.groundM(-37.33, 145.30);
const gB = E.groundM(-37.146, 146.439);
console.log(`  ground Flowerdale ${gF?.toFixed(0)} m, Mt Buller ${gB?.toFixed(0)} m`);
check(gF != null && gF >= 300 && gF <= 700, "Flowerdale ground 300–700 m");
check(gB != null && gB >= 1550 && gB <= 1810, "Mt Buller summit ≈ 1600–1800 m (z9 smooths peaks)");
check(E.isWater(-38.1, 144.9) === true, "Port Phillip Bay centre is water");
check(E.isWater(-37.33, 145.30) === false, "Flowerdale is not water");
check(E.isWater(-37.146, 146.439) === false, "Mt Buller is not water");

console.log("\nWind at launch");
const w10 = E.wind(-37.33, 145.30, startTime, (gF ?? 400) + 10);
const w1500 = E.wind(-37.33, 145.30, startTime, 1500);
const kt = w => (Math.hypot(w.u, w.v) * 1.944).toFixed(1);
const from = w => ((Math.atan2(-w.u, -w.v) * 180 / Math.PI + 360) % 360).toFixed(0);
console.log(`  10 m AGL: ${kt(w10)} kt from ${from(w10)}°;  1500 m AMSL: ${kt(w1500)} kt from ${from(w1500)}°`);
check([w10.u, w10.v, w1500.u, w1500.v].every(Number.isFinite), "wind values finite");
check(Math.hypot(w1500.u, w1500.v) < 60, "wind at 1500 m below 60 m/s");
if (Math.hypot(w1500.u, w1500.v) < Math.hypot(w10.u, w10.v)) console.log("  note: 1500 m weaker than 10 m today (possible, not a failure)");

console.log("\nAirspace");
const capMel = E.airspaceCap(-37.67, 144.84), nfMel = E.noFly(-37.67, 144.84);
console.log(`  Melbourne airport: cap ${capMel ? `${capMel.name} = ${capMel.floorM.toFixed(0)} m` : "none"}; noFly ${nfMel ?? "none"}`);
check(!!capMel || !!nfMel, "Melbourne airport has a floor or is no-fly from SFC");
const capF = E.airspaceCap(-37.33, 145.30), nfF = E.noFly(-37.33, 145.30);
console.log(`  Flowerdale: cap ${capF ? `${capF.name} = ${capF.floorM.toFixed(0)} m (${(capF.floorM / 0.3048).toFixed(0)} ft)` : "none"}; noFly ${nfF ?? "none"}`);
check(nfF == null, "Flowerdale launch is not no-fly");
check(capF == null || (capF.floorM >= 4500 * 0.3048 - 1 && capF.floorM <= 10000 * 0.3048 + 1), "Flowerdale cap null or 4500–10000 ft");

console.log("\nThermal at launch");
if (env) {
  const th = E.thermal(-37.33, 145.30, startTime);
  console.log(`  ${JSON.stringify(th)}`);
  check(th != null && Number.isFinite(th.wstar) && th.blhAgl >= 0, "thermal sample at launch");
  check(E.thermal(-37.33, 145.30, startTime + 10 * 86400_000) === null, "thermal null far beyond the grid's time range");
} else {
  console.log("  SKIP (no thermal grid)");
}

const t1 = Date.now();
for (let i = 0; i < 100000; i++) E.wind(-37.3 + (i % 100) * 0.01, 145 + (i % 37) * 0.02, startTime + i * 1000, 500 + (i % 30) * 50);
console.log(`\nSpeed: 100k wind samples ${Date.now() - t1} ms`);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
