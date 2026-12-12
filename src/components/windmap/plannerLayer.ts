import type { MapRenderContext } from './MapCanvas';
import type { FlightRun, LatLon, PilotLevel, PlannerResult, PlanMode, Turnpoint } from '../../../shared/planner/types';
import { PG_LIMIT_M } from '../../../shared/planner/types';
import { aglColor, bearingDeg, destination, distM, fmtClock, fmtHour, fmtKm } from './plannerFormat';

/**
 * Flight planner canvas layer: 25 nm circle, planned track + cylinders, the
 * max-distance fan / reach area, the probable path coloured by height above
 * ground, thermals, hourly ticks, launch / landing, the profile-scrub marker
 * and live leg labels while placing turnpoints. Everything is drawn in screen
 * space (projected per frame), so widths stay crisp at every zoom.
 * Look: wiki/future/flight-planner-plan.md ("Display").
 */
export interface PlannerDrawState {
  result: PlannerResult | null;
  /** Route being placed (not including the launch). */
  draftTurnpoints: Turnpoint[];
  launch: LatLon | null;
  mode: PlanMode;
  level: PilotLevel;
  /** 'pg' or 'hg': PG4 and PG5 have no 25 nm limit, so no circle. */
  aircraft?: 'pg' | 'hg';
  /** Profile ↔ map scrub marker. */
  hover: LatLon | null;
  /** Route returns to the launch. */
  closesLoop: boolean;
  use24h: boolean;
  /** Still adding turnpoints: show leg distance/bearing labels. Default: no result yet. */
  placing?: boolean;
}

const FONT = '600 11px system-ui, sans-serif';
const SMALL = '600 10px system-ui, sans-serif';
const HALO = 'rgba(0,0,0,0.6)';
const AMBER = '#f59e0b';
const LAUNCH_GREEN = '#22c55e';
const LAND_RED = '#ef4444';
/** Below this zoom thermal rings become dots and their labels hide. */
const THERMAL_LABEL_MIN_ZOOM = 9;

type XY = [number, number];

export function drawPlanner(c: MapRenderContext, s: PlannerDrawState) {
  const launch = s.launch ?? s.result?.request.launch ?? null;
  if (!launch) return;
  const { ctx } = c;
  const P = (p: LatLon): XY | null => {
    const pr = c.projection([p.lon, p.lat]);
    return pr ? (c.transform.apply(pr) as XY) : null;
  };
  const z = Math.log2(c.transform.k / 256);
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // ── 25 nm circle (PG2-3 limit; not PG4 or PG5, who may fly beyond it) ───
  if (!(s.aircraft !== 'hg' && (s.level === 'pg4' || s.level === 'pg5'))) {
    const ring = circlePts(P, launch, PG_LIMIT_M, 96);
    if (ring.length > 2) {
      strokePoly(ctx, ring, true, 3.5, HALO, [8, 6]);
      strokePoly(ctx, ring, true, 1.6, AMBER, [8, 6]);
      const top = P(destination(launch, 0, PG_LIMIT_M));
      if (top) label(ctx, '25 nm', top[0], top[1] - 6, AMBER, 'center', 'bottom', SMALL);
    }
  }

  const res = s.result;
  const route = s.mode === 'route';

  // ── Max mode: reach area + fan ───────────────────────────────────────────
  if (res && !route) {
    if (res.reach && res.reach.length > 2) {
      // Smooth closed curve through every heading's landing spot (and the
      // launch), so the shading reads as an area, not straight-edged wedges.
      const pts = res.reach.map(P).filter(Boolean) as XY[];
      ctx.beginPath();
      splineClosed(ctx, pts);
      ctx.fillStyle = 'rgba(56,189,248,0.10)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(56,189,248,0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const run of res.fan ?? []) {
      if (run === res.best) continue;
      const pts = decimate(run.path.map(P).filter(Boolean) as XY[], 4);
      strokePoly(ctx, pts, false, 1, 'rgba(255,255,255,0.35)');
      const l = P(run.landing);
      if (l) dot(ctx, l, 2.5, 'rgba(255,255,255,0.75)', 'rgba(0,0,0,0.5)', 1);
    }
  }

  // ── Planned track + cylinders ────────────────────────────────────────────
  const tps = s.draftTurnpoints.length ? s.draftTurnpoints : route ? res?.request.turnpoints ?? [] : [];
  if (route && tps.length) {
    const chain: LatLon[] = [launch, ...tps];
    if (s.closesLoop && !sameish(tps[tps.length - 1], launch)) chain.push(launch);
    const pts = chain.map(P).filter(Boolean) as XY[];
    strokePoly(ctx, pts, false, 3.5, HALO, [7, 5]);
    strokePoly(ctx, pts, false, 1.6, 'rgba(255,255,255,0.95)', [7, 5]);
    tps.forEach((tp, i) => {
      const ctr = P(tp);
      if (!ctr) return;
      const edge = P(destination(tp, 90, tp.radiusM ?? 400));
      const r = Math.max(6, edge ? Math.hypot(edge[0] - ctr[0], edge[1] - ctr[1]) : 6);
      ctx.beginPath();
      ctx.arc(ctr[0], ctr[1], r, 0, Math.PI * 2);
      ctx.strokeStyle = HALO; ctx.lineWidth = 3; ctx.stroke();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.stroke();
      const isLaunch = sameish(tp, launch);
      if (!isLaunch || i < tps.length - 1) label(ctx, `TP${i + 1}`, ctr[0] + r * 0.72 + 3, ctr[1] - r * 0.72 - 2, '#fff', 'left', 'bottom', FONT);
    });

    // Live leg labels while placing.
    if (s.placing ?? !res) {
      let total = 0;
      for (let i = 1; i < chain.length; i++) {
        const a = chain[i - 1], b = chain[i];
        const d = distM(a, b);
        total += d;
        const pa = P(a), pb = P(b);
        if (!pa || !pb || Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) < 50) continue;
        pill(ctx, `${fmtKm(d)} · ${String(Math.round(bearingDeg(a, b))).padStart(3, '0')}°`, (pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2);
      }
      const lastPt = P(chain[chain.length - 1]);
      if (lastPt && chain.length > 2) pill(ctx, `Total ${fmtKm(total)}`, lastPt[0], lastPt[1] + 20, '#38bdf8');
    }
  }

  // ── Probable path (best run) ─────────────────────────────────────────────
  if (res) drawRun(ctx, P, res.best, z, s.use24h);

  // ── Launch ───────────────────────────────────────────────────────────────
  const lp = P(launch);
  if (lp) {
    dot(ctx, lp, 6, LAUNCH_GREEN, '#fff', 2);
    const t = res?.request.startTime;
    if (t != null) label(ctx, fmtClock(t, s.use24h), lp[0] - 10, lp[1], '#fff', 'right', 'middle', FONT);
  }

  // ── Landing / goal ───────────────────────────────────────────────────────
  if (res) {
    const land = res.best.landing;
    const p = P(land);
    if (p) {
      const txt = `${fmtKm(route ? land.dist : res.best.straightDist)} · ${fmtClock(land.t, s.use24h)}`;
      if (res.best.endReason === 'goal') {
        goalFlag(ctx, p);
        label(ctx, txt, p[0] + 4, p[1] - 30, '#fff', 'left', 'bottom', FONT);
      } else {
        dot(ctx, p, 6, LAND_RED, '#fff', 2);
        ctx.font = FONT;
        const flip = p[0] + 10 + ctx.measureText(txt).width > c.width - 4; // keep it on screen
        label(ctx, txt, p[0] + (flip ? -10 : 10), p[1], '#fff', flip ? 'right' : 'left', 'middle', FONT);
      }
    }
  }

  // ── Hover marker ─────────────────────────────────────────────────────────
  if (s.hover) {
    const h = P(s.hover);
    if (h) {
      ctx.beginPath();
      ctx.arc(h[0], h[1], 9, 0, Math.PI * 2);
      ctx.strokeStyle = HALO; ctx.lineWidth = 4; ctx.stroke();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        ctx.beginPath();
        ctx.moveTo(h[0] + dx * 11, h[1] + dy * 11);
        ctx.lineTo(h[0] + dx * 17, h[1] + dy * 17);
        ctx.strokeStyle = HALO; ctx.lineWidth = 3.5; ctx.stroke();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
      }
    }
  }
  ctx.restore();
}

function drawRun(ctx: CanvasRenderingContext2D, P: (p: LatLon) => XY | null, run: FlightRun, z: number, use24h: boolean) {
  const pts = run.path.map(p => ({ xy: P(p), agl: p.alt - p.ground, t: p.t }));
  // Halo under the whole line, then coloured segments on top.
  strokePoly(ctx, pts.map(p => p.xy).filter(Boolean) as XY[], false, 6, 'rgba(0,0,0,0.55)');
  ctx.lineWidth = 3;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (!a.xy || !b.xy) continue;
    ctx.beginPath();
    ctx.moveTo(a.xy[0], a.xy[1]);
    ctx.lineTo(b.xy[0], b.xy[1]);
    ctx.strokeStyle = aglColor((a.agl + b.agl) / 2);
    ctx.stroke();
  }

  // Thermals: drift line, ring (dot when zoomed out), climb label.
  // Time ticks label on the path's right-hand side (screen), climb rates on the left.
  const showLabels = z >= THERMAL_LABEL_MIN_ZOOM;
  for (const th of run.thermals) {
    const a = P(th), b = P(th.exit);
    if (!a) continue;
    if (b) {
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      ctx.strokeStyle = HALO; ctx.lineWidth = 3; ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 1.2; ctx.stroke();
    }
    if (showLabels) {
      ctx.beginPath(); ctx.arc(a[0], a[1], 5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fill();
      ctx.strokeStyle = HALO; ctx.lineWidth = 3.5; ctx.stroke();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.6; ctx.stroke();
      const n = sideNormal(P, run.path, th.tEnd);
      label(ctx, th.climb.toFixed(1), a[0] - n[0] * 9, a[1] - n[1] * 9, '#fff', n[0] >= 0.3 ? 'right' : n[0] <= -0.3 ? 'left' : 'center', 'middle', SMALL);
    } else {
      dot(ctx, a, 2.5, '#fff', 'rgba(0,0,0,0.6)', 1);
    }
  }

  // Hourly ticks.
  let lastLabel: XY | null = null;
  for (let i = 1; i < run.path.length; i++) {
    const a = run.path[i - 1], b = run.path[i];
    const hour = Math.ceil(a.t / 3.6e6) * 3.6e6;
    if (hour > b.t || hour <= a.t || b.t === a.t) continue;
    const pa = pts[i - 1].xy, pb = pts[i].xy;
    if (!pa || !pb) continue;
    const f = (hour - a.t) / (b.t - a.t);
    const x = pa[0] + (pb[0] - pa[0]) * f, y = pa[1] + (pb[1] - pa[1]) * f;
    const [nx, ny] = sideNormal(P, run.path, hour);
    ctx.beginPath(); ctx.moveTo(x - nx * 7, y - ny * 7); ctx.lineTo(x + nx * 7, y + ny * 7);
    ctx.strokeStyle = HALO; ctx.lineWidth = 4; ctx.stroke();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
    if (!lastLabel || Math.hypot(x - lastLabel[0], y - lastLabel[1]) > 48) {
      const lx = x + nx * 10, ly = y + ny * 10;
      label(ctx, fmtHour(hour, use24h), lx, ly, '#fff', nx >= 0.3 ? 'left' : nx <= -0.3 ? 'right' : 'center', 'middle', SMALL);
      lastLabel = [x, y];
    }
  }
}

// ─── Small drawing helpers ───────────────────────────────────────────────────

/**
 * Unit screen normal to the path's overall direction around time t (±10 min),
 * flipped to point right (or down when vertical). Glides and climbs zig-zag,
 * so a wider window keeps labels on one steady side.
 */
function sideNormal(P: (p: LatLon) => XY | null, path: FlightRun['path'], t: number): XY {
  let a = path[0], b = path[path.length - 1];
  for (const p of path) { if (p.t <= t - 6e5) a = p; if (p.t >= t + 6e5) { b = p; break; } }
  const pa = P(a), pb = P(b);
  if (!pa || !pb) return [1, 0];
  let nx = -(pb[1] - pa[1]), ny = pb[0] - pa[0];
  const len = Math.hypot(nx, ny);
  if (len < 0.5) return [1, 0];
  nx /= len; ny /= len;
  if (nx < 0 || (nx === 0 && ny < 0)) { nx = -nx; ny = -ny; }
  return [nx, ny];
}

function sameish(a: LatLon, b: LatLon) {
  return Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lon - b.lon) < 1e-6;
}

function circlePts(P: (p: LatLon) => XY | null, ctr: LatLon, r: number, n: number): XY[] {
  const out: XY[] = [];
  for (let i = 0; i < n; i++) { const p = P(destination(ctr, (i * 360) / n, r)); if (p) out.push(p); }
  return out;
}

/** Keep every `every`-th point (plus the last). */
function decimate(pts: XY[], every: number): XY[] {
  return pts.filter((_, i) => i % every === 0 || i === pts.length - 1);
}

function strokePoly(ctx: CanvasRenderingContext2D, pts: XY[], close: boolean, width: number, color: string, dash: number[] = []) {
  if (pts.length < 2) return;
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  if (close) ctx.closePath();
  ctx.setLineDash(dash);
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.setLineDash([]);
}

/** Closed centripetal Catmull-Rom spline through pts (no loops or overshoot on
 *  unevenly spaced points), as Bézier segments on the current path. */
function splineClosed(ctx: CanvasRenderingContext2D, raw: XY[]) {
  const pts = raw.filter((p, i) => {
    const q = raw[(i + raw.length - 1) % raw.length];
    return i === 0 || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.5;
  });
  const n = pts.length;
  if (n < 3) { pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); return; }
  const at = (i: number) => pts[(i + n) % n];
  const d = (a: XY, b: XY) => Math.max(1e-3, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < n; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const d1 = d(p0, p1), d2 = d(p1, p2), d3 = d(p2, p3);
    const c1 = [0, 1].map(k => (d1 * d1 * p2[k] - d2 * d2 * p0[k] + (2 * d1 * d1 + 3 * d1 * d2 + d2 * d2) * p1[k]) / (3 * d1 * (d1 + d2)));
    const c2 = [0, 1].map(k => (d3 * d3 * p1[k] - d2 * d2 * p3[k] + (2 * d3 * d3 + 3 * d3 * d2 + d2 * d2) * p2[k]) / (3 * d3 * (d3 + d2)));
    ctx.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], p2[0], p2[1]);
  }
  ctx.closePath();
}

function dot(ctx: CanvasRenderingContext2D, [x, y]: XY, r: number, fill: string, edge: string, edgeW: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill; ctx.fill();
  ctx.lineWidth = edgeW; ctx.strokeStyle = edge; ctx.stroke();
}

function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string,
  align: CanvasTextAlign, base: CanvasTextBaseline, font: string) {
  ctx.font = font;
  ctx.textAlign = align;
  ctx.textBaseline = base;
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.75)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

/** Rounded dark box with text, centred on (x, y). */
function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color = '#fff') {
  ctx.font = SMALL;
  const w = ctx.measureText(text).width + 10, h = 16;
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - h / 2, w, h, 8);
  ctx.fillStyle = 'rgba(0,0,0,0.72)';
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, x, y + 0.5);
}

/** Chequered goal flag on a short pole, its foot at (x, y). */
function goalFlag(ctx: CanvasRenderingContext2D, [x, y]: XY) {
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y - 28);
  ctx.strokeStyle = HALO; ctx.lineWidth = 4; ctx.stroke();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
  const fx = x + 1, fy = y - 28, cell = 4, cols = 5, rows = 3;
  ctx.fillStyle = 'rgba(0,0,0,0.7)';
  ctx.fillRect(fx - 1, fy - 1, cols * cell + 2, rows * cell + 2);
  for (let r = 0; r < rows; r++) for (let col = 0; col < cols; col++) {
    ctx.fillStyle = (r + col) % 2 ? '#111' : '#fff';
    ctx.fillRect(fx + col * cell, fy + r * cell, cell, cell);
  }
  dot(ctx, [x, y], 3, '#fff', HALO, 1.5);
}
