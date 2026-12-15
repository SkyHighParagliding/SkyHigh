/**
 * Ports Victoria parser tests: no network, no database.
 * Run with:  node --import tsx/esm server/portsVic.test.mjs
 */
import { parsePortsVic } from "./portsVic.ts";

let passed = 0, failed = 0;
function assert(c, m) { if (c) { console.log(`  ok ${m}`); passed++; } else { console.log(`  FAIL ${m}`); failed++; } }

const T = Date.parse("2026-12-15T06:12:00Z"), M = 60_000;
const s = (t, v) => ({ status: 500, frames: [{ data: { values: [t, v] } }] });
const r = parsePortsVic({ results: {
  speed: s([T + 3 * M, T, T + 6 * M], [9.7, 9.5, 10]),
  gust: s([T, T + 3 * M, T + 6 * M], [11.6, 12.3, null]),
  dir: s([T, T + 3 * M, T + 6 * M], [185, 359, 180]),
} });
assert(r.length === 2, "a time with a missing gust is skipped; status 500 with data is kept");
assert(r[0].timestamp === "2026-12-15T06:12:00.000Z", "oldest first, real reading time");
assert(r[0].windSpeed === 10 && r[0].windGust === 12 && r[0].direction === "S", "rounded knots and compass direction");
assert(r[1].direction === "N", "359 degrees is N");
assert(parsePortsVic({}).length === 0 && parsePortsVic(null).length === 0, "garbage gives no readings");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
