// Esri tile sources, shared by the XC maps' Satellite layer and the weather
// maps' Map / Satellite base toggle. Keyless public endpoints on
// server.arcgisonline.com, which the CSP already allows and public/sw.js caches.
// Note Esri's {z}/{y}/{x} order (row before column).

export const ESRI_WORLD_IMAGERY_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

/** Transparent place-name / boundary labels to draw over the imagery. */
export const ESRI_PLACE_LABELS_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';

/** Transparent roads + road names to draw over the imagery, so LZs and tracks
 *  have roads to be read against. */
export const ESRI_TRANSPORTATION_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}';

export const ESRI_WORLD_IMAGERY_ATTRIBUTION = '&copy; Esri, Maxar, Earthstar Geographics';

export const esriTileUrl = (template: string, z: number, x: number, y: number) =>
  template.replace('{z}', String(z)).replace('{y}', String(y)).replace('{x}', String(x));
