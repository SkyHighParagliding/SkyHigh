/**
 * Radiosonde parse tests: no network, no database.
 * Run with:  node --import tsx/esm server/radiosonde/radiosonde.test.mjs
 */
import { readFileSync } from "node:fs";
import { parseUwyoCsv, thin, obsAt, distanceKm } from "./parse.ts";

let passed = 0;
let failed = 0;
function assert(c, m) { if (c) { console.log(`  ok ${m}`); passed++; } else { console.log(`  FAIL ${m}`); failed++; } }

const csv = readFileSync(new URL("./fixtures/uwyo-94865-2026120923.csv", import.meta.url), "utf8");
const a = parseUwyoCsv(csv);
assert(a !== null, "parses Wyoming CSV");
assert(a.obsTime === "2026-12-09T23:15:19.000Z", `release time is UTC (${a.obsTime})`);
assert(a.levels[0].p === 1011.5 && a.levels[0].t === 16.5 && a.levels[0].td === 10.4, "surface row kept");
assert(Math.abs(a.levels[0].ws - 12.1) < 0.1, `wind converted m/s → kt (${a.levels[0].ws})`);
assert(a.levels.length < 699 / 3, `thinned (${a.levels.length} of ~700 rows)`);
assert(a.levels.every((l, i) => i === 0 || l.p < a.levels[i - 1].p), "pressure strictly falls");
assert(a.levels.some(l => l.p === 1000), "standard level 1000 hPa kept");
const t1000 = obsAt(a.levels, 1000, "t");
assert(t1000 === 15, `obsAt hits a kept level exactly (${t1000})`);
assert(obsAt(a.levels, 1050, "t") === null, "obsAt below the ascent → null");

assert(parseUwyoCsv("The server is too busy, try again later.") === null, "error page → null");
assert(parseUwyoCsv(" Unable to retrieve the data for 94910 at 2026-12-10 00:00:00.") === null, "no-data page → null");

// Thinning keeps an inversion's turning point even inside a 5 hPa step.
const synth = [];
for (let i = 0; i <= 40; i++) { const p = 1000 - i; synth.push({ p, z: i * 10, t: i < 20 ? 20 - i * 0.1 : 18 + (i - 20) * 0.2, td: 5, ws: 5, wd: 270 }); }
const th = thin(synth);
assert(th.some(l => l.p === 980), "inversion base kept when thinning");

const d = distanceKm(-37.8564, 144.7567, -35.1583, 147.4572);
assert(d > 370 && d < 390, `Laverton–Wagga distance ≈ 380 km (${d.toFixed(0)})`);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
