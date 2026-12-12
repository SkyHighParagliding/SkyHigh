import type { SiteMarker } from '../windMapTypes';
import type { GeoProjection } from 'd3-geo';
import type { ZoomTransform } from 'd3-zoom';

/** Site name with a contrasting halo: dark text on light base maps (Map, Topo),
 *  white text on dark ones (Satellite). Both haloed so a patchy background or
 *  the weather colours under the label can't swallow it. */
function drawLabel(ctx: CanvasRenderingContext2D, label: string, x: number, y: number, lightBackground: boolean) {
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3;
  ctx.strokeStyle = lightBackground ? 'rgba(255,255,255,0.95)' : 'rgba(0,0,0,0.75)';
  ctx.strokeText(label, x, y);
  ctx.fillStyle = lightBackground ? '#1e293b' : 'white';
  ctx.fillText(label, x, y);
}

function pinColor(
  status: string | undefined,
  upcomingClosureDates: string[] | undefined,
  todayStr: string,
  isSkyHighSite?: string,
): string {
  if (status === 'closed' || (upcomingClosureDates?.includes(todayStr) ?? false)) return '#ef4444';
  if (status === 'restricted') return '#f59e0b';
  if (isSkyHighSite === 'true') return '#22c55e';
  return '#0ea5e9';
}

export function drawSiteMarkers(
  ctx: CanvasRenderingContext2D,
  markers: SiteMarker[],
  currentTransform: ZoomTransform,
  projection: GeoProjection,
  todayStr: string,
  lightBackground = false,
) {
  const labelFont = '600 10px system-ui, sans-serif';
  ctx.font = labelFont;
  const placedLabels: { x: number; y: number; w: number; h: number }[] = [];
  const labelPad = 2;
  const labelHeight = 10;

  const markerScreenPositions: { site: SiteMarker; sp: [number, number] }[] = [];
  for (const site of markers) {
    const proj = projection([site.lon, site.lat]);
    if (!proj) continue;
    markerScreenPositions.push({ site, sp: currentTransform.apply(proj) });
  }
  for (const { site, sp } of markerScreenPositions) {
    const r = 6;
    ctx.beginPath();
    ctx.arc(sp[0], sp[1], r, 0, 2 * Math.PI);
    ctx.fillStyle = pinColor(site.status, site.upcomingClosureDates, todayStr, site.isSkyHighSite);
    ctx.fill();
    ctx.strokeStyle = 'white';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  for (const { site, sp } of markerScreenPositions) {
    const r = 6;
    const label = site.name.toUpperCase();
    const textWidth = ctx.measureText(label).width;
    const lx = sp[0] + r + 3;
    const ly = sp[1] - labelHeight / 2;
    const lw = textWidth + labelPad;
    const lh = labelHeight + labelPad;

    let overlaps = false;
    for (const placed of placedLabels) {
      if (lx < placed.x + placed.w && lx + lw > placed.x &&
          ly < placed.y + placed.h && ly + lh > placed.y) {
        overlaps = true;
        break;
      }
    }

    if (!overlaps) {
      ctx.font = labelFont;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      drawLabel(ctx, label, lx, sp[1], lightBackground);
      placedLabels.push({ x: lx, y: ly, w: lw, h: lh });
    }
  }
}

export function drawSingleSiteMarker(
  ctx: CanvasRenderingContext2D,
  currentTransform: ZoomTransform,
  projection: GeoProjection,
  siteLon: number,
  siteLat: number,
  todayStr: string,
  siteName?: string,
  siteStatus?: string,
  siteUpcomingClosureDates?: string[],
  lightBackground = false,
) {
  const proj = projection([siteLon, siteLat]);
  if (!proj) return;
  const siteScreen = currentTransform.apply(proj);
  const r = 5;
  ctx.beginPath();
  ctx.arc(siteScreen[0], siteScreen[1], r, 0, 2 * Math.PI);
  ctx.fillStyle = pinColor(siteStatus, siteUpcomingClosureDates, todayStr);
  ctx.fill();
  ctx.strokeStyle = 'white';
  ctx.lineWidth = 2;
  ctx.stroke();

  if (siteName) {
    const label = siteName.toUpperCase();
    ctx.font = '600 10px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    drawLabel(ctx, label, siteScreen[0] + r + 3, siteScreen[1], lightBackground);
  }
}
