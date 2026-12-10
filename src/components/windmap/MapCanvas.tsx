import { useState, useEffect, useRef, useCallback, memo } from 'react';
import { select } from 'd3-selection';
import type { GeoProjection } from 'd3-geo';
import { createMapProjection, gridWorldExtent, gridWorldCenter, coverScale } from './mapExtent';
import { zoom as d3Zoom, zoomIdentity } from 'd3-zoom';
import type { ZoomTransform } from 'd3-zoom';
import { tile as d3tile } from 'd3-tile';
import type { SiteMarker } from '../windMapTypes';
import { toMelbourneDate } from '@/utils/closureStatus';
import { tileCoordsFor, prefetchTile } from './terrainTiles';
import { RADAR_MAX_Z, radarTileUrl, recolourRadarTile } from './radarTiles';
import { ESRI_WORLD_IMAGERY_URL, ESRI_PLACE_LABELS_URL, ESRI_TRANSPORTATION_URL, esriTileUrl } from '@/lib/esriTiles';
import { OPENTOPOMAP_MAX_Z, topoTileUrl } from '@/lib/topoTiles';

/** Slate wash over the base map while the rain radar is shown. */
const RADAR_BASE_DIM = 'rgba(40, 50, 64, 0.18)';
import type { LiveStation } from '../../../shared/stations';
import { drawStationMarkers, hitTestStation } from './stationMarkerRenderer';
import type { StationBox } from './stationMarkerRenderer';

// Bumped from 200 to hold several radar frames (each ~a dozen tiles) alongside
// the basemap + label tiles during a radar loop without thrashing the FIFO.
// 600: high-DPI satellite draws four next-zoom tiles per on-screen tile.
const TILE_CACHE_MAX = 600;

type TileResult = ReturnType<ReturnType<typeof d3tile>>;

// Satellite (Esri World Imagery) is drawn from z17 tiles and scaled up past it:
// rural Victoria returns grey "Map data not yet available" tiles above ~z18,
// and the map zooms to z20. The place labels are text, so they go a bit further.
const SATELLITE_MAX_Z = 17;
const SATELLITE_LABELS_MAX_Z = 19;
/** Opacity of the Esri roads layer over satellite imagery. */
const SATELLITE_ROADS_ALPHA = 0.8;

/** Where on an ancestor tile (at most maxZ) an on-screen tile at z/x/y sits, in
 *  256 px tile units. At z <= maxZ this is the tile itself, full size. */
function ancestorTile(z: number, x: number, y: number, maxZ: number) {
  const az = Math.min(z, maxZ);
  const dz = z - az;
  const ax = x >> dz;
  const ay = y >> dz;
  const sub = Math.max(1, 256 >> dz);
  return { az, ax, ay, sub, sx: (x - (ax << dz)) * sub, sy: (y - (ay << dz)) * sub };
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** 'map' = CARTO light (default), 'topo' = OpenTopoMap, 'satellite' = Esri imagery. */
export type BaseMap = 'map' | 'topo' | 'satellite';

export interface MapRenderContext {
  ctx: CanvasRenderingContext2D;
  /** Transform in force for this frame. */
  transform: ZoomTransform;
  /** Live transform ref, for renderers that schedule throttled rebuilds. */
  transformRef: React.MutableRefObject<ZoomTransform>;
  projection: GeoProjection;
  width: number;
  height: number;
  /** Melbourne date string, refreshed once a minute outside the loop. */
  todayStr: string;
}

/**
 * One drawable layer. `create` allocates size-dependent resources (rasters,
 * particle pools); it is called on mount and again whenever the canvas
 * resizes. `dispose` must clear any pending timers held by those resources.
 */
export interface MapLayer<R = void> {
  // NOTE: declare these with METHOD syntax, not property-arrow syntax, so that
  // MapLayer<SpeedOverlayState> stays assignable to MapLayer<any> under
  // strictFunctionTypes (method params are checked bivariantly).
  create?(width: number, height: number): R;
  dispose?(resources: R): void;
  draw(c: MapRenderContext, resources: R): void;
}

export interface MapPin { x: number; y: number; }

export type FitBounds = (
  box: { latMin: number; latMax: number; lonMin: number; lonMax: number },
  pad: { top: number; right: number; bottom: number; left: number },
) => void;

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface MapCanvasProps {
  /** Geographic extent: bounds panning, and drives the fit-to-view zoom. */
  bounds: { lonMin: number; lonMax: number; latMin: number; latMax: number };
  /** Centre used when there are 0 or 1 site markers. */
  siteLat: number;
  siteLon: number;
  /** Zoom level for that single-site view. */
  singleSiteZoom: number;
  siteMarkers?: SiteMarker[];
  savedCenterLat?: number;
  savedCenterLon?: number;
  savedZoom?: number;
  /** Zoom scale k used when savedZoom is absent (wind map's remembered k). */
  fallbackZoomK?: number;
  sizeKey?: number;
  /** Drawn in order, after the basemap. Memoise this in the consumer — its
   *  identity is a dependency of the setup effect. */
  layers: MapLayer<any>[];
  onTransformChange?: (lat: number, lon: number, zoomLevel: number) => void;
  onZoomChange?: (k: number) => void;
  onSiteClick?: (site: SiteMarker, screenX: number, screenY: number) => void;
  /** When true a marker hit returns early and does NOT pin (thermal). When
   *  false the pin is set first and the hit-test runs after (wind). */
  markerHitSuppressesPin?: boolean;
  onPinChange?: (pin: MapPin) => void;
  /** MapCanvas fills this with a function that clears the pinned crosshair, so a
   *  consumer's own "dismiss" affordance (e.g. an ✕ on the readout box) can drop
   *  the pin — otherwise the pin persists and the readout keeps repainting. */
  clearPinRef?: React.MutableRefObject<(() => void) | null>;
  /** MapCanvas fills this with a function that drops the pin at a geographic point
   *  (lat, lon), projecting through the live transform and firing onPinChange — so a
   *  consumer can carry a tapped point across a canvas swap without a re-tap. */
  setPinGeoRef?: React.MutableRefObject<((lat: number, lon: number) => boolean) | null>;
  /** Filled in by MapCanvas so consumers can invert screen coords themselves. */
  projectionRef?: React.MutableRefObject<GeoProjection | null>;
  transformRef?: React.MutableRefObject<ZoomTransform>;
  /** When set, every tap is offered here first as (lat, lon); returning true
   *  consumes it (no pin, no site/station hit). Used by the flight planner. */
  mapTapRef?: React.MutableRefObject<((lat: number, lon: number) => boolean) | null>;
  /** MapCanvas fills this with a function that fits a lat/lon box into the view,
   *  leaving `pad` screen px clear on each side (e.g. under a panel). */
  fitBoundsRef?: React.MutableRefObject<FitBounds | null>;
  containerClassName: string;
  hoverCrosshairClassName: string;
  /** CSS colour for the pinned reticle. A colour, not a class, because the
   *  reticle is an SVG drawn twice (dark halo under, colour over). */
  pinnedCrosshairColor: string;
  /** Live 0–1 "base map detail" intensity. When > 0, the basemap is re-composited
   *  over the overlay with `multiply` blending so roads/rivers/borders darken back
   *  in without washing out the heat/speed colours. Held in a ref so the slider
   *  drives the running frame loop without a React re-render. */
  basemapIntensityRef?: React.MutableRefObject<number>;
  /** Live toggle for town/place-name labels. When true, CARTO's transparent
   *  `light_only_labels` tiles are drawn *on top* of the overlay so names stay
   *  readable above the heat/speed colours. Held in a ref, same rationale. */
  showLabelsRef?: React.MutableRefObject<boolean>;
  /** Live base map: CARTO light (default) or Esri satellite imagery. Read in
   *  the frame loop, so switching never remounts the map. */
  baseMapRef?: React.MutableRefObject<BaseMap>;
  /** Live on/off for the RainViewer rain-radar overlay. Refs so the radar loop
   *  and opacity slider drive the frame loop without re-rendering the map. */
  radarEnabledRef?: React.MutableRefObject<boolean>;
  /** Live 0–1 radar opacity. */
  radarOpacityRef?: React.MutableRefObject<number>;
  /** The frame to draw this instant: tile host + `/v2/radar/…` path, or null when
   *  radar is off / not yet loaded. Updated by the host as the loop advances. */
  radarFrameRef?: React.MutableRefObject<{ host: string; path: string } | null>;
  /** Live stations to draw; null or [] = overlay off. */
  stationsRef?: React.MutableRefObject<LiveStation[] | null>;
  /** 'kt' | 'mph' | 'kph' for the box labels. */
  speedUnitRef?: React.MutableRefObject<'kt' | 'mph' | 'kph'>;
  /** Highlighted station id. */
  selectedStationIdRef?: React.MutableRefObject<string | null>;
  /** True when the map time isn't "now": draw faded. */
  stationsFadedRef?: React.MutableRefObject<boolean>;
  /** Tap on a station box. When it fires, the map does NOT drop its tapped-point pin. */
  onStationClick?: (station: LiveStation) => void;
}

// ---------------------------------------------------------------------------
// Pinned reticle
// ---------------------------------------------------------------------------

/**
 * The pinned marker is a reticle, not a small cross.
 *
 * Two things it has to survive: a pale grey basemap under a warm heat ramp on
 * the thermal map, and a near-black one on the wind map. A single flat stroke
 * disappears into one or the other, so every stroke is painted twice — a dark
 * halo underneath, the colour over it — which reads on both.
 *
 * The centre is deliberately left open. The point the legend is reporting sits
 * exactly there, so filling it in would hide the pixel the user is asking about.
 * The arms stop short of the middle, a ring marks the spot, and the dot inside
 * it is drawn with a 1-px outline rather than the 4-px halo the rest gets —
 * haloed at full width its dark edge spans the whole ring and closes the gap
 * back up, which is the one thing this shape exists to avoid.
 */
const RETICLE = {
  /** Half the SVG box. Arms reach armOuter, so this must exceed it. */
  half: 24,
  /** Arms run from the edge of the gap out to here. */
  armOuter: 23,
  /** Where the arms start. Sits clear of the ring so the two read as separate. */
  gap: 13,
  ring: 7,
  dot: 1.5,
  stroke: 2,
  halo: 4,
  haloColor: 'rgba(0,0,0,0.55)',
};

function PinnedReticle({ x, y, color }: { x: number; y: number; color: string }) {
  const { half, armOuter, gap, ring, dot, stroke, halo, haloColor } = RETICLE;
  const size = half * 2;
  // One arm per side, drawn from the gap outwards.
  const arms = [
    [half, half - gap, half, half - armOuter],
    [half, half + gap, half, half + armOuter],
    [half - gap, half, half - armOuter, half],
    [half + gap, half, half + armOuter, half],
  ];

  const paint = (strokeColor: string, width: number) => (
    <g stroke={strokeColor} strokeWidth={width} strokeLinecap="round" fill="none">
      {arms.map(([x1, y1, x2, y2], i) => (
        <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} />
      ))}
      <circle cx={half} cy={half} r={ring} />
    </g>
  );

  return (
    <svg
      className="absolute pointer-events-none"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      style={{ left: x - half, top: y - half }}
    >
      {paint(haloColor, halo)}
      {paint(color, stroke)}
      <circle cx={half} cy={half} r={dot} fill={color} stroke={haloColor} strokeWidth={1} />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const MapCanvas = memo(function MapCanvas({
  bounds,
  siteLat,
  siteLon,
  singleSiteZoom,
  siteMarkers,
  savedCenterLat,
  savedCenterLon,
  savedZoom,
  fallbackZoomK,
  sizeKey,
  layers,
  onTransformChange,
  onZoomChange,
  onSiteClick,
  markerHitSuppressesPin,
  onPinChange,
  clearPinRef,
  setPinGeoRef,
  projectionRef: projectionRefProp,
  transformRef: transformRefProp,
  mapTapRef,
  fitBoundsRef,
  containerClassName,
  hoverCrosshairClassName,
  pinnedCrosshairColor,
  basemapIntensityRef,
  showLabelsRef,
  baseMapRef,
  radarEnabledRef,
  radarOpacityRef,
  radarFrameRef,
  stationsRef,
  speedUnitRef,
  selectedStationIdRef,
  stationsFadedRef,
  onStationClick,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [crosshair, setCrosshair] = useState<{ x: number; y: number } | null>(null);
  const [pinnedCrosshair, setPinnedCrosshair] = useState<{ x: number; y: number } | null>(null);

  // Expose a pin-clear to consumers (e.g. the ✕ on the thermal readout box).
  useEffect(() => {
    if (!clearPinRef) return;
    clearPinRef.current = () => setPinnedCrosshair(null);
    return () => { clearPinRef.current = null; };
  }, [clearPinRef]);

  // Always call useRef — pick the prop version if provided, otherwise use the
  // internal fallback. This keeps the hook call count stable.
  const internalProjectionRef = useRef<GeoProjection | null>(null);
  const internalTransformRef = useRef<ZoomTransform>(zoomIdentity);
  const projectionRef = projectionRefProp ?? internalProjectionRef;
  const transformRef = transformRefProp ?? internalTransformRef;

  // Expose a "drop pin at this geo point" to consumers, so a tapped point can be
  // carried across a Wind↔Thermal canvas swap without re-tapping. Projects the
  // lat/lon through the live transform, sets the visual reticle, and fires
  // onPinChange so the readout layer samples there. Returns false if the
  // projection isn't ready yet (the caller retries on the next frame).
  useEffect(() => {
    if (!setPinGeoRef) return;
    setPinGeoRef.current = (lat: number, lon: number) => {
      const proj = projectionRef.current;
      const t = transformRef.current;
      if (!proj) return false;
      const p = proj([lon, lat]);
      if (!p) return false;
      const [x, y] = t.apply(p);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
      setPinnedCrosshair({ x, y });
      onPinChange?.({ x, y });
      return true;
    };
    return () => { setPinGeoRef.current = null; };
  }, [setPinGeoRef, onPinChange, projectionRef, transformRef]);

  const siteMarkersRef = useRef(siteMarkers);
  siteMarkersRef.current = siteMarkers;

  // Station overlay: boxes drawn last frame (for tap hit-testing) and the click
  // callback, both held in refs so neither re-runs the setup effect.
  const stationBoxesRef = useRef<StationBox[]>([]);
  const onStationClickRef = useRef(onStationClick);
  onStationClickRef.current = onStationClick;

  const initialTransformApplied = useRef(false);
  const canvasSizeRef = useRef({ width: 0, height: 0 });

  useEffect(() => {
    if (!containerRef.current || !canvasRef.current) return;
    const width = containerRef.current.clientWidth;
    const height = containerRef.current.clientHeight;
    canvasSizeRef.current = { width, height };
    canvasRef.current.width = width;
    canvasRef.current.height = height;
    initialTransformApplied.current = false;
    transformRef.current = zoomIdentity;
  }, [sizeKey]);

  useEffect(() => {
    if (!containerRef.current || !canvasRef.current) return;

    const { width, height } = canvasSizeRef.current;
    if (width === 0 || height === 0) return;

    const projection = createMapProjection();
    projectionRef.current = projection;

    // The grid rectangle in projected world coordinates. Computed before the
    // initial transform because minK bounds that transform too — see clampK.
    // coverScale is COVER, not contain, so the user can never zoom out past the
    // edge of the data; the reasoning is documented in mapExtent.ts and pinned
    // by mapExtent.test.mjs.
    const { tl: gridTL, br: gridBR, extW, extH } = gridWorldExtent(projection, bounds);
    const maxK = 256 * Math.pow(2, 20);

    // A pathologically small rectangle could want a cover scale above the zoom
    // ceiling, which would invert scaleExtent and throw. Cap it; the map is then
    // zoomed as far in as it goes, which is the closest honest approximation.
    const floorK = (w: number, h: number) => Math.min(coverScale(extW, extH, w, h), maxK);

    // Not const: the floor depends on the viewport, which changes without
    // remounting (phone rotation, window resize, expanding to fullscreen). The
    // ResizeObserver below recomputes it — otherwise the floor stays pinned to
    // whatever size the map happened to mount at.
    let minK = floorK(width, height);

    // d3-zoom clamps to scaleExtent on the first gesture, so an initial k outside
    // [minK, maxK] shows up as a jump the moment the user touches the map. Clamp
    // every initial transform through the same range instead.
    const clampK = (k: number) => Math.min(maxK, Math.max(minK, k));

    let initialTransform: ReturnType<typeof zoomIdentity.translate>;
    const markers = siteMarkersRef.current;
    if (markers && markers.length > 1) {
      const savedK = savedZoom ? 256 * Math.pow(2, savedZoom) : fallbackZoomK;

      // With no admin-configured default, open zoomed out as far as the data
      // allows, centred in world space rather than on the mid-latitude — see
      // gridWorldCenter.
      const useK = clampK(savedK || minK);
      const gridCenter = gridWorldCenter(projection, bounds);
      const centerPt =
        savedCenterLon != null && savedCenterLat != null
          ? projection([savedCenterLon, savedCenterLat])!
          : gridCenter;
      initialTransform = zoomIdentity
        .translate(width / 2 - centerPt[0] * useK, height / 2 - centerPt[1] * useK)
        .scale(useK);
    } else {
      const initialK = clampK(256 * Math.pow(2, singleSiteZoom));
      const sitePixel = projection([siteLon, siteLat])!;
      initialTransform = zoomIdentity
        .translate(width / 2 - sitePixel[0] * initialK, height / 2 - sitePixel[1] * initialK)
        .scale(initialK);
    }

    if (!initialTransformApplied.current) {
      transformRef.current = initialTransform;
      initialTransformApplied.current = true;
    }

    const tileCache = new Map<string, HTMLImageElement>();
    const loadTile = (key: string, url: string): HTMLImageElement | null => {
      if (tileCache.has(key)) return tileCache.get(key)!;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onerror = () => tileCache.delete(key);
      img.src = url;
      if (tileCache.size >= TILE_CACHE_MAX) {
        tileCache.delete(tileCache.keys().next().value!);
      }
      tileCache.set(key, img);
      return null;
    };

    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Allocate layer resources
    let layerResources: any[] = layers.map(l => l.create?.(width, height));

    // Prefetch the 3×3 block of z12 terrain tiles around the current map centre
    // so that the next user tap usually hits the local fast path in elevationPoint.ts.
    // One z12 tile ≈ 9.6 × 7.5 km, so a 3×3 block covers ~29 × 22 km — more than
    // any site-level view shows.  9 tiles × ~20 KB ≈ 180 KB per pan/zoom settle.
    let prefetchTimer: ReturnType<typeof setTimeout> | null = null;
    const schedulePrefetch = () => {
      if (prefetchTimer !== null) clearTimeout(prefetchTimer);
      prefetchTimer = setTimeout(() => {
        prefetchTimer = null;
        const proj = projectionRef.current;
        const t = transformRef.current;
        const { width: cw, height: ch } = canvasSizeRef.current;
        if (!proj || cw === 0 || ch === 0) return;
        const screen = t.invert([cw / 2, ch / 2]);
        const geo = proj.invert!(screen);
        if (!geo) return;
        const [lon, lat] = geo;
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;
        const { x: cx, y: cy } = tileCoordsFor(lon, lat);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            void prefetchTile(cx + dx, cy + dy);
          }
        }
      }, 300);
    };

    const zoom = d3Zoom<HTMLDivElement, unknown>()
      .scaleExtent([minK, maxK])
      .translateExtent([[gridTL[0], gridTL[1]], [gridBR[0], gridBR[1]]])
      .on('zoom', (event) => {
        const t = event.transform;
        transformRef.current = t;
        onZoomChange?.(t.k);

        if (onTransformChange) {
          const { width: cw, height: ch } = canvasSizeRef.current;
          const inverted = projection.invert!([(cw / 2 - t.x) / t.k, (ch / 2 - t.y) / t.k]);
          if (inverted) {
            onTransformChange(inverted[1], inverted[0], Math.log2(t.k / 256));
          }
        }
        schedulePrefetch();
      });

    const d3Container = select(containerRef.current);
    d3Container.call(zoom as Parameters<typeof d3Container.call>[0]);
    d3Container.call((zoom as Parameters<typeof d3Container.call>[0]).transform, transformRef.current);
    if (fitBoundsRef) {
      fitBoundsRef.current = (box, pad) => {
        const a = projection([box.lonMin, box.latMax]), b = projection([box.lonMax, box.latMin]);
        if (!a || !b) return;
        const { width: cw, height: ch } = canvasSizeRef.current;
        const aw = Math.max(40, cw - pad.left - pad.right), ah = Math.max(40, ch - pad.top - pad.bottom);
        const dx = Math.max(1e-9, Math.abs(b[0] - a[0])), dy = Math.max(1e-9, Math.abs(b[1] - a[1]));
        const k = Math.min(maxK, Math.max(minK, Math.min(aw / dx, ah / dy)));
        const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2;
        const t = zoomIdentity.translate(pad.left + aw / 2 - mx * k, pad.top + ah / 2 - my * k).scale(k);
        d3Container.call((zoom as Parameters<typeof d3Container.call>[0]).transform, t);
      };
    }

    // Warm the initial view immediately (debounce fires after 300 ms so it
    // doesn't race the first render frame).
    schedulePrefetch();

    // todayStr refreshed every minute — computed once outside the render loop
    let todayStr = toMelbourneDate(new Date());
    const todayInterval = setInterval(() => {
      todayStr = toMelbourneDate(new Date());
    }, 60_000);

    // d3tile result cached until transform or canvas size changes
    let lastTileKey = '';
    let lastTiles: TileResult | null = null;

    const resizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        const { width: w, height: h } = entry.contentRect;
        if (w > 0 && h > 0 && canvasRef.current) {
          // Guard: only reset canvas (which clears context state) when dimensions actually change (#3).
          if (w !== canvasSizeRef.current.width || h !== canvasSizeRef.current.height) {
            canvasSizeRef.current = { width: w, height: h };
            canvasRef.current.width = w;
            canvasRef.current.height = h;
            // Dispose old layer resources and reallocate for new dimensions.
            layerResources.forEach((r, i) => layers[i].dispose?.(r));
            layerResources = layers.map(l => l.create?.(w, h));

            // Re-fit the zoom floor to the new viewport. Growing the map lowers
            // the floor; shrinking it raises the floor above the current scale,
            // so the existing transform has to be pushed back through d3 rather
            // than left behind — d3 only re-applies scaleExtent on the next
            // gesture, which would show up as a jump on first touch.
            minK = floorK(w, h);
            zoom.scaleExtent([minK, maxK]);
            if (transformRef.current.k < minK) {
              const center = gridWorldCenter(projection, bounds);
              d3Container.call(
                (zoom as Parameters<typeof d3Container.call>[0]).transform,
                zoomIdentity
                  .translate(w / 2 - center[0] * minK, h / 2 - center[1] * minK)
                  .scale(minK),
              );
            }
          }
        }
      }
    });
    if (containerRef.current) resizeObserver.observe(containerRef.current);

    let animationFrameId: number;

    const render = () => {
      const currentTransform = transformRef.current;
      const { width: w, height: h } = canvasSizeRef.current;
      if (w === 0 || h === 0) {
        animationFrameId = requestAnimationFrame(render);
        return;
      }

      const tileKey = `${w}|${h}|${currentTransform.k.toFixed(1)}|${currentTransform.x.toFixed(1)}|${currentTransform.y.toFixed(1)}`;
      if (tileKey !== lastTileKey || !lastTiles) {
        const tileLayout = d3tile()
          .size([w, h])
          .scale(currentTransform.k)
          .translate([currentTransform.x, currentTransform.y]);
        lastTiles = tileLayout();
        lastTileKey = tileKey;
      }
      const tiles = lastTiles;

      const dpr = window.devicePixelRatio || 1;

      ctx.fillStyle = '#e8e8e8';
      ctx.fillRect(0, 0, w, h);

      const basemapIntensity = basemapIntensityRef?.current ?? 0;
      // Collected during this first pass so the "base map detail" slider can
      // re-draw the same tiles with `multiply` after the overlay (see below).
      // sx/sy/sw = the source crop in image pixels (the whole tile, except for
      // satellite scaled up past SATELLITE_MAX_Z).
      const drawnTiles: { img: HTMLImageElement; sx: number; sy: number; sw: number; x: number; y: number; s: number }[] = [];
      const satellite = baseMapRef?.current === 'satellite';
      const topo = baseMapRef?.current === 'topo';

      for (const d of tiles) {
        const x = (d[0] + tiles.translate[0]) * tiles.scale;
        const y = (d[1] + tiles.translate[1]) * tiles.scale;
        let img: HTMLImageElement | null;
        let sx = 0, sy = 0, sw = 256;
        if (satellite) {
          // Satellite is drawn here and kept out of the multiply re-pass below:
          // multiplying a photo by itself squares its brightness (dark forest goes
          // black) and double-darkens the 1 px tile overlaps into a visible grid.
          // Tiles overlap by 1 px: on dark imagery the sub-pixel gaps between
          // tiles would show the light canvas background as thin lines.
          const a = ancestorTile(d[2], d[0], d[1], SATELLITE_MAX_Z);
          const pimg = loadTile(`S${a.az}/${a.ax}/${a.ay}`, esriTileUrl(ESRI_WORLD_IMAGERY_URL, a.az, a.ax, a.ay));
          if (pimg && pimg.complete && pimg.naturalWidth > 0) {
            const k = pimg.naturalWidth / 256;
            ctx.drawImage(pimg, a.sx * k, a.sy * k, a.sub * k, a.sub * k, x, y, tiles.scale + 1, tiles.scale + 1);
          }
          // High-DPI screens: overlay the four next-zoom tiles so each photo pixel
          // isn't stretched 2-3x (Esri has no @2x imagery). The tile above stays
          // underneath as the fallback while they load.
          if (dpr > 1 && d[2] < SATELLITE_MAX_Z) {
            const z1 = d[2] + 1, half = tiles.scale / 2;
            for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
              const cx = d[0] * 2 + i, cy = d[1] * 2 + j;
              const cimg = loadTile(`S${z1}/${cx}/${cy}`, esriTileUrl(ESRI_WORLD_IMAGERY_URL, z1, cx, cy));
              if (cimg && cimg.complete && cimg.naturalWidth > 0) {
                ctx.drawImage(cimg, x + i * half, y + j * half, half + 1, half + 1);
              }
            }
          }
          continue;
        } else if (topo) {
          const a = ancestorTile(d[2], d[0], d[1], OPENTOPOMAP_MAX_Z);
          img = loadTile(`T${a.az}/${a.ax}/${a.ay}`, topoTileUrl(a.az, a.ax, a.ay));
          sx = a.sx; sy = a.sy; sw = a.sub;
        } else {
          const tileKey2 = `${d[2]}/${d[0]}/${d[1]}`;
          img = loadTile(tileKey2, `https://basemaps.cartocdn.com/rastertiles/light_nolabels/${tileKey2}${dpr > 1 ? '@2x' : ''}.png?key=${import.meta.env.VITE_CARTO_API_KEY}`);
        }
        if (img && img.complete && img.naturalWidth > 0) {
          const k = img.naturalWidth / 256; // CARTO @2x tiles are 512 px
          const t = { img, sx: sx * k, sy: sy * k, sw: sw * k, x, y, s: tiles.scale };
          ctx.drawImage(img, t.sx, t.sy, t.sw, t.sw, x, y, t.s, t.s);
          // Re-pass is for CARTO's faint lines only: on topo it darkens and
          // muddies an already high-contrast map (Jon preferred it off, 10 Dec).
          if (basemapIntensity > 0 && !topo) drawnTiles.push(t);
        }
      }

      const c: MapRenderContext = { ctx, transform: currentTransform, transformRef, projection, width: w, height: h, todayStr };
      for (let i = 0; i < layers.length; i++) layers[i].draw(c, layerResources[i]);

      // Rain-radar overlay (RainViewer). Drawn over the data layers but under the
      // base-map detail re-pass and town labels below, so roads and place names
      // stay legible on top of the rain. Standard web-mercator XYZ tiles, same
      // d3-tile list as the basemap — only the URL differs. The frame to draw is
      // whatever the host's loop has parked in radarFrameRef this instant.
      const radarFrame = radarEnabledRef?.current ? radarFrameRef?.current : null;
      if (radarFrame) {
        // Dim the near-white base a little so rain colour stands out (DECISION-015:
        // darken the base, don't fade the overlay). Radar only; Wind/Thermal unchanged.
        ctx.save();
        ctx.fillStyle = RADAR_BASE_DIM;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
        ctx.save();
        ctx.globalAlpha = radarOpacityRef?.current ?? 0.9;
        for (const d of tiles) {
          const z = d[2];
          // Overzoom above RainViewer's z7 data cap: use the z7 ancestor tile and
          // crop to the sub-region this on-screen tile covers. At z ≤ 7, dz = 0 and
          // this reduces to a plain full-tile draw.
          const az = Math.min(z, RADAR_MAX_Z);
          const dz = z - az;
          const ax = d[0] >> dz;
          const ay = d[1] >> dz;
          const rKey = `R${radarFrame.path}/${az}/${ax}/${ay}`;
          const rUrl = radarTileUrl(radarFrame.host, radarFrame.path, az, ax, ay);
          const rRaw = loadTile(rKey, rUrl);
          // Drawn in our own rain palette (radarTiles.ts), not RainViewer's colours.
          const rImg = rRaw ? recolourRadarTile(rKey, rRaw) : null;
          if (rImg) {
            const x = (d[0] + tiles.translate[0]) * tiles.scale;
            const y = (d[1] + tiles.translate[1]) * tiles.scale;
            const sub = Math.max(1, 256 >> dz);      // source crop size in the ancestor
            const sx = (d[0] - (ax << dz)) * sub;
            const sy = (d[1] - (ay << dz)) * sub;
            ctx.drawImage(rImg, sx, sy, sub, sub, x, y, tiles.scale, tiles.scale);
          }
        }
        ctx.restore();
      }

      // "Base map detail" re-emphasis. The CARTO basemap is near-white with faint
      // grey linework that the translucent heat/speed overlay washes out. Multiply
      // blending leaves the near-white background almost untouched (overlay colour
      // preserved) but darkens the map's own lines back in over the colour — so
      // terrain reads for orientation without dimming the thermal/wind data.
      // Alpha is the slider value; drawn from the same tiles already on screen.
      if (basemapIntensity > 0 && drawnTiles.length) {
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = basemapIntensity;
        for (const t of drawnTiles) ctx.drawImage(t.img, t.sx, t.sy, t.sw, t.sw, t.x, t.y, t.s, t.s);
        ctx.restore();
      }

      // Town/place-name labels, drawn last so they float on top of the overlay
      // (and the multiply pass above) and stay legible over the colours. These are
      // CARTO's transparent `light_only_labels` tiles — text only, ~1 KB each.
      // Satellite: Esri roads + road names over the imagery, always (they're what
      // an LZ or a track is read against), above the overlay like the labels.
      if (satellite) {
        // Faded: Esri's raster roads have fixed, wide lines that otherwise
        // dominate the imagery (Google-style roads would need our own vector roads).
        ctx.save();
        ctx.globalAlpha = SATELLITE_ROADS_ALPHA;
        for (const d of tiles) {
          const a = ancestorTile(d[2], d[0], d[1], SATELLITE_LABELS_MAX_Z);
          const rimg = loadTile(`X${a.az}/${a.ax}/${a.ay}`, esriTileUrl(ESRI_TRANSPORTATION_URL, a.az, a.ax, a.ay));
          if (rimg && rimg.complete && rimg.naturalWidth > 0) {
            const x = (d[0] + tiles.translate[0]) * tiles.scale;
            const y = (d[1] + tiles.translate[1]) * tiles.scale;
            ctx.drawImage(rimg, a.sx, a.sy, a.sub, a.sub, x, y, tiles.scale, tiles.scale);
          }
        }
        ctx.restore();
      }

      // Topo tiles carry their own names, so no separate label pass for them.
      if (showLabelsRef?.current && !topo) {
        for (const d of tiles) {
          if (satellite) {
            // Esri place names + boundaries (light text with halos) over the
            // imagery; CARTO's grey text would be lost on it.
            const a = ancestorTile(d[2], d[0], d[1], SATELLITE_LABELS_MAX_Z);
            const eimg = loadTile(`E${a.az}/${a.ax}/${a.ay}`, esriTileUrl(ESRI_PLACE_LABELS_URL, a.az, a.ax, a.ay));
            if (eimg && eimg.complete && eimg.naturalWidth > 0) {
              const x = (d[0] + tiles.translate[0]) * tiles.scale;
              const y = (d[1] + tiles.translate[1]) * tiles.scale;
              ctx.drawImage(eimg, a.sx, a.sy, a.sub, a.sub, x, y, tiles.scale, tiles.scale);
            }
            continue;
          }
          const lk = `${d[2]}/${d[0]}/${d[1]}`;
          const lurl = `https://basemaps.cartocdn.com/rastertiles/light_only_labels/${lk}${dpr > 1 ? '@2x' : ''}.png?key=${import.meta.env.VITE_CARTO_API_KEY}`;
          const limg = loadTile(`L${lk}`, lurl);
          if (limg && limg.complete && limg.naturalWidth > 0) {
            const x = (d[0] + tiles.translate[0]) * tiles.scale;
            const y = (d[1] + tiles.translate[1]) * tiles.scale;
            ctx.drawImage(limg, x, y, tiles.scale, tiles.scale);
          }
        }
      }

      // Live-station boxes, on top of everything (radar and town labels included).
      const stations = stationsRef?.current;
      if (stations && stations.length) {
        stationBoxesRef.current = drawStationMarkers(
          ctx, stations,
          (lon, lat) => { const pr = projection([lon, lat]); return pr ? currentTransform.apply(pr) : null; },
          {
            unit: speedUnitRef?.current ?? 'kt',
            selectedId: selectedStationIdRef?.current ?? null,
            faded: stationsFadedRef?.current ?? false,
            width: w, height: h,
          },
        );
      } else if (stationBoxesRef.current.length) {
        stationBoxesRef.current = [];
      }

      animationFrameId = requestAnimationFrame(render);
    };

    render();

    return () => {
      cancelAnimationFrame(animationFrameId);
      layerResources.forEach((r, i) => layers[i].dispose?.(r));
      if (prefetchTimer !== null) clearTimeout(prefetchTimer);
      clearInterval(todayInterval);
      resizeObserver.disconnect();
      if (fitBoundsRef) fitBoundsRef.current = null;
    };
  }, [bounds, siteLat, siteLon, singleSiteZoom, savedCenterLat, savedCenterLon, savedZoom, fallbackZoomK, sizeKey, layers, onTransformChange, onZoomChange]);

  const handlePointer = (e: React.PointerEvent) => {
    if (!containerRef.current) return;
    if (e.pointerType === 'touch') return;
    const rect = containerRef.current.getBoundingClientRect();
    setCrosshair({ x: e.clientX - rect.left, y: e.clientY - rect.top });
  };

  const handlePointerLeave = () => {
    setCrosshair(null);
  };

  const handleClick = useCallback((e: React.MouseEvent) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    // A consumer (the flight planner) may take the tap as a geographic point.
    if (mapTapRef?.current && projectionRef.current) {
      const g = projectionRef.current.invert?.(transformRef.current.invert([x, y]));
      if (g && mapTapRef.current(g[1], g[0])) return;
    }

    // Site markers come first: our site stations often sit right on their site,
    // so a station box there must not steal the site tap.
    let hitSite: SiteMarker | null = null;
    if (projectionRef.current && siteMarkersRef.current && onSiteClick) {
      const currentTransform = transformRef.current;
      for (const site of siteMarkersRef.current) {
        const proj = projectionRef.current([site.lon, site.lat]);
        if (!proj) continue;
        const sp = currentTransform.apply(proj);
        const dist = Math.sqrt((sp[0] - x) ** 2 + (sp[1] - y) ** 2);
        if (dist < 12) { hitSite = site; break; }
      }
    }

    // Then station boxes: no pin.
    if (!hitSite && stationBoxesRef.current.length && onStationClickRef.current) {
      const hit = hitTestStation(stationBoxesRef.current, x, y, 6);
      if (hit) { onStationClickRef.current(hit); return; }
    }

    const pin = () => { setPinnedCrosshair({ x, y }); onPinChange?.({ x, y }); };
    if (!markerHitSuppressesPin) pin();
    if (hitSite && onSiteClick) { onSiteClick(hitSite, x, y); return; }
    if (markerHitSuppressesPin) pin();
  }, [onSiteClick, onPinChange, markerHitSuppressesPin, mapTapRef]);

  return (
    <div
      ref={containerRef}
      className={containerClassName}
      onPointerMove={handlePointer}
      onPointerDown={handlePointer}
      onPointerLeave={handlePointerLeave}
      onClick={handleClick}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full pointer-events-none"
      />
      <div className="absolute inset-0 pointer-events-none shadow-[inset_0_0_40px_rgba(0,0,0,0.3)]" />

      {crosshair && (
        <div
          className="absolute pointer-events-none"
          style={{ left: crosshair.x, top: crosshair.y }}
        >
          <div className={`absolute w-6 h-px ${hoverCrosshairClassName} -left-3 top-0`} />
          <div className={`absolute h-6 w-px ${hoverCrosshairClassName} left-0 -top-3`} />
        </div>
      )}

      {pinnedCrosshair && (
        <PinnedReticle
          x={pinnedCrosshair.x}
          y={pinnedCrosshair.y}
          color={pinnedCrosshairColor}
        />
      )}
    </div>
  );
});
