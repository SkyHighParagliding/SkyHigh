import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/apiClient';
import type {
  Aircraft, LatLon, PilotLevel, PlanMode, PlannerRequest, PlannerResult, SavedPlan, Turnpoint,
} from '../../shared/planner/types';
import { DEFAULT_TP_RADIUS_M, launchMustBeSite, normalizeLevel } from '../../shared/planner/gliders';

/**
 * Flight planner state for the weather map (wiki/future/flight-planner-plan.md).
 * Started from the tapped-point card's Plan button at a launch point and time.
 * Nothing runs until the pilot presses the panel's Plan pill (`go`), so mode,
 * aircraft, level and start time can be chosen first; after that, changes
 * re-run. Planned mode collects turnpoints (map taps) before its pill.
 * Remembers aircraft + level per browser.
 *
 * PG2-3 and PG4 launch only from a flying site: `siteNear` finds the listed
 * site within LAUNCH_SITE_RADIUS_M of the tapped point and the plan launches
 * from it; with none, `launchBlocked` is set and nothing runs. PG5 and HG
 * launch from the tapped point.
 */
export type SiteNear = (p: LatLon) => (LatLon & { name: string }) | null;

export interface PlannerScrub { lat: number; lon: number; t: number; alt: number; ground: number; dist: number }

/** A tap within this many screen px of the launch closes the loop. */
export const CLOSE_LOOP_PX = 30;

function loadPref<T extends string>(key: string, allowed: readonly T[], dflt: T): T {
  try { const v = localStorage.getItem(key); return (allowed as readonly string[]).includes(v ?? '') ? (v as T) : dflt; } catch { return dflt; }
}

export function usePlanner(pilotToken: string | null, siteNear?: SiteNear) {
  const [active, setActive] = useState(false);
  const [mode, setMode] = useState<PlanMode>('max');
  const [aircraft, setAircraftState] = useState<Aircraft>(() => loadPref('skyhigh.planner.aircraft', ['pg', 'hg'] as const, 'pg'));
  // Old browsers hold 'pg45' (PG4-5, before 12 Dec 2026): read as PG5, which kept its behaviour.
  const [pgLevel, setPgLevel] = useState<PilotLevel>(() => {
    let v: string | null = null; try { v = localStorage.getItem('skyhigh.planner.level'); } catch { /* private */ }
    const l = normalizeLevel(v);
    return l && l !== 'hg' ? l : 'pg4';
  });
  const [launch, setLaunch] = useState<(LatLon & { name?: string }) | null>(null);
  const [startTime, setStartTime] = useState<number>(0);
  const [turnpoints, setTurnpoints] = useState<Turnpoint[]>([]);
  const [closesLoop, setClosesLoop] = useState(false);
  const [placing, setPlacing] = useState(false);
  /** The pilot has pressed the Plan pill since starting: from then on, changes re-run. */
  const [armed, setArmed] = useState(false);
  const [result, setResult] = useState<PlannerResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scrub, setScrub] = useState<PlannerScrub | null>(null);
  const [saved, setSaved] = useState<SavedPlan | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const runSeq = useRef(0);

  useEffect(() => { try { localStorage.setItem('skyhigh.planner.aircraft', aircraft); } catch { /* private */ } }, [aircraft]);
  useEffect(() => { try { localStorage.setItem('skyhigh.planner.level', pgLevel); } catch { /* private */ } }, [pgLevel]);

  const level: PilotLevel = aircraft === 'hg' ? 'hg' : pgLevel;

  // Launch rule (see header): the site this launch counts as, and where the plan actually starts.
  const launchSite = useMemo(() => (launch && siteNear ? siteNear(launch) : null), [launch, siteNear]);
  const siteOnly = launchMustBeSite(aircraft, level);
  const launchBlocked = !!launch && siteOnly && !launchSite;
  const planLaunch = useMemo<(LatLon & { name?: string }) | null>(
    () => (!launch ? null : siteOnly ? launchSite : launch),
    [launch, siteOnly, launchSite],
  );

  const buildRequest = useCallback((over?: Partial<PlannerRequest>): PlannerRequest | null => {
    if (!planLaunch) return null;
    return {
      mode, launch: planLaunch, startTime, aircraft, level,
      turnpoints: mode === 'route' ? turnpoints : undefined,
      closesLoop: mode === 'route' ? closesLoop : undefined,
      ...over,
    };
  }, [mode, planLaunch, startTime, aircraft, level, turnpoints, closesLoop]);

  const run = useCallback(async (req: PlannerRequest) => {
    const seq = ++runSeq.current;
    setLoading(true); setError(null); setScrub(null);
    try {
      const r = await api.post<PlannerResult>('/api/planner/simulate', req);
      if (seq === runSeq.current) setResult(r);
    } catch (e) {
      if (seq === runSeq.current) { setResult(null); setError((e as Error).message || 'Planner failed'); }
    } finally {
      if (seq === runSeq.current) setLoading(false);
    }
  }, []);

  // Re-run whenever the inputs change (and the route isn't still being placed).
  useEffect(() => {
    if (!active || !launch || !armed) return;
    if (launchBlocked) { runSeq.current++; setResult(null); setLoading(false); return; }
    if (mode === 'route' && (placing || turnpoints.length === 0)) { setResult(null); return; }
    const req = buildRequest();
    if (req) void run(req);
  }, [active, launch, launchBlocked, armed, mode, aircraft, level, startTime, placing, turnpoints, closesLoop, buildRequest, run]);

  const start = useCallback((at: LatLon & { name?: string }, time: number) => {
    setLaunch(at); setStartTime(time); setTurnpoints([]); setClosesLoop(false);
    setPlacing(false); setMode('max'); setResult(null); setError(null); setSaved(null); setNotice(null);
    setArmed(false); setActive(true);
  }, []);

  /** The Plan pill: run with the chosen settings (Planned: finishes placing). */
  const go = useCallback(() => {
    if (launchBlocked) return;
    if (mode === 'route') { if (!turnpoints.length) return; setPlacing(false); }
    setArmed(true);
  }, [mode, turnpoints.length, launchBlocked]);

  const exit = useCallback(() => {
    runSeq.current++;
    setActive(false); setResult(null); setScrub(null); setTurnpoints([]); setPlacing(false); setLoading(false); setNotice(null);
    setArmed(false);
  }, []);

  const changeMode = useCallback((m: PlanMode) => {
    setMode(m); setResult(null); setSaved(null);
    if (m === 'route') { setPlacing(true); setTurnpoints([]); setClosesLoop(false); } else setPlacing(false);
  }, []);

  /**
   * A map tap while planning. `nearLaunch` = within CLOSE_LOOP_PX of the launch
   * on screen (the caller measures in pixels). Returns true = consumed.
   */
  const tap = useCallback((lat: number, lon: number, nearLaunch: boolean): boolean => {
    if (!active) return false;
    if (mode !== 'route' || !placing) return true; // swallow: the panel is up, the card isn't
    if (nearLaunch) {
      if (turnpoints.length >= 1) { setClosesLoop(true); setPlacing(false); }
      return true;
    }
    if (turnpoints.length >= 10) { setNotice('Up to 10 turnpoints'); return true; }
    setTurnpoints(tp => [...tp, { lat, lon, name: `TP${tp.length + 1}`, radiusM: DEFAULT_TP_RADIUS_M }]);
    return true;
  }, [active, mode, placing, turnpoints.length]);

  const undo = useCallback(() => {
    if (closesLoop) { setClosesLoop(false); setPlacing(true); return; }
    setTurnpoints(tp => tp.slice(0, -1)); setPlacing(true);
  }, [closesLoop]);
  const clear = useCallback(() => { setTurnpoints([]); setClosesLoop(false); setPlacing(true); }, []);
  const reverse = useCallback(() => {
    setTurnpoints(tp => [...tp].reverse().map((p, i) => ({ ...p, name: /^TP\d+$/.test(p.name ?? '') ? `TP${i + 1}` : p.name })));
  }, []);
  const done = useCallback(() => { if (turnpoints.length) setPlacing(false); }, [turnpoints.length]);
  const closeLoop = useCallback(() => { if (turnpoints.length) { setClosesLoop(true); setPlacing(false); } }, [turnpoints.length]);
  const edit = useCallback(() => { setClosesLoop(false); setPlacing(true); }, []);

  const setAircraft = useCallback((a: Aircraft) => setAircraftState(a), []);
  const setLevel = useCallback((l: PilotLevel) => { if (l !== 'hg') setPgLevel(l); }, []);
  const shiftStart = useCallback((ms: number) => setStartTime(t => t + ms), []);

  const summaryOf = (r: PlannerResult | null) => r ? {
    straightDist: Math.round(r.best.straightDist), durationS: Math.round(r.best.durationS),
    completed: r.best.endReason === 'goal' || undefined,
  } : undefined;

  const defaultName = useCallback(() => {
    const d = result ? `${(result.best.straightDist / 1000).toFixed(0)} km` : '';
    const when = new Date(startTime).toLocaleDateString('en-AU', { timeZone: 'Australia/Melbourne', weekday: 'short', day: 'numeric', month: 'short' });
    return `${mode === 'route' ? 'Route' : 'Max distance'} ${d} · ${when}`.replace(/\s+/g, ' ').trim();
  }, [result, startTime, mode]);

  /** Save to the pilot's plans (needs a pilot login). */
  const save = useCallback(async (name?: string): Promise<SavedPlan | null> => {
    const req = buildRequest(); if (!req) return null;
    if (!pilotToken) { setNotice('Log in as a pilot to save plans'); return null; }
    try {
      const p = await api.post<SavedPlan>('/api/planner/plans', { name: name || defaultName(), request: req, summary: summaryOf(result) }, pilotToken);
      setSaved(p); setNotice('Saved to My plans');
      return p;
    } catch (e) { setNotice(`Save failed: ${(e as Error).message}`); return null; }
  }, [buildRequest, pilotToken, defaultName, result]);

  /** A share link (saves anonymously if not already saved). */
  const share = useCallback(async (): Promise<string | null> => {
    const req = buildRequest(); if (!req) return null;
    try {
      const p = saved ?? await api.post<SavedPlan>('/api/planner/plans/share', { name: defaultName(), request: req, summary: summaryOf(result) });
      setSaved(p);
      const url = `${window.location.origin}/sites?plan=${encodeURIComponent(p.shareId)}`;
      try { await navigator.clipboard.writeText(url); setNotice('Share link copied'); } catch { setNotice(url); }
      return url;
    } catch (e) { setNotice(`Share failed: ${(e as Error).message}`); return null; }
  }, [buildRequest, saved, defaultName, result]);

  /** Open a saved/shared plan (from ?plan=). */
  const openShared = useCallback(async (shareId: string) => {
    try {
      const p = await api.get<SavedPlan>(`/api/planner/plans/shared/${encodeURIComponent(shareId)}`, pilotToken);
      const r = p.request;
      setLaunch(r.launch); setStartTime(r.startTime); setMode(r.mode);
      setAircraftState(r.aircraft); { const l = normalizeLevel(r.level); if (l && l !== 'hg') setPgLevel(l); }
      setTurnpoints(r.turnpoints ?? []); setClosesLoop(!!r.closesLoop); setPlacing(false);
      setSaved(p); setArmed(true); setActive(true); setNotice(`Opened “${p.name}”`);
      return p;
    } catch (e) { setNotice(`Couldn't open the plan: ${(e as Error).message}`); return null; }
  }, [pilotToken]);

  /** The pilot's saved plans. */
  const [mine, setMine] = useState<SavedPlan[] | null>(null);
  const listMine = useCallback(async () => {
    if (!pilotToken) { setNotice('Log in as a pilot to see your saved plans'); return; }
    try { setMine(await api.get<SavedPlan[]>('/api/planner/plans', pilotToken)); } catch (e) { setNotice(`Couldn't load your plans: ${(e as Error).message}`); }
  }, [pilotToken]);
  const deleteMine = useCallback(async (id: string) => {
    if (!pilotToken) return;
    try { await api.delete(`/api/planner/plans/${encodeURIComponent(id)}`, pilotToken); setMine(m => m?.filter(p => p.id !== id) ?? null); } catch (e) { setNotice(`Delete failed: ${(e as Error).message}`); }
  }, [pilotToken]);

  // Changing anything invalidates the saved link.
  useEffect(() => { setSaved(s => (s && JSON.stringify(s.request.turnpoints ?? []) === JSON.stringify(mode === 'route' ? turnpoints : []) && s.request.mode === mode ? s : null)); }, [mode, turnpoints]);

  return {
    active, armed, mode, aircraft, level, pgLevel, launch, planLaunch, launchSite, launchBlocked, startTime, turnpoints, closesLoop, placing,
    result, loading, error, scrub, saved, notice,
    start, go, exit, changeMode, tap, undo, clear, reverse, done, edit, closeLoop, setAircraft, setLevel, shiftStart,
    setScrub, setNotice, save, share, openShared, buildRequest, mine, setMine, listMine, deleteMine,
  };
}

export type PlannerState = ReturnType<typeof usePlanner>;
