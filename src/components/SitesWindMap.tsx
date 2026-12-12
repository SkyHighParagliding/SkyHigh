import { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react';
import type { ReactNode } from 'react';
import { Altitude } from '@/components/Altitude';
import { Loader2, Maximize2, Minimize2, Crosshair, Wind, Thermometer, Info, X, LineChart, ChartLine, CloudRain, Play, Pause, ChevronDown, RadioTower, Map as MapIcon, Layers, Check, Route } from 'lucide-react';
import { useLiveStations } from '@/hooks/useLiveStations';
import { StationCard } from './windmap/StationCard';
import { SPEED_FACTOR, type SpeedUnit } from './windmap/StationHistoryChart';
import type { LiveStation } from '../../shared/stations';
import { PointMeteogramModal } from './weather/PointMeteogramModal';
import { SkewTModal } from './weather/SkewTModal';
import { RaspModal } from './weather/RaspModal';
import { LayerSelector, type LayerOption } from './windmap/LayerSelector';
import { RADAR_LEGEND_CSS, RADAR_TICKS, sampleRadarAt, formatMmhr, type RadarSample } from './windmap/radarTiles';

import { RadarTicks } from './windmap/RadarTicks';
import type { BaseMap } from './windmap/MapCanvas';
import { ESRI_WORLD_IMAGERY_ATTRIBUTION } from '@/lib/esriTiles';
import { OPENTOPOMAP_ATTRIBUTION } from '@/lib/topoTiles';

const RADAR_OPACITY_KEY = 'skyhigh.radarOpacity.v2';
import { useRainviewer } from '@/hooks/useRainviewer';
import { MapScaleBar } from './windmap/MapScaleBar';
import { useSettings } from '@/contexts/SettingsContext';
import { useChartScale } from '@/hooks/useChartScale';
import { useAuth } from '@/contexts/AuthContext';
import { SPEED_LEGEND_CSS, getCompassDirection, INITIAL_K, SCALE_BAR_BOTTOM_COLLAPSED, SLIDER_INPUT_CLS } from './windMapTypes';
import type { SiteMarker, ZoomSetpoints } from './windMapTypes';
import { getWindAt, type WindGrid } from './windmap/windInterpolation';
import { useWindPlayback } from '@/hooks/useWindPlayback';
import { formatClockTime } from '@/lib/dateUtils';
import { getThermalAt, getThermalStrength, effectiveWstar } from './windmap/thermalInterpolation';
import type { ThermalGrid } from './windmap/thermalInterpolation';
import { OVERCAST_SUPPRESS_MIN } from './windmap/thermalRenderer';
import { ThermalStrengthLegend } from './windmap/ThermalLegend';
import { precipDescription } from '@/lib/precip';
import { haversineDistance } from '@/lib/utils';
import { LAUNCH_SITE_RADIUS_M } from '../../shared/planner/gliders';
import { airspaceAt, airspaceLabel, airspacesAt } from '@/lib/airspaceConflict';
import { isSiteguideMarking } from '@/lib/xcMapUtils';
import { markingsAt, MARKING_KINDS } from '@/lib/siteguideMarkings';
import WindHeightPill from './windmap/WindHeightPill';
import { aloftHeights, windAloftAt, type WindAloft } from './windmap/windAloft';
import { useUnits } from '@/hooks/useUnits';
import { POWERLINES_MIN_ZOOM, POWERLINE_COLOR, VICMAP_POWERLINES_ATTRIBUTION, formatVoltage, onPowerlineTilesLoaded, powerlinesNear } from './windmap/powerlinesLayer';
import { NO_ZONES, MARKINGS_MIN_ZOOM, type ZonesToDraw } from './windmap/zonesLayer';
import type { MapRenderContext, FitBounds } from './windmap/MapCanvas';
import PlannerPanel from './windmap/PlannerPanel';
import { drawPlanner } from './windmap/plannerLayer';
import { usePlanner, CLOSE_LOOP_PX } from '@/hooks/usePlanner';
import { usePilotAuth } from '@/contexts/PilotAuthContext';
import { buildXctsk, buildXctskQr } from '../../shared/planner/xctsk';
import { QRCodeSVG } from 'qrcode.react';
import { AirspaceRange } from './AirspaceRange';

const M_TO_FT = 3.280839895;
// Ignore wide info regions / low ground obstacles for the airspace warning (see
// airspaceConflict.ts). Controlled/restricted/danger airspace IS flagged.
const AIRSPACE_WARN_SKIP = new Set(['FIR', 'OCA', 'OTHER', 'TIZ', 'GLIDING_SECTOR', 'WAVE_WINDOW']);
// Interactive readout text (Chart / SkewT / the class label / the Wind line) gets
// a subtle sky tint so it reads as tappable, distinct from the plain white/75
// readings — without shouting like the red airspace-conflict words.
const CLICKABLE = 'text-sky-500 hover:text-sky-400';
// Tapped-point card headline (time + the layer's two key readings): one size on
// every layer so switching Wind / Thermal / Radar keeps everything in place.
const READOUT_FONT_PX = 15; // headline lines (time + two readings), all three layers

// Switchable speed/direction display. Speed cycles kt→mph→kph; direction toggles
// compass↔degrees. Both persist per browser and are shown on one line ("4.9 kt / S").
// (SpeedUnit + SPEED_FACTOR live in StationHistoryChart so the station card and
// chart share them.)
const SPEED_UNITS: SpeedUnit[] = ['kt', 'mph', 'kph'];
const fmtSpeed = (kt: number, unit: SpeedUnit, dp = 1) => `${(kt * SPEED_FACTOR[unit]).toFixed(dp)} ${unit}`;
type DirMode = 'compass' | 'deg';
const fmtDir = (deg: number, mode: DirMode) => (mode === 'deg' ? `${Math.round(deg)}°` : getCompassDirection(deg));

const WindCanvas = lazy(() => import('./windmap/WindCanvas').then(m => ({ default: m.WindCanvas })));
const ThermalCanvas = lazy(() => import('./windmap/ThermalCanvas').then(m => ({ default: m.ThermalCanvas })));
import { ThermalHelpModal } from './windmap/ThermalHelpModal';

interface SitesWindMapProps {
  sites: SiteMarker[];
  isAuthenticated?: boolean;
  zoomSetpoints?: ZoomSetpoints;
  /** Single-site mode: seed the initial picked point here so the map opens with
   *  the readout already showing for that site. Centering comes for free from a
   *  one-element `sites` array (MapCanvas centers on it at the single-site zoom). */
  focusSite?: { lat: number; lon: number };
  /** Mount already in fullscreen — the site map opens fullscreen from the weather card. */
  startFullscreen?: boolean;
  /** Called when the user exits fullscreen while in `startFullscreen` mode: there is
   *  no embedded single-site host, so the parent unmounts the map instead. */
  onExitFullscreen?: () => void;
}

/** The live-wind catch radius is zoom-aware: a fixed on-screen tolerance (px)
 *  around a site marker, converted to km at the current map scale. So tapping on
 *  or just beside a visible marker always picks up its live wind, while a far tap
 *  when zoomed in stays strict — a flat km radius was either too tight zoomed out
 *  (≈15px at the default view) or too loose zoomed in. Clamped to a sane km band. */
const LIVE_WIND_TOLERANCE_PX = 30;
const LIVE_WIND_MIN_KM = 2;
const LIVE_WIND_MAX_KM = 20;
const EARTH_CIRCUMFERENCE_M = 40075016.686;

/** The tapped-point readout each canvas emits. Shared by the state and the
 *  carried-point handlers so they can't drift. */
type WindTapInfo = { speed: number; direction: number; groundAmsl?: number; lat?: number; lon?: number };
type ThermalTapInfo = { cape: number; blh: number; wstar?: number; ccl?: number; cloud?: number; cloudLow?: number; precip?: number; weatherCode?: number; groundAmsl?: number; lat?: number; lon?: number };

export function SitesWindMapProto({ sites, isAuthenticated, zoomSetpoints, focusSite, startFullscreen, onExitFullscreen }: SitesWindMapProps) {
  const { settings, updateSettings } = useSettings();
  const { user } = useAuth();
  const clubName = settings.clubName || 'SkyHigh';
  const isAdmin = !!user?.isAdmin;
  const containerRef = useRef<HTMLDivElement>(null);
  const isThermalEnabled = settings.featureThermalMap === 'true';
  const meteogramEnabled = settings.featureMeteogram === 'true';
  const skewtEnabled = settings.featureSkewT === 'true';
  // Point-aware Chart / SkewT: tapped point opens a full-screen modal.
  const [chartPoint, setChartPoint] = useState<{ lat: number; lon: number; ground?: number } | null>(null);
  const [skewtPoint, setSkewtPoint] = useState<{ lat: number; lon: number; ground?: number; time: number } | null>(null);
  const [raspPoint, setRaspPoint] = useState<{ lat: number; lon: number; ground?: number; time: number } | null>(null);
  const { fullScale, toggle: toggleScale } = useChartScale();

  const [zoomK, setZoomK] = useState(INITIAL_K);
  const [selectedSite, setSelectedSite] = useState<{ site: SiteMarker; x: number; y: number } | null>(null);
  const [sitesWindInfo, setSitesWindInfo] = useState<WindTapInfo | null>(null);
  // Live wind from the nearest live-reporting site within LIVE_WIND_RADIUS_KM of
  // the tapped point — only when the scrubber sits on "now" (see effect below).
  const [liveWind, setLiveWind] = useState<{ speedKt: number; direction: string; directionDeg?: number; siteName: string; gustKt?: number; km?: number } | null>(null);
  const [thermalInfo, setThermalInfo] = useState<ThermalTapInfo | null>(null);
  // Mirror the renderer's overcast rule so the tapped-point strength label agrees
  // with the grey sheet (a low-cloud deck suppresses thermals — don't say "Good").
  const overcastOnsetPct = Number(settings.thermalOvercastOnsetPct) || 70;
  const overcastFullPct = Number(settings.thermalOvercastFullPct) || 95;
  const overcastPct = thermalInfo && thermalInfo.cloudLow !== undefined
    ? Math.max(thermalInfo.cloudLow, (thermalInfo.cloud ?? 0) >= 90 ? thermalInfo.cloud! : 0)
    : 0;
  const thermalOvercast = !!thermalInfo && thermalInfo.cloudLow !== undefined && overcastPct >= overcastOnsetPct;
  // Grade the label to the grey ramp (onset→full): "reduced" near onset where the
  // grey is faint, "suppressed" only past OVERCAST_SUPPRESS_MIN (a solid sheet).
  const overcastRaw = Math.min(1, Math.max(0, (overcastPct - overcastOnsetPct) / Math.max(1, overcastFullPct - overcastOnsetPct)));
  const thermalOvercastLabel = overcastRaw >= OVERCAST_SUPPRESS_MIN ? 'Overcast — suppressed' : 'Overcast — reduced';
  const [showThermalHelp, setShowThermalHelp] = useState(false);
  const [showWindOnThermal, setShowWindOnThermal] = useState(false);
  const [mapMode, setMapMode] = useState<'today' | '7day'>('today');
  const [viewMode, setViewMode] = useState<'wind' | 'thermal'>('wind');
  // Base-map detail: fixed at the top of the admin band (Admin → Forecast →
  // Base-map detail range, separate per map because the wind and thermal
  // overlays bury the base by different amounts). The pilot slider was removed
  // 3 Dec 2026 (Jon always ran it full right). Ref feeds MapCanvas's frame loop.
  const basemapIntensityRef = useRef(0);
  useEffect(() => {
    const numOr = (v: unknown, d: number) => { const n = parseFloat(String(v)); return Number.isFinite(n) ? n : d; };
    const floorPct = viewMode === 'thermal' ? numOr(settings.thermalBasemapDetailFloorPct, 0) : numOr(settings.windBasemapDetailFloorPct, 0);
    const ceilPct  = viewMode === 'thermal' ? numOr(settings.thermalBasemapDetailCeilPct, 100) : numOr(settings.windBasemapDetailCeilPct, 100);
    basemapIntensityRef.current = Math.max(floorPct, ceilPct) / 100;
  }, [viewMode, settings.windBasemapDetailFloorPct, settings.windBasemapDetailCeilPct, settings.thermalBasemapDetailFloorPct, settings.thermalBasemapDetailCeilPct]);
  // Town names and roads labels: always on (the toggle was removed 3 Dec 2026).
  const showLabelsRef = useRef(true);
  // Base map: CARTO light map, OpenTopoMap or Esri satellite imagery. Shared by all layers,
  // remembered per browser; chosen in the Layers menu. A ref feeds the frame loop,
  // so switching never remounts.
  const [baseMap, setBaseMapState] = useState<BaseMap>(() => {
    try { const v = localStorage.getItem('skyhigh.weatherMap.baseMap'); return v === 'satellite' || v === 'topo' ? v : 'map'; } catch { return 'map'; }
  });
  const baseMapRef = useRef<BaseMap>(baseMap);
  const setBaseMap = useCallback((b: BaseMap) => {
    setBaseMapState(b);
    baseMapRef.current = b;
    try { localStorage.setItem('skyhigh.weatherMap.baseMap', b); } catch { /* private mode */ }
  }, []);

  // ── Rain-radar overlay (RainViewer) ──────────────────────────────────────
  // Shared by both maps, same ref pattern as the basemap controls: React state
  // drives the control UI; refs feed the canvas frame loop live. On/off and
  // opacity persist per browser; the frame index and play state are per session.
  const [radarEnabled, setRadarEnabled] = useState<boolean>(() => {
    if (!focusSite) return false; // Flying Sites page opens on Map (see mapOnly below)
    try { return localStorage.getItem('skyhigh.radarEnabled') === 'true'; } catch { return false; }
  });
  const [radarOpacity, setRadarOpacity] = useState<number>(() => {
    // New key (16 Nov 2026): the old one held the former 0.75 default for everyone.
    try { const v = localStorage.getItem(RADAR_OPACITY_KEY); const n = v == null ? NaN : Number(v); return Number.isFinite(n) ? Math.min(1, Math.max(0.1, n)) : 0.9; } catch { return 0.9; }
  });
  const [radarIndex, setRadarIndex] = useState(0);
  const [radarPlaying, setRadarPlaying] = useState(false);
  // Rain intensity sampled from the radar image at the tapped point (null = no rain
  // / unavailable) — drives the marker + mm/hr on the Rain-radar scale.
  const [radarPoint, setRadarPoint] = useState<RadarSample | null>(null);

  const radar = useRainviewer(radarEnabled);
  const radarHost = radar.data?.host ?? '';
  const radarFrames = useMemo(() => radar.data?.frames ?? [], [radar.data]);
  const radarNowIndex = radar.data?.nowIndex ?? 0;
  // Clamp the index to the live frame list (it can shrink/grow on refetch).
  const radarClampedIndex = radarFrames.length ? Math.min(radarIndex, radarFrames.length - 1) : 0;

  const radarEnabledRef = useRef(radarEnabled);
  const radarOpacityRef = useRef(radarOpacity);
  const radarFrameRef = useRef<{ host: string; path: string } | null>(null);

  useEffect(() => {
    radarEnabledRef.current = radarEnabled;
    try { localStorage.setItem('skyhigh.radarEnabled', String(radarEnabled)); } catch { /* private mode */ }
    if (!radarEnabled) setRadarPlaying(false);
  }, [radarEnabled]);
  useEffect(() => {
    radarOpacityRef.current = radarOpacity;
    try { localStorage.setItem(RADAR_OPACITY_KEY, String(radarOpacity)); } catch { /* private mode */ }
  }, [radarOpacity]);

  // When a fresh index arrives (first load or a 5-min refetch), jump the scrubber
  // to the "now" edge so the map opens on the latest observed scan.
  useEffect(() => {
    if (radar.data) setRadarIndex(radar.data.nowIndex);
  }, [radar.data]);

  // Park the frame the canvas should draw this instant; null when off or empty.
  useEffect(() => {
    const f = radarFrames[radarClampedIndex];
    radarFrameRef.current = radarEnabled && f ? { host: radarHost, path: f.path } : null;
  }, [radarEnabled, radarFrames, radarClampedIndex, radarHost]);

  // Loop: advance ~2 frames/sec, wrapping back to the start of the ~1h history.
  useEffect(() => {
    if (!radarPlaying || radarFrames.length < 2) return;
    const id = setInterval(() => {
      setRadarIndex(prev => (prev + 1) % radarFrames.length);
    }, 500);
    return () => clearInterval(id);
  }, [radarPlaying, radarFrames.length]);

  // ── "Map" layer: the base map with no data overlay ───────────────────────
  // Like radar it reuses whichever canvas is mounted and hides its overlay, so
  // switching is instant and the tapped point stays. Persisted per browser.
  // The Flying Sites page always opens on Map (Jon, 12 Dec 2026); a map opened
  // at a site (weather card, admin preview) keeps the browser's last layer.
  const [mapOnly, setMapOnly] = useState<boolean>(() => {
    if (!focusSite) return true;
    try { return localStorage.getItem('skyhigh.mapOnly') === 'true'; } catch { return false; }
  });
  const hideOverlayRef = useRef(mapOnly);
  useEffect(() => {
    hideOverlayRef.current = mapOnly;
    try { localStorage.setItem('skyhigh.mapOnly', String(mapOnly)); } catch { /* private mode */ }
  }, [mapOnly]);

  const onRadarIndexChange = useCallback((i: number) => { setRadarPlaying(false); setRadarIndex(i); }, []);
  // Dismiss handlers filled in by the active canvas; the ✕ on the readout box
  // calls the current mode's handler to clear the pin fully (box + pin +
  // crosshair), otherwise the render loop repaints it.
  const dismissThermalRef = useRef<(() => void) | null>(null);
  const dismissWindRef = useRef<(() => void) | null>(null);

  // The last tapped point (lat/lon), carried across a Wind↔Thermal layer switch
  // so the pilot doesn't have to re-tap the same spot. A ref, not state: the
  // incoming canvas reads it once on mount (see its initialPinGeoRef), and the
  // 10fps readout updating it must not re-render the map. Cleared on an explicit
  // dismiss (✕) so the pin doesn't resurrect on the next switch. Wind↔Radar and
  // Thermal↔Radar already keep the point (same canvas stays mounted).
  // In single-site mode, seed the carried point with the focus site so the canvas's
  // mount-seed effect (initialPinGeoRef) drops the pin there → opens pre-tapped.
  const carriedGeoRef = useRef<{ lat: number; lon: number } | null>(focusSite ? { lat: focusSite.lat, lon: focusSite.lon } : null);
  const rememberGeo = (info: { lat?: number; lon?: number } | null) => {
    if (info && info.lat != null && info.lon != null) carriedGeoRef.current = { lat: info.lat, lon: info.lon };
  };
  // ── Live stations overlay (wiki/future/station-overlay-plan.md) ───────────
  // An on/off overlay on top of whichever layer is active (not a 4th layer).
  // React state drives the toggle + card; refs feed the memoised canvases.
  const [stationsOn, setStationsOn] = useState<boolean>(() => {
    try { return localStorage.getItem('skyhigh.stationsOverlay') === 'true'; } catch { return false; }
  });
  const [selectedStation, setSelectedStation] = useState<LiveStation | null>(null);
  const stationsQuery = useLiveStations(stationsOn);
  const stationsRef = useRef<LiveStation[] | null>(null);
  const selectedStationIdRef = useRef<string | null>(null);
  const stationsFadedRef = useRef(false);
  useEffect(() => {
    try { localStorage.setItem('skyhigh.stationsOverlay', String(stationsOn)); } catch { /* private mode */ }
    if (!stationsOn) setSelectedStation(null);
  }, [stationsOn]);
  useEffect(() => {
    stationsRef.current = stationsOn ? (stationsQuery.data?.stations ?? []) : null;
  }, [stationsOn, stationsQuery.data]);
  useEffect(() => { selectedStationIdRef.current = selectedStation?.id ?? null; }, [selectedStation]);

  // A real map tap (a readout with a point) brings the normal card back. The
  // pin is dismissed when a station is picked (handleStationClick), so any later
  // non-null readout means the pilot tapped the map again. The short grace
  // period swallows one last readout frame the canvas may emit before the pin
  // dismissal has committed.
  const stationPickedAtRef = useRef(0);
  const clearStationOnTap = (info: unknown) => {
    if (info && Date.now() - stationPickedAtRef.current > 500) setSelectedStation(null);
  };
  const handleWindInfo = useCallback((info: WindTapInfo | null) => {
    setSitesWindInfo(info);
    rememberGeo(info);
    clearStationOnTap(info);
  }, []);
  const handleThermalInfo = useCallback((info: ThermalTapInfo | null) => {
    setThermalInfo(info);
    rememberGeo(info);
    clearStationOnTap(info);
  }, []);

  // Siteguide OpenAir data: real airspace AND siteguide ground markings (LZs,
  // no landing, no fly, powerlines, hazards) in one file. Split once: the
  // markings get their own Layers switch, and the airspace-conflict warning
  // below looks at real airspace only (an emergency LZ isn't airspace).
  const [siteguideData, setSiteguideData] = useState<GeoJSON.FeatureCollection | null>(null);
  useEffect(() => {
    fetch('/api/sites/xc/airspace')
      .then(r => r.ok ? r.json() : Promise.reject(r.status))
      .then((d: GeoJSON.FeatureCollection) => setSiteguideData(d))
      .catch(() => {});
  }, []);
  const { zones, markings } = useMemo(() => {
    if (!siteguideData) return { zones: null, markings: [] as GeoJSON.Feature[] };
    const air: GeoJSON.Feature[] = [], marks: GeoJSON.Feature[] = [];
    for (const f of siteguideData.features) (isSiteguideMarking(f.properties as any) ? marks : air).push(f);
    return { zones: { type: 'FeatureCollection', features: air } as GeoJSON.FeatureCollection, markings: marks };
  }, [siteguideData]);
  const [shownAirspace, setShownAirspace] = useState<GeoJSON.Feature | null>(null);
  // Layers menu: Airspace (every sector outlined) and Landing zones (siteguide
  // markings, shown from MARKINGS_MIN_ZOOM in). Both on every map layer.
  const [showAllAirspace, setShowAllAirspace] = useState<boolean>(() => {
    try { return localStorage.getItem('skyhigh.map.airspace') === 'true'; } catch { return false; }
  });
  const [showMarkings, setShowMarkings] = useState<boolean>(() => {
    try { return localStorage.getItem('skyhigh.map.landingZones') !== 'false'; } catch { return true; }
  });
  useEffect(() => { try { localStorage.setItem('skyhigh.map.airspace', String(showAllAirspace)); } catch { /* private */ } }, [showAllAirspace]);
  useEffect(() => { try { localStorage.setItem('skyhigh.map.landingZones', String(showMarkings)); } catch { /* private */ } }, [showMarkings]);
  // Siteguide's XCTrack zones (class + name + description), for the card's
  // "Landing zone / No landing / Emergency landing only" line. Fetched once,
  // the first time Landing zones is on.
  const [landingData, setLandingData] = useState<GeoJSON.FeatureCollection | null>(null);
  const landingFetchedRef = useRef(false);
  useEffect(() => {
    if (!showMarkings || landingFetchedRef.current) return;
    landingFetchedRef.current = true;
    fetch('/api/sites/xc/zones')
      .then(r => r.ok ? r.json() : Promise.reject(r.status))
      .then((d: GeoJSON.FeatureCollection) => setLandingData(d))
      .catch(() => { landingFetchedRef.current = false; });
  }, [showMarkings]);
  const [lzDescOpen, setLzDescOpen] = useState(false);
  // Layers → Known power lines: Vicmap HV/LV lines, whole state, fetched by tile.
  const [showPowerlines, setShowPowerlines] = useState<boolean>(() => {
    try { return localStorage.getItem('skyhigh.map.powerlines') !== 'false'; } catch { return true; }
  });
  useEffect(() => { try { localStorage.setItem('skyhigh.map.powerlines', String(showPowerlines)); } catch { /* private */ } }, [showPowerlines]);
  // Bumped when a power-line tile arrives, so the card can label a line the pin
  // was already on before its tile had loaded.
  const [powerlineTiles, setPowerlineTiles] = useState(0);
  useEffect(() => onPowerlineTilesLoaded(() => setPowerlineTiles(v => v + 1)), []);
  // What the canvases draw this frame (a ref, so switching never remounts the map).
  const zonesRef = useRef<ZonesToDraw>(NO_ZONES);
  // Flight planner overlay, drawn last by the zones layer (set further down).
  const plannerDrawRef = useRef<((c: MapRenderContext) => void) | null>(null);
  useEffect(() => {
    zonesRef.current = {
      airspace: showAllAirspace && zones ? zones.features : null,
      markings: showMarkings ? markings : null,
      highlight: shownAirspace,
      powerlines: showPowerlines,
      extra: (c: MapRenderContext) => plannerDrawRef.current?.(c),
    };
  }, [showAllAirspace, showMarkings, zones, markings, shownAirspace, showPowerlines]);
  const airspaceConflicts = useMemo(() => {
    const t = thermalInfo;
    if (viewMode !== 'thermal' || !t || t.lat == null || t.lon == null || typeof t.groundAmsl !== 'number' || !zones) {
      return { bl: null as ReturnType<typeof airspaceAt>, cu: null as ReturnType<typeof airspaceAt> };
    }
    const blFt = (t.blh + t.groundAmsl) * M_TO_FT;
    const cuFt = t.ccl !== undefined ? (t.ccl + t.groundAmsl) * M_TO_FT : null;
    return {
      bl: t.blh > 0 ? airspaceAt(t.lat, t.lon, blFt, zones, AIRSPACE_WARN_SKIP) : null,
      cu: cuFt != null ? airspaceAt(t.lat, t.lon, cuFt, zones, AIRSPACE_WARN_SKIP) : null,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, thermalInfo?.lat, thermalInfo?.lon, thermalInfo?.blh, thermalInfo?.ccl, thermalInfo?.groundAmsl, zones]);
  // Airspace stack at the point the Chart was opened for — drives the meteogram's
  // red conflict overlay (floor line + tapered strip).
  const chartAirspace = useMemo(
    () => (chartPoint && zones) ? airspacesAt(chartPoint.lat, chartPoint.lon, zones, AIRSPACE_WARN_SKIP) : [],
    [chartPoint, zones],
  );
  // Turning airspace OFF also clears any drawn conflict sector (you may have
  // panned off it, so the tap-the-bracket toggle is no longer reachable).
  const toggleAllAirspace = useCallback(() => {
    setShowAllAirspace(v => {
      if (v) setShownAirspace(null);
      return !v;
    });
  }, []);
  const [thermalGrid, setThermalGrid] = useState<ThermalGrid | null>(null);
  const [thermalLoading, setThermalLoading] = useState(false);
  const [thermalError, setThermalError] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(!!startFullscreen);
  // Latest onExitFullscreen in a ref so the fullscreen effect/callbacks don't churn
  // when the parent passes a fresh inline closure each render.
  const onExitFullscreenRef = useRef(onExitFullscreen);
  onExitFullscreenRef.current = onExitFullscreen;
  const [canvasSizeKey, setCanvasSizeKey] = useState(0);
  const [isSettingView, setIsSettingView] = useState(false);
  const [liveView, setLiveView] = useState<{ lat: number; lon: number; zoom: number } | null>(null);
  // Mirror of liveView in a ref. The canvases take the saved viewport as a prop
  // that sits in their setup effect's dependency array, and that effect resets
  // initialTransformApplied — so feeding live state in directly would re-run it
  // on every pan and re-apply the transform in a loop. The ref lets us read the
  // current viewport without making it a render-visible dependency.
  const liveViewRef = useRef<{ lat: number; lon: number; zoom: number } | null>(null);
  // Viewport captured at the moment of a wind/thermal toggle. Changes only on
  // toggle, so the incoming canvas mounts where the outgoing one was, and the
  // setup effect still runs exactly once per switch.
  const [viewportSnapshot, setViewportSnapshot] = useState<{ lat: number; lon: number; zoom: number } | null>(null);
  // lat/k for the scale bar, derived from onTransformChange (which fires on both
  // WindCanvas and ThermalCanvas). k = 256 * 2^zoomLevel.
  const [mapTransform, setMapTransform] = useState<{ lat: number; k: number }>({ lat: -37.8, k: INITIAL_K });
  const didPushHistoryRef = useRef(false);
  const closingViaPopRef = useRef(false);

  const savedLat = settings.windMapDefaultLat ? parseFloat(String(settings.windMapDefaultLat)) : undefined;
  const savedLon = settings.windMapDefaultLon ? parseFloat(String(settings.windMapDefaultLon)) : undefined;
  const savedZoom = settings.windMapDefaultZoom ? parseFloat(String(settings.windMapDefaultZoom)) : undefined;

  // What the canvases actually mount at: the viewport carried across the most
  // recent wind/thermal toggle, falling back to the admin-configured default on
  // first load (when no toggle has happened yet).
  const viewLat = viewportSnapshot?.lat ?? focusSite?.lat ?? savedLat;
  const viewLon = viewportSnapshot?.lon ?? focusSite?.lon ?? savedLon;
  const viewZoom = viewportSnapshot?.zoom ?? savedZoom;

  const todayFetcher = useCallback(async (): Promise<WindGrid> => {
    const res = await fetch('/api/weather/wind-overlay/full');
    if (!res.ok) {
      if (res.status === 503) throw new Error('Wind data temporarily unavailable, please try again in a moment');
      throw new Error(`HTTP ${res.status}`);
    }
    return res.json();
  }, []);

  // 12h (e.g. "3 PM") vs 24h ("15:00") clock, shared by every time display on the
  // map (card, scrubber tray, radar frame). Toggled by tapping the card's time,
  // remembered per browser.
  const [use24h, setUse24h] = useState<boolean>(() => {
    try { return localStorage.getItem('skyhigh.time24h') === 'true'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('skyhigh.time24h', String(use24h)); } catch { /* private mode */ }
  }, [use24h]);

  // Speed units (kt/mph/kph) + direction mode (compass/degrees), remembered per
  // browser. Tapping the speed cycles units; tapping the direction toggles mode.
  const [speedUnit, setSpeedUnit] = useState<SpeedUnit>(() => {
    try { const v = localStorage.getItem('skyhigh.speedUnit'); return (SPEED_UNITS as string[]).includes(v || '') ? (v as SpeedUnit) : 'kt'; } catch { return 'kt'; }
  });
  const [dirMode, setDirMode] = useState<DirMode>(() => {
    try { return localStorage.getItem('skyhigh.dirMode') === 'deg' ? 'deg' : 'compass'; } catch { return 'compass'; }
  });
  useEffect(() => { try { localStorage.setItem('skyhigh.speedUnit', speedUnit); } catch { /* private */ } }, [speedUnit]);
  // Station boxes on the canvas are labelled in the same unit.
  const speedUnitRef = useRef<SpeedUnit>(speedUnit);
  useEffect(() => { speedUnitRef.current = speedUnit; }, [speedUnit]);
  useEffect(() => { try { localStorage.setItem('skyhigh.dirMode', dirMode); } catch { /* private */ } }, [dirMode]);
  const cycleSpeedUnit = useCallback(() => setSpeedUnit(u => SPEED_UNITS[(SPEED_UNITS.indexOf(u) + 1) % SPEED_UNITS.length]), []);
  const toggleDirMode = useCallback(() => setDirMode(m => (m === 'compass' ? 'deg' : 'compass')), []);

  const {
    windGrid, loading, error,
    currentTime, timeStep, forecastStart, forecastEnd,
    formattedTime, seekTo, setTime,
  } = useWindPlayback(
    mapMode,
    todayFetcher,
    // Admin-set default opening hour for the site forecast map (Admin → Forecast).
    // Only applied when explicitly set; unset keeps the original "now" behaviour.
    settings.thermalMapDefaultHour !== undefined && settings.thermalMapDefaultHour !== ''
      ? parseInt(String(settings.thermalMapDefaultHour), 10)
      : undefined,
    use24h,
  );

  // Keep the forecast in step with the radar: while radar is on, snap the forecast
  // time to the nearest grid time to the displayed radar frame, so the tapped-point
  // reading and the radar image are for the same moment (follows radar scrubbing too).
  useEffect(() => {
    if (!radarEnabled) return;
    // Radar is "now" — come back from the 7-day grid (it only starts tomorrow).
    if (mapMode === '7day') { setMapMode('today'); return; }
    const f = radarFrames[radarClampedIndex];
    if (f) seekTo(f.time * 1000);
  }, [radarEnabled, radarFrames, radarClampedIndex, seekTo, mapMode]);

  // Lazy-load thermal grid when user switches to thermal mode
  useEffect(() => {
    if (viewMode !== 'thermal' || thermalGrid) return;
    setThermalLoading(true);
    setThermalError(null);
    fetch('/api/weather/thermal-overlay')
      .then(async res => {
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error((body as { error?: string })?.error || `HTTP ${res.status}`);
        }
        return res.json() as Promise<ThermalGrid>;
      })
      .then(data => { setThermalGrid(data); setThermalLoading(false); })
      .catch(e => { setThermalError((e as Error).message); setThermalLoading(false); });
  }, [viewMode, thermalGrid]);

  // Live wind for the tapped point: when the scrubber is on "now" and the tap is
  // within LIVE_WIND_RADIUS_KM of a live-reporting site, fetch that site's most
  // recent reading and show it beside the forecast. Off-now or too far → cleared.
  const tappedLat = viewMode === 'thermal' ? thermalInfo?.lat : sitesWindInfo?.lat;
  const tappedLon = viewMode === 'thermal' ? thermalInfo?.lon : sitesWindInfo?.lon;
  // "Airspace ON" list: every sector stacked under the pin (floor-first), on every
  // layer (Wind, Thermal, Radar, Map). Updates as you pan (the pin is screen-fixed).
  const airspaceStack = useMemo(() => {
    if (!showAllAirspace || tappedLat == null || tappedLon == null || !zones) return [];
    return airspacesAt(tappedLat, tappedLon, zones, AIRSPACE_WARN_SKIP);
  }, [showAllAirspace, tappedLat, tappedLon, zones]);
  // Siteguide markings under the pin (Layers → Landing zones on): shapes the pin
  // is inside, and power lines within 30 px on screen. Lines only count once
  // they're drawn (MARKINGS_MIN_ZOOM), or a zoomed-out tap would catch them km away.
  const lineToleranceM = mapTransform.k >= 256 * 2 ** MARKINGS_MIN_ZOOM
    ? 30 * (2 * Math.PI * 6378137 * Math.cos((mapTransform.lat * Math.PI) / 180)) / mapTransform.k
    : 0;
  const landingHits = useMemo(() => {
    if (!showMarkings || tappedLat == null || tappedLon == null) return [];
    return markingsAt(tappedLat, tappedLon, landingData, lineToleranceM);
  }, [showMarkings, tappedLat, tappedLon, landingData, lineToleranceM]);
  // Vicmap power lines within 30 px of the pin (only once they're drawn).
  const powerlineHits = useMemo(() => {
    if (!showPowerlines || tappedLat == null || tappedLon == null || mapTransform.k < 256 * 2 ** POWERLINES_MIN_ZOOM) return [];
    const tolM = 30 * (2 * Math.PI * 6378137 * Math.cos((mapTransform.lat * Math.PI) / 180)) / mapTransform.k;
    return powerlinesNear(tappedLat, tappedLon, tolM);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showPowerlines, tappedLat, tappedLon, mapTransform.k, mapTransform.lat, powerlineTiles]);
  // Terrain elevation at the tapped point, from whichever readout is active — used
  // by the Radar panel (which shows no wind/thermal reading of its own).
  const tappedGround = viewMode === 'thermal' ? thermalInfo?.groundAmsl : sitesWindInfo?.groundAmsl;

  // Sample the radar image at the tapped point for the current frame → marker + mm/hr.
  useEffect(() => {
    if (!radarEnabled || tappedLat == null || tappedLon == null) { setRadarPoint(null); return; }
    const f = radarFrames[radarClampedIndex];
    if (!f || !radarHost) { setRadarPoint(null); return; }
    let cancelled = false;
    sampleRadarAt(tappedLat, tappedLon, radarHost, f.path).then(r => { if (!cancelled) setRadarPoint(r); });
    return () => { cancelled = true; };
  }, [radarEnabled, tappedLat, tappedLon, radarFrames, radarClampedIndex, radarHost]);

  useEffect(() => {
    const isNow = Math.abs(currentTime - Date.now()) <= timeStep / 2; // the step nearest real "now"
    if (!isNow || tappedLat == null || tappedLon == null) { setLiveWind(null); return; }

    // Convert the on-screen tolerance to km at the live map scale (k = 256·2^zoom,
    // the slippy-map world width in px). metres/px shrinks with cos(latitude). Read
    // from the ref so zooming doesn't re-run this effect — the value is current at
    // tap time, which is all that matters. Falls back to the default-view scale.
    const zoom = liveViewRef.current?.zoom;
    const k = zoom != null ? 256 * Math.pow(2, zoom) : INITIAL_K;
    const metersPerPx = (EARTH_CIRCUMFERENCE_M * Math.cos((tappedLat * Math.PI) / 180)) / k;
    const radiusKm = Math.min(LIVE_WIND_MAX_KM, Math.max(LIVE_WIND_MIN_KM, (LIVE_WIND_TOLERANCE_PX * metersPerPx) / 1000));

    // Every site within the radius, nearest first. We pick the nearest one that
    // actually has a live reading — not just the nearest site — so a tap near a
    // live station still surfaces it even when a station-less site sits closer
    // (which the wider zoom-aware radius makes common).
    const inRange = sites
      .map(s => ({ site: s, km: haversineDistance(tappedLat, tappedLon, s.lat, s.lon) }))
      .filter(x => x.km <= radiusKm)
      .sort((a, b) => a.km - b.km);
    if (!inRange.length) { setLiveWind(null); return; }

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/weather/bulk', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ siteIds: inRange.map(x => x.site.id) }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as Record<string, any>;
        if (cancelled) return;
        // Nearest in-range site with an actual live observation wins.
        for (const { site, km } of inRange) {
          const obs = data[site.id];
          if (obs && obs.type === 'live' && obs.windSpeed != null) {
            const dir = typeof obs.direction === 'number' ? getCompassDirection(obs.direction) : String(obs.direction ?? '');
            const dirDeg = typeof obs.direction === 'number' ? obs.direction : undefined;
            const gust = Number(obs.windGust);
            setLiveWind({ speedKt: Number(obs.windSpeed), direction: dir, directionDeg: dirDeg, siteName: site.name, gustKt: Number.isFinite(gust) ? gust : undefined, km });
            return;
          }
        }
        setLiveWind(null);
      } catch {
        if (!cancelled) setLiveWind(null);
      }
    })();
    return () => { cancelled = true; };
  }, [tappedLat, tappedLon, currentTime, timeStep, sites]);

  const handleViewModeChange = useCallback((mode: 'wind' | 'thermal') => {
    // Carry the current viewport across the switch. The two canvases are mounted
    // in an either/or ternary, so the incoming one would otherwise initialise
    // from the admin default and throw away wherever the pilot had panned to.
    if (liveViewRef.current) setViewportSnapshot(liveViewRef.current);
    // A true Wind↔Thermal swap unmounts one canvas and mounts the other. Clear
    // both readouts so the incoming layer starts clean: it re-emits at the
    // carried point if one is pinned (see initialPinGeoRef), otherwise the box
    // stays hidden — never a stale card from the layer we just left. Guarded on
    // an actual mode change so a radar→same-mode return (no remount, pin still
    // live) keeps its reading.
    if (mode !== viewMode) {
      setSitesWindInfo(null);
      setThermalInfo(null);
    }
    setViewMode(mode);
    setSelectedSite(null);
    if (mode === 'thermal') setMapMode('today');
  }, [viewMode]);

  // Thermal data at the selected site, live-updating with currentTime
  const thermalAtSite = useMemo(() => {
    if (viewMode !== 'thermal' || !thermalGrid || !selectedSite) return null;
    return getThermalAt(selectedSite.site.lon, selectedSite.site.lat, currentTime, thermalGrid);
  }, [viewMode, thermalGrid, selectedSite, currentTime]);

  // Surface wind at the tapped thermal point, sampled from the wind overlay at
  // the current scrubber time — shown under Ground in the readout box.
  const tappedWind = useMemo(() => {
    if (viewMode !== 'thermal' || !thermalInfo || thermalInfo.lat == null || thermalInfo.lon == null || !windGrid) return null;
    const uv = getWindAt(thermalInfo.lon, thermalInfo.lat, currentTime, windGrid);
    if (!uv) return null;
    const [u, v] = uv;
    const speedKt = Math.hypot(u, v) / 0.514444;
    // u/v were built as u=-S·sin(dir), v=-S·cos(dir) (dir = FROM), so atan2(-u,-v)=dir.
    const direction = (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360;
    return { speedKt, direction };
  }, [viewMode, thermalInfo?.lat, thermalInfo?.lon, currentTime, windGrid]);

  // Card wind height pill: left 10 m (the grid, default, same as the map
  // arrows); right "aloft" = 100 m above ground or 1,000–10,000 ft AMSL (press
  // and hold to change). Aloft is fetched for the tapped point only when picked.
  // Not remembered: every visit starts at 10 m / 100 m.
  const [windSide, setWindSide] = useState<'ground' | 'aloft'>('ground');
  const [aloftChoice, setAloftChoice] = useState(0); // 0 = 100 m AGL, else m AMSL
  const { units: altUnits } = useUnits(); // steps + labels follow the site's m / ft setting
  const [aloft, setAloft] = useState<{ key: string; data: WindAloft | null } | null>(null);
  const aloftKey = tappedLat != null && tappedLon != null ? `${tappedLat.toFixed(2)},${tappedLon.toFixed(2)}` : null;
  useEffect(() => {
    if (windSide !== 'aloft' || !aloftKey || aloft?.key === aloftKey) return;
    const [lat, lon] = aloftKey.split(',');
    let cancelled = false;
    fetch(`/api/weather/wind-aloft/point?lat=${lat}&lon=${lon}`)
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null)
      .then(data => { if (!cancelled) setAloft({ key: aloftKey, data }); });
    return () => { cancelled = true; };
  }, [windSide, aloftKey, aloft?.key]);
  // Heights on offer: 100 m AGL, then each 1,000 ft AMSL at least 100 m above the ground.
  const aloftSteps = useMemo(() => {
    const g = typeof tappedGround === 'number' ? tappedGround : 0;
    return [0, ...aloftHeights(altUnits).filter(m => m >= g + 100)];
  }, [tappedGround, altUnits]);
  // Nearest offered step: a unit switch or a higher point can rule the exact height out.
  const aloftShown = aloftChoice === 0 || aloftSteps.length < 2 ? 0
    : aloftSteps.slice(1).reduce((a, b) => (Math.abs(b - aloftChoice) < Math.abs(a - aloftChoice) ? b : a));
  // Wind at the chosen height and scrubber time. undefined = loading, null = no data.
  const aloftAt = useMemo((): { speedKt: number; direction: number } | null | undefined => {
    if (windSide !== 'aloft' || !aloftKey) return null;
    if (aloft?.key !== aloftKey) return undefined;
    return windAloftAt(aloft.data, currentTime / 1000, aloftShown, typeof tappedGround === 'number' ? tappedGround : null);
  }, [windSide, aloftKey, aloft, currentTime, aloftShown, tappedGround]);

  const thermalSiteStrength = thermalAtSite ? getThermalStrength(effectiveWstar(thermalAtSite.wstar, thermalAtSite.cape)) : null;

  const handleSaveView = useCallback(async () => {
    if (!liveView) return;
    try {
      await updateSettings({
        windMapDefaultLat: String(liveView.lat.toFixed(6)),
        windMapDefaultLon: String(liveView.lon.toFixed(6)),
        windMapDefaultZoom: String(liveView.zoom.toFixed(4)),
      });
      setIsSettingView(false);
    } catch (e) {
      console.error('Failed to save wind map view:', e);
    }
  }, [liveView, updateSettings]);

  // In startFullscreen (site) mode there is no embedded view to fall back to, so the
  // final "exit" closes the map via the parent callback instead of un-fullscreening.
  const exitFullscreen = useCallback(() => {
    if (didPushHistoryRef.current && !closingViaPopRef.current) {
      didPushHistoryRef.current = false;
      window.history.back();
    } else {
      closingViaPopRef.current = false;
      if (startFullscreen) onExitFullscreenRef.current?.();
      else setIsFullscreen(false);
    }
  }, [startFullscreen]);

  useEffect(() => {
    let resizeTimer: ReturnType<typeof setTimeout>;
    const handleResize = () => {
      if (isFullscreen) {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
          requestAnimationFrame(() => setCanvasSizeKey(k => k + 1));
        }, 150);
      }
    };

    if (isFullscreen) {
      document.body.style.overflow = 'hidden';
      const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') exitFullscreen(); };
      const handlePopState = () => {
        didPushHistoryRef.current = false;
        closingViaPopRef.current = true;
        if (startFullscreen) onExitFullscreenRef.current?.();
        else setIsFullscreen(false);
      };
      if (!didPushHistoryRef.current) {
        window.history.pushState({ windMapFullscreen: true }, '');
        didPushHistoryRef.current = true;
      }
      window.addEventListener('keydown', handleKey);
      window.addEventListener('resize', handleResize);
      window.addEventListener('popstate', handlePopState);
      resizeTimer = setTimeout(() => {
        requestAnimationFrame(() => setCanvasSizeKey(k => k + 1));
      }, 150);
      return () => {
        document.body.style.overflow = '';
        window.removeEventListener('keydown', handleKey);
        window.removeEventListener('resize', handleResize);
        window.removeEventListener('popstate', handlePopState);
        clearTimeout(resizeTimer);
      };
    } else {
      document.body.style.overflow = '';
      resizeTimer = setTimeout(() => {
        requestAnimationFrame(() => setCanvasSizeKey(k => k + 1));
      }, 150);
      return () => clearTimeout(resizeTimer);
    }
  }, [isFullscreen, exitFullscreen]);

  const centerLat = useMemo(
    () => sites.length > 0 ? sites.reduce((s, site) => s + site.lat, 0) / sites.length : -37.8,
    [sites],
  );
  const centerLon = useMemo(
    () => sites.length > 0 ? sites.reduce((s, site) => s + site.lon, 0) / sites.length : 145.0,
    [sites],
  );

  const handleTransformChange = useCallback((lat: number, lon: number, zoom: number) => {
    liveViewRef.current = { lat, lon, zoom };
    setLiveView({ lat, lon, zoom });
    setMapTransform({ lat, k: 256 * Math.pow(2, zoom) });
  }, []);

  const handleSiteClick = useCallback((site: SiteMarker, x: number, y: number) => {
    setSelectedSite(prev => prev?.site.id === site.id ? null : { site, x, y });
  }, []);

  const handleZoomChange = useCallback((k: number) => {
    setZoomK(k);
    setSelectedSite(null);
  }, []);

  // Dismiss the pinned readout in the active mode. Clears the pin fully (box +
  // pin + crosshair) so the render loop stops repainting it, and clears the
  // local readout state that drives the box.
  const dismissReading = useCallback(() => {
    // Explicit dismiss clears the carried point too, so switching layers after a
    // ✕ starts clean rather than re-dropping the pin.
    carriedGeoRef.current = null;
    if (viewMode === 'thermal') {
      dismissThermalRef.current?.();
      setThermalInfo(null);
    } else {
      dismissWindRef.current?.();
      setSitesWindInfo(null);
    }
  }, [viewMode]);

  // Station tapped on the canvas: show its card in the tapped-point slot. The
  // map doesn't pin on a station tap, and the existing pin is dismissed so only
  // one card shows and the next map tap is recognisable (see clearStationOnTap).
  const dismissReadingRef = useRef(dismissReading);
  dismissReadingRef.current = dismissReading;
  const handleStationClick = useCallback((station: LiveStation) => {
    stationPickedAtRef.current = Date.now();
    dismissReadingRef.current();
    setSelectedStation(station);
  }, []);
  const closeStation = useCallback(() => {
    setSelectedStation(null);
    setSitesWindInfo(null);
    setThermalInfo(null);
  }, []);

  // Stations are always observed "now". Off "now" on the scrubber, the boxes
  // fade and the toggle/card say so. Radar is "now" by definition.
  const mapIsNow = radarEnabled || mapOnly || Math.abs(currentTime - Date.now()) <= timeStep / 2;
  useEffect(() => { stationsFadedRef.current = !mapIsNow; }, [mapIsNow]);
  // Prefer the freshest copy of the selected station from the 5-min refetch.
  const shownStation = selectedStation
    ? (stationsQuery.data?.stations.find(s => s.id === selectedStation.id) ?? selectedStation)
    : null;

  // The layer selector (Wind | Thermal | Radar). Rendered top-left in the loaded
  // state AND in the loading/error states, so the control is in place before the
  // grid arrives. Segmented idiom: all layers visible, the active one highlighted.
  // The map's active data layer — Wind | Thermal | Radar, three mutually-exclusive
  // peers selected by one segmented control (replaces the old mode pill + the in-card
  // radar toggle). "Radar" reuses whichever canvas is mounted, suppressing its data
  // overlay and drawing rain instead.
  type ActiveLayer = 'wind' | 'thermal' | 'radar' | 'map';
  const activeLayer: ActiveLayer = radarEnabled ? 'radar' : mapOnly ? 'map' : viewMode;
  const handleLayerChange = useCallback((layer: ActiveLayer) => {
    if (layer === 'radar') { setMapOnly(false); setRadarEnabled(true); return; }
    if (layer === 'map') { setRadarEnabled(false); setMapOnly(true); return; }
    setRadarEnabled(false);
    setMapOnly(false);
    handleViewModeChange(layer); // viewport snapshot, popup clear, today-for-thermal
  }, [handleViewModeChange]);
  const layerOptions = ([
    { value: 'map', label: 'Map', icon: MapIcon, colorClass: 'text-white' },
    { value: 'wind', label: 'Wind', icon: Wind, colorClass: 'text-sky-400' },
    isThermalEnabled ? { value: 'thermal', label: 'Thermal', icon: Thermometer, colorClass: 'text-amber-400' } : null,
    { value: 'radar', label: 'Radar', icon: CloudRain, colorClass: 'text-sky-300' },
  ] as (LayerOption<ActiveLayer> | null)[]).filter(Boolean) as LayerOption<ActiveLayer>[];
  const layerSelectorPill = <LayerSelector options={layerOptions} value={activeLayer} onChange={handleLayerChange} />;

  // "Layers" menu beside the layer pill: on/off overlays that sit over any
  // layer (Stations, Airspace, Landing zones). Same black-glass 9px look.
  const [layersMenuOpen, setLayersMenuOpen] = useState(false);
  const layersMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!layersMenuOpen) return;
    const close = (e: PointerEvent) => { if (!layersMenuRef.current?.contains(e.target as Node)) setLayersMenuOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [layersMenuOpen]);
  const stationsFirstLoad = stationsOn && stationsQuery.isLoading;
  const stationsError = stationsOn && stationsQuery.isError;
  const layersOnCount = [stationsOn, showAllAirspace, showMarkings, showPowerlines].filter(Boolean).length;
  const layerRow = (on: boolean, toggle: () => void, label: ReactNode, note: ReactNode, attr: string) => (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      className="w-full flex items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-white/10"
      data-layer-toggle={attr}
    >
      <span className={`mt-px w-3.5 h-3.5 shrink-0 rounded border flex items-center justify-center ${on ? 'bg-sky-500 border-sky-500' : 'border-white/40'}`}>
        {on && <Check className="w-2.5 h-2.5 text-white" strokeWidth={3} />}
      </span>
      <span className="min-w-0">
        <span className="block text-[11px] font-semibold text-white/90">{label}</span>
        <span className="block text-[9px] leading-tight text-white/50">{note}</span>
      </span>
    </button>
  );
  const layersMenu = (
    <div ref={layersMenuRef} className="relative">
      <div className="inline-flex items-center bg-black/60 backdrop-blur-md rounded-full border border-white/10 p-0.5">
        <button
          type="button"
          onClick={() => setLayersMenuOpen(v => !v)}
          aria-expanded={layersMenuOpen}
          title="Base map, stations, airspace, landing zones and power lines"
          aria-label="Layers"
          className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[9px] font-bold tracking-wide transition-colors ${layersOnCount ? 'bg-white/15 text-emerald-400' : 'text-white/55 hover:text-white/85'}`}
          data-layers-menu
        >
          {stationsFirstLoad
            ? <Loader2 aria-hidden="true" className="w-2.5 h-2.5 animate-spin" />
            : <Layers aria-hidden="true" className="w-2.5 h-2.5" />}
          {/* Word hidden on phones: the 4-segment pill + chip must clear the fullscreen button. */}
          <span className="hidden sm:inline">Layers</span>
          {layersOnCount > 0 && <span className="font-semibold text-white/70"><span className="hidden sm:inline">· </span>{layersOnCount}</span>}
          {stationsError && <span className="w-1.5 h-1.5 rounded-full bg-red-500" aria-label="stations error" />}
        </button>
      </div>
      {layersMenuOpen && (
        <div className="absolute right-0 sm:right-auto sm:left-0 top-full mt-1 z-50 w-56 max-w-[calc(100vw-2rem)] rounded-lg bg-black/85 backdrop-blur-md border border-white/10 p-1 shadow-xl">
          <div className="px-2 pt-1 pb-1.5 mb-1 border-b border-white/10">
            <span className="block text-[11px] font-semibold text-white/90 mb-1">Base map</span>
            <div className="flex rounded-full bg-white/10 p-0.5" role="group" aria-label="Base map">
              {(['map', 'topo', 'satellite'] as const).map(b => (
                <button
                  key={b}
                  type="button"
                  onClick={() => setBaseMap(b)}
                  aria-pressed={baseMap === b}
                  className={`flex-1 rounded-full px-1.5 py-0.5 text-[10px] leading-tight transition-colors ${baseMap === b ? 'bg-sky-500 text-white font-semibold' : 'text-white/60 hover:text-white/90'}`}
                  data-basemap={b}
                >
                  {b === 'map' ? 'Map' : b === 'topo' ? 'Topo' : 'Satellite'}
                </button>
              ))}
            </div>
          </div>
          {layerRow(stationsOn, () => setStationsOn(v => !v),
            <span className="inline-flex items-center gap-1"><RadioTower className="w-3 h-3" /> Stations{stationsError && <span className="text-red-400 font-normal"> · unavailable</span>}</span>,
            mapIsNow ? 'Live wind observed now' : 'Live wind observed now (not at the map time)', 'stations')}
          {layerRow(showAllAirspace, () => toggleAllAirspace(), 'Airspace',
            'Controlled, restricted and danger areas', 'airspace')}
          {layerRow(showMarkings, () => setShowMarkings(v => !v), 'Landing zones',
            <>Siteguide LZs, no-landing, no-fly, powerlines · zoom in to see{showMarkings && mapTransform.k < 256 * 2 ** MARKINGS_MIN_ZOOM ? <span className="text-amber-300"> (zoom in more)</span> : null}</>, 'landing-zones')}
          {layerRow(showPowerlines, () => setShowPowerlines(v => !v), 'Known power lines',
            <>Vicmap HV and LV lines, not verified · zoom in to see{showPowerlines && mapTransform.k < 256 * 2 ** POWERLINES_MIN_ZOOM ? <span className="text-amber-300"> (zoom in more)</span> : null}</>, 'powerlines')}
        </div>
      )}
    </div>
  );
  const layerSelector = (
    <div className="flex flex-wrap items-center gap-1.5">
      {layerSelectorPill}
      {layersMenu}
    </div>
  );

  // One slider style for the whole card: a label (optionally a toggle) +
  // full-width track. All sliders share this so their tracks line up and match in
  // length. The narrow w-12 label lets the track run a little longer leftwards.
  const cardSlider = (
    label: string, value: number, onChange: (v: number) => void, title: string,
    min = 0, labelActive?: boolean, onLabelClick?: () => void, beforeSlider?: ReactNode,
  ) => (
    <div className="flex items-center gap-2" onPointerDown={(e) => e.stopPropagation()} title={title}>
      {onLabelClick ? (
        <button onClick={onLabelClick} className={`text-[10px] tracking-wide shrink-0 w-14 text-left ${labelActive ? 'text-sky-500' : 'text-sky-500/55 hover:text-sky-500'}`}>{label}</button>
      ) : (
        <span className="text-[10px] text-white/75 tracking-wide shrink-0 w-14 text-left">{label}</span>
      )}
      {beforeSlider}
      <div className="relative flex-1 flex items-center">
        <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-1 rounded-full bg-sky-500/70 pointer-events-none" />
        <input
          type="range" min={min} max={100} step={5}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          onClick={(e) => e.stopPropagation()}
          className={SLIDER_INPUT_CLS}
        />
      </div>
    </div>
  );
  // Rain controls.
  const opacitySlider = cardSlider('Opacity', Math.round(radarOpacity * 100), v => setRadarOpacity(Math.max(0.1, v / 100)), 'Rain radar opacity', 10);

  // Forecast time stepper — four pill buttons in the card (a slider over 3–7 days
  // was too fiddly on a phone). Days 1–3 use the hourly grid (1 h steps on
  // the hour); stepping past its end switches to the 7-day grid, which only
  // has daytime times every 4 h, so the small-step buttons then jump to the
  // next/previous available time and are labelled with the real gap. Thermal
  // only has the 3-day grid, so it stops at its end.
  const HOUR = 60 * 60 * 1000, DAY = 24 * 60 * 60 * 1000;
  const gridTimes = useMemo(() => (windGrid?.times ?? []).map(t => new Date(t).getTime()), [windGrid]);
  const shortRangeRef = useRef<{ start: number; end: number } | null>(null);
  if (mapMode === 'today' && windGrid && gridTimes.length) {
    shortRangeRef.current = { start: gridTimes[0], end: gridTimes[gridTimes.length - 1] };
  }
  // A time to apply once the other grid has loaded (after a 3-day ↔ 7-day switch).
  // `from` is the grid on screen when the switch was asked for: wait for a new one.
  const pendingSeekRef = useRef<{ t: number; dir: -1 | 0 | 1; from: WindGrid | null } | null>(null);
  /** Snap `t` onto the current grid: continuous (clamped) on the hourly grid; on
   *  the 7-day grid, the first time at/after (dir 1), at/before (dir -1) or nearest. */
  const snapTime = useCallback((t: number, dir: -1 | 0 | 1): number => {
    if (!gridTimes.length) return t;
    const first = gridTimes[0], last = gridTimes[gridTimes.length - 1];
    if (mapMode === 'today') return Math.min(Math.max(t, first), last);
    if (dir > 0) return gridTimes.find(x => x >= t) ?? last;
    if (dir < 0) return [...gridTimes].reverse().find(x => x <= t) ?? first;
    return gridTimes.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b), first);
  }, [gridTimes, mapMode]);
  const goToTime = useCallback((t: number, dir: -1 | 0 | 1) => {
    const short = shortRangeRef.current;
    const want: 'today' | '7day' = viewMode === 'wind' && short && t > short.end ? '7day' : 'today';
    if (want !== mapMode) { pendingSeekRef.current = { t, dir, from: windGrid }; setMapMode(want); return; }
    setTime(snapTime(t, dir));
  }, [viewMode, mapMode, windGrid, setTime, snapTime]);
  useEffect(() => {
    const p = pendingSeekRef.current;
    if (!p || !windGrid || loading || windGrid === p.from) return;
    pendingSeekRef.current = null;
    setTime(snapTime(p.t, p.dir));
  }, [windGrid, loading, setTime, snapTime]);

  // ── Flight planner (wiki/future/flight-planner-plan.md) ─────────────────
  const { token: pilotToken } = usePilotAuth();
  // PG2-3 / PG4 launch only from a flying site: the nearest listed site within
  // LAUNCH_SITE_RADIUS_M of the tapped point (usePlanner snaps the launch to it).
  const plannerSiteNear = useCallback((p: { lat: number; lon: number }) => {
    let best: SiteMarker | null = null, bestKm = Infinity;
    for (const s of sites) {
      const km = haversineDistance(p.lat, p.lon, s.lat, s.lon);
      if (km < bestKm) { bestKm = km; best = s; }
    }
    return best && bestKm * 1000 <= LAUNCH_SITE_RADIUS_M ? { lat: best.lat, lon: best.lon, name: best.name } : null;
  }, [sites]);
  const planner = usePlanner(pilotToken, plannerSiteNear);
  const plannerRef = useRef(planner);
  plannerRef.current = planner;
  const [plannerQr, setPlannerQr] = useState<string | null>(null);
  // Map taps while planning add turnpoints; one within CLOSE_LOOP_PX of the
  // launch (on screen) closes the loop. MapCanvas offers every tap here first.
  const plannerTapRef = useRef<((lat: number, lon: number) => boolean) | null>(null);
  plannerTapRef.current = planner.active ? (lat: number, lon: number) => {
    const p = plannerRef.current;
    const L = p.planLaunch ?? p.launch;
    let near = false;
    if (L) {
      const z = liveViewRef.current?.zoom ?? 10;
      const mPerPx = 40075016.686 * Math.cos(L.lat * Math.PI / 180) / (256 * Math.pow(2, z));
      near = haversineDistance(L.lat, L.lon, lat, lon) * 1000 <= CLOSE_LOOP_PX * mPerPx;
    }
    // With a result showing, a tap on (near) the path moves the profile cursor there.
    if (p.result && !(p.mode === 'route' && p.placing)) {
      const z = liveViewRef.current?.zoom ?? 10;
      const mPerPx = 40075016.686 * Math.cos(lat * Math.PI / 180) / (256 * Math.pow(2, z));
      let bestPt: typeof p.result.best.path[number] | null = null, bestD = Infinity;
      for (const q of p.result.best.path) {
        const d = haversineDistance(q.lat, q.lon, lat, lon) * 1000;
        if (d < bestD) { bestD = d; bestPt = q; }
      }
      if (bestPt && bestD <= 30 * mPerPx) {
        handlePlannerScrub({ lat: bestPt.lat, lon: bestPt.lon, t: bestPt.t, alt: bestPt.alt, ground: bestPt.ground, dist: bestPt.dist });
      }
      return true;
    }
    return p.tap(lat, lon, near);
  } : null;
  plannerDrawRef.current = planner.active ? (c: MapRenderContext) => drawPlanner(c, {
    result: planner.result, draftTurnpoints: planner.turnpoints, launch: planner.planLaunch ?? planner.launch,
    mode: planner.mode, level: planner.level, aircraft: planner.aircraft, hover: planner.scrub, closesLoop: planner.closesLoop,
    use24h, placing: planner.placing,
  }) : null;
  // Profile scrub: marker on the map, and the map's forecast time follows (hourly).
  const scrubHourRef = useRef<number | null>(null);
  const handlePlannerScrub = useCallback((sc: { lat: number; lon: number; t: number; alt: number; ground: number; dist: number } | null) => {
    plannerRef.current.setScrub(sc);
    if (!sc) return;
    const h = Math.round(sc.t / HOUR) * HOUR;
    if (h !== scrubHourRef.current) { scrubHourRef.current = h; goToTime(h, 0); }
  }, [goToTime]);
  // Launch earlier/later: the planner re-runs and the map time follows.
  const shiftPlannerStart = useCallback((hours: number) => {
    const t = plannerRef.current.startTime + hours * HOUR;
    plannerRef.current.shiftStart(hours * HOUR);
    scrubHourRef.current = null;
    goToTime(t, 0);
  }, [goToTime]);
  const startPlanner = useCallback((lat: number, lon: number, name?: string) => {
    scrubHourRef.current = null;
    plannerRef.current.start(name ? { lat, lon, name } : { lat, lon }, currentTime);
    dismissReadingRef.current();
    setSelectedStation(null);
    setSelectedSite(null);
  }, [currentTime]);
  const exitPlanner = useCallback(() => {
    planner.exit();
    setPlannerQr(null);
  }, [planner]);
  // Fit the map to each new result, in the part of the map the panel leaves clear.
  const plannerFitRef = useRef<FitBounds | null>(null);
  useEffect(() => {
    const r = planner.result;
    if (!r) return;
    const pts: { lat: number; lon: number }[] = [r.request.launch, ...r.best.path, ...(r.reach ?? []), ...(r.request.turnpoints ?? [])];
    const box = {
      latMin: Math.min(...pts.map(p => p.lat)), latMax: Math.max(...pts.map(p => p.lat)),
      lonMin: Math.min(...pts.map(p => p.lon)), lonMax: Math.max(...pts.map(p => p.lon)),
    };
    // At least ~15 km across, so a short glide doesn't zoom in to tile soup.
    const MIN_SPAN = 0.15;
    for (const [lo, hi] of [['latMin', 'latMax'], ['lonMin', 'lonMax']] as const) {
      const grow = MIN_SPAN - (box[hi] - box[lo]);
      if (grow > 0) { box[lo] -= grow / 2; box[hi] += grow / 2; }
    }
    const raf = requestAnimationFrame(() => {
      const host = containerRef.current?.getBoundingClientRect();
      const panel = document.querySelector('[data-planner-panel]')?.getBoundingClientRect();
      const narrow = (host?.width ?? 0) < 640;
      // Phone: the panel sits over the top of the map, so keep the flight below it.
      // Wide: it sits on the left, so keep the flight to its right.
      const top = narrow && host && panel ? Math.max(40, panel.bottom - host.top + 24) : 40;
      const left = !narrow && host && panel ? Math.max(56, panel.right - host.left + 24) : 56;
      plannerFitRef.current?.(box, { top, left, right: 64, bottom: 56 });
    });
    return () => cancelAnimationFrame(raf);
  }, [planner.result]);

  // A shared plan link: /sites?plan=<shareId>
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('plan');
    if (id) void plannerRef.current.openShared(id).then(p => { if (p) goToTime(p.request.startTime, 0); });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, []);
  const plannerXctskOpts = () => ({
    launchAltM: planner.result?.best.path[0]?.ground,
  });
  const downloadXctsk = () => {
    const req = planner.buildRequest();
    if (!req) return;
    try {
      const blob = new Blob([JSON.stringify(buildXctsk(req, plannerXctskOpts()), null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `skyhigh-route-${new Date(req.startTime).toISOString().slice(0, 10)}.xctsk`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) { planner.setNotice((e as Error).message); }
  };
  const showXctrackQr = () => {
    const req = planner.buildRequest();
    if (!req) return;
    try { setPlannerQr(buildXctskQr(req, plannerXctskOpts())); } catch (e) { planner.setNotice((e as Error).message); }
  };

  const fmtGap = (ms: number) => (ms % 3600000 === 0 ? `${ms / 3600000}h` : `${Math.round(ms / 60000)}m`);
  const onLongGrid = mapMode === '7day' && gridTimes.length > 0;
  const nextLong = onLongGrid ? gridTimes.find(x => x > currentTime) : undefined;
  const prevLong = onLongGrid ? [...gridTimes].reverse().find(x => x < currentTime) : undefined;
  const short = shortRangeRef.current;
  const atStart = mapMode === 'today' && currentTime <= forecastStart;
  // + is open on the hourly grid while wind can roll on to the 7-day grid.
  const atEnd = mapMode === '7day' ? nextLong === undefined : currentTime >= forecastEnd && viewMode !== 'wind';
  const stepBack = () => goToTime(onLongGrid ? (prevLong ?? short?.end ?? currentTime) : currentTime - HOUR, -1);
  const stepFwd = () => goToTime(onLongGrid ? (nextLong ?? currentTime) : currentTime + HOUR, 1);
  const backLabel = onLongGrid && prevLong !== undefined ? `-${fmtGap(currentTime - prevLong)}` : '-1h';
  const fwdLabel = onLongGrid && nextLong !== undefined ? `+${fmtGap(nextLong - currentTime)}` : '+1h';
  const forecastIsNow = mapMode === 'today' && Math.abs(currentTime - Date.now()) <= timeStep / 2;
  const PILL = 'h-6 min-w-[44px] px-2.5 rounded-full bg-white/10 hover:bg-white/20 active:bg-sky-500/40 text-[11px] font-semibold text-sky-400 tabular-nums disabled:opacity-30 disabled:pointer-events-none';
  const forecastSlider = (
    <div className="flex items-center gap-3" data-time-pills onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      {/* Now: back to the hourly-grid step nearest the real time. */}
      <button className={PILL} onClick={() => goToTime(Math.round(Date.now() / HOUR) * HOUR, 0)} disabled={forecastIsNow} title="Back to now">Now</button>
      <div className="flex items-center gap-1.5">
        <button className={PILL} onClick={stepBack} disabled={atStart} title="Earlier">{backLabel}</button>
        <button className={PILL} onClick={stepFwd} disabled={atEnd} title="Later">{fwdLabel}</button>
      </div>
      <div className="flex items-center gap-1.5">
        <button className={PILL} onClick={() => goToTime(currentTime - DAY, 0)} disabled={atStart} title="Previous day">-1D</button>
        <button className={PILL} onClick={() => goToTime(currentTime + DAY, 0)} disabled={atEnd} title="Next day">+1D</button>
      </div>
    </div>
  );

  // Radar time pills — same look and place as the forecast pills: play/pause,
  // step one frame back/forward (labelled with the real frame gap), and Now (the
  // newest observed frame). Frames after Now are RainViewer's short nowcast.
  const radarFrame = radarFrames[radarClampedIndex];
  const radarIsForecast = radarFrame?.kind === 'nowcast';
  const radarGap = (a: number, b: number) => {
    const fa = radarFrames[a], fb = radarFrames[b];
    return fa && fb ? fmtGap(Math.abs(fb.time - fa.time) * 1000) : '';
  };
  const radarPills = radarFrames.length ? (
    <div className="flex items-center gap-3" data-time-pills onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-1.5">
        <button className={PILL} onClick={() => setRadarPlaying(v => !v)} title={radarPlaying ? 'Pause the radar loop' : 'Play the radar loop'}>
          {radarPlaying ? <Pause className="w-3.5 h-3.5 mx-auto" /> : <Play className="w-3.5 h-3.5 mx-auto" />}
        </button>
        <button className={PILL} onClick={() => onRadarIndexChange(radarClampedIndex - 1)} disabled={radarClampedIndex <= 0} title="Earlier frame">
          -{radarGap(radarClampedIndex - 1, radarClampedIndex) || '10m'}
        </button>
      </div>
      <div className="flex items-center gap-1.5">
        <button className={PILL} onClick={() => onRadarIndexChange(radarClampedIndex + 1)} disabled={radarClampedIndex >= radarFrames.length - 1} title="Later frame">
          +{radarGap(radarClampedIndex, radarClampedIndex + 1) || '10m'}
        </button>
        <button className={PILL} onClick={() => onRadarIndexChange(radarNowIndex)} disabled={radarClampedIndex === radarNowIndex} title="Latest observed frame">Now</button>
      </div>
    </div>
  ) : (
    <div className="text-[11px] text-white/75">{radar.isLoading ? 'Loading radar…' : radar.isError ? 'Radar unavailable' : 'No recent radar frames'}</div>
  );
  // Where the shown frame sits in the loop: sky = observed, amber = nowcast.
  const radarPastPct = radarFrames.length > 1 ? (radarNowIndex / (radarFrames.length - 1)) * 100 : 100;
  const radarTimeline = radarFrames.length > 1 ? (
    <div>
      <div className="relative h-1 w-full rounded-full overflow-hidden flex">
        <div className="h-full bg-sky-500/70" style={{ width: `${radarPastPct}%` }} />
        <div className="h-full bg-amber-400/70" style={{ width: `${100 - radarPastPct}%` }} />
      </div>
      <div className="relative h-2">
        <div className="absolute top-0 -translate-x-1/2 w-2 h-2 rounded-full bg-white" style={{ left: `${(radarClampedIndex / (radarFrames.length - 1)) * 100}%` }} />
      </div>
      <div className="text-[9px] text-white/40">Radar loop{radarNowIndex < radarFrames.length - 1 ? ' · amber = forecast' : ' · radar forecast not available'}</div>
    </div>
  ) : null;

  // Card fold state. Folded = headline (time + two readings) + time pills + pull
  // tab; open adds the details, point tools, legend and base-map controls. Default:
  // folded on a phone when the map is embedded in the page (it would cover most of
  // the map), open in fullscreen and on wider screens. The pilot's choice is
  // remembered separately for those two situations.
  const [isPhone, setIsPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const onChange = () => setIsPhone(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const compactCard = isPhone && !isFullscreen;
  const foldKey = `skyhigh.cardOpen.${compactCard ? 'compact' : 'roomy'}`;
  const [openPrefs, setOpenPrefs] = useState<Record<string, boolean>>(() => {
    const prefs: Record<string, boolean> = {};
    for (const k of ['skyhigh.cardOpen.compact', 'skyhigh.cardOpen.roomy']) {
      try { const v = localStorage.getItem(k); if (v === '1' || v === '0') prefs[k] = v === '1'; } catch { /* private */ }
    }
    return prefs;
  });
  const cardOpen = openPrefs[foldKey] ?? !compactCard;
  const setCardOpen = useCallback((open: boolean) => {
    setOpenPrefs(p => ({ ...p, [foldKey]: open }));
    try { localStorage.setItem(foldKey, open ? '1' : '0'); } catch { /* private */ }
  }, [foldKey]);
  // Swipe down on the headline / tab opens the card, swipe up folds it.
  const swipeStartY = useRef<number | null>(null);
  const swipeHandlers = {
    onPointerDown: (e: React.PointerEvent) => { swipeStartY.current = e.clientY; },
    onPointerUp: (e: React.PointerEvent) => {
      const y0 = swipeStartY.current; swipeStartY.current = null;
      if (y0 == null) return;
      const dy = e.clientY - y0;
      if (dy > 24 && !cardOpen) setCardOpen(true);
      else if (dy < -24 && cardOpen) setCardOpen(false);
    },
  };

  // The scale, pinned to the card bottom — shows the scale for whatever the map is
  // displaying (rain radar / thermal strength / wind speed). Replaces the old Key pill.
  const scaleBlock = (
    <div>
      {radarEnabled ? (
        <>
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="text-[10px] text-white/75 font-semibold tracking-wide">Rain radar</span>
            <button onClick={() => setShowThermalHelp(true)} className="text-white/40 hover:text-white/80 transition-colors" title="How to read the rain radar"><Info className="w-3.5 h-3.5" /></button>
          </div>
          <div className="relative h-1.5 w-full rounded-full" style={{ background: RADAR_LEGEND_CSS }}>
            {radarPoint && (
              <div className="absolute top-0 w-px bg-white shadow-[0_0_3px_rgba(255,255,255,0.8)]" style={{ left: `${Math.min(100, Math.max(0, radarPoint.pos * 100))}%`, height: 'calc(100% + 2px)' }} />
            )}
          </div>
          <RadarTicks className="text-white/75" />
        </>
      ) : viewMode === 'thermal' ? (
        <>
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="text-[10px] text-white/75 font-semibold tracking-wide">Thermal strength</span>
            <button onClick={() => setShowThermalHelp(true)} className="text-white/40 hover:text-white/80 transition-colors" title="What do these readings mean?"><Info className="w-3.5 h-3.5" /></button>
          </div>
          <ThermalStrengthLegend marks={false} wstar={thermalInfo ? effectiveWstar(thermalInfo.wstar, thermalInfo.cape) : undefined} />
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="text-[10px] text-white/75 font-semibold tracking-wide">Wind speed</span>
            <button onClick={() => setShowThermalHelp(true)} className="text-white/40 hover:text-white/80 transition-colors" title="How to read this map"><Info className="w-3.5 h-3.5" /></button>
          </div>
          <div className="relative w-full">
            <div className="h-1.5 w-full rounded-full" style={{ background: SPEED_LEGEND_CSS }} />
            {sitesWindInfo && (
              <div className="absolute top-0 w-px bg-white shadow-[0_0_3px_rgba(255,255,255,0.8)]" style={{ left: `${Math.min(100, (sitesWindInfo.speed / 20) * 100)}%`, height: 'calc(100% + 2px)' }} />
            )}
          </div>
          <div className="flex justify-between mt-1 text-[10px] font-mono text-white/75 px-0.5"><span>0</span><span>5</span><span>10</span><span>15</span><span>20+ kt</span></div>
        </>
      )}
    </div>
  );

  // Full loading screen only for the first load; a 3-day ↔ 7-day switch keeps
  // the current map (and the tapped point) on screen until the next grid arrives.
  if (loading && !windGrid) {
    return (
      <div className="w-full h-full relative flex items-center justify-center bg-[#0a0a0a] rounded-xl">
        <div className="absolute top-3 left-3 z-30">{layerSelector}</div>
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="w-6 h-6 text-sky-400 animate-spin" />
          <span className="text-xs text-white/50 font-mono">Loading {mapMode === '7day' ? '7-day' : ''} wind data...</span>
        </div>
      </div>
    );
  }

  if (error || !windGrid) {
    return (
      <div className="w-full h-full relative flex items-center justify-center bg-[#0a0a0a] rounded-xl">
        <div className="absolute top-3 left-3 z-30">{layerSelector}</div>
        <span className="text-xs text-red-400 font-mono">{error || 'No wind data available'}</span>
      </div>
    );
  }

  const fullscreenClasses = isFullscreen
    // dvh, not vh: on iOS Safari `100vh` is the *large* viewport, so the bottom
    // of the map slides under the collapsing toolbar and takes the tray with it.
    ? 'fixed inset-0 z-[10001] w-screen h-[100dvh]'
    : 'w-full h-full relative';

  const canvasFallback = (
    <div className="w-full h-full flex items-center justify-center bg-[#e8e8e8]">
      <Loader2 className="w-6 h-6 text-amber-500 animate-spin" />
    </div>
  );

  return (
    <div ref={containerRef} className={fullscreenClasses}>
      <div className={`relative overflow-hidden w-full h-full ${isFullscreen ? '' : 'rounded-xl'}`}>

        {/* Canvas area */}
        {viewMode === 'thermal' ? (
          thermalLoading ? (
            <div className="w-full h-full flex flex-col items-center justify-center bg-[#e8e8e8]">
              <Loader2 className="w-6 h-6 text-amber-500 animate-spin mb-2" />
              <span className="text-xs text-gray-500 font-mono">Loading thermal data…</span>
            </div>
          ) : thermalError ? (
            <div className="w-full h-full flex items-center justify-center bg-[#e8e8e8]">
              <span className="text-xs text-red-500 font-mono">{thermalError}</span>
            </div>
          ) : thermalGrid ? (
            <Suspense fallback={canvasFallback}>
              <ThermalCanvas
                thermalGrid={thermalGrid}
                currentTime={currentTime}
                siteLat={centerLat}
                siteLon={centerLon}
                siteMarkers={sites}
                onSiteClick={handleSiteClick}
                onThermalInfoChange={handleThermalInfo}
                dismissRef={dismissThermalRef}
                initialPinGeoRef={carriedGeoRef}
                zonesRef={zonesRef}
                mapTapRef={plannerTapRef}
                fitBoundsRef={plannerFitRef}
                hideOverlayRef={hideOverlayRef}
                sizeKey={canvasSizeKey}
                savedCenterLat={viewLat}
                savedCenterLon={viewLon}
                savedZoom={viewZoom}
                onTransformChange={handleTransformChange}
                windGrid={windGrid}
                showWind={showWindOnThermal}
                zoomSetpoints={zoomSetpoints}
                basemapIntensityRef={basemapIntensityRef}
                showLabelsRef={showLabelsRef}
                baseMapRef={baseMapRef}
                radarEnabledRef={radarEnabledRef}
                radarOpacityRef={radarOpacityRef}
                radarFrameRef={radarFrameRef}
                stationsRef={stationsRef}
                speedUnitRef={speedUnitRef}
                selectedStationIdRef={selectedStationIdRef}
                stationsFadedRef={stationsFadedRef}
                onStationClick={handleStationClick}
              />
            </Suspense>
          ) : null
        ) : (
          <Suspense fallback={
            <div className="w-full h-full flex items-center justify-center bg-[#0a0a0a]">
              <Loader2 className="w-6 h-6 text-sky-400 animate-spin" />
            </div>
          }>
            <WindCanvas
              windGrid={windGrid}
              currentTime={currentTime}
              siteLat={centerLat}
              siteLon={centerLon}
              onZoomChange={handleZoomChange}
              zoomSetpoints={zoomSetpoints}
              siteMarkers={sites}
              onSiteClick={handleSiteClick}
              onWindInfoChange={handleWindInfo}
              dismissRef={dismissWindRef}
              initialPinGeoRef={carriedGeoRef}
              sizeKey={canvasSizeKey}
              initialZoomK={INITIAL_K}
              savedCenterLat={viewLat}
              savedCenterLon={viewLon}
              savedZoom={viewZoom}
              onTransformChange={handleTransformChange}
              basemapIntensityRef={basemapIntensityRef}
              showLabelsRef={showLabelsRef}
              baseMapRef={baseMapRef}
              radarEnabledRef={radarEnabledRef}
              radarOpacityRef={radarOpacityRef}
              radarFrameRef={radarFrameRef}
              stationsRef={stationsRef}
              speedUnitRef={speedUnitRef}
              selectedStationIdRef={selectedStationIdRef}
              stationsFadedRef={stationsFadedRef}
              onStationClick={handleStationClick}
              zonesRef={zonesRef}
              mapTapRef={plannerTapRef}
              fitBoundsRef={plannerFitRef}
              hideOverlayRef={hideOverlayRef}
            />
          </Suspense>
        )}

        {/* Site popup */}
        {selectedSite && !planner.active && (
          <div
            className="absolute z-30 bg-card rounded-lg shadow-xl border border-border-subtle p-3 min-w-[180px]"
            style={{
              left: Math.min(Math.max(8, selectedSite.x + 12), (containerRef.current?.clientWidth || 400) - 200),
              top: Math.min(Math.max(8, selectedSite.y - 60), (containerRef.current?.clientHeight || 400) - 160),
              pointerEvents: 'auto',
            }}
          >
            <button
              onClick={() => setSelectedSite(null)}
              className="absolute top-1 right-1.5 text-foreground-faint hover:text-foreground-secondary text-xs font-bold"
            >
              &times;
            </button>
            <div className="font-semibold text-ink text-sm">{selectedSite.site.name}</div>
            {selectedSite.site.isSkyHighSite === 'true' && (
              <div className="text-[10px] text-emerald-600 font-medium">a {clubName} Site</div>
            )}

            {viewMode === 'thermal' ? (
              thermalSiteStrength ? (
                <div className="mt-1.5 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: thermalSiteStrength.color }} />
                    <span className="font-medium" style={{ color: thermalSiteStrength.color }}>{thermalSiteStrength.label}</span>
                  </div>
                  {thermalAtSite && effectiveWstar(thermalAtSite.wstar, thermalAtSite.cape) >= 0.3 && (
                    <div className="text-[10px] text-foreground-secondary space-y-0.5">
                      <div>
                        {thermalAtSite.wstar !== undefined
                          ? `W* ${thermalAtSite.wstar.toFixed(1)} m/s`
                          : `CAPE ${Math.round(thermalAtSite.cape)} J/kg`}
                      </div>
                      {(thermalAtSite.blh > 0 || (thermalAtSite.ccl !== undefined && thermalAtSite.ccl > 0)) && (
                        <div className="flex items-center gap-2">
                          {thermalAtSite.blh > 0 && (
                            <span>BL Top <Altitude metres={thermalAtSite.blh} step={100} /></span>
                          )}
                          {thermalAtSite.ccl !== undefined && thermalAtSite.ccl > 0 && (
                            <span className={thermalAtSite.ccl < 600 ? 'text-amber-500 font-medium' : ''}>
                              Cu Base <Altitude metres={thermalAtSite.ccl} step={100} />{thermalAtSite.ccl < 600 ? ' ⚠' : ''}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-xs text-foreground-secondary mt-1">Thermal data loading…</div>
              )
            ) : (
              <div className="text-xs text-muted-foreground mt-0.5">{selectedSite.site.type} &middot; {selectedSite.site.windDir}</div>
            )}

            <div className="flex items-center gap-3 mt-2">
              <a href={`/sites/${selectedSite.site.id}`} className="text-xs font-medium text-accent hover:underline">
                View Site Guide &rarr;
              </a>
              {viewMode !== 'thermal' && (
                <a
                  href={`https://www.google.com/maps/dir/?api=1&destination=${selectedSite.site.lat},${selectedSite.site.lon}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-medium text-emerald-600 hover:underline"
                >
                  Navigate
                </a>
              )}
              <button
                onClick={() => startPlanner(selectedSite.site.lat, selectedSite.site.lon, selectedSite.site.name)}
                className="flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                title="Flight planner from this site, at the map's time"
                data-site-plan-button
              >
                <Route className="w-3 h-3" /> Plan
              </button>
            </div>
            {isAuthenticated && viewMode !== 'thermal' && (
              <div className="mt-1.5 pt-1.5 border-t border-border-subtle">
                <a href={`/admin/sites/${selectedSite.site.id}/edit`} className="text-xs font-medium text-accent hover:underline">
                  Edit Site
                </a>
              </div>
            )}
          </div>
        )}

      </div>

      {/* Fullscreen button — top-right, per the map style guide. */}
      <button
        onClick={() => isFullscreen ? exitFullscreen() : setIsFullscreen(true)}
        className="absolute top-3 right-3 z-40 w-8 h-8 rounded-lg bg-black/60 backdrop-blur-md border border-white/10 flex items-center justify-center text-white/80 hover:text-white hover:bg-black/80 transition-colors shadow-lg"
        title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
      >
        {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
      </button>

      {isAdmin && (
        <button
          onClick={() => isSettingView ? handleSaveView() : setIsSettingView(true)}
          title={isSettingView ? 'Save this view as default' : 'Set default map view'}
          className={`absolute top-3 right-12 z-40 p-1.5 rounded-full transition-colors shadow-lg ${
            isSettingView
              ? 'bg-orange-500 text-white ring-2 ring-orange-300 animate-pulse'
              : 'bg-black/60 text-white/80 hover:text-white hover:bg-black/80'
          }`}
        >
          <Crosshair className="w-4 h-4" />
        </button>
      )}

      {/* Mode controls — ALWAYS visible (never hidden). Wind/Thermal view toggle
          (feature-flagged) and the Today/7-day toggle (wind mode only). Sits
          top-left below the fullscreen button. */}
      <div className="absolute top-3 left-3 z-30 flex flex-col gap-1.5 max-w-[calc(100vw-1.5rem)]">
        {layerSelector}

        {/* Tapped-point card — ONE layout for Wind, Thermal and Radar so switching
            layers keeps everything in the same place (wiki/12 §6):
              headline  time + the layer's two key readings (READOUT_FONT_PX)
              time      pills (forecast stepper, or the radar loop pills)
              tab       tap / swipe down for the rest, swipe up to fold
              details   layer details → Ground → point tools → legend → base map
            ✕ closes it (clears the pin).
            A tapped live station takes the same slot (StationCard); only one
            card shows at a time. */}
        {planner.active && (
          <div className="flex flex-col gap-1.5">
            <PlannerPanel
              mode={planner.mode} onModeChange={planner.changeMode}
              aircraft={planner.aircraft} onAircraftChange={planner.setAircraft}
              level={planner.level} onLevelChange={planner.setLevel}
              result={planner.result} loading={planner.loading} error={planner.error}
              launch={planner.planLaunch ?? planner.launch} startTime={planner.startTime} onShiftStart={shiftPlannerStart}
              launchBlocked={planner.launchBlocked}
              placing={planner.placing} draftTurnpoints={planner.turnpoints} closesLoop={planner.closesLoop}
              onUndo={planner.undo} onClear={planner.clear} onReverse={planner.reverse} onDone={planner.done} onCloseLoop={planner.closeLoop}
              armed={planner.armed} onGo={planner.go}
              onEditRoute={planner.edit}
              onExit={exitPlanner}
              onScrub={handlePlannerScrub} scrub={planner.scrub}
              onShowMine={pilotToken ? () => { void planner.listMine(); } : undefined}
              use24h={use24h} onToggleClock={() => setUse24h(v => !v)}
              saved={!!planner.saved}
              onSave={() => { void planner.save(); }}
              onShare={() => { void planner.share(); }}
              onShowQr={showXctrackQr}
              onExportXctsk={downloadXctsk}
            />
            {planner.mine && (
              <div className="bg-black/80 backdrop-blur-sm rounded-lg px-2.5 py-2 w-[min(366px,calc(100vw-1.5rem))] text-[11px] text-white/85" data-planner-mine>
                <div className="flex justify-between items-center mb-1"><span className="font-semibold text-white">My plans</span><button onClick={() => planner.setMine(null)} aria-label="Close my plans"><X className="w-3.5 h-3.5 text-white/60" /></button></div>
                {planner.mine.length === 0 && <div className="text-white/60">No saved plans yet.</div>}
                <ul className="space-y-1 max-h-[30vh] overflow-y-auto">
                  {planner.mine.map(m => (
                    <li key={m.id} className="flex items-center gap-2">
                      <button className="flex-1 text-left text-sky-400 hover:text-sky-300 truncate" onClick={() => { planner.setMine(null); void planner.openShared(m.shareId); }}>{m.name}</button>
                      <button className="text-white/40 hover:text-red-400" onClick={() => { void planner.deleteMine(m.id); }} title="Delete this plan">Delete</button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {planner.notice && (
              <button onClick={() => planner.setNotice(null)} className="self-start max-w-[min(366px,calc(100vw-1.5rem))] break-all text-left bg-black/80 text-white text-[11px] rounded-md px-2.5 py-1.5" data-planner-notice>
                {planner.notice}
              </button>
            )}
          </div>
        )}
        {!planner.active && shownStation && (
          <StationCard
            station={shownStation}
            sites={sites}
            windGrid={windGrid}
            currentTime={currentTime}
            mapIsNow={mapIsNow}
            formattedTime={formattedTime}
            speedUnit={speedUnit}
            dirMode={dirMode}
            use24h={use24h}
            onCycleSpeedUnit={cycleSpeedUnit}
            onToggleDirMode={toggleDirMode}
            onToggleClock={() => setUse24h(v => !v)}
            open={cardOpen}
            onSetOpen={setCardOpen}
            swipeHandlers={swipeHandlers}
            timeControls={mapOnly ? undefined : radarEnabled ? radarPills : forecastSlider}
            onClose={closeStation}
          />
        )}
        {!planner.active && !shownStation && ((viewMode === 'thermal' && thermalInfo) || (viewMode === 'wind' && sitesWindInfo)) && (() => {
          const fs = { fontSize: READOUT_FONT_PX };
          const strength = thermalInfo ? getThermalStrength(effectiveWstar(thermalInfo.wstar, thermalInfo.cape)) : null;
          const ground = typeof thermalInfo?.groundAmsl === 'number' ? thermalInfo.groundAmsl : undefined;
          const liveDir = liveWind ? (liveWind.directionDeg != null ? fmtDir(liveWind.directionDeg, dirMode) : liveWind.direction) : '';
          const tl = { lat: tappedLat, lon: tappedLon };
          // Wind height pill for the card's forecast wind (the map stays 10 m).
          const heightToggle = (
            <WindHeightPill
              side={windSide}
              choice={aloftShown}
              steps={aloftSteps}
              units={altUnits}
              onPickSide={setWindSide}
              onChoose={c => { setAloftChoice(c); setWindSide('aloft'); }}
            />
          );
          const aloftOn = windSide === 'aloft';
          const cardWind = aloftOn ? aloftAt : null;
          const fcstSpeed = aloftOn
            ? (cardWind ? fmtSpeed(cardWind.speedKt, speedUnit) : cardWind === undefined ? '…' : '—')
            : sitesWindInfo ? fmtSpeed(sitesWindInfo.speed, speedUnit) : '';
          const fcstDir = aloftOn
            ? (cardWind ? fmtDir(cardWind.direction, dirMode) : '')
            : sitesWindInfo ? fmtDir(sitesWindInfo.direction, dirMode) : '';
          const headline = mapOnly ? (
            // Map layer: no data, so the headline is the point itself.
            <>
              <div className="font-semibold leading-tight text-white/85" style={fs} data-readout="main">
                {typeof tappedGround === 'number'
                  ? <>Ground <Altitude metres={tappedGround} step={10} className="text-sky-500 hover:text-sky-400" /> AMSL</>
                  : 'Map'}
              </div>
              {tl.lat != null && tl.lon != null && (
                <div className="leading-tight text-white/75 font-mono" style={fs} data-readout="second">
                  {tl.lat.toFixed(4)}, {tl.lon.toFixed(4)}
                </div>
              )}
            </>
          ) : radarEnabled ? (
            <>
              <div className="flex items-baseline gap-2 leading-tight" style={fs}>
                <button onClick={() => setUse24h(v => !v)} className="font-semibold text-sky-500 hover:text-sky-400" title="Tap to switch 12-hour / 24-hour clock" data-readout="time">
                  {radarFrame ? formatClockTime(radarFrame.time * 1000, use24h) : '—'}
                </button>
                <span className={`text-[10px] font-semibold tracking-wide uppercase ${radarIsForecast ? 'text-amber-400' : 'text-white/60'}`}>{radarIsForecast ? 'Forecast' : 'Live'}</span>
              </div>
              <div className="font-semibold leading-tight text-white/85" style={fs} data-readout="main">
                {radarPoint ? <>Rain <span className="text-sky-500">≈ {formatMmhr(radarPoint.mmhr)} mm/hr</span></> : 'No rain here'}
              </div>
              {radarFrame && (() => {
                const min = Math.round((radarFrame.time * 1000 - Date.now()) / 60000);
                return (
                  <div className="leading-tight text-white/75" style={fs} data-readout="second">
                    {min > 0 ? `Forecast, in ${min} min` : min === 0 ? 'Observed just now' : `Observed ${-min} min ago`}
                  </div>
                );
              })()}
            </>
          ) : (
            <>
              <button onClick={() => setUse24h(v => !v)} className="block text-left font-semibold leading-tight text-sky-500 hover:text-sky-400" style={fs} title="Tap to switch 12-hour / 24-hour clock" data-readout="time">
                {formattedTime}
              </button>
              {viewMode === 'wind' && sitesWindInfo ? (
                <>
                  <div className="flex items-baseline gap-1 font-semibold leading-tight" style={fs} data-readout="main">
                    <span className="text-white/75">Fcst</span>
                    <button onClick={cycleSpeedUnit} className="text-sky-500 hover:text-sky-400" title="Tap to change speed units (kt / mph / kph)" data-readout="speed">{fcstSpeed}</button>
                    {fcstDir && <>
                      <span className="text-white/40 font-normal">/</span>
                      <button onClick={toggleDirMode} className="text-sky-500 hover:text-sky-400 tracking-wide" title="Tap to switch compass / degrees">{fcstDir}</button>
                    </>}
                    <span className="ml-1">{heightToggle}</span>
                  </div>
                  {liveWind && (
                    <div className="leading-tight text-white/75" style={fs} data-readout="second"><span className="font-semibold tracking-wide">Live</span> {fmtSpeed(liveWind.speedKt, speedUnit, 0)} <span className="font-semibold tracking-wide">{liveDir}</span></div>
                  )}
                </>
              ) : thermalInfo && strength ? (
                <>
                  {thermalOvercast
                    ? <div className="font-semibold leading-tight text-white/75" style={fs} data-readout="main">{thermalOvercastLabel}</div>
                    : <div className="font-semibold leading-tight" style={{ ...fs, color: strength.color }} data-readout="main">{strength.label}</div>}
                  {thermalInfo.blh > 0 && (
                    <div className="leading-tight text-white/75" style={fs} data-readout="second">
                      BL <Altitude metres={thermalInfo.blh + (ground ?? 0)} step={100} />
                      {thermalInfo.ccl !== undefined && thermalInfo.ccl > 0 && <> · Cu <Altitude metres={thermalInfo.ccl + (ground ?? 0)} step={100} className={thermalInfo.ccl < 600 ? 'text-amber-400' : undefined} /></>}
                      {ground === undefined && <span className="text-[10px]"> AGL</span>}
                    </div>
                  )}
                </>
              ) : null}
            </>
          );

          // Airspace stack under the pin (Layers → Airspace on). Thermal shows it
          // inside its details, between Cu Base and the wind line; the other
          // layers show it after their details.
          const airspaceList = showAllAirspace && zones ? (
            airspaceStack.length === 0
              ? <div className="text-[10px] text-white/75">No airspace overhead</div>
              : airspaceStack.map((sec, i) => (
                  <div key={i} className="text-[10px] leading-tight">
                    <span className="font-semibold text-white/75">{airspaceLabel(sec)}</span>
                    <span className="text-white/75"> <AirspaceRange sector={sec} /></span>
                  </div>
                ))
          ) : null;
          // Landing marking under the pin, coloured like the map. Description
          // clamped to two lines; tap it to read the rest.
          const landingList = landingHits.length ? landingHits.map((h, i) => (
            <div key={i} className="text-[10px] leading-tight" data-landing-zone={h.kind}>
              <span className="font-semibold" style={{ color: MARKING_KINDS[h.kind].color }}>{MARKING_KINDS[h.kind].label}</span>
              {h.name && <span className="text-white/75">: {h.name}</span>}
              {h.description && (
                <button
                  type="button"
                  onClick={() => setLzDescOpen(v => !v)}
                  className={`w-full text-left text-white/55 hover:text-white/75 mt-0.5 ${lzDescOpen ? 'block' : 'line-clamp-2'}`}
                  title={lzDescOpen ? 'Show less' : 'Show all'}
                >
                  {h.description}
                </button>
              )}
            </div>
          )) : null;
          // Vicmap power line near the pin: one line, voltages highest first.
          const powerlineLine = powerlineHits.length ? (
            <div className="text-[10px] leading-tight" data-vicmap-powerline>
              <span className="font-semibold" style={{ color: POWERLINE_COLOR }}>Power line</span>
              <span className="text-white/75">: {powerlineHits.map(formatVoltage).join(', ')}</span>
              <span className="block text-white/45">Vicmap data, not verified: may be incomplete or out of date</span>
            </div>
          ) : null;
          const thermalDetailsShown =!mapOnly && !radarEnabled && viewMode === 'thermal' && !!thermalInfo;

          const details = (
            <div className="space-y-0.5">
              {mapOnly ? null : radarEnabled ? radarTimeline : viewMode === 'thermal' && thermalInfo ? (
                <>
                  {thermalInfo.blh > 0 && (
                    <div className="text-[10px] text-white/75">
                      BL Top {ground !== undefined
                        ? <><Altitude metres={thermalInfo.blh + ground} step={100} /> AMSL</>
                        : <><Altitude metres={thermalInfo.blh} step={100} /> AGL</>}
                      {zones && ground !== undefined && (
                        <button onClick={() => toggleAllAirspace()} className={`ml-1 ${airspaceConflicts.bl ? 'font-semibold text-red-400 hover:text-red-300' : CLICKABLE}`} title="Show/hide airspace overhead">
                          ({airspaceConflicts.bl ? airspaceLabel(airspaceConflicts.bl) : 'Class G'})
                        </button>
                      )}
                    </div>
                  )}
                  {thermalInfo.ccl !== undefined && thermalInfo.ccl > 0 && (
                    <div className={`text-[10px] ${thermalInfo.ccl < 600 ? 'text-amber-400' : 'text-white/75'}`}>
                      Cu Base {ground !== undefined
                        ? <><Altitude metres={thermalInfo.ccl + ground} step={100} /> AMSL</>
                        : <><Altitude metres={thermalInfo.ccl} step={100} /> AGL</>}{thermalInfo.ccl < 600 ? ' ⚠' : ''}
                      {zones && ground !== undefined && (
                        <button onClick={() => toggleAllAirspace()} className={`ml-1 ${airspaceConflicts.cu ? 'font-semibold text-red-400 hover:text-red-300' : CLICKABLE}`} title="Show/hide airspace overhead">
                          ({airspaceConflicts.cu ? airspaceLabel(airspaceConflicts.cu) : 'Class G'})
                        </button>
                      )}
                    </div>
                  )}
                  {airspaceList}
                  {typeof thermalInfo.precip === 'number' && thermalInfo.precip >= 0.1 && (
                    <div className="text-[10px] text-white/75">{precipDescription(thermalInfo.precip, thermalInfo.weatherCode)}</div>
                  )}
                  {/* Wind line doubles as the wind-flow toggle. */}
                  {tappedWind && (() => {
                    const w = aloftOn ? cardWind : tappedWind;
                    return (
                      <div className="flex items-center gap-1.5">
                        <button onClick={() => setShowWindOnThermal(v => !v)} className={`block text-left text-[10px] ${showWindOnThermal ? 'text-sky-500 font-semibold' : CLICKABLE}`} title="Show/hide wind flow on the map">
                          Wind {liveWind ? 'Fcst ' : ''}{w ? <>{fmtSpeed(w.speedKt, speedUnit, 0)} <span className="text-sky-500 font-semibold tracking-wide">{fmtDir(w.direction, dirMode)}</span></> : w === undefined ? '…' : '—'}{liveWind && <> | Live {fmtSpeed(liveWind.speedKt, speedUnit, 0)} <span className="text-sky-500 font-semibold tracking-wide">{liveDir}</span></>}
                        </button>
                        {heightToggle}
                      </div>
                    );
                  })()}
                </>
              ) : liveWind ? (
                <div className="text-[10px] text-white/75">
                  Live from {liveWind.siteName}{liveWind.km != null ? ` · ${liveWind.km < 1 ? '<1' : Math.round(liveWind.km)} km` : ''}
                  {liveWind.gustKt != null && <> · gust <span className="font-semibold">{fmtSpeed(liveWind.gustKt, speedUnit, 0)}</span></>}
                </div>
              ) : null}
              {landingList}
              {powerlineLine}
              {!thermalDetailsShown && airspaceList}
              {!mapOnly && typeof tappedGround === 'number' && (
                <div className="text-[10px] text-white/75">Ground <Altitude metres={tappedGround} step={10} className="text-sky-500 hover:text-sky-400" /> AMSL</div>
              )}
              {/* Point tools — they describe the tapped point, not the layer, so
                  they're on all three layers. */}
              {tl.lat != null && tl.lon != null && (
                <div className="pt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <button onClick={() => startPlanner(tl.lat!, tl.lon!)} className={`flex items-center gap-1 text-[10px] font-semibold ${CLICKABLE}`} title="Flight planner: max distance or a planned route from this point, at this time" data-plan-button>
                    <Route className="w-3 h-3" /> Plan
                  </button>
                  {(meteogramEnabled || skewtEnabled) && <button onClick={() => toggleScale()} className={`flex items-center gap-1 text-[10px] ${CLICKABLE}`} title="Altitude scale for Chart & SkewT: PG working band vs full profile">
                    Scale <span className={`font-semibold ${fullScale ? 'text-sky-500' : 'text-white/40'}`}>{fullScale ? 'Full' : 'PG'}</span>
                  </button>}
                  {meteogramEnabled && (
                    <button onClick={() => setChartPoint({ lat: tl.lat!, lon: tl.lon!, ground: tappedGround })} className={`flex items-center gap-1 text-[10px] ${CLICKABLE}`} title="Thermal forecast chart for this point">
                      <LineChart className="w-3 h-3" /> Chart
                    </button>
                  )}
                  {skewtEnabled && (
                    <button onClick={() => setSkewtPoint({ lat: tl.lat!, lon: tl.lon!, ground: tappedGround, time: currentTime })} className={`flex items-center gap-1 text-[10px] ${CLICKABLE}`} title="SkewT sounding for this point + time">
                      <ChartLine className="w-3 h-3" /> SkewT
                    </button>
                  )}
                  {meteogramEnabled && (
                    <button onClick={() => setRaspPoint({ lat: tl.lat!, lon: tl.lon!, ground: tappedGround, time: currentTime })} className={`flex items-center gap-1 text-[10px] ${CLICKABLE}`} title="RASP — winds & thermals aloft (time × altitude)">
                      <Wind className="w-3 h-3" /> RASP
                    </button>
                  )}
                </div>
              )}
              {(!mapOnly || radarEnabled || baseMap !== 'map' || showPowerlines) && (
                <div className="pt-1.5 mt-1 border-t border-white/10 space-y-1.5">
                  {!mapOnly && scaleBlock}
                  {!mapOnly && radarEnabled && opacitySlider}
                  {(radarEnabled || baseMap !== 'map' || showPowerlines) && (
                    <div className="text-[9px] text-white/40">
                      {[radarEnabled && '© RainViewer', baseMap === 'satellite' && ESRI_WORLD_IMAGERY_ATTRIBUTION.replace('&copy;', '©'), baseMap === 'topo' && OPENTOPOMAP_ATTRIBUTION, showPowerlines && VICMAP_POWERLINES_ATTRIBUTION].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </div>
              )}
            </div>
          );

          return (
            <div className="relative bg-black/75 backdrop-blur-sm rounded-lg px-2.5 pt-2 pb-1 min-w-[232px] max-w-[calc(100vw-1.5rem)]" data-tapped-card>
              <div {...swipeHandlers} className="select-none" style={{ touchAction: 'none', WebkitUserSelect: 'none' }}>
                <div className="space-y-0.5 pr-5">{headline}</div>
                {!mapOnly && <div className="pt-2">{radarEnabled ? radarPills : forecastSlider}</div>}
                {/* Pull tab: tap it, or swipe down / up on the card's top part. */}
                <button
                  onClick={() => setCardOpen(!cardOpen)}
                  className="w-full flex flex-col items-center pt-1.5 pb-0.5 text-white/40 hover:text-white/70"
                  title={cardOpen ? 'Show less' : 'Show more'}
                  aria-expanded={cardOpen}
                  data-card-tab
                >
                  <span className="block w-8 h-1 rounded-full bg-white/25" />
                  <ChevronDown className={`w-3.5 h-3.5 transition-transform ${cardOpen ? 'rotate-180' : ''}`} />
                </button>
              </div>
              {cardOpen && <div className="pb-1.5 border-t border-white/10 pt-1.5">{details}</div>}
              <button onClick={dismissReading} className="absolute top-2 right-2 text-white/50 hover:text-white/80 transition-colors" title="Dismiss reading">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })()}
      </div>

      {plannerQr && (
        <div className="fixed inset-0 z-[10100] bg-black/70 flex items-center justify-center p-4" onClick={() => setPlannerQr(null)} data-planner-qr>
          <div className="bg-white rounded-xl p-4 flex flex-col items-center gap-2 max-w-[92vw]" onClick={e => e.stopPropagation()}>
            <div className="text-sm font-semibold text-neutral-900">Scan in XCTrack</div>
            <QRCodeSVG value={plannerQr} size={Math.min(300, (typeof window !== 'undefined' ? window.innerWidth : 360) - 80)} level="L" includeMargin />
            <div className="text-[11px] text-neutral-600 text-center">XCTrack → Task → Import → QR code</div>
            <button onClick={() => setPlannerQr(null)} className="mt-1 px-4 h-8 rounded-full bg-sky-500 text-white text-sm font-semibold">Close</button>
          </div>
        </div>
      )}

      {/* Map scale now lives in the tapped-point card (see scaleBlock); the old
          bottom-left Key pill has been removed. */}

      {/* Scale bar. Shifts up when the scrubber tray is open. Left-justified with
          the other bottom-left chrome. */}
      <div
        className="absolute left-3 z-20 transition-[bottom] duration-300 pointer-events-none"
        style={{ bottom: SCALE_BAR_BOTTOM_COLLAPSED }}
      >
        <MapScaleBar lat={mapTransform.lat} k={mapTransform.k} />
      </div>

      {/* Thermal help modal */}
      {showThermalHelp && <ThermalHelpModal variant={radarEnabled ? 'radar' : viewMode === 'thermal' ? 'map' : 'wind'} onClose={() => setShowThermalHelp(false)} />}

      {/* Point-aware Chart popup — the meteogram for the tapped point. */}
      {chartPoint && (
        <PointMeteogramModal
          lat={chartPoint.lat}
          lon={chartPoint.lon}
          groundAmsl={chartPoint.ground}
          airspace={chartAirspace}
          fullScale={fullScale}
          onToggleScale={toggleScale}
          onClose={() => setChartPoint(null)}
        />
      )}

      {/* Interactive SkewT popup — the sounding for the tapped point + time. */}
      {skewtPoint && (
        <SkewTModal
          lat={skewtPoint.lat}
          lon={skewtPoint.lon}
          groundAmsl={skewtPoint.ground}
          time={skewtPoint.time}
          fullScale={fullScale}
          onToggleScale={toggleScale}
          onClose={() => setSkewtPoint(null)}
        />
      )}

      {/* RASP — winds & thermals aloft (time × altitude) for the tapped point. */}
      {raspPoint && (
        <RaspModal
          lat={raspPoint.lat}
          lon={raspPoint.lon}
          groundAmsl={raspPoint.ground}
          time={raspPoint.time}
          fullScale={fullScale}
          onToggleScale={toggleScale}
          onClose={() => setRaspPoint(null)}
        />
      )}
    </div>
  );
}
