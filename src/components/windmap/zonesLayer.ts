import type { MapLayer, MapRenderContext } from './MapCanvas';
import { getAirspaceFeatureColor } from '@/lib/xcMapUtils';
import { drawPowerlines } from './powerlinesLayer';

/**
 * Airspace + siteguide ground markings (LZs, no-landing, no-fly, powerlines,
 * hazards), drawn on every weather map (Wind, Thermal, Radar, Map). Both come
 * from the siteguide OpenAir file (GET /api/sites/xc/airspace); the host splits
 * it with isSiteguideMarking() and sets what to draw in a ref, so switching a
 * layer on or off never rebuilds the map.
 */
export interface ZonesToDraw {
  /** Real airspace sectors (the Layers → Airspace switch), or null = off. */
  airspace: GeoJSON.Feature[] | null;
  /** Siteguide ground markings (the Layers → Landing zones switch), or null = off. */
  markings: GeoJSON.Feature[] | null;
  /** One sector to emphasise (the thermal card's airspace-conflict tap), or null. */
  highlight: GeoJSON.Feature | null;
  /** Vicmap known power lines (the Layers → Known power lines switch). */
  powerlines: boolean;
  /** Drawn last, over everything here (the flight planner's track and path). */
  extra?: ((c: MapRenderContext) => void) | null;
}

export const NO_ZONES: ZonesToDraw = { airspace: null, markings: null, highlight: null, powerlines: false };

/** LZ markings are paddock-sized: below this zoom they're specks, so skip them. */
export const MARKINGS_MIN_ZOOM = 11;

// Lazily cache a [minLng,minLat,maxLng,maxLat] bbox on each feature so the
// per-frame cull over ~2000 features is a cheap comparison, not a re-scan.
function featureBbox(f: GeoJSON.Feature): number[] | null {
  if ((f as any).bbox) return (f as any).bbox;
  const g = f.geometry;
  if (!g) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const scan = (rings: number[][][]) => {
    for (const ring of rings) for (const [x, y] of ring) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  };
  if (g.type === 'Polygon') scan(g.coordinates as number[][][]);
  else if (g.type === 'MultiPolygon') for (const poly of g.coordinates as number[][][][]) scan(poly);
  else return null;
  return ((f as any).bbox = [minX, minY, maxX, maxY]);
}

/** `halo` paints a dark edge under the outline so small markings read on any
 *  overlay colour (an orange LZ on orange thermal shading, say). */
function drawFeature(c: MapRenderContext, f: GeoJSON.Feature | null | undefined, fillAlpha: number, lineWidth: number, halo = false) {
  if (!f?.geometry) return;
  const rings: number[][][] = [];
  if (f.geometry.type === 'Polygon') rings.push(...(f.geometry.coordinates as number[][][]));
  else if (f.geometry.type === 'MultiPolygon') for (const poly of f.geometry.coordinates as number[][][][]) rings.push(...poly);
  else return;
  const colors = getAirspaceFeatureColor(f.properties as any);
  const { ctx } = c;
  ctx.save();
  ctx.beginPath();
  for (const ring of rings) {
    let started = false;
    for (const coord of ring) {
      const proj = c.projection([coord[0], coord[1]] as [number, number]);
      if (!proj) continue;
      const [x, y] = c.transform.apply(proj);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
  ctx.fillStyle = colors.fill;
  ctx.globalAlpha = fillAlpha;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.lineJoin = 'round';
  if (halo) {
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.lineWidth = lineWidth + 2;
    ctx.stroke();
  }
  ctx.strokeStyle = colors.stroke;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
  ctx.restore();
}

/** Draw the features whose bbox meets the visible geo bounds. */
function drawVisible(c: MapRenderContext, features: GeoJSON.Feature[], fillAlpha: number, lineWidth: number, halo: boolean) {
  let vMinX = Infinity, vMinY = Infinity, vMaxX = -Infinity, vMaxY = -Infinity;
  for (const [sx, sy] of [[0, 0], [c.width, 0], [0, c.height], [c.width, c.height]] as [number, number][]) {
    const g = c.projection.invert!(c.transform.invert([sx, sy]));
    if (!g) continue;
    if (g[0] < vMinX) vMinX = g[0]; if (g[0] > vMaxX) vMaxX = g[0];
    if (g[1] < vMinY) vMinY = g[1]; if (g[1] > vMaxY) vMaxY = g[1];
  }
  for (const f of features) {
    const b = featureBbox(f);
    if (b && (b[2] < vMinX || b[0] > vMaxX || b[3] < vMinY || b[1] > vMaxY)) continue;
    drawFeature(c, f, fillAlpha, lineWidth, halo);
  }
}

/** A MapLayer that draws whatever the ref holds this frame. Put it just before
 *  the site-marker layer so the site pins stay on top and tappable. */
export function createZonesLayer(zonesRef: React.MutableRefObject<ZonesToDraw> | undefined): MapLayer<void> {
  return {
    draw: (c) => {
      const z = zonesRef?.current;
      if (!z) return;
      if (z.airspace?.length) drawVisible(c, z.airspace, 0.08, 1.2, false);
      // Under the siteguide markings, so a siteguide power line (with its
      // description) reads on top of the Vicmap one it usually traces.
      if (z.powerlines) drawPowerlines(c);
      if (z.markings?.length && Math.log2(c.transform.k / 256) >= MARKINGS_MIN_ZOOM) {
        drawVisible(c, z.markings, 0.15, 1.6, true);
      }
      if (z.highlight) drawFeature(c, z.highlight, 0.22, 2.5);
      z.extra?.(c);
    },
  };
}
