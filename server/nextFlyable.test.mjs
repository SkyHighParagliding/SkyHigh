/**
 * Next Flyable home card rules (pure, no I/O).
 * Run with:  node --import tsx/esm server/nextFlyable.test.mjs
 */
import { findSpells, judgeSample, siteHasWindSpec } from "./nextFlyableRules.ts";

let passed = 0, failed = 0;
function assert(c, m) { if (c) { console.log(`  ok ${m}`); passed++; } else { console.log(`  FAIL ${m}`); failed++; } }

const H = 3600_000;
const T0 = Date.parse("2026-12-24T00:00:00+11:00");
const at = (day, hour) => T0 + day * 24 * H + hour * H;
const date = (day) => new Date(T0 + day * 24 * H).toLocaleDateString("en-CA", { timeZone: "Australia/Melbourne" });
const s = (day, hour, speed, dir, gust = speed + 3, rain = false) => ({ t: at(day, hour), date: date(day), hour, speed, gust, dir, rain });
// Like Cairns Bay: S - SSW - SW, 8-12 kn, cross right on.
const site = { windDir: "S - SSW - SW", windSpeed: "8-12", crossLeft: "false", crossRight: "true" };

console.log("One hour");
assert(judgeSample(site, s(0, 12, 10, "S")).flyable, "ideal direction, speed in range");
assert(judgeSample(site, s(0, 12, 10, "WSW")).flyable && judgeSample(site, s(0, 12, 10, "WSW")).cross, "cross direction counts, flagged Cross");
assert(!judgeSample(site, s(0, 12, 10, "SSE")).flyable, "cross-left off: SSE not flyable");
assert(!judgeSample(site, s(0, 12, 13, "S")).flyable, "over the top of the range: blown out");
assert(!judgeSample(site, s(0, 12, 7, "S")).flyable, "below the range: light, not flyable");
const portsea = { windDir: "S-SW", windSpeed: "8-16", crossLeft: "true", crossRight: "true" };
assert(!judgeSample(portsea, s(0, 14, 6, "SSE")).flyable, "cross direction below the range (Portsea SSE 6 kn): light, not flyable");
assert(judgeSample(portsea, s(0, 14, 10, "SSE")).cross, "cross direction in range (Portsea SSE 10 kn): still flyable, flagged Cross");
assert(!judgeSample(site, s(0, 12, 10, "N")).flyable, "wrong direction");
assert(judgeSample(site, s(0, 12, 10, "S", 25)).flyable && judgeSample(site, s(0, 12, 10, "S", 25)).gusty, "big gusts never rule out, only GUSTY");
assert(!judgeSample(site, s(0, 12, 10, "S", 13, true)).flyable, "rain rules out");
assert(!judgeSample(site, s(0, 5, 10, "S")).flyable && !judgeSample(site, s(0, 21, 10, "S")).flyable, "night hours don't count");
assert(siteHasWindSpec(site) && !siteHasWindSpec({ windDir: "", windSpeed: "" }), "sites without a wind spec are skipped");

assert(judgeSample({ windDir: "NW-N-NE", windSpeed: "8-12" }, s(0, 12, 10, "NE")).flyable, "a 3-part direction chain covers every step (NW-N-NE includes NE)");

console.log("Spells");
const now = at(0, 9);
const hourly = [8, 9, 10, 11, 12, 13, 14].map(h => s(0, h, h === 12 ? 15 : 10, "S"));
const sp = findSpells(site, hourly, now);
assert(sp.length === 2 && sp[0].fromHour === 8 && sp[0].toHour === 11, "hourly: 8-11 (8 is the hour in progress), break at 12 (too strong), then 13-14");
assert(sp[0].startsNow, "starts now");
assert(findSpells(site, [s(0, 13, 10, "S"), s(0, 14, 15, "S"), s(0, 15, 10, "S")], now).length === 0, "hourly: single flyable hours don't make a spell");
const coarse = [s(2, 7, 5, "S"), s(2, 11, 10, "S"), s(2, 15, 11, "SSW", 20), s(2, 19, 4, "S")];
const c = findSpells(site, coarse, now);
assert(c.length === 1 && c[0].fromHour === 11 && c[0].toHour === 15 && c[0].gusty === true, "4-a-day: 11-15h; gust 20 over the ceiling (12 + 0.25 x 10 = 14.5) is flagged GUSTY");
const c1 = findSpells(site, [s(3, 7, 5, "S"), s(3, 11, 10, "S"), s(3, 15, 15, "S")], now);
assert(c1.length === 1 && c1[0].fromHour === 11 && c1[0].toHour === 11, "4-a-day: one sample is enough");
assert(findSpells(site, coarse, now, new Set([date(2)])).length === 0, "scheduled closure day skipped");
const two = findSpells(site, [s(1, 19, 10, "S"), s(2, 7, 10, "S")], now);
assert(two.length === 2 && two[0].date !== two[1].date, "a spell never runs over midnight");
assert(findSpells(site, [s(0, 6, 10, "S"), s(0, 7, 10, "S")], now).length === 0, "past hours ignored");
const w = findSpells(site, [s(1, 7, 9, "SSW", 12), s(1, 11, 12, "S", 18), s(1, 15, 11, "S", 14)], now)[0];
assert(w.dir === "S" && w.speedMin === 9 && w.speedMax === 12 && w.gustMax === 18, "summary: commonest direction, speed range, top gust");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
