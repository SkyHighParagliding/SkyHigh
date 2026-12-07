/**
 * Wind above the surface at a tapped point, from GET /api/weather/wind-aloft/point
 * (server/grid/pointWindAloft.ts). 100 m AGL comes straight from ECMWF IFS 9 km;
 * a height AMSL is interpolated (u/v, linear in height) between the
 * 100 m AGL value and the 1000/925/850/700 hPa levels, each at its own
 * forecast height for that hour. Levels at or below the ground are dropped.
 */

type Series = (number | null)[];
export interface WindAloft {
  time: number[]; // epoch s
  speed100: Series;
  dir100: Series;
  levels: { p: number; speed: Series; dir: Series; z: Series }[];
}

/**
 * Heights (m AMSL) offered on the pill after 100 m AGL, in the site's altitude
 * units: 1,000 ft steps to 10,000 ft, or 250 m steps to 3,000 m.
 */
export function aloftHeights(units: 'metric' | 'imperial'): number[] {
  return units === 'metric'
    ? Array.from({ length: 12 }, (_, i) => (i + 1) * 250)
    : Array.from({ length: 10 }, (_, i) => (i + 1) * 1000 * 0.3048);
}

type UV = [number, number];
const toUV = (s: number, dir: number): UV => {
  const r = (dir * Math.PI) / 180;
  return [-s * Math.sin(r), -s * Math.cos(r)];
};
const fromUV = ([u, v]: UV) => ({ speedKt: Math.hypot(u, v), direction: (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360 });
const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

/**
 * Wind at `choice` (0 = 100 m AGL, else metres AMSL) at time `t` (epoch s).
 * `ground` = terrain m AMSL at the point (null if unknown).
 */
export function windAloftAt(d: WindAloft | null, t: number, choice: number, ground: number | null) {
  if (!d?.time.length) return null;
  const i = d.time.findIndex(x => x >= t);
  if (i < 0 || (i === 0 && d.time[0] - t > 1800)) return null;
  const i0 = i > 0 ? i - 1 : 0;
  const f = i > 0 ? (t - d.time[i0]) / (d.time[i] - d.time[i0]) : 0;

  const uvAt = (speed: Series, dir: Series): UV | null => {
    const s0 = speed[i0], d0 = dir[i0], s1 = speed[i], d1 = dir[i];
    if (s0 == null || d0 == null || s1 == null || d1 == null) return null;
    const a = toUV(s0, d0), b = toUV(s1, d1);
    return [lerp(a[0], b[0], f), lerp(a[1], b[1], f)];
  };
  const w100 = uvAt(d.speed100, d.dir100);
  if (choice === 0) return w100 ? fromUV(w100) : null;

  // Profile at time t: [height m AMSL, uv], ascending.
  const prof: [number, UV][] = [];
  if (w100 && ground != null) prof.push([ground + 100, w100]);
  for (const L of d.levels) {
    const z0 = L.z[i0], z1 = L.z[i];
    const uv = uvAt(L.speed, L.dir);
    if (z0 == null || z1 == null || !uv) continue;
    const z = lerp(z0, z1, f);
    if (ground != null && z <= ground + 100) continue; // under (or hugging) the terrain: model extrapolation
    prof.push([z, uv]);
  }
  prof.sort((a, b) => a[0] - b[0]);
  if (!prof.length) return null;

  const zt = choice;
  if (zt <= prof[0][0]) return zt >= prof[0][0] - 300 ? fromUV(prof[0][1]) : null;
  for (let k = 1; k < prof.length; k++) {
    if (zt <= prof[k][0]) {
      const [za, a] = prof[k - 1], [zb, b] = prof[k];
      const g = (zt - za) / (zb - za);
      return fromUV([lerp(a[0], b[0], g), lerp(a[1], b[1], g)]);
    }
  }
  const top = prof[prof.length - 1];
  return zt - top[0] <= 300 ? fromUV(top[1]) : null; // 10,000 ft can sit just above 700 hPa
}
