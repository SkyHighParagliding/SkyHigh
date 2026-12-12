import { useEffect, useRef, useMemo, useCallback, memo } from 'react';
import { zoomIdentity } from 'd3-zoom';
import { geoMercator } from 'd3-geo';
import type { SiteMarker, ZoomSetpoints } from '../windMapTypes';
import { DEFAULT_ZOOM_SETPOINTS } from '../windMapTypes';
import { getThermalAt } from './thermalInterpolation';
import type { ThermalGrid } from './thermalInterpolation';
import type { WindGrid } from './windInterpolation';
import { fetchElevationAt } from './elevationPoint';
import { createThermalOverlay, maybeRebuildThermalOverlay, drawThermalOverlay, DEFAULT_THERMAL_TUNING } from './thermalRenderer';
import type { ThermalTuning } from './thermalRenderer';
import { useSettings } from '@/contexts/SettingsContext';
import { createCumulusField, rebuildCumulusField, drawCumulusField } from './cumulusField';
import { createParticlePool, updateAndDrawParticles } from './particleRenderer';
import { drawSiteMarkers } from './siteMarkerRenderer';
import { createZonesLayer, type ZonesToDraw } from './zonesLayer';
import { MapCanvas } from './MapCanvas';
import type { LiveStation } from '../../../shared/stations';
import type { MapLayer, MapPin, BaseMap } from './MapCanvas';

/**
 * The wind map draws white trails over a black basemap. The thermal map's
 * basemap is pale grey and its ramp runs through warm oranges, so white
 * vanishes. A dark near-navy reads against both extremes, and the reduced
 * opacity keeps the flow legible without competing with the heat field the
 * pilot is actually there to read.
 */
const THERMAL_WIND_TRAIL_STYLE = { rgb: '15, 23, 42', opacityScale: 0.55 };

interface ThermalCanvasProps {
  thermalGrid: ThermalGrid;
  currentTime: number;
  siteLat: number;
  siteLon: number;
  siteMarkers?: SiteMarker[];
  onSiteClick?: (site: SiteMarker, screenX: number, screenY: number) => void;
  onThermalInfoChange?: (info: { cape: number; blh: number; wstar?: number; ccl?: number; cloud?: number; cloudLow?: number; precip?: number; weatherCode?: number; groundAmsl?: number; lat?: number; lon?: number } | null) => void;
  /** Filled with a function that dismisses the tapped-point readout (clears the
   *  pin so the render loop stops repainting it, and emits null). */
  dismissRef?: React.MutableRefObject<(() => void) | null>;
  /** A tapped point carried in from another layer (lat/lon). When present on
   *  mount the pin is dropped there so switching Wind↔Thermal doesn't force a
   *  re-tap. A ref (not a prop value) so it can't churn the memoised canvas. */
  initialPinGeoRef?: React.MutableRefObject<{ lat: number; lon: number } | null>;
  /** Airspace / LZ outlines to draw this frame (see zonesLayer.ts). */
  zonesRef?: React.MutableRefObject<ZonesToDraw>;
  /** Offered every tap first (flight planner); see MapCanvas mapTapRef. */
  mapTapRef?: React.MutableRefObject<((lat: number, lon: number) => boolean) | null>;
  fitBoundsRef?: React.MutableRefObject<import('./MapCanvas').FitBounds | null>;
  /** Live "Map" layer switch: true hides the thermal overlay, cumulus and wind
   *  trails (the base map, outlines, markers and tap-to-read stay). */
  hideOverlayRef?: React.MutableRefObject<boolean>;
  sizeKey?: number;
  savedCenterLat?: number;
  savedCenterLon?: number;
  savedZoom?: number;
  onTransformChange?: (lat: number, lon: number, zoomLevel: number) => void;
  /** Optional wind grid. When combined with showWind, overlays wind flow lines. Off by default. */
  windGrid?: WindGrid;
  /** When true and windGrid is provided, renders wind particle trails on the thermal map. */
  showWind?: boolean;
  /**
   * Particle density/speed curve for the wind overlay. Must be the curve the
   * wind map is using, or the same wind reads as a far sparser flow here than
   * it does one toggle away.
   */
  zoomSetpoints?: ZoomSetpoints;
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
}

export const ThermalCanvas = memo(function ThermalCanvas({
  thermalGrid, currentTime, siteLat, siteLon,
  siteMarkers, onSiteClick, onThermalInfoChange, dismissRef, initialPinGeoRef, zonesRef, hideOverlayRef, mapTapRef, fitBoundsRef,
  sizeKey, savedCenterLat, savedCenterLon, savedZoom,
  onTransformChange, windGrid, showWind, zoomSetpoints = DEFAULT_ZOOM_SETPOINTS,
  basemapIntensityRef, showLabelsRef, baseMapRef,
  radarEnabledRef, radarOpacityRef, radarFrameRef,
  stationsRef, speedUnitRef, selectedStationIdRef, stationsFadedRef, onStationClick,
}: ThermalCanvasProps) {
  const siteMarkersRef = useRef(siteMarkers);
  siteMarkersRef.current = siteMarkers;
  const onThermalInfoChangeRef = useRef(onThermalInfoChange);
  onThermalInfoChangeRef.current = onThermalInfoChange;
  // Held in a ref, as WindCanvas does, so retuning the setpoints does not
  // change the layer list identity and tear down the map shell.
  const zoomSetpointsRef = useRef(zoomSetpoints);
  zoomSetpointsRef.current = zoomSetpoints;

  // Admin-tunable thermal thresholds (Admin → Forecast). Each falls back to the
  // renderer default, so an unset setting reproduces today's map exactly. Held
  // in a ref so the per-frame draw closure reads the latest without rebuilding
  // the layer list. Folded into the overlay cache key inside
  // maybeRebuildThermalOverlay, so a changed value forces a rebuild on reload.
  const { settings } = useSettings();
  const numOr = (v: unknown, d: number) => { const n = parseFloat(String(v)); return Number.isFinite(n) ? n : d; };
  const tuning = useMemo<ThermalTuning>(() => ({
    clearSkyCloudPct: numOr(settings.thermalClearSkyCloudPct, DEFAULT_THERMAL_TUNING.clearSkyCloudPct),
    overcastOnsetPct: numOr(settings.thermalOvercastOnsetPct, DEFAULT_THERMAL_TUNING.overcastOnsetPct),
    overcastFullPct:  numOr(settings.thermalOvercastFullPct,  DEFAULT_THERMAL_TUNING.overcastFullPct),
    minWstar:         numOr(settings.thermalMinWstar,         DEFAULT_THERMAL_TUNING.minWstar),
    stormCapeGate:    numOr(settings.thermalStormCapeGate,    DEFAULT_THERMAL_TUNING.stormCapeGate),
    rainOffMm:        numOr(settings.thermalRainOffMm,        DEFAULT_THERMAL_TUNING.rainOffMm),
    overcastOpacity:  numOr(settings.thermalOvercastOpacity,  DEFAULT_THERMAL_TUNING.overcastOpacity),
    rainWashOpacity:  numOr(settings.thermalRainWashOpacity,  DEFAULT_THERMAL_TUNING.rainWashOpacity),
  }), [settings.thermalClearSkyCloudPct, settings.thermalOvercastOnsetPct, settings.thermalOvercastFullPct, settings.thermalMinWstar, settings.thermalStormCapeGate, settings.thermalRainOffMm, settings.thermalOvercastOpacity, settings.thermalRainWashOpacity]);
  const tuningRef = useRef(tuning);
  tuningRef.current = tuning;

  const currentTimeRef = useRef(currentTime);
  // Monotonically increasing counter — used to discard stale elevation responses.
  const elevationSeqRef = useRef(0);
  // Last resolved ground elevation, tagged with the pin it belongs to.
  const elevationForPinRef = useRef<{ key: string; value: number } | null>(null);
  // The pin position an elevation lookup has already been dispatched for. Set
  // before the request resolves, so the readout layer below cannot fire a
  // duplicate on every subsequent frame.
  const elevationRequestedKeyRef = useRef<string | null>(null);
  const projectionRef = useRef<ReturnType<typeof geoMercator> | null>(null);
  const transformRef = useRef(zoomIdentity);

  // The pin lives in a ref, not state: the readout runs inside the render loop
  // and must see the live value without re-running the layer memo.
  const pinnedCrosshairRef = useRef<MapPin | null>(null);
  // Readout throttle, matching the wind map: at most 10fps into parent state.
  const lastThermalInfoUpdateRef = useRef(0);

  useEffect(() => { currentTimeRef.current = currentTime; }, [currentTime]);

  const bounds = useMemo(() => ({
    lonMin: thermalGrid.lonMin,
    lonMax: thermalGrid.lonMax,
    latMin: thermalGrid.latMin,
    latMax: thermalGrid.latMax,
  }), [thermalGrid]);

  const layers = useMemo((): MapLayer<any>[] => {
    // Layer 0: combined thermal overlay + cumulus stipple.
    // The cumulus rebuild needs the overlay object, so they share one create() return value.
    // Cumulus stipple sits above the heat raster but below the site markers so
    // pilots see the texture without it obscuring the interactive pin targets.
    const heatAndCumulus: MapLayer<any> = {
      create: (w: number, h: number) => ({
        overlay: createThermalOverlay(w, h),
        field: createCumulusField(w, h),
      }),
      dispose: (res: { overlay: ReturnType<typeof createThermalOverlay>; field: ReturnType<typeof createCumulusField> }) => {
        if (res.overlay.rebuildTimeout) clearTimeout(res.overlay.rebuildTimeout);
      },
      draw: (c, res: { overlay: ReturnType<typeof createThermalOverlay>; field: ReturnType<typeof createCumulusField> }) => {
        // Radar on → hide the thermal data overlay + cumulus so the rain reads
        // over the bare basemap ("Map" layer: same, with no rain). Airspace,
        // markers and tap-to-read stay.
        if (radarEnabledRef?.current || hideOverlayRef?.current) return;
        maybeRebuildThermalOverlay(res.overlay, c.transform, c.transformRef, c.projection, currentTimeRef, thermalGrid, tuningRef.current);
        drawThermalOverlay(c.ctx, res.overlay, c.transform);
        rebuildCumulusField(res.field, res.overlay, c.transform);
        drawCumulusField(c.ctx, res.field, c.transform);
      },
    };

    // Layer (optional): wind particle trails.
    // Wind draws above the heat raster and cumulus stipple but below the site
    // markers so the flow lines never obscure the interactive pin targets.
    const windLayer: MapLayer<any> = {
      create: (w: number, h: number) => createParticlePool(w, h),
      draw: (c, p: ReturnType<typeof createParticlePool>) => {
        if (radarEnabledRef?.current || hideOverlayRef?.current) return;
        updateAndDrawParticles(
          c.ctx, p, c.width, c.height, c.transform, c.projection,
          currentTimeRef.current, windGrid!, zoomSetpointsRef.current,
          THERMAL_WIND_TRAIL_STYLE,
        );
      },
    };

    // Airspace + LZ outlines (shared with the wind map), under the site markers.
    const airspace = createZonesLayer(zonesRef);

    // Layer last: site markers — always on top so pins remain interactive.
    const markers: MapLayer<any> = {
      draw: (c) => {
        const m = siteMarkersRef.current;
        if (m && m.length > 0) drawSiteMarkers(c.ctx, m, c.transform, c.projection, c.todayStr, baseMapRef?.current !== 'satellite');
      },
    };

    // Readout layer — throttled to 10fps, mirroring the wind map's.
    //
    // This has to run in the render loop rather than in an effect. The pin is
    // fixed in SCREEN space, so what sits underneath it changes whenever the
    // transform changes — but the transform lives in a ref, and mutating a ref
    // re-renders nothing. An effect keyed on the pin and the time therefore
    // never re-runs while panning, and the panel keeps reporting the point that
    // was under the cross at the moment of the tap. Reading currentTimeRef here
    // covers the time slider too, so this replaces the effect outright.
    const readout: MapLayer<any> = {
      draw: (c) => {
        const pin = pinnedCrosshairRef.current;
        if (!pin) return;
        const now = performance.now();
        if (now - lastThermalInfoUpdateRef.current <= 100) return;
        lastThermalInfoUpdateRef.current = now;

        const geo = c.projection.invert!(c.transform.invert([pin.x, pin.y]));
        if (!geo) return;

        const th = getThermalAt(geo[0], geo[1], currentTimeRef.current, thermalGrid);
        if (!th) { onThermalInfoChangeRef.current?.(null); return; }

        // Terrain doesn't change with the time slider, so reuse the elevation
        // already resolved for this pin. Without this the readout would blink
        // out and back as each pass re-emitted without groundAmsl first.
        const pinKey = `${geo[0].toFixed(4)},${geo[1].toFixed(4)}`;
        const known = elevationForPinRef.current;
        const cached = known?.key === pinKey ? known.value : undefined;

        // Emit immediately so the panel never blocks on the network.
        onThermalInfoChangeRef.current?.({ ...th, groundAmsl: cached, lat: geo[1], lon: geo[0] });
        if (cached !== undefined || elevationRequestedKeyRef.current === pinKey) return;

        elevationRequestedKeyRef.current = pinKey;
        const seq = ++elevationSeqRef.current;
        fetchElevationAt(geo[0], geo[1]).then(groundAmsl => {
          // Discard if a newer lookup has already been dispatched, so tapping
          // point B mid-flight cannot show point A's ground.
          if (seq !== elevationSeqRef.current) return;
          if (groundAmsl === null) return;
          elevationForPinRef.current = { key: pinKey, value: groundAmsl };
          // Re-emit rather than wait for the next throttled pass. A resident
          // terrain tile resolves in a microtask, so without this the ground
          // line would blink empty for a full throttle window on every pin
          // position — which, while panning, is most of the time.
          onThermalInfoChangeRef.current?.({ ...th, groundAmsl, lat: geo[1], lon: geo[0] });
        });
      },
    };

    const l: MapLayer<any>[] = [heatAndCumulus];
    if (showWind && windGrid) l.push(windLayer);
    l.push(airspace);
    l.push(markers);
    l.push(readout);
    return l;
  }, [thermalGrid, windGrid, showWind]);

  const handlePinChange = useCallback((pin: MapPin) => {
    pinnedCrosshairRef.current = pin;
    // Let the next readout pass emit straight away rather than waiting out the
    // throttle window, so a tap feels instant.
    lastThermalInfoUpdateRef.current = 0;
  }, []);

  // MapCanvas fills this with its pin-clear; the dismiss below chains all three
  // pieces of pin state: the readout ref (stops the render loop repainting), the
  // panel readout (emit null), and the visual crosshair (MapCanvas state).
  const mapClearPinRef = useRef<(() => void) | null>(null);
  if (dismissRef) {
    dismissRef.current = () => {
      pinnedCrosshairRef.current = null;
      onThermalInfoChangeRef.current?.(null);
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
      singleSiteZoom={savedZoom ?? 9}
      siteMarkers={siteMarkers}
      savedCenterLat={savedCenterLat}
      savedCenterLon={savedCenterLon}
      savedZoom={savedZoom}
      sizeKey={sizeKey}
      layers={layers}
      onTransformChange={onTransformChange}
      onSiteClick={onSiteClick}
      markerHitSuppressesPin={true}
      onPinChange={handlePinChange}
      mapTapRef={mapTapRef}
      fitBoundsRef={fitBoundsRef}
      clearPinRef={mapClearPinRef}
      setPinGeoRef={mapSetPinGeoRef}
      projectionRef={projectionRef}
      transformRef={transformRef}
      containerClassName="relative w-full h-full bg-[#e8e8e8] cursor-crosshair touch-none overflow-hidden"
      hoverCrosshairClassName="bg-black/30"
      pinnedCrosshairColor="rgb(249, 115, 22)"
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
