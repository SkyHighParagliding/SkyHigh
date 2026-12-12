/**
 * Flight planner engine tests — synthetic environments, no network/DB.
 *
 * Run with:  npm run test:planner
 */
import assert from 'node:assert/strict';
import { simulatePlan } from './engine.ts';
import { scoreRoute } from './score.ts';
import { distanceM } from './geo.ts';
import { MAX_ALT_M, AIRSPACE_BUFFER_M, PG_LIMIT_M } from './types.ts';

const START = Date.UTC(2026, 11, 7, 0, 0, 0); // ~11:00 AEDT
const H = 3600e3;
const LAUNCH = { lat: -37, lon: 145, name: 'Test launch' };

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ok  ${name}`); }
  catch (e) { console.error(`  FAIL ${name}`); throw e; }
}

function mkEnv(o = {}) {
  const ground = o.ground ?? (() => 200);
  const wind = o.wind ?? { u: 10, v: 0 };
  const hours = o.hours ?? 6;
  return {
    groundM: (lat, lon) => ground(lat, lon),
    isWater: o.water ?? (() => false),
    thermal: o.thermal ?? ((lat, lon, t) => (t > START + hours * H ? null : {
      wstar: o.wstar ?? 2, blhAgl: o.blh ?? 1800, ...(o.cuBaseAgl != null ? { cuBaseAgl: o.cuBaseAgl } : {}),
    })),
    wind: () => wind,
    airspaceCap: o.airspaceFn ?? (o.airspace ? () => o.airspace : () => null),
    noFly: () => null,
  };
}

const req = (extra = {}) => ({ mode: 'max', launch: LAUNCH, startTime: START, aircraft: 'pg', level: 'pg5', ...extra });

function checkRun(run, env, label) {
  const p = run.path;
  assert.ok(p.length >= 2 || run.endReason !== 'goal', `${label}: path too short`);
  assert.equal(p[0].phase, 'launch', `${label}: first point launch`);
  for (let i = 0; i < p.length; i++) {
    const q = p[i];
    const g = env.groundM(q.lat, q.lon) ?? 0;
    assert.ok(q.alt >= g - 1, `${label}: alt ${q.alt} below ground ${g} at ${i}`);
    assert.ok(q.alt <= MAX_ALT_M + 1, `${label}: above max alt`);
    if (i) {
      assert.ok(q.t >= p[i - 1].t, `${label}: time went backwards at ${i}`);
      assert.ok(q.dist >= p[i - 1].dist - 1e-6, `${label}: dist went backwards at ${i}`);
    }
  }
  assert.equal(run.landing.phase, 'land', `${label}: landing phase`);
  assert.equal(p[p.length - 1], run.landing, `${label}: landing is last path point`);
  assert.ok(p.length <= 1500, `${label}: path too long`);
  assert.ok(run.profile.length <= 650, `${label}: profile too long (${run.profile.length})`);
}

function checkResult(res, env, label) {
  checkRun(res.best, env, `${label} best`);
  for (const r of res.fan ?? []) { checkRun(r, env, `${label} fan ${r.heading}`); assert.ok(r.path.length <= 200); }
}

// ── (1) Uniform westerly 10 m/s ──────────────────────────────────────────────
const env1 = mkEnv();
let res1;
test('1: max mode downwind, sawtooth, plausible distance', () => {
  res1 = simulatePlan(env1, req());
  checkResult(res1, env1, 't1');
  const b = res1.best;
  assert.ok(Math.abs(b.heading - 90) <= 15, `best heading ${b.heading}`);
  assert.equal(res1.fan.length, 19);
  assert.equal(res1.reach.length, 20);
  assert.ok(b.thermals.length >= 5, 'several thermals');
  const phases = b.path.map(p => p.phase);
  assert.ok(phases.includes('climb') && phases.includes('glide'));
  assert.ok(b.straightDist > 50e3 && b.straightDist < 400e3, `distance ${b.straightDist}`);
  assert.equal(b.endReason, 'thermal-window');
  assert.ok(res1.warnings.some(w => w.kind === 'thermal-window'));
  assert.ok(b.profile.length > b.path.length / 2);
  for (const s of b.profile) assert.ok(s.ceiling <= MAX_ALT_M + 1e-6);
  const thermal1 = b.thermals.map(t => Math.round(t.topAlt));
  console.log(`     summary: ${(b.straightDist / 1000).toFixed(1)} km straight, ${(b.pathDist / 1000).toFixed(1)} km path, ` +
    `${(b.durationS / 3600).toFixed(2)} h, ${b.thermals.length} thermals, avg climb ` +
    `${(b.thermals.reduce((a, t) => a + t.climb, 0) / b.thermals.length).toFixed(2)} m/s, first tops ${thermal1.slice(0, 5).join(', ')} m, ` +
    `path ${b.path.length} pts, profile ${b.profile.length}`);
});

// ── (2) Airspace cap ─────────────────────────────────────────────────────────
test('2: airspace floor 1200 m caps every climb at 1200 − 61', () => {
  const env = mkEnv({ airspace: { floorM: 1200, name: 'C LL 1200' } });
  const res = simulatePlan(env, req());
  checkResult(res, env, 't2');
  assert.ok(res.best.thermals.length > 0);
  for (const r of [res.best]) for (const th of r.thermals) assert.ok(th.topAlt <= 1200 - AIRSPACE_BUFFER_M + 1e-6, `top ${th.topAlt}`);
  assert.ok(res.best.thermals.some(th => th.cappedBy === 'airspace'));
  assert.ok(res.warnings.some(w => w.kind === 'airspace' && w.message.includes('C LL 1200')));
  for (const s of res.best.profile) assert.equal(s.airspaceFloor, 1200);
});

// ── (2b) Lower floor across the course ───────────────────────────────────────
test('2b: lower airspace floor ahead: descends under it, never enters from the side', () => {
  const EDGE = 145.4;
  const lowA = { floorM: 900, name: 'C LL 900' }, highA = { floorM: 2400, name: 'C LL 2400' };
  const airspaceFn = (lat, lon) => (lon >= EDGE ? lowA : highA);
  const env = mkEnv({ airspaceFn, blh: 2500 });
  const res = simulatePlan(env, req());
  checkResult(res, env, 't2b');
  const lim = (p) => airspaceFn(p.lat, p.lon).floorM - AIRSPACE_BUFFER_M;
  let maxBefore = 0;
  for (const r of [res.best, ...res.fan]) for (const p of r.path) {
    assert.ok(p.alt <= lim(p) + 1, `heading ${r.heading}: ${Math.round(p.alt)} m at lon ${p.lon.toFixed(3)} is above the floor limit ${lim(p)}`);
    if (p.lon < EDGE) maxBefore = Math.max(maxBefore, p.alt);
  }
  assert.ok(maxBefore > 1500, `climbs high under the 2400 floor first (${Math.round(maxBefore)} m)`);
  assert.ok(res.best.landing.lon > EDGE, 'carries on under the lower floor');
  assert.ok(res.warnings.some(w => w.message.startsWith('Descends to stay under C LL 900')), 'descent warning');
  console.log(`     best ${(res.best.straightDist / 1000).toFixed(0)} km; highest before the edge ${Math.round(maxBefore)} m`);
});

// ── (3) Cloud base rule ──────────────────────────────────────────────────────
test('3: cu base 1000 AGL over 200 m ground ⇒ ceiling 1200 − 304.8', () => {
  const env = mkEnv({ cuBaseAgl: 1000 });
  const res = simulatePlan(env, req());
  checkResult(res, env, 't3');
  const cap = 1200 - 304.8;
  assert.ok(res.best.thermals.length > 0);
  for (const th of res.best.thermals) assert.ok(th.topAlt <= cap + 1e-6, `top ${th.topAlt}`);
  assert.ok(res.best.thermals.some(th => th.cappedBy === 'cloud' && Math.abs(th.topAlt - cap) < 0.5));
  // low base: 500 AGL over 200 ⇒ 700 AMSL < 914 ⇒ just below base (−30)
  const env2 = mkEnv({ cuBaseAgl: 500 });
  const res2 = simulatePlan(env2, req());
  checkResult(res2, env2, 't3b');
  for (const th of res2.best.thermals) assert.ok(th.topAlt <= 700 - 30 + 1e-6);
});

// ── (4) Ridge across the course ──────────────────────────────────────────────
test('4: 2000 m ridge across the course stops the downwind run (terrain)', () => {
  const ridge = (lat, lon) => (lon >= 145.3 && lon <= 145.4 ? 2000 : 200);
  const env = mkEnv({ ground: ridge });
  const res = simulatePlan(env, req());
  checkResult(res, env, 't4');
  const east = [res.best, ...res.fan].find(r => r.heading === 90);
  assert.ok(east, 'heading 90 run');
  assert.equal(east.endReason, 'terrain');
  assert.ok(east.landing.lon < 145.3, `landed at ${east.landing.lon}`);
  assert.ok(res.warnings.length >= 0);
  // full-resolution check on every fan path point
  for (const r of res.fan) for (const p of r.path) assert.ok(p.alt >= ridge(p.lat, p.lon) - 1);
});

// ── (4b) Coast across the course ─────────────────────────────────────────────
test('4b: sea across the course: lands at the coast, never in the water', () => {
  const COAST = 145.8;
  const sea = (lat, lon) => lon >= COAST;
  const env = mkEnv({ water: sea, ground: (lat, lon) => (sea(lat, lon) ? 0 : 200) });
  const res = simulatePlan(env, req());
  checkResult(res, env, 't4b');
  for (const r of [res.best, ...res.fan]) {
    assert.ok(!sea(r.landing.lat, r.landing.lon), `heading ${r.heading} landed in the sea at ${r.landing.lon}`);
  }
  const east = [res.best, ...res.fan].find(r => r.heading === 90);
  assert.ok(east.landing.lon > COAST - 0.02, `stopped at the coast, not well short (${east.landing.lon})`);
  assert.ok(res.warnings.some(w => w.kind === 'water' && w.message.includes('coast')), 'coast warning');
  console.log(`     heading 90 lands at lon ${east.landing.lon.toFixed(4)} (coast ${COAST})`);
});

// ── (5) Route mode triangle + score ──────────────────────────────────────────
test('5: closed triangle route: turnpoints, reverse, score', () => {
  const env = mkEnv({ wind: { u: 3, v: 2 }, hours: 8 });
  const tps = [{ lat: -37, lon: 145.2, name: 'East' }, { lat: -37.15, lon: 145.1, name: 'South' }];
  const res = simulatePlan(env, req({ mode: 'route', turnpoints: tps, closesLoop: true }));
  checkResult(res, env, 't5');
  assert.equal(res.turnpoints.length, 3);
  assert.equal(res.turnpoints[2].name, 'Launch (goal)');
  assert.ok(res.reverse, 'reverse present');
  assert.equal(res.score.kind, 'fai-triangle');
  assert.equal(res.score.multiplier, 1.4);
  for (const tp of res.turnpoints) assert.ok(['reached', 'marginal', 'not-reached'].includes(tp.status));
  if (res.best.endReason === 'goal') {
    assert.ok(res.turnpoints.every(t => t.status !== 'not-reached'));
    let prev = START;
    for (const tp of res.turnpoints) { assert.ok(tp.eta >= prev); prev = tp.eta; }
  }
  console.log(`     route: ${res.best.endReason}, ${res.turnpoints.map(t => `${t.name}:${t.status}`).join(' ')}, ` +
    `fwd ${(res.best.durationS / 60).toFixed(0)} min, reverse ${res.reverse.completed ? 'done' : res.reverse.endReason} ${(res.reverse.durationS / 60).toFixed(0)} min, ` +
    `score ${res.score.kind} ${res.score.points} pts`);

  // score.ts directly
  const L = { lat: -37, lon: 145 };
  const fai = scoreRoute(L, [{ lat: -37, lon: 145.2 }, { lat: -37.15, lon: 145.1 }], true);
  assert.equal(fai.kind, 'fai-triangle');
  assert.ok(fai.minLegShare >= 0.28);
  const perim = distanceM(L, { lat: -37, lon: 145.2 }) + distanceM({ lat: -37, lon: 145.2 }, { lat: -37.15, lon: 145.1 }) + distanceM({ lat: -37.15, lon: 145.1 }, L);
  assert.ok(Math.abs(fai.distM - perim) < 1);
  assert.equal(fai.points, Math.round(perim / 1000 * 1.4 * 10) / 10);
  const flat = scoreRoute(L, [{ lat: -37, lon: 145.3 }, { lat: -37.02, lon: 145.15 }], true);
  assert.equal(flat.kind, 'flat-triangle');
  assert.ok(flat.minLegShare < 0.28);
  assert.equal(flat.multiplier, 1.2);
  const oar = scoreRoute(L, [{ lat: -37, lon: 145.3 }], true);
  assert.equal(oar.kind, 'out-and-return');
  assert.ok(Math.abs(oar.distM - 2 * distanceM(L, { lat: -37, lon: 145.3 })) < 1);
  const free = scoreRoute(L, [{ lat: -37, lon: 145.3 }, { lat: -37.1, lon: 145.5 }], false);
  assert.equal(free.kind, 'free');
  assert.equal(free.multiplier, 1);
  // launch sent as last turnpoint is not double-counted
  const fai2 = scoreRoute(L, [{ lat: -37, lon: 145.2 }, { lat: -37.15, lon: 145.1 }, L], true);
  assert.equal(fai2.kind, 'fai-triangle');
  // 3 TPs + launch ⇒ triangle on the TPs
  const t3 = scoreRoute(L, [{ lat: -36.95, lon: 145.05 }, { lat: -36.95, lon: 145.25 }, { lat: -37.12, lon: 145.15 }], true);
  assert.equal(t3.kind, 'fai-triangle');
});

test('5b: open route to a point downwind reaches goal', () => {
  const env = mkEnv({ wind: { u: 5, v: 0 } });
  const res = simulatePlan(env, req({ mode: 'route', turnpoints: [{ lat: -37, lon: 145.3, name: 'Goal' }] }));
  checkResult(res, env, 't5b');
  assert.equal(res.best.endReason, 'goal');
  assert.notEqual(res.turnpoints[0].status, 'not-reached');
  assert.equal(res.reverse, undefined);
  assert.equal(res.score.kind, 'free');
});

// ── (6) Pilot level ──────────────────────────────────────────────────────────
test('6: PG5 goes at least as far as PG2-3', () => {
  const a = simulatePlan(env1, req({ level: 'pg23' }));
  const b = simulatePlan(env1, req({ level: 'pg5' }));
  checkResult(a, env1, 't6a');
  assert.ok(b.best.straightDist >= a.best.straightDist, `${b.best.straightDist} vs ${a.best.straightDist}`);
  console.log(`     PG2-3 ${(a.best.straightDist / 1000).toFixed(1)} km, PG5 ${(b.best.straightDist / 1000).toFixed(1)} km`);
  const hg = simulatePlan(env1, req({ aircraft: 'hg', level: 'pg23' }));
  checkResult(hg, env1, 't6hg');
  assert.ok(hg.assumptions.glider.startsWith('Hang glider'));
});

// ── (7) No thermals at launch ────────────────────────────────────────────────
test('7: no usable thermals ⇒ warning and a single glide', () => {
  const hill = (lat, lon) => Math.max(200, 700 - 0.4 * distanceM({ lat, lon }, LAUNCH));
  const env = mkEnv({ ground: hill, wstar: 0.5 });
  const res = simulatePlan(env, req());
  checkResult(res, env, 't7');
  assert.ok(res.warnings.some(w => w.kind === 'no-thermals'));
  assert.equal(res.best.thermals.length, 0);
  assert.ok(!res.best.path.some(p => p.phase === 'climb'));
  assert.ok(res.best.straightDist > 1000, 'glided off the hill');
  // calm ⇒ 36-heading fan, no launch in reach
  const calm = simulatePlan(mkEnv({ wind: { u: 0.5, v: 0 } }), req());
  assert.equal(calm.fan.length, 36);
  assert.equal(calm.reach.length, 36);
});

// ── (8) 25 nm warnings ───────────────────────────────────────────────────────
test('8: 25 nm: PG2-3 land at it; HG warned; PG4, PG5 (and old PG4-5) no limit', () => {
  for (const level of ['pg4', 'pg5', 'pg45']) {
    const r = simulatePlan(env1, req({ level }));
    assert.ok(r.best.straightDist > PG_LIMIT_M);
    assert.ok(!r.warnings.some(x => x.kind === 'pg-limit-25nm'), `no 25 nm warning for ${level}`);
  }
  // PG2-3 land at the 25 nm line instead of flying past it (12 Dec 2026).
  const p23 = simulatePlan(env1, req({ level: 'pg23' }));
  assert.equal(p23.best.endReason, 'pg-limit');
  for (const p of p23.best.path) assert.ok(distanceM(LAUNCH, p) <= PG_LIMIT_M + 1, 'never beyond 25 nm');
  assert.ok(p23.best.straightDist > PG_LIMIT_M - 50, `lands at the line (${p23.best.straightDist.toFixed(0)} m)`);
  assert.ok(!p23.warnings.some(x => x.kind === 'pg-limit-25nm'), 'no beyond-25 nm warning when it lands at the line');
  const cases = [
    [{ aircraft: 'hg', level: 'hg' }, 'Goes beyond 25 nm from launch'],
  ];
  for (const [extra, text] of cases) {
    const res = simulatePlan(env1, req(extra));
    assert.ok(res.best.straightDist > PG_LIMIT_M);
    const w = res.warnings.find(x => x.kind === 'pg-limit-25nm');
    assert.ok(w, `warning for ${extra.level}`);
    assert.equal(w.message, text);
  }
  // route turnpoint beyond 25 nm also warns even if not reached
  const env = mkEnv({ wstar: 0.5 });
  const res = simulatePlan(env, req({ mode: 'route', level: 'pg23', turnpoints: [{ lat: -37, lon: 145.6 }] }));
  assert.ok(res.warnings.some(x => x.kind === 'pg-limit-25nm'));
  assert.equal(res.turnpoints[0].status, 'not-reached');
});

test("9: thermals vary (uneven climbs) but the same request gives the same plan", () => {
  const env = mkEnv();
  const a = simulatePlan(env, req());
  const b = simulatePlan(env, req());
  assert.equal(a.best.straightDist, b.best.straightDist, "repeatable");
  assert.deepEqual(a.best.thermals.map(t => t.topAlt), b.best.thermals.map(t => t.topAlt));
  const gains = a.best.thermals.map(t => t.topAlt - t.baseAlt);
  assert.ok(gains.length >= 4, "several thermals");
  assert.ok(Math.max(...gains) - Math.min(...gains) > 200, `climbs differ: ${gains.map(Math.round).join(", ")}`);
  assert.ok(a.spread && a.spread.days >= 5 && a.spread.lowM <= a.best.straightDist && a.best.straightDist <= a.spread.highM, "range brackets the typical flight");
  // A different start time flies different days.
  const c = simulatePlan(env, req({ startTime: START + 60e3 }));
  assert.notDeepEqual(c.best.thermals.map(t => Math.round(t.topAlt - t.baseAlt)), gains.map(Math.round));
});

test('10: crosswind leg: the pilot allows for drift; too much drift warns', () => {
  const north = [{ lat: -36.82, lon: 145, name: 'N20' }];   // 20 km due north
  const k = 111.2 * Math.cos(37 * Math.PI / 180);
  const fly = (u, wstar) => simulatePlan(mkEnv({ wind: { u, v: 0 }, wstar, blh: 1500 }), req({ mode: 'route', turnpoints: north }));
  // 11 km/h from the west, weak day: held close to the line and usually completed.
  const a = fly(3, 1.8);
  assert.ok(a.spread.goals >= 6, `goals ${a.spread.goals}/9`);
  const east = Math.max(...a.best.path.map(p => (p.lon - 145) * k));
  assert.ok(east < 8, `strays ${east.toFixed(1)} km east of the line`);
  assert.ok(!a.warnings.some(w => w.message.startsWith('Wind drift')), 'no drift warning when the leg is held');
  // 29 km/h crosswind on the same day: the leg cannot be held, and the plan says so.
  const b = fly(8, 1.8);
  assert.equal(b.spread.goals, 0);
  assert.ok(b.warnings.some(w => w.kind === 'into-wind' && w.message.startsWith('Wind drift')), 'drift warning');
});

test('11: gliders by level: PG2-3 ≤ PG4 ≤ PG5; old PG4-5 (pg45) plans fly as PG5', () => {
  const [l23, l4, l5, old] = ['pg23', 'pg4', 'pg5', 'pg45'].map(level => simulatePlan(env1, req({ level })));
  console.log(`     PG2-3 ${(l23.best.straightDist / 1000).toFixed(1)} km, PG4 ${(l4.best.straightDist / 1000).toFixed(1)} km, PG5 ${(l5.best.straightDist / 1000).toFixed(1)} km`);
  assert.ok(l23.best.straightDist <= l4.best.straightDist && l4.best.straightDist <= l5.best.straightDist);
  assert.equal(old.best.straightDist, l5.best.straightDist);
});

console.log(`\nplanner engine: ${passed} tests passed`);
