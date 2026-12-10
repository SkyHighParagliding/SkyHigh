import { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, X, Info, Wind as WindIcon } from 'lucide-react';
import { useUnits } from '@/hooks/useUnits';
import { Altitude } from '@/components/Altitude';
import { getCompassDirection } from '@/components/windMapTypes';
import { ThermalHelpModal } from '../windmap/ThermalHelpModal';
import { SkewTChart, type PointSounding, type SkewTReadout } from './SkewTChart';
import { ScaleToggle } from './ScaleToggle';
import type { ObservedSounding, ObservedSoundingsResponse } from '../../../shared/radiosonde';

/** Beyond this a balloon says little about the tapped point; not offered. */
const BALLOON_MAX_KM = 450;

interface SkewTModalProps {
  lat: number;
  lon: number;
  groundAmsl?: number;
  /** Scrubber time (Unix ms) — the sounding hour is picked to match. */
  time: number;
  /** true = full profile altitude scale; false = PG working band. */
  fullScale?: boolean;
  /** Flip the shared PG/Full scale — enables the on-display toggle. */
  onToggleScale?: () => void;
  onClose: () => void;
}

/** Melbourne wall-clock key "YYYY-MM-DDTHH" for a Unix ms, to match the sounding's local times. */
function melbHourKey(ms: number): string {
  return new Date(ms).toLocaleString('sv-SE', { timeZone: 'Australia/Melbourne' }).replace(' ', 'T').slice(0, 13);
}
/** "Thu 1pm" for a Melbourne-local `YYYY-MM-DDTHH:mm` — read as wall-clock, so it's right in daylight saving too. */
function fmtMelb(iso: string): string {
  const [y, mo, d] = iso.slice(0, 10).split('-').map(Number);
  const h = parseInt(iso.slice(11, 13), 10);
  const day = new Date(Date.UTC(y, mo - 1, d)).toLocaleDateString('en-AU', { weekday: 'short', timeZone: 'UTC' });
  return `${day} ${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;
}
/** "Thu 10:15am" for an ISO UTC instant, Melbourne time. */
function fmtMelbInstant(iso: string): string {
  const d = new Date(iso);
  const day = d.toLocaleDateString('en-AU', { weekday: 'short', timeZone: 'Australia/Melbourne' });
  const t = d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Australia/Melbourne' }).replace(/\s/g, '').toLowerCase();
  return `${day} ${t}`;
}

/**
 * Observed balloon + model check. dT = model − observed, so + means the model
 * ran warm. Aloft (850–700 hPa, the thermal band) that matters most: if the
 * real air up there was colder than forecast, the air is less stable than the
 * model thinks, so tops may go higher — and the reverse.
 */
function BalloonBox({ list, selected, onSelect }: {
  list: ObservedSounding[]; selected: ObservedSounding | null; onSelect: (id: string) => void;
}) {
  const b = selected?.bias;
  const aloft = b?.levels.filter(l => l.p === 850 || l.p === 700) ?? [];
  const avg = aloft.length ? aloft.reduce((s, l) => s + l.dT, 0) / aloft.length : 0;
  const verdict = !b ? null
    : Math.abs(avg) < 1 ? 'The forecast model matched it well aloft (within 1°C).'
    : avg > 0 ? `The forecast model ran about ${avg.toFixed(1)}°C too warm aloft. The real air was colder, so it may be less stable than forecast: thermals may go higher than shown.`
    : `The forecast model ran about ${(-avg).toFixed(1)}°C too cool aloft. The real air was warmer, so it may be more stable than forecast: thermals may top out lower than shown.`;
  return (
    <div className="rounded-xl p-3 text-[12px]" style={{ background: '#f5f5f7' }}>
      <div className="flex items-center justify-between gap-2 mb-1">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Weather balloon</div>
        <div className="flex gap-1">
          {[...list.map(s => ({ id: s.station, label: s.name })), { id: 'off', label: 'Off' }].map(o => (
            <button key={o.id} onClick={() => onSelect(o.id)}
              className={`px-2 py-0.5 rounded-full text-[11px] ${(selected?.station ?? 'off') === o.id ? 'bg-ink text-white' : 'bg-black/5 text-ink'}`}>{o.label}</button>
          ))}
        </div>
      </div>
      {selected ? <>
        <div className="text-ink">
          <span className="inline-block w-3 border-t-2 border-dotted border-red-400 align-middle mr-1" />
          Observed at <b>{selected.name}</b>, {fmtMelbInstant(selected.obsTime)} · {selected.distanceKm} km away
        </div>
        <div className="text-[11px] text-muted-foreground mt-0.5">
          A real measurement at that time and place, not at this site or hour. Use it to judge the forecast, not as the forecast.
        </div>
        {b && <div className="mt-2 pt-2 border-t border-black/10">
          <div className="text-[10px] uppercase tracking-wide text-muted-foreground mb-0.5">Model check ({fmtMelb(b.modelTime)} forecast vs balloon)</div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-ink">
            {b.levels.map(l => (
              <span key={l.p}>
                <Altitude metres={l.z} step={1} /> AMSL{' '}
                <b className={Math.abs(l.dT) < 1 ? 'text-emerald-700' : l.dT > 0 ? 'text-red-600' : 'text-sky-700'}>{l.dT > 0 ? '+' : ''}{l.dT.toFixed(1)}°</b>
              </span>
            ))}
          </div>
          <div className="text-[11px] text-ink mt-1">{verdict}</div>
          <div className="text-[10px] text-muted-foreground mt-0.5">+ = forecast warmer than measured.</div>
        </div>}
      </> : <div className="text-[11px] text-muted-foreground">Hidden.</div>}
      <div className="text-[9.5px] text-muted-foreground/70 mt-1.5">Bureau of Meteorology balloon data, via University of Wyoming.</div>
    </div>
  );
}

/**
 * Full-screen interactive SkewT for a tapped point + time. Drag the orange
 * trigger-temperature handle to project thermal top / cloudbase; drag anywhere
 * on the plot for a level readout. The data box below shows what a pilot needs.
 */
export function SkewTModal({ lat, lon, groundAmsl, time, fullScale = false, onToggleScale, onClose }: SkewTModalProps) {
  const { units } = useUnits();
  const [data, setData] = useState<PointSounding | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [readout, setReadout] = useState<SkewTReadout | null>(null);
  const [balloons, setBalloons] = useState<ObservedSounding[]>([]);
  const [balloonSel, setBalloonSel] = useState<string | null>(null); // null = nearest; 'off' = hidden

  useEffect(() => {
    setLoading(true); setError(null);
    const q = new URLSearchParams({ lat: String(lat), lon: String(lon) });
    fetch(`/api/weather/sounding/point?${q}`)
      .then(r => r.ok ? r.json() : Promise.reject(`HTTP ${r.status}`))
      .then((d: PointSounding) => { setData(d); setLoading(false); })
      .catch(e => { setError(String(e)); setLoading(false); });
    // Observed balloon ascents — optional extra; failure just hides the overlay.
    fetch(`/api/weather/sounding/observed?${q}`)
      .then(r => r.ok ? r.json() : Promise.reject(r.status))
      .then((d: ObservedSoundingsResponse) => setBalloons(d.soundings.filter(s => s.distanceKm <= BALLOON_MAX_KM)))
      .catch(() => setBalloons([]));
  }, [lat, lon]);
  const balloon = balloonSel === 'off' ? null : (balloons.find(s => s.station === balloonSel) ?? balloons[0] ?? null);

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { document.body.style.overflow = ''; window.removeEventListener('keydown', onKey); };
  }, [onClose]);

  const hour = useMemo(() => {
    if (!data?.hours.length) return null;
    const key = melbHourKey(time);
    return data.hours.find(h => h.time.slice(0, 13) === key) ?? data.hours[0];
  }, [data, time]);

  const wind = (w: { s: number; d: number }) => `${Math.round(w.s)}kt ${getCompassDirection(w.d)}`;

  return createPortal(
    <div className="fixed inset-0 z-[10001] h-[100dvh] w-screen bg-white flex flex-col select-none [-webkit-touch-callout:none]" onClick={e => e.stopPropagation()}>
      <div className="flex items-center justify-between px-3 py-2 border-b border-black/10 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <WindIcon className="w-4 h-4 text-amber-500 shrink-0" />
          <span className="text-[13px] font-semibold text-ink truncate">SkewT sounding{hour ? ` · ${fmtMelb(hour.time)}` : ''}</span>
        </div>
        <div className="flex items-center gap-1.5">
          {onToggleScale && <ScaleToggle fullScale={fullScale} onToggle={onToggleScale} />}
          <button onClick={() => setShowHelp(true)} className="text-muted-foreground/60 hover:text-muted-foreground p-1" title="What do these mean?"><Info className="w-4 h-4" /></button>
          <button onClick={onClose} className="w-8 h-8 flex items-center justify-center rounded-full bg-black/5 hover:bg-black/10 text-ink" title="Close"><X className="w-4 h-4" /></button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-auto">
        {loading ? (
          <div className="h-full flex flex-col items-center justify-center"><Loader2 className="w-5 h-5 animate-spin text-amber-500 mb-1" /><span className="text-xs text-gray-500">Loading sounding…</span></div>
        ) : error || !hour ? (
          <div className="h-full flex items-center justify-center"><span className="text-xs text-red-500">Sounding unavailable</span></div>
        ) : (
          <div className="max-w-2xl mx-auto p-3 flex flex-col gap-3">
            <SkewTChart hour={hour} groundAmsl={groundAmsl} onReadout={setReadout} fullScale={fullScale} observed={balloon?.levels ?? null} />

            {readout && (
              <div className="rounded-xl p-3 text-[12px]" style={{ background: '#f5f5f7' }}>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
                  <div>
                    <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Thermal top</div>
                    <div className="font-semibold text-ink"><Altitude metres={readout.thermalTopAgl} step={1} /> <span className="text-muted-foreground font-normal">AGL · <Altitude metres={readout.thermalTopAmsl} step={1} /> AMSL</span></div>
                    <div className="text-[11px] text-muted-foreground mt-0.5">Wind {wind(readout.topWind)}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Cloudbase</div>
                    {readout.cloud
                      ? <><div className="font-semibold text-sky-600"><Altitude metres={readout.cloudbaseAgl} step={1} /> <span className="text-muted-foreground font-normal">AGL · <Altitude metres={readout.cloudbaseAmsl} step={1} /> AMSL</span></div>
                         <div className="text-[11px] text-muted-foreground mt-0.5">Wind {wind(readout.baseWind)}</div></>
                      : <div className="font-semibold text-amber-600">Blue — no cloud</div>}
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Trigger temp</div>
                    <div className="font-semibold text-orange-600">{readout.triggerT.toFixed(1)}°C</div>
                    <div className="text-[11px] text-muted-foreground mt-0.5">{readout.isTriggerCustom ? `forecast ${readout.forecastT.toFixed(1)}° · drag ↔ to explore` : 'drag the orange dot ↔'}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-wide text-muted-foreground">CAPE</div>
                    <div className="font-semibold text-ink">{readout.cape != null ? `${Math.round(readout.cape)} J/kg` : '—'}</div>
                  </div>
                </div>
                {readout.cursor && (
                  <div className="mt-2 pt-2 border-t border-black/10 text-[11px] text-ink">
                    <span className="text-[10px] uppercase tracking-wide text-muted-foreground mr-2">At cursor</span>
                    <Altitude metres={readout.cursor.zAgl} step={1} /> AGL · {readout.cursor.t.toFixed(1)}° / {readout.cursor.td.toFixed(1)}°dp · {wind({ s: readout.cursor.ws, d: readout.cursor.wd })}
                  </div>
                )}
                <div className="mt-2 flex items-center gap-3 text-[10px] text-muted-foreground">
                  <span><span className="inline-block w-3 border-t-2 border-red-500 align-middle mr-1" />Temp</span>
                  <span><span className="inline-block w-3 border-t-2 border-green-600 align-middle mr-1" />Dewpoint</span>
                  <span><span className="inline-block w-3 border-t-2 border-dashed border-orange-500 align-middle mr-1" />Parcel</span>
                  {balloon && <span><span className="inline-block w-3 border-t-2 border-dotted border-red-400 align-middle mr-1" />Balloon</span>}
                  <span className="ml-auto">Showing {units === 'imperial' ? 'ft' : 'm'} · tap any altitude to switch</span>
                </div>
              </div>
            )}
            {balloons.length > 0 && <BalloonBox list={balloons} selected={balloon} onSelect={setBalloonSel} />}
          </div>
        )}
      </div>
      {showHelp && <ThermalHelpModal onClose={() => setShowHelp(false)} variant="skewt" />}
    </div>,
    document.body,
  );
}
