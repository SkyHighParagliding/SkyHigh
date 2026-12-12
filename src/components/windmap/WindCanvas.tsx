import { useState, useEffect, useRef, useMemo, useCallback, memo } from 'react';
import { zoomIdentity } from 'd3-zoom';
import { geoMercator } from 'd3-geo';
import { DEFAULT_ZOOM_SETPOINTS } from '../windMapTypes';
import type { ZoomSetpoints, SiteMarker } from '../windMapTypes';
import { getWindAt } from './windInterpolation';
import type { WindGrid } from './windInterpolation';
import { createParticlePool, updateAndDrawParticles, createSpeedOverlay, maybeRebuildOverlay, drawSpeedOverlay } from './particleRenderer';
import { drawSiteMarkers, drawSingleSiteMarker } from './siteMarkerRenderer';
import { fetchElevationAt } from './elevationPoint';
import { MapCanvas } from './MapCanvas';
import { createZonesLayer, type ZonesToDraw } from './zonesLayer';
import type { LiveStation } from '../../../shared/stations';
import type { MapLayer, MapPin, BaseMap } from './MapCanvas';

interface WindCanvasProps {
  windGrid: WindGrid;
  currentTime: number;
  siteLat: number;
  siteLon: number;
  siteName?: string;
  onZoomChange: (k: number) => void;
  zoomSetpoints?: ZoomSetpoints;
  siteMarkers?: SiteMarker[];
  onSiteClick?: (site: SiteMarker, screenX: number, screenY: number) => void;
  onWindInfoChange?: (info: { speed: number; direction: number; groundAmsl?: number; lat?: number; lon?: number } | null) => void;
  /** Filled with a function that dismisses the pinned wind readout (clears the
   *  pin so the render loop stops repainting it, and emits null). Mirrors the
   *  ThermalCanvas dismiss pattern. */
  dismissRef?: React.MutableRefObject<(() => void) | null>;
  /** A tapped point carried in from another layer (lat/lon). When present on
   *  mount the pin is dropped there so switching Wind↔Thermal doesn't force a
   *  re-tap. A ref (not a prop value) so it can't churn the memoised canvas. */
  initialPinGeoRef?: React.MutableRefObject<{ lat: number; lon: number } | null>;
  sizeKey?: number;
  initialZoomK?: number;
  savedCenterLat?: number;
  savedCenterLon?: number;
  savedZoom?: number;
  onTransformChange?: (lat: number, lon: number, zoomLevel: number) => void;
  siteStatus?: string;
  siteUpcomingClosureDates?: string[];
  /** Live 0–1 "base map detail" intensity, forwarded to MapCanvas. */
  basemapIntensityRef?: React.MutableRefObject<number>;
  /** Live town-name labels toggle, forwarded to MapCanvas. */
  showLabelsRef?: React.MutableRefObject<boolean>;
  /** Live base map choice, forwarded to MapCanvas. */
  baseMapRef?: React.MutableRefObject<BaseMap>;
  /** Rain-radar overlay refs, forwarded to MapCanvas. */
  radarEnabledRef?: React.MutableRefObject<boolean>;
  radarOpacityRef?: React.MutableRefObject<number>;
  radarFrameRef?: React.MutableRefObject<{ host: string; path: string } | null>;
  /** Live-station overlay refs/callback, forwarded to MapCanvas. */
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
  /** Airspace / LZ outlines to draw this frame (see zonesLayer.ts). */
  zonesRef?: React.MutableRefObject<ZonesToDraw>;
  /** Offered every tap first (flight planner); see MapCanvas mapTapRef. */
  mapTapRef?: React.MutableRefObject<((lat: number, lon: number) => boolean) | null>;
  fitBoundsRef?: React.MutableRefObject<import('./MapCanvas').FitBounds | null>;
  /** Live "Map" layer switch: true hides the speed overlay and particles (the
   *  base map, outlines, markers and tap-to-read stay). */
  hideOverlayRef?: React.MutableRefObject<boolean>;
}

export const WindCanvas = memo(function WindCanvas({
  windGrid, currentTime, siteLat, siteLon, siteName,
  onZoomChange, zoomSetpoints = DEFAULT_ZOOM_SETPOINTS,
  siteMarkers, onSiteClick, onWindInfoChange, dismissRef, initialPinGeoRef,
  sizeKey, initialZoomK, savedCenterLat, savedCenterLon, savedZoom,
  onTransformChange, siteStatus, siteUpcomingClosureDates, basemapIntensityRef, showLabelsRef, baseMapRef,
  radarEnabledRef, radarOpacityRef, radarFrameRef,
  stationsRef, speedUnitRef, selectedStationIdRef, stationsFadedRef, onStationClick,
  zonesRef, hideOverlayRef, mapTapRef, fitBoundsRef,
}: WindCanvasProps) {
  const siteMarkersRef = useRef(siteMarkers);
  siteMarkersRef.current = siteMarkers;
  const zoomSetpointsRef = useRef(zoomSetpoints);
  zoomSetpointsRef.current = zoomSetpoints;
  const onWindInfoChangeRef = useRef(onWindInfoChange);
  onWindInfoChangeRef.current = onWindInfoChange;
  // Ground elevation for the pinned point. The readout below re-emits at 10fps,
  // so this is keyed by pin position: the lookup fires once when the pin moves,
  // never once per frame. `value` stays undefined until the request resolves.
  const elevationPinRef = useRef<{ key: string; value?: number } | null>(null);
  const elevationSeqRef = useRef(0);
  // Refs keep siteStatus/siteUpcomingClosureDates live inside the render loop without
  // adding them to the useEffect dependency array (#1).
  const siteStatusRef = useRef(siteStatus);
  siteStatusRef.current = siteStatus;
  const siteUpcomingClosureDatesRef = useRef(siteUpcomingClosureDates);
  siteUpcomingClosureDatesRef.current = siteUpcomingClosureDates;

  const currentTimeRef = useRef(currentTime);
  const projectionRef = useRef<ReturnType<typeof geoMercator> | null>(null);
  const transformRef = useRef(zoomIdentity);

  // pinnedCrosshair as React state to drive the readout layer trigger.
  const [pinnedCrosshair, setPinnedCrosshair] = useState<{ x: number; y: number } | null>(null);
  const pinnedCrosshairRef = useRef(pinnedCrosshair);
  pinnedCrosshairRef.current = pinnedCrosshair;

  // Wind info throttle: update at most 10fps to avoid flooding parent state.
  // Stored in a ref so it persists across the rAF loop without closure re-capture.
  const lastWindInfoUpdateRef = useRef(0);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  const bounds = useMemo(() => {
    const g = windGrid.wideGrid ?? windGrid;
    return { lonMin: g.lonMin, lonMax: g.lonMax, latMin: g.latMin, latMax: g.latMax };
  }, [windGrid]);

  const layers = useMemo((): MapLayer<any>[] => [
    // Layer A: speed overlay (raster heatmap).
    {
      create: (w: number, h: number) => createSpeedOverlay(w, h),
      dispose: (o: ReturnType<typeof createSpeedOverlay>) => {
        if (o.rebuildTimeout) clearTimeout(o.rebuildTimeout);
      },
      draw: (c, o: ReturnType<typeof createSpeedOverlay>) => {
        // Radar on → hide the wind data overlay so the rain reads over the bare
        // basemap ("Map" layer: same, with no rain). Basemap, markers and
        // tap-to-read stay (see layers C/D).
        if (radarEnabledRef?.current || hideOverlayRef?.current) return;
        maybeRebuildOverlay(o, c.transform, c.transformRef, c.projection, currentTimeRef, windGrid);
        drawSpeedOverlay(c.ctx, o, c.transform);
      },
    },
    // Layer B: particle trails.
    {
      create: (w: number, h: number) => createParticlePool(w, h),
      draw: (c, p: ReturnType<typeof createParticlePool>) => {
        if (radarEnabledRef?.current || hideOverlayRef?.current) return;
        updateAndDrawParticles(c.ctx, p, c.width, c.height, c.transform, c.projection, currentTimeRef.current, windGrid, zoomSetpointsRef.current);
      },
    },
    // Airspace + LZ outlines (shared with the thermal map), under the markers.
    createZonesLayer(zonesRef),
    // Layer C: site markers.
    {
      draw: (c) => {
        const markersLocal = siteMarkersRef.current;
        const light = baseMapRef?.current !== 'satellite';
        if (markersLocal && markersLocal.length > 0) {
          drawSiteMarkers(c.ctx, markersLocal, c.transform, c.projection, c.todayStr, light);
        } else {
          drawSingleSiteMarker(c.ctx, c.transform, c.projection, siteLon, siteLat, c.todayStr, siteName, siteStatusRef.current, siteUpcomingClosureDatesRef.current, light);
        }
      },
    },
    // Layer D: wind info readout — throttled to 10fps.
    {
      draw: (c) => {
        // lastWindInfoUpdate lives in a ref so it survives re-renders without
        // resetting mid-frame (matching the original per-effect-closure behaviour).
        const now = performance.now();
        if (pinnedCrosshairRef.current && now - lastWindInfoUpdateRef.current > 100) {
          lastWindInfoUpdateRef.current = now;
          const crosshair = pinnedCrosshairRef.current;
          const inverted = c.transform.invert([crosshair.x, crosshair.y]);
          const geo = c.projection.invert!(inverted);
          if (geo) {
            const wind = getWindAt(geo[0], geo[1], currentTimeRef.current, windGrid);
            if (wind) {
              const speedMs = Math.sqrt(wind[0] ** 2 + wind[1] ** 2);
              let dir = (Math.atan2(-wind[0], -wind[1]) * 180) / Math.PI;
              if (dir < 0) dir += 360;

              // Dispatch one elevation lookup per pin position. Recording the key
              // before the request resolves is what stops the render loop from
              // firing a duplicate on every subsequent frame.
              const pinKey = `${geo[0].toFixed(4)},${geo[1].toFixed(4)}`;
              if (elevationPinRef.current?.key !== pinKey) {
                elevationPinRef.current = { key: pinKey };
                const seq = ++elevationSeqRef.current;
                fetchElevationAt(geo[0], geo[1]).then(metres => {
                  // Ignore a superseded lookup so the pin can't show another point's ground.
                  if (seq !== elevationSeqRef.current || metres === null) return;
                  elevationPinRef.current = { key: pinKey, value: metres };
                });
              }

              onWindInfoChangeRef.current?.({
                speed: speedMs * 1.94384,
                direction: dir,
                groundAmsl: elevationPinRef.current?.value,
                lat: geo[1],
                lon: geo[0],
              });
            } else {
              onWindInfoChangeRef.current?.(null);
            }
          }
        }
      },
    },
  ], [windGrid, siteLat, siteLon, siteName]);

  const handlePinChange = useCallback((pin: MapPin) => {
    setPinnedCrosshair(pin);
  }, []);

  // MapCanvas fills this with its pin-clear; the dismiss below chains all three
  // pieces of pin state: the pinned crosshair state (stops the readout layer
  // firing), the parent readout (emit null), and the visual crosshair.
  const mapClearPinRef = useRef<(() => void) | null>(null);
  if (dismissRef) {
    dismissRef.current = () => {
      setPinnedCrosshair(null);
      onWindInfoChangeRef.current?.(null);
      mapClearPinRef.current?.();
    };
  }

  // Carry a tapped point in from another layer: once on mount, drop the pin at
  // the geo point the previous layer was reading. Retried via rAF because the
  // projection isn't ready on the very first commit (MapCanvas builds it in its
  // own mount effect). Fires once, so a later tap/pan is never overridden.
  const mapSetPinGeoRef = useRef<((lat: number, lon: number) => boolean) | null>(null);
  useEffect(() => {
    const geo = initialPinGeoRef?.current;
    if (!geo) return;
    let raf = 0;
    const trySeed = () => {
      if (mapSetPinGeoRef.current?.(geo.lat, geo.lon)) return;
      raf = requestAnimationFrame(trySeed);
    };
    raf = requestAnimationFrame(trySeed);
    return () => cancelAnimationFrame(raf);
  }, [initialPinGeoRef]);

  return (
    <MapCanvas
      bounds={bounds}
      siteLat={siteLat}
      siteLon={siteLon}
      singleSiteZoom={9}
      fallbackZoomK={initialZoomK}
      siteMarkers={siteMarkers}
      savedCenterLat={savedCenterLat}
      savedCenterLon={savedCenterLon}
      savedZoom={savedZoom}
      sizeKey={sizeKey}
      layers={layers}
      onTransformChange={onTransformChange}
      onZoomChange={onZoomChange}
      onSiteClick={onSiteClick}
      markerHitSuppressesPin={false}
      onPinChange={handlePinChange}
      mapTapRef={mapTapRef}
      fitBoundsRef={fitBoundsRef}
      clearPinRef={mapClearPinRef}
      setPinGeoRef={mapSetPinGeoRef}
      projectionRef={projectionRef}
      transformRef={transformRef}
      containerClassName="relative w-full h-full bg-black cursor-crosshair touch-none overflow-hidden"
      hoverCrosshairClassName="bg-white/40"
      pinnedCrosshairColor="rgb(56, 189, 248)"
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
      onStationClick={onStationClick}
    />
  );
});
