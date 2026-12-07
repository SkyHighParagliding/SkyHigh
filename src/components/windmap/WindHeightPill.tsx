import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * The tapped-point card's wind height pill: left = 10 m (the grid, as drawn on
 * the map), right = "aloft". Tap a side to pick it. Press and hold the right side
 * for HOLD_MS and a value pops up left of the finger: slide down to go higher,
 * up to go lower, one step per STEP_PX; let go to make it the right side.
 *
 * Steps are 0 = 100 m above ground, else feet AMSL (1,000 … 10,000).
 */

const HOLD_MS = 2000;
const STEP_PX = 28;
const MOVE_CANCEL_PX = 10;

export function aloftLabel(choice: number): string {
  return choice === 0 ? '100 m' : `${choice.toLocaleString()}'`;
}

interface Props {
  side: 'ground' | 'aloft';
  choice: number;
  steps: number[];
  onPickSide: (side: 'ground' | 'aloft') => void;
  onChoose: (choice: number) => void;
}

export default function WindHeightPill({ side, choice, steps, onPickSide, onChoose }: Props) {
  const hold = useRef<{ x: number; y: number; startIdx: number; timer: ReturnType<typeof setTimeout> | null; active: boolean } | null>(null);
  const suppressClick = useRef(false);
  const [picker, setPicker] = useState<{ x: number; y: number; idx: number } | null>(null);

  useEffect(() => () => { if (hold.current?.timer) clearTimeout(hold.current.timer); }, []);

  const end = () => {
    if (hold.current?.timer) clearTimeout(hold.current.timer);
    hold.current = null;
    setPicker(null);
  };

  const idxAt = (y: number) => {
    const h = hold.current!;
    return Math.max(0, Math.min(steps.length - 1, h.startIdx + Math.round((y - h.y) / STEP_PX)));
  };

  const seg = (active: boolean) =>
    `px-1.5 py-0.5 ${active ? 'bg-sky-500 text-white' : 'text-white/60 hover:text-white'}`;

  return (
    <span
      className="inline-flex shrink-0 self-center rounded-full border border-white/20 overflow-hidden text-[10px] font-semibold leading-none"
      data-wind-height={side === 'ground' ? '10' : String(choice)}
    >
      <button onClick={() => onPickSide('ground')} className={seg(side === 'ground')} title="Forecast wind 10 m above ground (as drawn on the map)">
        10 m
      </button>
      <button
        className={`${seg(side === 'aloft')} select-none`}
        style={{ touchAction: 'none', WebkitTouchCallout: 'none', WebkitUserSelect: 'none' }}
        title="Forecast wind higher up (this point only; the map stays 10 m). Press and hold, then slide down/up to change the height."
        data-wind-aloft
        onContextMenu={e => e.preventDefault()}
        onPointerDown={e => {
          e.stopPropagation(); // not a card swipe
          e.currentTarget.setPointerCapture(e.pointerId);
          const startIdx = Math.max(0, steps.indexOf(choice));
          const h = { x: e.clientX, y: e.clientY, startIdx, timer: null as ReturnType<typeof setTimeout> | null, active: false };
          h.timer = setTimeout(() => {
            h.active = true;
            h.timer = null;
            try { navigator.vibrate?.(15); } catch { /* unsupported */ }
            setPicker({ x: h.x, y: h.y, idx: startIdx });
          }, HOLD_MS);
          hold.current = h;
        }}
        onPointerMove={e => {
          const h = hold.current;
          if (!h) return;
          if (!h.active) {
            if (Math.hypot(e.clientX - h.x, e.clientY - h.y) > MOVE_CANCEL_PX) end();
            return;
          }
          setPicker({ x: e.clientX, y: e.clientY, idx: idxAt(e.clientY) });
        }}
        onPointerUp={e => {
          e.stopPropagation();
          const h = hold.current;
          if (h?.active) {
            suppressClick.current = true;
            onChoose(steps[idxAt(e.clientY)]);
          }
          end();
        }}
        onPointerCancel={end}
        onClick={() => {
          if (suppressClick.current) { suppressClick.current = false; return; }
          onPickSide('aloft');
        }}
      >
        {aloftLabel(choice)}
      </button>
      {picker && createPortal(
        <div
          className="fixed z-[1000] pointer-events-none -translate-x-full -translate-y-1/2 pr-10"
          style={{ left: picker.x, top: picker.y }}
          data-wind-height-picker
        >
          <div className="rounded-lg bg-black/85 border border-white/20 px-3 py-1.5 text-right shadow-lg">
            <div className="text-[11px] text-white/40 leading-tight">{picker.idx > 0 ? aloftLabel(steps[picker.idx - 1]) : ' '}</div>
            <div className="text-lg font-semibold text-sky-400 leading-tight">{aloftLabel(steps[picker.idx])}</div>
            <div className="text-[10px] text-white/55 leading-tight">{steps[picker.idx] === 0 ? 'above ground' : 'AMSL'}</div>
            <div className="text-[11px] text-white/40 leading-tight">{picker.idx < steps.length - 1 ? aloftLabel(steps[picker.idx + 1]) : ' '}</div>
          </div>
        </div>,
        document.body,
      )}
    </span>
  );
}
