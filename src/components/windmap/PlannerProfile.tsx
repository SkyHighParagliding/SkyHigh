import { useEffect, useMemo, useRef, useState } from 'react';
import type { PlannerResult } from '../../../shared/planner/types';
import { useUnits } from '@/hooks/useUnits';
import { heightLabel } from './WindHeightPill';
import { aglColor, distAtTime, fmtClock, sampleAtDist, type PlannerScrub } from './plannerFormat';

/**
 * Flight planner profile: height vs distance along the path. Terrain filled,
 * airspace floors as red bands, usable ceiling dashed, the sawtooth coloured by
 * height above ground (same scale as the map), turnpoints as vertical lines,
 * launch / landing dots like the map. Altitudes follow the site's m / ft setting.
 *
 * Scrub: drag (touch or mouse) or hover (mouse) across the chart → onScrub with
 * the interpolated path point; the cursor stays where the finger lifts. Mouse
 * leaving the chart clears it (onScrub(null)).
 */
export interface PlannerProfileProps {
  result: PlannerResult;
  use24h: boolean;
  onScrub?: (s: PlannerScrub | null) => void;
  /** Cursor set from outside (a tap on the path on the map). */
  external?: PlannerScrub | null;
  /** Chart height in px (default 140). */
  height?: number;
}

const M = { l: 36, r: 8, t: 8, b: 18 };
const FT = 3.280839895;

export default function PlannerProfile({ result, use24h, onScrub, external, height = 140 }: PlannerProfileProps) {
  const { units } = useUnits();
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [cursor, setCursor] = useState<PlannerScrub | null>(null);
  useEffect(() => { if (external !== undefined) setCursor(external); }, [external]);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(200, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Clear the cursor when a new result arrives.
  useEffect(() => { setCursor(null); }, [result]);

  const run = result.best;
  const path = run.path;
  const prof = run.profile;

  const g = useMemo(() => {
    const maxD = Math.max(1, path[path.length - 1]?.dist ?? 1);
    let lo = Infinity, hi = -Infinity;
    for (const p of path) { lo = Math.min(lo, p.ground); hi = Math.max(hi, p.alt); }
    for (const p of prof) { hi = Math.max(hi, Math.min(p.ceiling, hi + 600)); lo = Math.min(lo, p.ground); }
    lo = Math.max(0, lo - 100);
    hi = hi + (hi - lo) * 0.08;
    const iw = width - M.l - M.r, ih = height - M.t - M.b;
    const x = (d: number) => M.l + (d / maxD) * iw;
    const y = (a: number) => M.t + ih - ((a - lo) / (hi - lo)) * ih;

    // Terrain: from the profile (denser than the path on glides), else the path.
    const src = prof.length ? prof : path;
    const terrain = `M${x(src[0].dist)},${y(lo)} ` + src.map(p => `L${x(p.dist).toFixed(1)},${y(p.ground).toFixed(1)}`).join(' ') + ` L${x(src[src.length - 1].dist)},${y(lo)} Z`;
    const ceiling = prof.map((p, i) => `${i ? 'L' : 'M'}${x(p.dist).toFixed(1)},${y(Math.min(p.ceiling, hi)).toFixed(1)}`).join(' ');

    // Airspace: contiguous runs with a floor → one rect each (floor to top).
    const bands: { x0: number; x1: number; floor: number }[] = [];
    for (let i = 0; i < prof.length; i++) {
      const f = prof[i].airspaceFloor;
      if (f == null || f > hi) continue;
      const last = bands[bands.length - 1];
      if (last && i > 0 && prof[i - 1].airspaceFloor === f) last.x1 = x(prof[i].dist);
      else bands.push({ x0: x(prof[i].dist), x1: x(prof[i].dist), floor: f });
    }

    const segs = path.slice(1).map((b, i) => {
      const a = path[i];
      return { x1: x(a.dist), y1: y(a.alt), x2: x(b.dist), y2: y(b.alt), c: aglColor((a.alt - a.ground + b.alt - b.ground) / 2) };
    });

    // Y ticks in the site's units.
    const toU = (m: number) => (units === 'metric' ? m : m * FT);
    const span = toU(hi) - toU(lo);
    const step = units === 'metric' ? (span > 2500 ? 1000 : 500) : (span > 8000 ? 2000 : 1000);
    const yTicks: { y: number; v: number }[] = [];
    for (let v = Math.ceil(toU(lo) / step) * step; v <= toU(hi); v += step) {
      yTicks.push({ y: y(units === 'metric' ? v : v / FT), v });
    }
    const km = maxD / 1000;
    const xStep = km > 80 ? 20 : km > 40 ? 10 : km > 15 ? 5 : 2;
    const xTicks: number[] = [];
    for (let k = 0; k <= km; k += xStep) xTicks.push(k);

    const tps = (result.turnpoints ?? [])
      .filter(tp => tp.eta != null)
      .map(tp => ({ x: x(distAtTime(path, tp.eta!)), label: `TP${tp.index + 1}` }));

    return { maxD, lo, hi, x, y, terrain, ceiling, bands, segs, yTicks, xTicks, tps, iw };
  }, [path, prof, width, height, units, result.turnpoints]);

  const scrubAt = (clientX: number) => {
    const el = wrap.current;
    if (!el || !path.length) return;
    const px = clientX - el.getBoundingClientRect().left;
    const d = Math.max(0, Math.min(1, (px - M.l) / g.iw)) * g.maxD;
    const s = sampleAtDist(path, d);
    setCursor(s);
    onScrub?.(s);
  };
  const dragging = useRef(false);

  const launch = path[0], land = run.landing;
  const goal = run.endReason === 'goal';
  const cx = cursor ? g.x(cursor.dist) : 0; // cursor line x

  return (
    <div ref={wrap} className="relative w-full select-none" data-planner-profile>
      <div className="h-4 px-1 text-[10px] leading-4 whitespace-nowrap overflow-hidden tabular-nums" data-planner-scrub>
        {cursor ? (
          <span className="text-white/85">
            <span className="font-semibold text-white">{fmtClock(cursor.t, use24h)}</span>
            {' · '}{heightLabel(cursor.alt, units)}
            {' · '}{heightLabel(Math.max(0, cursor.alt - cursor.ground), units)} AGL
            {' · '}{(cursor.dist / 1000).toFixed(1)} km
          </span>
        ) : <span className="text-white/45">Drag along the chart to follow the flight on the map</span>}
      </div>
      <svg
        width={width}
        height={height}
        className="block"
        style={{ touchAction: 'none' }}
        onPointerDown={e => {
          e.stopPropagation();
          dragging.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          scrubAt(e.clientX);
        }}
        onPointerMove={e => { if (dragging.current || e.pointerType === 'mouse') scrubAt(e.clientX); }}
        onPointerUp={() => { dragging.current = false; }}
        onPointerCancel={() => { dragging.current = false; }}
        onPointerLeave={e => {
          if (e.pointerType === 'mouse' && !dragging.current) { setCursor(null); onScrub?.(null); }
        }}
      >
        <rect x={M.l} y={M.t} width={g.iw} height={height - M.t - M.b} fill="rgba(255,255,255,0.03)" />
        {g.yTicks.map(t => (
          <g key={t.v}>
            <line x1={M.l} x2={width - M.r} y1={t.y} y2={t.y} stroke="rgba(255,255,255,0.08)" />
            <text x={M.l - 3} y={t.y} fill="rgba(255,255,255,0.55)" fontSize={9} textAnchor="end" dominantBaseline="middle">
              {t.v >= 1000 ? `${t.v / 1000}k` : t.v}
            </text>
          </g>
        ))}
        <text x={2} y={M.t + 2} fill="rgba(255,255,255,0.55)" fontSize={9} dominantBaseline="hanging">{units === 'metric' ? 'm' : 'ft'}</text>
        {g.xTicks.map(k => (
          <text key={k} x={g.x(k * 1000)} y={height - 4} fill="rgba(255,255,255,0.55)" fontSize={9} textAnchor="middle">
            {k}{k === g.xTicks[g.xTicks.length - 1] ? ' km' : ''}
          </text>
        ))}
        {g.bands.map((b, i) => (
          <g key={i}>
            <rect x={b.x0} width={Math.max(2, b.x1 - b.x0)} y={M.t} height={Math.max(0, g.y(b.floor) - M.t)} fill="rgba(239,68,68,0.22)" />
            <line x1={b.x0} x2={Math.max(b.x0 + 2, b.x1)} y1={g.y(b.floor)} y2={g.y(b.floor)} stroke="#ef4444" strokeWidth={1.2} />
          </g>
        ))}
        <path d={g.terrain} fill="#6b5a45" stroke="#a08a6a" strokeWidth={1} />
        <path d={g.ceiling} fill="none" stroke="rgba(255,255,255,0.6)" strokeWidth={1} strokeDasharray="4 3" />
        {g.tps.map(tp => (
          <g key={tp.label}>
            <line x1={tp.x} x2={tp.x} y1={M.t} y2={height - M.b} stroke="rgba(255,255,255,0.7)" strokeDasharray="2 2" />
            <text x={tp.x > width - M.r - 24 ? tp.x - 2 : tp.x + 2} y={M.t + 1} fill="#fff" fontSize={9} fontWeight={600} dominantBaseline="hanging" textAnchor={tp.x > width - M.r - 24 ? 'end' : 'start'}>{tp.label}</text>
          </g>
        ))}
        {g.segs.map((s, i) => (
          <line key={i} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} stroke={s.c} strokeWidth={2} strokeLinecap="round" />
        ))}
        {launch && <circle cx={g.x(launch.dist)} cy={g.y(launch.alt)} r={4} fill="#22c55e" stroke="#fff" strokeWidth={1.5} />}
        {land && (goal
          ? <GoalFlag x={g.x(land.dist)} y={g.y(land.alt)} />
          : <circle cx={g.x(land.dist)} cy={g.y(land.alt)} r={4} fill="#ef4444" stroke="#fff" strokeWidth={1.5} />)}
        {cursor && (
          <g pointerEvents="none">
            <line x1={cx} x2={cx} y1={M.t} y2={height - M.b} stroke="#fff" strokeWidth={1} />
            <circle cx={cx} cy={g.y(cursor.alt)} r={3.5} fill="#fff" stroke="#000" strokeWidth={1} />
          </g>
        )}
      </svg>
    </div>
  );
}

/** Small chequered flag, its pole foot at (x, y), matching the map's goal flag. */
function GoalFlag({ x, y }: { x: number; y: number }) {
  const cell = 3, fx = x, fy = y - 16;
  const cells = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) {
    cells.push(<rect key={`${r}-${c}`} x={fx - 4 * cell + c * cell} y={fy + r * cell} width={cell} height={cell} fill={(r + c) % 2 ? '#111' : '#fff'} />);
  }
  return (
    <g>
      <line x1={x} x2={x} y1={y} y2={fy} stroke="#fff" strokeWidth={1.5} />
      <rect x={fx - 4 * cell - 0.5} y={fy - 0.5} width={4 * cell + 1} height={3 * cell + 1} fill="#000" />
      {cells}
      <circle cx={x} cy={y} r={2.5} fill="#fff" />
    </g>
  );
}
