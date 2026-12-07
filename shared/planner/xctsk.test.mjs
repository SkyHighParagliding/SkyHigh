/**
 * XCTrack task export tests — no network, no database.
 *
 * Run with:  node --import tsx/esm shared/planner/xctsk.test.mjs
 */
import assert from "node:assert/strict";
import {
  buildXctsk,
  buildXctskQr,
  encodePolyline,
  encodeSignedNum,
  decodeSignedNums,
  decodeTurnpoint,
  xctrackTime,
} from "./xctsk.ts";

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

// Mystic launch, a triangle out to two turnpoints and back to launch.
const launch = { lat: -36.7614, lon: 146.9773, name: "Mystic" };
const triangle = {
  mode: "route",
  launch,
  startTime: Date.UTC(2026, 11, 7, 1, 30, 0), // 01:30:00Z = 12:30 AEDT
  aircraft: "pg",
  level: "pg45",
  turnpoints: [
    { lat: -36.85, lon: 147.05, name: "Tawonga" },
    { lat: -36.70, lon: 147.10, radiusM: 1000 },
  ],
  closesLoop: true,
};

test("Google's documented polyline example", () => {
  assert.equal(
    encodePolyline([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]),
    "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
  );
  // Google's single-value example: -179.9832104 → "`~oia@"
  assert.equal(encodeSignedNum(Math.round(-179.9832104 * 1e5)), "`~oia@");
  assert.equal(encodeSignedNum(0), "?");
});

test("signed numbers decode back", () => {
  const nums = [0, 1, -1, 31, -32, 1475, -12020000, 14697730, 2147483647, -2147483648];
  assert.deepEqual(decodeSignedNums(nums.map(encodeSignedNum).join("")), nums);
});

test("time format is HH:MM:SSZ", () => {
  assert.equal(xctrackTime(triangle.startTime), "01:30:00Z");
});

test("triangle .xctsk (format 1)", () => {
  const t = buildXctsk(triangle, { launchAltM: 1540.4, turnpointAltM: [300, 1200] });
  assert.equal(t.taskType, "CLASSIC");
  assert.equal(t.version, 1);
  assert.equal(t.earthModel, "WGS84");
  const tps = t.turnpoints;
  // takeoff, start, TP1, TP2, goal (launch added because closesLoop)
  assert.equal(tps.length, 5);
  assert.deepEqual(tps.map((p) => p.type ?? null), ["TAKEOFF", "SSS", null, null, "ESS"]);
  assert.deepEqual(tps.map((p) => p.radius), [400, 1000, 400, 1000, 400]);
  assert.deepEqual(tps.map((p) => p.waypoint.name), ["Mystic", "Mystic start", "Tawonga", "TP2", "Mystic"]);
  assert.equal(tps[0].waypoint.altSmoothed, 1540);
  assert.equal(tps[2].waypoint.altSmoothed, 300);
  assert.equal(tps[4].waypoint.lat, launch.lat);
  assert.equal(tps[4].waypoint.lon, launch.lon);
  assert.deepEqual(t.sss, { type: "ELAPSED-TIME", direction: "EXIT", timeGates: ["01:30:00Z"] });
  assert.deepEqual(t.goal, { type: "CYLINDER" });
  // Survives a JSON round trip unchanged (what the download does).
  assert.deepEqual(JSON.parse(JSON.stringify(t)), t);
});

test("closed loop sent with the launch as last turnpoint isn't doubled", () => {
  const req = { ...triangle, turnpoints: [...triangle.turnpoints, { lat: launch.lat, lon: launch.lon }] };
  const tps = buildXctsk(req, { launchAltM: 1540 }).turnpoints;
  assert.equal(tps.length, 5);
  assert.equal(tps[4].type, "ESS");
  assert.equal(tps[4].waypoint.name, "Mystic");
  assert.equal(tps[4].waypoint.altSmoothed, 1540);
});

test("open route: one turnpoint is the goal", () => {
  const req = { ...triangle, turnpoints: [triangle.turnpoints[0]], closesLoop: false };
  const tps = buildXctsk(req).turnpoints;
  assert.deepEqual(tps.map((p) => p.type ?? null), ["TAKEOFF", "SSS", "ESS"]);
});

test("QR string (format 2)", () => {
  const qr = buildXctskQr(triangle, { launchAltM: 1540, turnpointAltM: [300, 1200] });
  assert.ok(qr.startsWith("XCTSK:"));
  const t = JSON.parse(qr.slice("XCTSK:".length));
  assert.equal(t.taskType, "CLASSIC");
  assert.equal(t.version, 2);
  assert.equal(t.t.length, 5);
  assert.deepEqual(t.t.map((p) => p.t ?? null), [null, 2, null, null, 3]);
  assert.deepEqual(t.s, { g: ["01:30:00Z"], d: 2, t: 2 });
  assert.deepEqual(t.g, { t: 2 });
  const z = t.t.map((p) => decodeTurnpoint(p.z));
  assert.deepEqual(z[0], { lon: 146.9773, lat: -36.7614, alt: 1540, radius: 400 });
  assert.deepEqual(z[1], { lon: 146.9773, lat: -36.7614, alt: 1540, radius: 1000 });
  assert.deepEqual(z[2], { lon: 147.05, lat: -36.85, alt: 300, radius: 400 });
  assert.deepEqual(z[3], { lon: 147.1, lat: -36.7, alt: 1200, radius: 1000 });
  assert.equal(t.t[2].n, "Tawonga");
});

test("max mode and empty routes are refused", () => {
  assert.throws(() => buildXctsk({ ...triangle, mode: "max" }), /planned route/);
  assert.throws(() => buildXctskQr({ ...triangle, turnpoints: [] }), /at least one turnpoint/);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
