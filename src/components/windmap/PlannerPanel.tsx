import { useState } from 'react';
import { ChevronDown, Loader2, X } from 'lucide-react';
import type {
  Aircraft, LatLon, PilotLevel, PlannerResult, PlanMode, RouteScore, Turnpoint,
} from '../../../shared/planner/types';
import { Altitude } from '@/components/Altitude';
import { useUnits } from '@/hooks/useUnits';
import { heightLabel } from './WindHeightPill';
import PlannerProfile from './PlannerProfile';
import {
  END_REASON_LABEL, bearingDeg, distM, fmtClock, fmtDuration, fmtKm, fmtSpeedKmh, warningIsHard, type PlannerScrub,
} from './plannerFormat';

/**
 * Flight planner panel: replaces the tapped-point card while planning.
 * Same look as the card (dark translucent, 15px headline, sky-500 = tappable,
 * pills). Fits a 390 px phone; scrolls inside itself (max 60vh) so it never
 * covers the whole map. Plan: wiki/future/flight-planner-plan.md ("Display").
 *
 * Purely presentational: every action is a callback the host wires up.
 */
export interface PlannerPanelProps {
  /** Max Dist | Planned. */
  mode: PlanMode;
  onModeChange: (m: PlanMode) => void;
  /** PG | HG. HG hides the level pill (one set of values). */
  aircraft: Aircraft;
  onAircraftChange: (a: Aircraft) => void;
  /** PG2-3 | PG4 | PG5 (ignored when aircraft is 'hg'). */
  level: PilotLevel;
  onLevelChange: (l: PilotLevel) => void;

  /** Latest result (null before the first run / while placing). */
  result: PlannerResult | null;
  loading: boolean;
  /** Plain-words error to show, or null. */
  error: string | null;

  /** Launch point (the tapped point) + optional name, for the launch line and leg list. */
  launch: (LatLon & { name?: string }) | null;
  /** Launch time (the map's current time), epoch ms. */
  startTime: number;
  /** Move the launch time by ±1 h (the map time follows). Pills show only when given. */
  onShiftStart?: (hours: number) => void;
  /** Route mode: still adding turnpoints (taps on the map add points). */
  placing: boolean;
  /** Route being placed, NOT including the launch. */
  draftTurnpoints: Turnpoint[];
  /** The route returns to the launch. */
  closesLoop: boolean;
  onUndo: () => void;
  onClear: () => void;
  onReverse: () => void;
  /** Finish placing (route already run once: re-runs). */
  onDone: () => void;
  /** PG2-3 / PG4 with no flying site at the tapped point: say so instead of the Plan pill. */
  launchBlocked?: boolean;
  /** The pilot has pressed the Plan pill (until then nothing runs). */
  armed: boolean;
  /** The Plan pill: run with the chosen settings (Planned: also finishes placing). */
  onGo: () => void;
  /** Finish the route back at the launch (closed loop), for when the launch is off screen. */
  onCloseLoop?: () => void;
  /** Route mode with a result: go back to editing the turnpoints. */
  onEditRoute?: () => void;
  /** ✕: leave planning. */
  onExit: () => void;

  /** Profile scrub → move the map marker + the map's forecast time. */
  onScrub: (s: PlannerScrub | null) => void;
  /** Current scrub point (from the chart or a tap on the map path). */
  scrub?: PlannerScrub | null;
  /** Pilot's saved plans list (shown when logged in). */
  onShowMine?: () => void;
  use24h: boolean;
  onToggleClock?: () => void;

  /** Saved already (Save button reads "Saved"). */
  saved?: boolean;
  /** Each button shows only when its callback is given. */
  onSave?: () => void;
  onShare?: () => void;
  /** XCTrack QR (route only). */
  onShowQr?: () => void;
  /** Download .xctsk (route only). */
  onExportXctsk?: () => void;
}

const FS = { fontSize: 15 };
const GO_PILL = 'h-8 px-4 rounded-full bg-sky-500 hover:bg-sky-400 active:bg-sky-600 text-white text-[13px] font-semibold shadow disabled:opacity-30 disabled:pointer-events-none';
const PILL = 'h-6 px-2.5 rounded-full bg-white/10 hover:bg-white/20 active:bg-sky-500/40 text-[11px] font-semibold text-sky-400 disabled:opacity-30 disabled:pointer-events-none';

function Seg<T extends string>({ value, options, onChange, title }: {
  value: T; options: [T, string][]; onChange: (v: T) => void; title?: string;
}) {
  return (
    <span className="inline-flex shrink-0 rounded-full border border-white/20 overflow-hidden text-[11px] font-semibold leading-none" title={title}>
      {options.map(([v, label]) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          className={`px-2 py-1 ${value === v ? 'bg-sky-500 text-white' : 'text-white/60 hover:text-white'}`}
        >
          {label}
        </button>
      ))}
    </span>
  );
}

const SCORE_LABEL: Record<RouteScore['kind'], string> = {
  free: 'Free distance',
  'flat-triangle': 'Flat triangle',
  'fai-triangle': 'FAI triangle',
  'out-and-return': 'Out and return',
};

const STATUS = {
  reached: { glyph: '✓', cls: 'text-green-400', title: 'Reached' },
  marginal: { glyph: '~', cls: 'text-amber-400', title: 'Marginal: arrives low' },
  'not-reached': { glyph: '✗', cls: 'text-red-400', title: 'Not reached' },
} as const;

export default function PlannerPanel(p: PlannerPanelProps) {
  const { result, mode } = p;
  const { units } = useUnits();
  const route = mode === 'route';
  const clock = (t: number) => fmtClock(t, p.use24h);
  // The server plans launches from 6 h ago to 4 days ahead (simulateRoute.ts).
  // Day name once the launch is not today, so the day pills show where they landed.
  const dayOf = (t: number) => new Date(t).toLocaleDateString("en-AU", { timeZone: "Australia/Melbourne", weekday: "short", day: "numeric", month: "short" });
  const launchDay = dayOf(p.startTime) === dayOf(Date.now()) ? "" : dayOf(p.startTime);
  const canShift = (h: number) => { const t = p.startTime + h * 3600_000, now = Date.now(); return t >= now - 6 * 3600_000 && t <= now + 4 * 86400_000; };
  const ClockBtn = ({ t }: { t: number }) => p.onToggleClock
    ? <button onClick={p.onToggleClock} className="text-sky-500 hover:text-sky-400" title="Tap to switch 12-hour / 24-hour clock">{clock(t)}</button>
    : <span>{clock(t)}</span>;

  // Leg list (route placing).
  const chain: (LatLon & { name?: string })[] = p.launch ? [p.launch, ...p.draftTurnpoints] : [];
  const legs = chain.slice(1).map((b, i) => ({ from: i, to: i + 1, d: distM(chain[i], b), brg: bearingDeg(chain[i], b) }));
  const legTotal = legs.reduce((s, l) => s + l.d, 0);
  const ptName = (i: number) => (i === 0 ? 'Launch' : chain[i]?.name && !/^TP\d+$/.test(chain[i].name!) ? `TP${i} ${chain[i].name}` : `TP${i}`);

  // Fold (like the tapped-point card): folded keeps the pills + summary so the
  // map stays visible on a phone; open adds the chart, turnpoints and actions.
  const [open, setOpenState] = useState<boolean>(() => {
    try { const v = localStorage.getItem('skyhigh.planner.open'); if (v != null) return v === 'true'; } catch { /* private */ }
    return typeof window === 'undefined' || window.innerWidth >= 640;
  });
  const setOpen = (v: boolean) => { setOpenState(v); try { localStorage.setItem('skyhigh.planner.open', String(v)); } catch { /* private */ } };

  const best = result?.best;
  const showResult = !!result && !(route && p.placing) && !p.loading;

  return (
    <div
      className="relative bg-black/75 backdrop-blur-sm rounded-lg px-2.5 pt-2 pb-1.5 min-w-[232px] w-[min(366px,calc(100vw-1.5rem))] max-h-[60vh] overflow-y-auto overscroll-contain text-[10px] text-white/75"
      data-planner-panel
    >
      {/* ── Top row: pills + ✕ ── */}
      <div className="flex items-center gap-1.5 flex-wrap pr-6">
        <Seg value={mode} onChange={p.onModeChange} options={[['max', 'Max Dist'], ['route', 'Planned']]} />
        <Seg value={p.aircraft} onChange={p.onAircraftChange} options={[['pg', 'PG'], ['hg', 'HG']]} title="Paraglider or hang glider" />
        {p.aircraft === 'pg' && (
          <Seg value={p.level === 'hg' ? 'pg23' : p.level} onChange={p.onLevelChange} options={[['pg23', 'PG2-3'], ['pg4', 'PG4'], ['pg5', 'PG5']]} title="Pilot level: PG2-3 and PG4 launch from a flying site; PG5 anywhere they judge safe" />
        )}
      </div>
      <button onClick={p.onExit} className="absolute top-1.5 right-1.5 p-1 text-white/60 hover:text-white" aria-label="Exit planner" data-planner-exit>
        <X className="w-3.5 h-3.5" />
      </button>

      {/* ── Launch line ── */}
      {p.launch && (
        <div className="mt-1.5 leading-tight">
          Launch {p.launch.name ?? `${p.launch.lat.toFixed(4)}, ${p.launch.lon.toFixed(4)}`} · {launchDay && `${launchDay} `}<ClockBtn t={p.startTime} />
          {p.onShiftStart && (
            <span className="inline-flex gap-1 ml-1.5 align-middle" data-planner-start>
              <button className={PILL} onClick={() => p.onShiftStart!(-24)} disabled={!canShift(-24)} title="Launch a day earlier">−1D</button>
              <button className={PILL} onClick={() => p.onShiftStart!(-1)} disabled={!canShift(-1)} title="Launch an hour earlier">−1h</button>
              <button className={PILL} onClick={() => p.onShiftStart!(1)} disabled={!canShift(1)} title="Launch an hour later">+1h</button>
              <button className={PILL} onClick={() => p.onShiftStart!(24)} disabled={!canShift(24)} title="Launch a day later">+1D</button>
            </span>
          )}
        </div>
      )}

      {/* ── Route placing ── */}
      {route && p.placing && (
        <div className="mt-1.5 border-t border-white/10 pt-1.5">
          <div className="text-white/85 leading-snug">
            Tap the map to add turnpoints. Tap near the launch to close the loop.
          </div>
          {legs.length > 0 && (
            <ul className="mt-1 space-y-0.5 tabular-nums" data-planner-legs>
              {legs.map(l => (
                <li key={l.to} className="flex justify-between gap-2">
                  <span className="truncate">{ptName(l.from)} → {l.to === chain.length - 1 && p.closesLoop && l.to > 1 && sameish(chain[l.to], chain[0]) ? 'Launch' : ptName(l.to)}</span>
                  <span className="shrink-0 text-white/85">{fmtKm(l.d)} · {String(Math.round(l.brg)).padStart(3, '0')}°</span>
                </li>
              ))}
              <li className="flex justify-between font-semibold text-white/90 border-t border-white/10 pt-0.5">
                <span>Total{p.closesLoop ? ' (closed loop)' : ''}</span><span>{fmtKm(legTotal)}</span>
              </li>
            </ul>
          )}
          <div className="mt-1.5 flex flex-wrap gap-1">
            <button className={PILL} onClick={p.onUndo} disabled={!p.draftTurnpoints.length}>Undo</button>
            <button className={PILL} onClick={p.onClear} disabled={!p.draftTurnpoints.length}>Clear</button>
            <button className={PILL} onClick={p.onReverse} disabled={p.draftTurnpoints.length < 2}>Reverse</button>
            {p.onCloseLoop && <button className={PILL} onClick={p.onCloseLoop} disabled={!p.draftTurnpoints.length} title="Finish the route back at the launch">Back to launch</button>}
            {p.armed && (
              <button
                className={`${PILL} !bg-sky-500 !text-white hover:!bg-sky-400`}
                onClick={p.onDone}
                disabled={!p.draftTurnpoints.length}
              >
                Done
              </button>
            )}
          </div>
          {!p.armed && !p.launchBlocked && (
            <button className={`${GO_PILL} mt-2`} onClick={p.onGo} disabled={!p.draftTurnpoints.length} data-planner-go>
              Plan this route
            </button>
          )}
        </div>
      )}

      {/* ── Plan pill: nothing runs until pressed, so the settings above can be chosen first ── */}
      {p.launchBlocked && (
        <div className="mt-1.5 border-t border-white/10 pt-2 text-amber-400 leading-snug" style={{ fontSize: 12 }} data-planner-blocked>
          PG2-3 and PG4 pilots launch from a flying site, and this point isn't at one.
          Close the planner and tap a site, or choose PG5 to launch here.
        </div>
      )}
      {!p.armed && !p.launchBlocked && !(route && p.placing) && (
        <div className="mt-1.5 border-t border-white/10 pt-2">
          <div className="text-white/60 leading-snug mb-1.5">Choose the type, glider, level and launch time above, then:</div>
          <button className={GO_PILL} onClick={p.onGo} disabled={route && !p.draftTurnpoints.length} data-planner-go>
            {route ? 'Plan this route' : 'Plan max distance'}
          </button>
        </div>
      )}

      {/* ── Loading / error ── */}
      {p.loading && (
        <div className="mt-2 flex items-center gap-1.5 text-white/85" style={{ fontSize: 12 }} data-planner-loading>
          <Loader2 className="w-4 h-4 animate-spin text-sky-400" /> Working out the flight…
        </div>
      )}
      {p.error && !p.loading && (
        <div className="mt-2 rounded bg-red-500/15 border border-red-500/40 px-2 py-1 text-red-300 text-[11px] leading-snug" data-planner-error>
          {p.error}
        </div>
      )}

      {showResult && best && result && (
        <>
          {/* ── Summary headline ── */}
          <div className="mt-1.5 border-t border-white/10 pt-1.5">
            <div className="font-semibold leading-tight text-white/90 tabular-nums" style={FS} data-planner-summary>
              {route && result.score
                ? <>{fmtKm(result.score.distM)} task · {fmtDuration(best.durationS)}</>
                : <>{fmtKm(best.straightDist)} · {fmtDuration(best.durationS)} · {fmtSpeedKmh(best.straightDist, best.durationS)}</>}
            </div>
            <div className="leading-tight text-white/80 mt-0.5" style={FS}>
              {best.endReason === 'goal'
                ? <span className="text-green-400 font-semibold">Goal!</span>
                : <>Land <ClockBtn t={best.landing.t} /></>}
              {route && best.endReason !== 'goal' && result.turnpoints && (
                <span className="text-white/70"> · {landsAfter(result)}</span>
              )}
            </div>
            {best.endReason !== 'goal' && (
              <div className="mt-0.5 text-[11px] text-white/70">{END_REASON_LABEL[best.endReason]}</div>
            )}
            {result.spread && (
              <div className="mt-0.5 text-[11px] text-white/60 tabular-nums" data-planner-spread
                title="Real thermals are uneven, so the plan is flown several times on this same forecast with thermals spaced and sized differently each run. Shown: the middle run.">
                {route
                  ? <>Typical of {result.spread.days} runs · completed on {result.spread.goals ?? 0} · {fmtKm(result.spread.lowM)}–{fmtKm(result.spread.highM)} flown</>
                  : <>Typical of {result.spread.days} runs · range {fmtKm(result.spread.lowM)}–{fmtKm(result.spread.highM)}</>}
              </div>
            )}
          </div>

          {/* ── Warnings ── */}
          {!open && p.scrub && (
            <div className="mt-0.5 text-[11px] text-white/90 tabular-nums" data-planner-scrubline>
              ● {clock(p.scrub.t)} · <Altitude metres={p.scrub.alt} step={10} className="text-sky-500" /> · {heightLabel(Math.max(0, p.scrub.alt - p.scrub.ground), units)} AGL · {fmtKm(p.scrub.dist)}
            </div>
          )}
          {!open && result.warnings.length > 0 && (
            <button onClick={() => setOpen(true)} className={`mt-0.5 text-[11px] text-left ${result.warnings.some(w => warningIsHard(w.kind, p.aircraft === 'hg' ? 'hg' : p.level)) ? 'text-red-400 font-semibold' : 'text-amber-400'}`} data-planner-warncount>
              ⚠ {result.warnings.length} warning{result.warnings.length > 1 ? 's' : ''}: {(result.warnings.find(w => warningIsHard(w.kind, p.aircraft === 'hg' ? 'hg' : p.level)) ?? result.warnings[0]).message.split(/[:.(]/)[0]}{result.warnings.length > 1 ? ' …' : ''}
            </button>
          )}
          {open && result.warnings.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-[11px] leading-snug" data-planner-warnings>
              {result.warnings.map((w, i) => (
                <li key={i} className={warningIsHard(w.kind, p.aircraft === 'hg' ? 'hg' : p.level) ? 'text-red-400 font-semibold' : 'text-amber-400'}>
                  ⚠ {w.message}
                </li>
              ))}
            </ul>
          )}

          {open && <>
          {/* ── Profile ── */}
          <div className="mt-1.5 -mx-1">
            <PlannerProfile result={result} use24h={p.use24h} onScrub={p.onScrub} external={p.scrub} />
          </div>
          <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[9px] text-white/55 leading-tight">
            <span><Swatch c="#22c55e" />high</span><span><Swatch c="#f59e0b" />{heightLabel(500, units)} AGL</span><span><Swatch c="#ef4444" />low</span>
            <span><span className="inline-block w-3 border-t border-dashed border-white/70 align-middle mr-0.5" />ceiling</span>
            <span><Swatch c="rgba(239,68,68,0.5)" />airspace</span>
          </div>

          {/* ── Route results ── */}
          {route && result.turnpoints && result.turnpoints.length > 0 && (
            <ul className="mt-1.5 border-t border-white/10 pt-1 space-y-0.5 tabular-nums text-[11px]" data-planner-tps>
              {result.turnpoints.map(tp => {
                const st = STATUS[tp.status];
                return (
                  <li key={tp.index} className="flex items-baseline gap-1.5">
                    <span className="font-semibold text-white/90 shrink-0">{tp.name === 'Launch (goal)' ? 'Goal' : `TP${tp.index + 1}`}</span>
                    <span className="truncate flex-1">{tp.name === 'Launch (goal)' ? 'Launch' : /^TP\d+$/.test(tp.name) ? '' : tp.name}</span>
                    <span className="shrink-0">
                      {tp.eta != null ? clock(tp.eta) : '—'}
                      {tp.arrivalAlt != null && <> · <Altitude metres={tp.arrivalAlt} step={50} className="text-sky-500 hover:text-sky-400" /></>}
                    </span>
                    <span className={`shrink-0 w-3 text-center font-bold ${st.cls}`} title={st.title}>{st.glyph}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {route && result.reverse && (
            <div className="mt-1 text-[11px]">
              Other way round:{' '}
              {result.reverse.completed
                ? <span className="text-green-400">{fmtDuration(result.reverse.durationS)}, completes</span>
                : <span className="text-amber-400">doesn't complete (lands after {fmtKm(result.reverse.pathDist)})</span>}
            </div>
          )}
          {route && result.score && (
            <div className="mt-0.5 text-[11px]">
              {SCORE_LABEL[result.score.kind]} {fmtKm(result.score.distM)} × {result.score.multiplier} ≈ {Math.round(result.score.points)} pts
              <span className="text-white/45"> (approx.)</span>
            </div>
          )}

          {/* ── Actions ── */}
          <div className="mt-1.5 flex flex-wrap gap-1" data-planner-actions>
            {route && p.onEditRoute && <button className={PILL} onClick={p.onEditRoute}>Edit route</button>}
            {p.onSave && <button className={PILL} onClick={p.onSave} disabled={p.saved}>{p.saved ? 'Saved' : 'Save'}</button>}
            {p.onShare && <button className={PILL} onClick={p.onShare}>Share link</button>}
            {p.onShowMine && <button className={PILL} onClick={p.onShowMine}>My plans</button>}
            {route && p.onShowQr && <button className={PILL} onClick={p.onShowQr}>XCTrack QR</button>}
            {route && p.onExportXctsk && <button className={PILL} onClick={p.onExportXctsk}>.xctsk</button>}
          </div>

          {/* ── Assumptions ── */}
          <details className="mt-1.5 border-t border-white/10 pt-1">
            <summary className="cursor-pointer text-sky-500 hover:text-sky-400 font-semibold">How it's worked out</summary>
            <p className="mt-0.5 leading-snug text-white/80" data-planner-howto>
              The planner flies a simulated pilot through the forecast: climb in a thermal while drifting with the wind,
              glide on at the best speed for the expected climb, and repeat until no thermal is in reach.
              Real thermals are not evenly spaced or equally strong, so each thermal gets a random gap and strength
              (some weak, some strong). High up, the pilot skips a weak one and glides on for a better one; low down
              they take what they find and search close by. One flight is just one possible outcome, so the plan is flown
              several times on this same forecast and the typical (middle) run is shown, with the range. The same plan always gives the same answer.
            </p>
            <ul className="mt-1 space-y-0.5">
              {Object.entries(result.assumptions).map(([k, v]) => (
                <li key={k}><span className="text-white/55">{k}:</span> {v}</li>
              ))}
              {result.dataNote && <li className="text-white/55">Data: {result.dataNote}</li>}
            </ul>
          </details>
          </>}
          {/* Pull tab, as on the tapped-point card. */}
          <button
            onClick={() => setOpen(!open)}
            className="w-full flex flex-col items-center pt-1 text-white/40 hover:text-white/70"
            title={open ? 'Show less' : 'Show the profile, turnpoints and options'}
            aria-expanded={open}
            data-planner-tab
          >
            <span className="block w-8 h-1 rounded-full bg-white/25" />
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        </>
      )}

      {(open || !showResult) && <div className="mt-1 text-[9px] leading-snug text-white/50">
        Planning only — forecasts are approximate. Not a substitute for your own judgement.
      </div>}
      {!open && showResult && <div className="text-[9px] text-white/50">Planning only — not a substitute for your own judgement.</div>}
    </div>
  );
}

function Swatch({ c }: { c: string }) {
  return <span className="inline-block w-2 h-2 rounded-sm align-middle mr-0.5" style={{ background: c }} />;
}

function sameish(a: LatLon, b: LatLon) {
  return Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lon - b.lon) < 1e-6;
}

/** "lands after TP2" / "lands before TP1", for an incomplete route. */
function landsAfter(r: PlannerResult): string {
  const reached = (r.turnpoints ?? []).filter(t => t.status !== 'not-reached');
  const flown = fmtKm(r.best.pathDist);
  return reached.length ? `lands after TP${reached[reached.length - 1].index + 1}, ${flown} flown` : `lands before TP1, ${flown} flown`;
}
