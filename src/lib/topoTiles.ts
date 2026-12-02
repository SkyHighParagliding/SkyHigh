// OpenTopoMap: contours, hillshade, forest, tracks and peaks from OpenStreetMap
// + SRTM. Keyless; the same host the XC maps' Topo layer and the offline tile
// cache use (already in the CSP's connect-src). Volunteer-run with a fair-use
// policy, so it's an opt-in base on the weather maps, not the default.
// Tiles exist up to z17; MapCanvas scales the z17 tile up past that.

export const OPENTOPOMAP_URL = 'https://tile.opentopomap.org/{z}/{x}/{y}.png';

export const OPENTOPOMAP_MAX_Z = 17;

export const OPENTOPOMAP_ATTRIBUTION = '© OpenStreetMap contributors, SRTM · © OpenTopoMap (CC-BY-SA)';

export const topoTileUrl = (z: number, x: number, y: number) =>
  OPENTOPOMAP_URL.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
