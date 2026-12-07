import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * The tapped-point card's wind height pill: left = 10 m (the grid, as drawn on
 * the map), right = "aloft". Tap a side to pick it. Press and hold the right side
 * for HOLD_MS (a bar fills meanwhile) and a value pops up left of the finger:
 * slide down to go higher, up to go lower, one step per STEP_PX; let go to make
 * it the right side.
 *
 * Touch is handled with native, non-passive touch listeners that
 * preventDefault: otherwise the phone's own long-press (selection loupe,
 * context menu) cancels the pointer stream at ~0.5 s, long before HOLD_MS.
 * Mouse uses pointer events.
 *
 * Steps are 0 = 100 m above ground, else metres AMSL. Labels follow the site's
 * m / ft setting (tap any altitude on the card to switch), written like
 * <Altitude>: 80m, 272ft.
 */

const HOLD_MS = 2000;
const STEP_PX = 28;
const MOVE_CANCEL_PX = 12;

type Units = 'metric' | 'imperial';
/** A height in the site's units: 10 m / 100 ft rounding from 100 m / 400 ft up. */
export function heightLabel(m: number, units: Units): string {
  if (units === 'metric') return `${m < 100 ? Math.round(m) : Math.round(m / 10) * 10}m`;
  const ft = m * 3.280839895;
  return `${ft < 100 ? Math.round(ft) : ft < 400 ? Math.round(ft / 10) * 10 : Math.round(ft / 100) * 100}ft`;
}
const aloftLabel = (choice: number, units: Units) => heightLabel(choice === 0 ? 100 : choice, units);

interface Props {
  side: 'ground' | 'aloft';
  choice: number;
  steps: number[];
  units: Units;
  onPickSide: (side: 'ground' | 'aloft') => void;
  onChoose: (choice: number) => void;
}

interface Hold { x: number; y: number; startIdx: number; timer: ReturnType<typeof setTimeout> | null; active: boolean }

export default function WindHeightPill({ side, choice, steps, units, onPickSide, onChoose }: Props) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const hold = useRef<Hold | null>(null);
  const [pressing, setPressing] = useState(false);
  const [picker, setPicker] = useState<{ x: number; y: number; idx: number } | null>(null);

  // Latest props for the native listeners (attached once).
  const live = useRef({ choice, steps, onPickSide, onChoose });
  live.current = { choice, steps, onPickSide, onChoose };

  const g = useRef({
    idxAt(y: number) {
      const h = hold.current!;
      const n = live.current.steps.length;
      return Math.max(0, Math.min(n - 1, h.startIdx + Math.round((y - h.y) / STEP_PX)));
    },
    cancel() {
      if (hold.current?.timer) clearTimeout(hold.current.timer);
      hold.current = null;
      setPressing(false);
      setPicker(null);
    },
    start(x: number, y: number) {
      g.current.cancel();
      const startIdx = Math.max(0, live.current.steps.indexOf(live.current.choice));
      const h: Hold = { x, y, startIdx, timer: null, active: false };
      h.timer = setTimeout(() => {
        h.active = true;
        h.timer = null;
        setPressing(false);
        try { navigator.vibrate?.(15); } catch { /* unsupported */ }
        setPicker({ x: h.x, y: h.y, idx: startIdx });
      }, HOLD_MS);
      hold.current = h;
      setPressing(true);
    },
    move(x: number, y: number) {
      const h = hold.current;
      if (!h) return;
      if (!h.active) {
        if (Math.hypot(x - h.x, y - h.y) > MOVE_CANCEL_PX) g.current.cancel();
        return;
      }
      setPicker({ x, y, idx: g.current.idxAt(y) });
    },
    /** Returns true if this release chose a height (so it isn't also a tap). */
    finish(y: number): boolean {
      const h = hold.current;
      const chose = !!h?.active;
      if (chose) live.current.onChoose(live.current.steps[g.current.idxAt(y)]);
      g.current.cancel();
      return chose;
    },
  });

  // Native touch listeners (React's touch handlers are passive, so they can't
  // preventDefault the phone's long-press).
  useEffect(() => {
    const el = btnRef.current;
    if (!el) return;
    const G = g.current;
    let tracking = false;
    const ts = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      e.preventDefault(); // no loupe, menu, scroll or synthetic click
      e.stopPropagation();
      tracking = true;
      G.start(e.touches[0].clientX, e.touches[0].clientY);
    };
    const tm = (e: TouchEvent) => {
      if (!tracking) return;
      e.preventDefault();
      G.move(e.touches[0].clientX, e.touches[0].clientY);
    };
    const te = (e: TouchEvent) => {
      if (!tracking) return;
      tracking = false;
      e.preventDefault();
      const t = e.changedTouches[0];
      const wasHold = hold.current != null; // still a press (not cancelled by moving)
      if (!G.finish(t.clientY) && wasHold) live.current.onPickSide('aloft'); // a plain tap
    };
    const tc = () => { tracking = false; G.cancel(); };
    el.addEventListener('touchstart', ts, { passive: false });
    el.addEventListener('touchmove', tm, { passive: false });
    el.addEventListener('touchend', te, { passive: false });
    el.addEventListener('touchcancel', tc);
    return () => {
      el.removeEventListener('touchstart', ts);
      el.removeEventListener('touchmove', tm);
      el.removeEventListener('touchend', te);
      el.removeEventListener('touchcancel', tc);
      G.cancel();
    };
  }, []);

  const suppressClick = useRef(false);
  const seg = (active: boolean) =>
    `px-1.5 py-0.5 ${active ? 'bg-sky-500 text-white' : 'text-white/60 hover:text-white'}`;

  return (
    <span
      className="inline-flex shrink-0 self-center rounded-full border border-white/20 overflow-hidden text-[10px] font-semibold leading-none"
      data-wind-height={side === 'ground' ? '10' : String(choice)}
    >
      <button onClick={() => onPickSide('ground')} className={seg(side === 'ground')} title="Forecast wind 10 m above ground (as drawn on the map)">
        {heightLabel(10, units)}
      </button>
      <button
        ref={btnRef}
        className={`${seg(side === 'aloft')} relative select-none`}
        style={{ touchAction: 'none', WebkitTouchCallout: 'none', WebkitUserSelect: 'none' }}
        title="Forecast wind higher up (this point only; the map stays 10 m). Press and hold, then slide down/up to change the height."
        data-wind-aloft
        onContextMenu={e => e.preventDefault()}
        // Mouse (and pen) only: touch is handled by the native listeners above.
        onPointerDown={e => {
          e.stopPropagation(); // never a card swipe
          if (e.pointerType === 'touch') return;
          e.currentTarget.setPointerCapture(e.pointerId);
          g.current.start(e.clientX, e.clientY);
        }}
        onPointerMove={e => { if (e.pointerType !== 'touch') g.current.move(e.clientX, e.clientY); }}
        onPointerUp={e => {
          e.stopPropagation();
          if (e.pointerType === 'touch') return;
          if (g.current.finish(e.clientY)) suppressClick.current = true;
        }}
        onPointerCancel={e => { if (e.pointerType !== 'touch') g.current.cancel(); }}
        onClick={() => {
          if (suppressClick.current) { suppressClick.current = false; return; }
          onPickSide('aloft');
        }}
      >
        {aloftLabel(choice, units)}
        {/* Hold progress: fills over HOLD_MS. */}
        <span
          className="absolute left-0 bottom-0 h-[2px] bg-white/90"
          style={{ width: pressing ? '100%' : 0, transition: pressing ? `width ${HOLD_MS}ms linear` : 'none' }}
        />
      </button>
      {picker && createPortal(
        <div
          className="fixed z-[10100] pointer-events-none -translate-x-full -translate-y-1/2 pr-12"
          style={{ left: picker.x, top: picker.y }}
          data-wind-height-picker
        >
          <div className="rounded-lg bg-neutral-900 border border-white/20 px-3 py-1.5 text-right shadow-lg">
            <div className="text-[11px] text-white/40 leading-tight">{picker.idx > 0 ? aloftLabel(steps[picker.idx - 1], units) : ' '}</div>
            <div className="text-lg font-semibold text-sky-400 leading-tight">{aloftLabel(steps[picker.idx], units)}</div>
            <div className="text-[10px] text-white/55 leading-tight">{steps[picker.idx] === 0 ? 'above ground' : 'AMSL'}</div>
            <div className="text-[11px] text-white/40 leading-tight">{picker.idx < steps.length - 1 ? aloftLabel(steps[picker.idx + 1], units) : ' '}</div>
          </div>
        </div>,
        document.body,
      )}
    </span>
  );
}
