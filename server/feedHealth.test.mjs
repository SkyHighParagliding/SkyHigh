/**
 * Live feed health and backup switching tests (pure, no I/O).
 * Run with:  node --import tsx/esm server/feedHealth.test.mjs
 */
import { planAlerts } from "./liveFeeds.ts";
import { checkFeed, pickFeed, daytimeMinutes } from "./feedHealth.ts";

let passed = 0, failed = 0;
function assert(c, m) { if (c) { console.log(`  ok ${m}`); passed++; } else { console.log(`  FAIL ${m}`); failed++; } }

const M = 60_000, H = { startHour: 5, endHour: 21, nightIntervalMin: 60 };
const NOON = Date.parse("2026-12-15T01:00:00Z"); // 12:00 AEDT
const ID = "livewind-1";
/** n readings every `step` min, the newest `ago` min before `end`; wind varies unless given. */
const rows = (n, step, ago = 0, w = null, end = NOON) => Array.from({ length: n }, (_, i) => {
  const k = n - 1 - i;
  return { t: end - (ago + k * step) * M, speed: w ? w[0] : 8 + (k % 5), gust: w ? w[1] : 12 + (k % 3), dir: w ? w[2] : "SW" };
});
const st = (r, id = ID, now = NOON) => checkFeed(id, r, now, H);

console.log("Silent");
assert(st(rows(20, 8)).state === "ok", "normal polling is ok");
assert(st(rows(20, 8, 44)).state === "ok", "44 min old is ok");
const s = st(rows(20, 8, 46));
assert(s.state === "down" && s.fault === "silent" && s.since === NOON - 46 * M, "46 min old is down, since the last reading");
assert(st(rows(20, 30, 70), "bom-IDV60801-1").state === "ok", "BOM gets 75 min");
assert(st(rows(20, 30, 76), "bom-IDV60801-1").state === "down", "BOM down after 75 min");
assert(st([]).state === "down" && st([]).since === null, "never reported is down");
const AM3 = Date.parse("2026-12-14T16:00:00Z"); // 03:00 AEDT
assert(st(rows(8, 60, 120, null, AM3), ID, AM3).state === "ok", "2 h old at 3 am is ok (hourly polling)");
assert(st(rows(8, 60, 151, null, AM3), ID, AM3).state === "down", "2.5 h old at 3 am is down");

console.log("Stuck");
const stuck = [...rows(10, 8, 90), ...rows(11, 8, 0, [14, 17, "SSW"])];
assert(st(stuck).fault === "stuck" && st(stuck).since === NOON - 80 * M, "same reading for 80 min is stuck");
assert(st([...rows(10, 8, 70), ...rows(8, 8, 0, [14, 17, "SSW"])]).state === "ok", "same reading for 56 min is ok");
assert(st(rows(30, 8, 0, [0, 3, "N"])).state === "ok", "calm with a gust is never stuck");

console.log("Dead zero");
assert(st(rows(100, 15, 0, [0, 0, "N"])).fault === "zero", "0/0 for 24 h is a dead sensor");
assert(st(rows(40, 15, 0, [0, 0, "N"])).state === "ok", "0/0 for 10 h is just calm");

console.log("Recovery");
const back = (n) => [...rows(10, 8, 120), ...rows(n, 8)];
assert(st(back(1)).state === "recovering" && st(back(2)).state === "recovering", "1-2 readings after a gap: recovering");
assert(st(back(3)).state === "ok", "3 readings after a gap: ok");
assert(st([...rows(11, 8, 16, [14, 17, "SSW"]), ...rows(2, 8)]).state === "recovering", "2 new readings after being stuck: recovering");
assert(st([...rows(11, 8, 24, [14, 17, "SSW"]), ...rows(3, 8)]).state === "ok", "3 new readings after being stuck: ok");

assert(st(rows(2, 8)).state === "recovering" && st(rows(3, 8)).state === "ok", "back after more than a day off: 3 readings first");

console.log("Choosing the station");
const ok = { state: "ok" }, down = { state: "down" }, rec = { state: "recovering" };
assert(pickFeed(ok, ok) === "main", "both fine: main");
assert(pickFeed(down, ok) === "backup", "main down: backup");
assert(pickFeed(rec, ok) === "backup", "main just back: stay on the backup");
assert(pickFeed(rec, down) === "main" && pickFeed(rec, null) === "main", "main just back, no working backup: main straight away");
assert(pickFeed(down, down) === "none" && pickFeed(down, null) === "none", "nothing working: forecast");

console.log("Alert clock");
const PM9 = Date.parse("2026-12-14T10:00:00Z"); // 21:00 AEDT
assert(daytimeMinutes(PM9, PM9 + 10 * 60 * M, H) === 120, "asleep 9 pm to 7 am counts 2 h (no 3 h alert)");
assert(daytimeMinutes(NOON, NOON + 180 * M, H) === 180, "3 h from noon counts in full");

console.log("Emails");
const stn = (state, since) => [{ stationId: ID, name: "X", sites: [], health: { state, fault: "silent", since } }];
const T = NOON;
let p = planAlerts(stn("down", T - 60 * M), {}, T, H);
assert(!p.failed.length && p.next[ID].alerted === false, "down 1 h: no email yet");
p = planAlerts(stn("down", T - 60 * M), p.next, T + 130 * M, H);
assert(p.failed.length === 1 && p.next[ID].alerted, "down 3 h+: one email");
p = planAlerts(stn("down", T - 60 * M), p.next, T + 300 * M, H);
assert(!p.failed.length, "still down: no second email");
p = planAlerts(stn("recovering", T), p.next, T + 310 * M, H);
assert(!p.recovered.length && p.next[ID], "just back: not yet");
p = planAlerts(stn("ok"), p.next, T + 330 * M, H);
assert(p.recovered.length === 1 && !p.next[ID], "working again: one email");
assert(!planAlerts(stn("ok"), {}, T, H).recovered.length, "always fine: no email");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
