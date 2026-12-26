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

/**
 * Below this zoom level individual paths are not drawn; counts per grid cell are.
 *
 * Measured over Hamburg, the densest area, drawing every way in view:
 *
 *   zoom 10:  291 lines, no blocking
 *   zoom  9:  741 lines, no blocking
 *   zoom  8: 2559 lines, an 87 ms task that stalls the UI
 *
 * So 9 is the lowest level that still pans smoothly. Further out the lines also
 * overlap into noise, which makes them useless to look at anyway.
 */
export const MIN_ZOOM_FOR_RESULTS = 9;

/**
 * Side of a count-bubble grid cell on screen, in pixels.
 *
 * Cells are fixed in screen size, so their geographic size halves with every zoom
 * level and the number of bubbles in view stays roughly constant. Bubbles top out
 * at about 55 px, so neighbours cannot overlap, and Europe stays around 40 bubbles.
 */
export const CLUSTER_CELL_PX = 110;

/**
 * Most result cards to put in the sidebar. The map draws everything in view;
 * this only caps the list.
 */
export const MAX_LIST_ITEMS = 50;

/**
 * Smallest share of a group's length a kind needs before the card names it.
 *
 * A fifth of groups mix kinds, but usually trivially: the median minority stretch
 * is 10.7 m, and in 32% of mixed groups the minority is under 10% of the length.
 * A "Holztreppe" pill for 7 m of steps onto a 400 m boardwalk is noise. At 10% the
 * groups that keep a second pill are the ones where it means something — Pietzmoor
 * is two fifths wooden bridge, Seebrücke Lubmin nearly a quarter pier.
 */
export const MIN_KIND_SHARE = 0.1;

/**
 * How far a drag on the sheet handle has to travel to count as a swipe.
 *
 * Anything shorter is treated as a tap and toggles via the click handler, so a
 * shaky tap is not read as a swipe in the wrong direction.
 */
export const SHEET_SWIPE_PX = 30;

/**
 * Hovered groups smaller than this on screen, in pixels, also get a ring.
 *
 * A thicker line is enough for a long boardwalk, but the median way is 29 m, a
 * few pixels at the zooms people browse at, and thickening a dot doesn't show.
 */
export const HOVER_RING_BELOW_PX = 40;
