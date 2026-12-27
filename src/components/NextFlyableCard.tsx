/**
 * Home page "Next Flyable" card body: the soonest flyable spell, how many sites
 * are flyable each day for 7 days, and the other sites a page at a time.
 * Data: GET /api/weather/next-flyable (server/nextFlyable.ts); rules are the
 * weather cards' own (shared/windStatus.ts), Cross counts, gusts only flag.
 * The card sits inside a <Link> on the home page, so buttons stop the click.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Info, X } from "lucide-react";
import { api } from "@/lib/apiClient";
import { getCachedLocation } from "@/lib/cachedLocation";
import { haversineDistance } from "@/lib/utils";

interface Spell {
  date: string; start: number; fromHour: number; toHour: number; startsNow: boolean;
  dir: string; speedMin: number; speedMax: number; gustMax: number; gusty: boolean; cross: boolean;
}
interface Site { id: string; name: string; idealDirs: string[]; lat: number | null; lon: number | null; pgRating: string; hgOnly: boolean; restricted: boolean; spell: Spell }
interface NextFlyable { generatedAt: string; days: { date: string; count: number }[]; sites: Site[] }

const DIRS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
const PAGE = 4;

const weekday = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", timeZone: "UTC" });
function dayLabel(date: string, days: { date: string }[]) {
  if (date === days[0]?.date) return "Today";
  if (date === days[1]?.date) return "Tomorrow";
  return `${weekday(date)} ${Number(date.slice(8, 10))}`;
}
const hours = (s: Spell) => s.startsNow ? `now–${s.toHour}h` : s.fromHour === s.toHour ? `${s.fromHour}h` : `${s.fromHour}–${s.toHour}h`;
const wind = (s: Spell) => `${s.dir} ${s.speedMin === s.speedMax ? s.speedMin : `${s.speedMin}–${s.speedMax}`} kn, G${s.gustMax}`;

/** Compass: the site's good directions as a light wedge, and an arrow showing where the wind blows to. */
function Compass({ dir, ideal, size }: { dir: string; ideal: string[]; size: number }) {
  const r = 50;
  const pt = (deg: number, rad: number) => [50 + rad * Math.sin((deg * Math.PI) / 180), 50 - rad * Math.cos((deg * Math.PI) / 180)];
  const wedges = ideal.map(d => {
    const c = DIRS.indexOf(d) * 22.5;
    const [x1, y1] = pt(c - 11.25, r), [x2, y2] = pt(c + 11.25, r);
    return <path key={d} d={`M50 50 L${x1} ${y1} A${r} ${r} 0 0 1 ${x2} ${y2} Z`} fill="rgba(255,255,255,0.22)" />;
  });
  const to = DIRS.indexOf(dir) * 22.5 + 180; // wind FROM dir blows TO dir + 180
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} className="shrink-0" aria-hidden>
      <circle cx="50" cy="50" r="50" fill="rgba(255,255,255,0.12)" />
      {wedges}
      <g transform={`rotate(${to} 50 50)`}>
        <path d="M50 14 L64 40 L55 38 L55 82 L45 82 L45 38 L36 40 Z" fill="white" />
      </g>
    </svg>
  );
}

/** The site's PG rating text, shown verbatim (never interpreted: see server/utils/eligibility.ts). */
function Rating({ site, className }: { site: Site; className: string }) {
  if (!site.pgRating || site.hgOnly) return null;
  return <span className={`block ${className}`}>{site.pgRating}</span>;
}

function Flags({ s, site }: { s: Spell; site: Site }) {
  const tags = [s.cross && "Cross", s.gusty && "Gusty", site.hgOnly && "HG only", site.restricted && "Restricted"].filter(Boolean) as string[];
  if (!tags.length) return null;
  return (
    <span className="inline-flex flex-wrap gap-1 ml-1 align-middle">
      {tags.map(t => <span key={t} className="text-[9px] font-semibold uppercase tracking-wide px-1.5 py-px rounded bg-amber-400/25 text-amber-100">{t}</span>)}
    </span>
  );
}

/**
 * Card title with an (i) button: the card is an indicator only (Jon, 2026-12-24).
 * The panel is portalled to <body> (the glass card's backdrop-filter would trap a
 * fixed panel) and stops clicks, which would otherwise bubble to the card's <Link>.
 */
export function NextFlyableTitle() {
  const [open, setOpen] = useState(false);
  const stop = (e: React.SyntheticEvent) => { e.preventDefault(); e.stopPropagation(); };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <span className="inline-flex items-center gap-1.5">
      Next Flyable Days
      <button type="button" onClick={e => { stop(e); setOpen(true); }} className="p-0.5 rounded-full text-white/70 hover:text-white hover:bg-white/15" aria-label="About Next Flyable Days" data-next-flyable-info>
        <Info className="w-4 h-4" />
      </button>
      {open && createPortal(
        <div className="fixed inset-0 z-[10001] flex items-center justify-center p-4 bg-black/50" onClick={e => { stop(e); setOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-labelledby="nf-info-title" className="relative w-full max-w-sm rounded-2xl bg-white p-5 text-left text-ink shadow-xl" onClick={stop} data-next-flyable-panel>
            <button type="button" onClick={e => { stop(e); setOpen(false); }} className="absolute top-3 right-3 p-1 text-muted-foreground hover:text-ink" aria-label="Close"><X className="w-4 h-4" /></button>
            <h4 id="nf-info-title" className="text-[16px] font-bold mb-2">Indicator only</h4>
            <div className="space-y-2 text-[14px] leading-relaxed text-foreground-secondary">
              <p>Next Flyable Days shows when the forecast wind direction and speed suit each site for a “big wing” (a standard paraglider), using the site's own wind rules.</p>
              <p>It does <strong>not</strong> check your PG level, the site's rating requirements or anything else. Forecasts can also be wrong.</p>
              <p className="font-semibold text-ink">Before flying, do your own research and observations into ALL relevant prerequisites.</p>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </span>
  );
}

export function NextFlyableCard() {
  const navigate = useNavigate();
  const [page, setPage] = useState(0);
  // Pilot location only if they already agreed to share it (LocationConsentBanner); never prompts here.
  const [here, setHere] = useState<{ lat: number; lon: number } | null>(null);
  useEffect(() => { getCachedLocation((lat, lon) => setHere({ lat, lon }), () => {}); }, []);
  const { data, isLoading, isError } = useQuery({
    queryKey: ["weather", "next-flyable"],
    queryFn: () => api.get<NextFlyable>("/api/weather/next-flyable"),
    staleTime: 5 * 60_000,
  });
  const stop = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); };
  // Swipe left/right on the list pages through it (Jon, 2026-12-28). A tap still
  // opens the site; the click that can follow a swipe is swallowed.
  const touch = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const km = (s: Site) => here && s.lat != null && s.lon != null ? haversineDistance(here.lat, here.lon, s.lat, s.lon) : null;
  // By day (today, tomorrow, ...), then nearest first; without a location, soonest start first.
  const sites = useMemo(() => {
    if (!data) return [];
    const dist = (s: Site) => km(s) ?? Infinity;
    return [...data.sites].sort((a, b) => a.spell.date.localeCompare(b.spell.date) || dist(a) - dist(b) || a.spell.start - b.spell.start || a.name.localeCompare(b.name));
  }, [data, here]);
  const away = (s: Site) => { const d = km(s); return d == null ? null : <span className="text-white/60 font-normal"> · {Math.round(d)} km</span>; };
  const open = (id: string) => (e: React.MouseEvent) => { stop(e); navigate(`/sites/${id}`); };

  if (isLoading) return <p className="text-white/60">Checking the forecast…</p>;
  if (isError || !data) return <p className="text-white/60">Forecast not available right now.</p>;
  if (!data.sites.length) return <p className="text-white/70">No flyable spells forecast for the next 7 days.</p>;

  const [top, ...rest] = sites;
  const pages = Math.max(1, Math.ceil(rest.length / PAGE));
  const p = Math.min(page, pages - 1);
  const shown = rest.slice(p * PAGE, p * PAGE + PAGE);
  const max = Math.max(1, ...data.days.map(d => d.count));

  return (
    <div className="flex flex-col gap-4 text-white" data-next-flyable>
      <button type="button" onClick={open(top.id)} className="flex items-center gap-3 text-left">
        <Compass dir={top.spell.dir} ideal={top.idealDirs} size={72} />
        <span className="min-w-0">
          <span className="block font-semibold text-[14px] truncate">{top.name}{away(top)}</span>
          <span className="block text-[22px] font-bold leading-tight">{dayLabel(top.spell.date, data.days)}</span>
          <span className="block font-semibold">{hours(top.spell)}</span>
          <span className="block text-white/75">{wind(top.spell)}<Flags s={top.spell} site={top} /></span>
          <Rating site={top} className="text-[12px] text-white/70" />
        </span>
      </button>

      <div>
        <div className="font-semibold text-[13px] mb-2">Flyable sites each day</div>
        <div className="grid grid-cols-7 gap-1 text-center" aria-label="Number of flyable sites each day">
          {data.days.map((d, i) => (
            <div key={d.date} className="flex flex-col items-center gap-1">
              <span className={`text-[12px] font-semibold ${d.count ? "" : "text-white/50"}`}>{d.count}</span>
              <div className="h-10 flex items-end">
                <div
                  className={`w-3.5 rounded-full ${d.count ? "bg-white" : "bg-white/30"}`}
                  style={{ height: `${d.count ? Math.max(14, (d.count / max) * 40) : 14}px` }}
                />
              </div>
              <span className="text-[11px] text-white/70">{i === 0 ? "Today" : weekday(d.date)}</span>
            </div>
          ))}
        </div>
      </div>

      {rest.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <span className="font-semibold text-[13px]">Also flyable · 7 days</span>
            {pages > 1 && (
              <span className="flex items-center gap-1">
                <button type="button" onClick={e => { stop(e); setPage(Math.max(0, p - 1)); }} disabled={p === 0} className="p-1 rounded-full hover:bg-white/15 disabled:opacity-30" aria-label="Previous sites"><ChevronLeft className="w-4 h-4" /></button>
                <span className="text-[11px] text-white/60 tabular-nums">{p + 1}/{pages}</span>
                <button type="button" onClick={e => { stop(e); setPage(Math.min(pages - 1, p + 1)); }} disabled={p >= pages - 1} className="p-1 rounded-full hover:bg-white/15 disabled:opacity-30" aria-label="More sites"><ChevronRight className="w-4 h-4" /></button>
              </span>
            )}
          </div>
          <ul
            className="flex flex-col gap-2 touch-pan-y select-none"
            onTouchStart={e => { const t = e.touches[0]; touch.current = { x: t.clientX, y: t.clientY }; swiped.current = false; }}
            onTouchEnd={e => {
              const s = touch.current; touch.current = null;
              if (!s) return;
              const t = e.changedTouches[0], dx = t.clientX - s.x, dy = t.clientY - s.y;
              if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
              swiped.current = true;
              setPage(Math.min(pages - 1, Math.max(0, p + (dx < 0 ? 1 : -1))));
            }}
            onClickCapture={e => { if (swiped.current) { swiped.current = false; stop(e); } }}
            data-next-flyable-list
          >
            {shown.map(s => (
              <li key={s.id}>
                <button type="button" onClick={open(s.id)} className="w-full flex items-start gap-2.5 text-left rounded-lg hover:bg-white/10 -mx-1 px-1 py-0.5">
                  <Compass dir={s.spell.dir} ideal={s.idealDirs} size={34} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-[13px] truncate">{s.name}{away(s)}</span>
                    <span className="block text-[12px] text-white/70">{wind(s.spell)}<Flags s={s.spell} site={s} /></span>
                    <Rating site={s} className="text-[11px] text-white/60" />
                  </span>
                  <span className="text-right shrink-0">
                    <span className="block font-semibold text-[12px]">{dayLabel(s.spell.date, data.days)}</span>
                    <span className="block text-[12px] text-white/70">{hours(s.spell)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-[11px] text-white/50">Indicator only: wind direction and speed, not PG level. Tap ⓘ for more.</p>
    </div>
  );
}
