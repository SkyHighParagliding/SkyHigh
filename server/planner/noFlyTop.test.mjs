// Siteguide no-fly marks stop at their top (100 m AGL): a pilot above overflies.
// Uses the committed server/data siteguide files. Run: npm run test:noflytop
import { buildAirspaceIndex } from "./airspaceIndex.ts";

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log("  ok", m); } else { fail++; console.log("  FAIL", m); } };

const GROUND = 300;
// Flowerdale paddock "No landing or low flight." (ground to 100 m AGL)
const lat = -37.27543, lon = 145.27477;
const idx = buildAirspaceIndex({ latMin: lat - 0.1, latMax: lat + 0.1, lonMin: lon - 0.1, lonMax: lon + 0.1 }, () => GROUND);

ok(/No fly zone/.test(idx.noFly(lat, lon) ?? ""), "no height given: the mark counts");
ok(/below 100 m AGL/.test(idx.noFly(lat, lon) ?? ""), "label says it is below 100 m AGL");
ok(idx.noFly(lat, lon, GROUND + 50) != null, "50 m above ground: inside the mark");
ok(idx.noFly(lat, lon, GROUND + 150) == null, "150 m above ground: overflies");
ok(idx.noFly(lat + 0.02, lon, GROUND + 10) == null, "2 km away: clear");

// Surface airspace (Melbourne CTR) has no top: still blocked high up.
const m = buildAirspaceIndex({ latMin: -37.77, latMax: -37.57, lonMin: 144.74, lonMax: 144.94 }, () => 100);
const mel = m.noFly(-37.67, 144.84, 3000);
ok(mel == null || !/No fly zone/.test(mel), "airspace no-fly is not given a 100 m top");

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
