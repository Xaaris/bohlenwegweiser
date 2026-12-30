/** Configuration. Change deployment-specific values here. */

/**
 * The prebuilt dataset, served as a static file.
 *
 * Rebuild it with `go run ./tools/build-dataset`.
 */
export const DATASET_URL = "boardwalks.json";

/**
 * Base map tiles, from Stadia Maps. Four deliberate choices, in URL order:
 *
 * - Not tile.openstreetmap.org. Its policy demands a User-Agent naming the app,
 *   which a browser cannot set, so no web app can comply at any traffic level.
 * - `tiles-eu`, not the default: a German site without a Datenschutzerklärung
 *   should not send visitor IPs outside the EU. Frankfurt and Paris, same service.
 * - `alidade_smooth`, the muted style, because the app draws its own brown lines
 *   on top and a colourful base competes with them.
 * - `{r}` serves @2x on high-DPI screens. Measured 31 KB against 13 KB on the same
 *   tile, billed higher too, so retina traffic spends the monthly allowance faster.
 *
 * Auth is by domain, not by key, so nothing secret ships here — but
 * `xaaris.github.io` must stay on the dashboard allowlist or every tile 401s.
 * See "Base map tiles" in the README.
 */
export const TILE_URL =
  "https://tiles-eu.stadiamaps.com/tiles/alidade_smooth/{z}/{x}/{y}{r}.png";

/** Attribution Stadia requires: them, the style's tileset, and OSM for the data. */
export const TILE_ATTRIBUTION =
  '&copy; <a href="https://stadiamaps.com/" target="_blank" rel="noopener noreferrer">Stadia Maps</a>, ' +
  '&copy; <a href="https://openmaptiles.org/" target="_blank" rel="noopener noreferrer">OpenMapTiles</a>, ' +
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

/** Initial view: central Europe. */
export const DEFAULT_CENTER = { lat: 54, lon: 10 };
export const DEFAULT_ZOOM = 4;
export const DEFAULT_MIN_LENGTH_M = 50;

/**
 * Shortest path the dataset contains.
 *
 * The builder drops anything below this, which halves the download, so the
 * filter cannot go lower. Must match minLengthM in tools/build-dataset/main.go.
 */
export const MIN_LENGTH_M = 25;

/** Cluster at low zoom to avoid drawing thousands of overlapping paths. */
export const MIN_ZOOM_FOR_RESULTS = 9;

/** Keep the cluster grid a fixed size in screen pixels at every zoom. */
export const CLUSTER_CELL_PX = 110;

/**
 * Most result cards to put in the sidebar. The map draws everything in view;
 * this only caps the list.
 */
export const MAX_LIST_ITEMS = 50;

/** Omit minor stretches from the list of path types on a card. */
export const MIN_KIND_SHARE = 0.1;

/** Minimum drag that advances a stop even before reaching its midpoint. */
export const SHEET_SWIPE_PX = 30;

/**
 * Hovered groups smaller than this on screen, in pixels, also get a ring.
 *
 * A thicker line is enough for a long boardwalk, but the median way is 29 m, a
 * few pixels at the zooms people browse at, and thickening a dot doesn't show.
 */
export const HOVER_RING_BELOW_PX = 40;
