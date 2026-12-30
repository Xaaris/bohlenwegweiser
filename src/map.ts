/**
 * Everything Leaflet-specific.
 *
 * The rest of the app works with plain `{lat, lon}` points, so this is the only
 * file that needs to know about Leaflet's `LatLng`, layers and styling.
 */

import L from "leaflet";
import "leaflet/dist/leaflet.css";

import { KIND_LABELS } from "./boardwalks.js";
import {
  DEFAULT_CENTER,
  DEFAULT_ZOOM,
  HOVER_RING_BELOW_PX,
  TILE_ATTRIBUTION,
  TILE_URL,
} from "./config.js";
import { formatCount, formatDistance } from "./geo.js";
import type { Bounds, Cluster, Group, Point, Way } from "./types.js";

/* One colour for every result, the logo's wood brown.
 *
 * Colour is not available for encoding the kind: there is no legend on the map,
 * and the difference would be invisible anyway — 80% of groups are a single kind,
 * and the median minority stretch inside a mixed group is 10.7 m, which is 1.9 px
 * at zoom 14. The kind goes on the card and in the tooltip instead.
 *
 * Solid, never dashed. Dashes read as "uncertain" or "proposed", wrong for the
 * most explicitly tagged features in the file, and a 6-6 dash on the median 5 px
 * way renders as a single dot.
 *
 * Kept in step with the palette in styles.css by hand, since CSS variables are
 * not readable from here. */
const LINE_STYLE: L.PolylineOptions = { color: "#532d14", weight: 5, opacity: 0.9 };

/* The card under the pointer: same brown, heavier, so it stands out without
 * being mistaken for the rust selection. */
const HOVER_STYLE: L.PolylineOptions = { color: "#532d14", weight: 8, opacity: 1 };

/* Rust, the one colour outside the wood family, so a selection reads clearly
 * against every other line. */
const SELECTED_STYLE: L.PolylineOptions = { color: "#ce5726", weight: 7, opacity: 0.96 };

/* A white outline under every line. Without it a 5 px brown line at zoom 9–11 was
 * a speck against the muted grey-green base map, and easy to lose next to roads.
 * Not interactive: clicks and tooltips belong to the brown line on top. */
const CASING_STYLE: L.PolylineOptions = {
  color: "#fff",
  weight: 9,
  opacity: 0.85,
  interactive: false,
};

/* Ring drawn around a hovered group that is too small on screen to find by its
 * line alone: at zoom 10 most groups are a few pixels across, and a heavier
 * speck among a hundred specks points out nothing. */
const HOVER_RING: L.CircleMarkerOptions = {
  radius: 16,
  color: "#532d14",
  weight: 3,
  fill: false,
  interactive: false,
};

export type MapCallbacks = {
  /** Fires after any pan or zoom, and once on startup. */
  onViewChange: () => void;
  onGroupClick: (groupId: string) => void;
  onClusterClick: (bounds: Bounds) => void;
  /**
   * Fires once when base tiles stop loading — provider down, or a 429 once the
   * free quota is gone. Once, not per tile: they all fail together.
   *
   * Does **not** fire for an unregistered domain. Stadia answers that 401 with a
   * valid PNG reading "401 Error", so the browser decodes it as a good image and
   * Leaflet sees no error; cross-origin images also report `responseStatus` 0, so
   * the page cannot read the status without re-fetching a tile to inspect it.
   * Left undetected: that failure is permanent and already legible on the map.
   */
  onTileError: () => void;
};

export class BoardwalkMap {
  private map: L.Map;
  private casingLayer = L.layerGroup();
  private resultLayer = L.layerGroup();
  private clusterLayer = L.layerGroup();
  private lines = new Map<string, { group: Group; layers: L.Polyline[] }>();
  private selectedId: string | null = null;
  private hoveredId: string | null = null;
  private hoverRing: L.CircleMarker | null = null;

  constructor(containerId: string, callbacks: MapCallbacks) {
    this.map = L.map(containerId).setView(
      [DEFAULT_CENTER.lat, DEFAULT_CENTER.lon],
      DEFAULT_ZOOM,
    );

    // 19, not the style's 20. Both serve tiles fine, but z20 is a 5 m scale bar:
    // one footpath, no boardwalk, and four tiles fetched for the view that 19
    // covered in one.
    this.map.attributionControl?.setPrefix(false);
    const tiles = L.tileLayer(TILE_URL, {
      maxZoom: 19,
      attribution: TILE_ATTRIBUTION,
    }).addTo(this.map);

    // A blank base map with the boardwalks still on it looks broken when it is
    // not — the dataset is local. Say so; see onTileError for what this misses.
    let reportedTileError = false;
    tiles.on("tileerror", () => {
      if (reportedTileError) return;
      reportedTileError = true;
      callbacks.onTileError();
    });

    L.control.scale({ imperial: false }).addTo(this.map);
    // Added first, so every casing is drawn below every brown line.
    this.casingLayer.addTo(this.map);
    this.resultLayer.addTo(this.map);
    this.clusterLayer.addTo(this.map);

    // Leaflet fires moveend for zooms too, so this covers both.
    this.map.on("moveend", callbacks.onViewChange);

    if (typeof ResizeObserver !== "undefined") {
      const resizeObserver = new ResizeObserver(() => {
        this.map.invalidateSize({ animate: false, debounceMoveend: true });
      });
      resizeObserver.observe(this.map.getContainer());
      this.map.on("unload", () => resizeObserver.disconnect());
    }

    this.onGroupClick = callbacks.onGroupClick;
    this.onClusterClick = callbacks.onClusterClick;
  }

  private onGroupClick: (groupId: string) => void;
  private onClusterClick: (bounds: Bounds) => void;

  get zoom(): number {
    return this.map.getZoom();
  }

  /** Centre of the current view. */
  get center(): Point {
    const c = this.map.getCenter();
    return { lat: c.lat, lon: c.lng };
  }

  /** The currently visible area. */
  get bounds(): Bounds {
    const b = this.map.getBounds();
    return {
      minLat: b.getSouth(),
      minLon: b.getWest(),
      maxLat: b.getNorth(),
      maxLon: b.getEast(),
    };
  }

  /**
   * Moves the view; the resulting moveend triggers a redraw.
   *
   * `offsetY` is how much of the map is covered by the bottom sheet, so the
   * target lands in the visible part rather than behind it.
   */
  moveTo(
    point: Point,
    zoom = this.map.getZoom(),
    offsetY = 0,
    options: L.ZoomPanOptions = {},
  ): void {
    const target = L.latLng(point.lat, point.lon);

    if (offsetY === 0) {
      this.map.setView(target, zoom, options);
      return;
    }

    // Convert to pixels at the target zoom, shift, and convert back.
    const shifted = this.map.unproject(
      this.map.project(target, zoom).add([0, offsetY / 2]),
      zoom,
    );
    this.map.setView(shifted, zoom, options);
  }

  visibleCenter(offsetY: number): Point {
    const center = this.map.getSize().subtract([0, offsetY]).divideBy(2);
    const point = this.map.containerPointToLatLng(center);
    return { lat: point.lat, lon: point.lng };
  }

  inView(bounds: Bounds, offsetY: number): boolean {
    const size = this.map.getSize();
    const visible = L.latLngBounds(
      this.map.containerPointToLatLng([0, 0]),
      this.map.containerPointToLatLng([size.x, size.y - offsetY]),
    );
    return visible.intersects([
      [bounds.minLat, bounds.minLon],
      [bounds.maxLat, bounds.maxLon],
    ]);
  }

  fitTo(bounds: Bounds, maxZoom = 15, offsetY = 0, options: L.ZoomPanOptions = {}): void {
    this.map.fitBounds(
      L.latLngBounds([bounds.minLat, bounds.minLon], [bounds.maxLat, bounds.maxLon]).pad(
        0.1,
      ),
      {
        ...options,
        maxZoom,
        paddingBottomRight: [0, offsetY],
      },
    );
  }

  /** Replaces all drawn results with count bubbles; used when zoomed out. */
  drawClusters(clusters: Cluster[]): void {
    this.clearResults();
    this.clusterLayer.clearLayers();

    for (const cluster of clusters) {
      // Diameter grows with the log of the count, so 1 and 3000 are both legible.
      const size = Math.round(27 + 6 * Math.log10(cluster.count));
      const count = formatCount(cluster.count);
      const label = `${count} ${cluster.count === 1 ? "Weg" : "Wege"}`;
      const icon = L.divIcon({
        // Darker with every order of magnitude, all in forest greens, so the
        // dense areas stand out at a glance as well as by size.
        className: `cluster ${clusterTier(cluster.count)}`,
        html: `<span>${count}</span>`,
        iconSize: [size, size],
      });
      const marker = L.marker([cluster.center.lat, cluster.center.lon], {
        icon,
        title: `${label}, hineinzoomen`,
        alt: label,
        keyboard: true,
      });
      marker.on("click", () => this.onClusterClick(cluster.bounds));
      marker.addTo(this.clusterLayer);
    }
  }

  /** Replaces all drawn results. */
  draw(groups: Group[]): void {
    this.clusterLayer.clearLayers();
    this.clearResults();

    // All casings first. Every path shares one SVG, painted in insertion order,
    // so adding each casing next to its own line let it cover the end of the
    // neighbouring way's line and broke joined ways into dashes.
    for (const group of groups) {
      for (const way of group.ways) {
        L.polyline(latLngsOf(way), CASING_STYLE).addTo(this.casingLayer);
      }
    }

    for (const group of groups) {
      const layers = group.ways.map((way) => {
        const line = L.polyline(latLngsOf(way), LINE_STYLE);

        // A tooltip has room for a word and needs no legend, which is why the
        // kind is named here rather than encoded in the line colour.
        const tooltip = document.createElement("span");
        tooltip.textContent = `${group.title} · ${KIND_LABELS[group.kind]} · ${formatDistance(group.lengthM)}`;
        line.bindTooltip(tooltip, { sticky: true });
        line.on("click", (event) => {
          L.DomEvent.stopPropagation(event);
          this.onGroupClick(group.id);
        });

        line.addTo(this.resultLayer);

        // Keep the lines out of the tab order: Leaflet makes every interactive
        // path focusable, which put 16 tab stops before the first control with
        // just 7 results on screen, and a focused line offers no action anyway.
        // The same groups are reachable as buttons in the result list.
        line.getElement()?.setAttribute("tabindex", "-1");

        return line;
      });

      this.lines.set(group.id, { group, layers });
    }
  }

  /** Highlights one group, optionally zooming to it. */
  select(groupId: string | null, zoomTo = false, offsetY = 0): void {
    const previous = this.selectedId;
    this.selectedId = groupId;
    if (previous && previous !== groupId) this.restyle(previous);
    if (groupId) this.restyle(groupId);

    const selected = groupId ? this.lines.get(groupId) : undefined;
    if (selected && zoomTo) this.fitTo(selected.group.bounds, 16, offsetY);
  }

  /** Points out the group whose card is under the pointer, or none. */
  hover(groupId: string | null): void {
    if (groupId === this.hoveredId) return;

    const previous = this.hoveredId;
    this.hoveredId = groupId;
    if (previous) this.restyle(previous);
    if (groupId) this.restyle(groupId);
    // The selection stays on top of whatever was just hovered.
    if (this.selectedId && this.selectedId !== groupId) this.restyle(this.selectedId);

    this.hoverRing?.remove();
    this.hoverRing = null;
    const hovered = groupId ? this.lines.get(groupId) : undefined;
    if (hovered && this.pixelSize(hovered.group.bounds) < HOVER_RING_BELOW_PX) {
      const { minLat, minLon, maxLat, maxLon } = hovered.group.bounds;
      this.hoverRing = L.circleMarker(
        [(minLat + maxLat) / 2, (minLon + maxLon) / 2],
        HOVER_RING,
      ).addTo(this.map);
    }
  }

  /** The larger side of a bounding box at the current zoom, in pixels. */
  private pixelSize(bounds: Bounds): number {
    const a = this.map.latLngToContainerPoint([bounds.minLat, bounds.minLon]);
    const b = this.map.latLngToContainerPoint([bounds.maxLat, bounds.maxLon]);
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
  }

  private restyle(id: string): void {
    const entry = this.lines.get(id);
    if (!entry) return;

    const style =
      id === this.selectedId
        ? SELECTED_STYLE
        : id === this.hoveredId
          ? HOVER_STYLE
          : LINE_STYLE;
    for (const layer of entry.layers) {
      layer.setStyle(style);
      if (style !== LINE_STYLE) layer.bringToFront();
    }
  }

  private clearResults(): void {
    this.casingLayer.clearLayers();
    this.resultLayer.clearLayers();
    this.lines.clear();
    this.selectedId = null;
    this.hoveredId = null;
    this.hoverRing?.remove();
    this.hoverRing = null;
  }
}

/** Colour step for a count bubble; see `.cluster` in styles.css. */
function clusterTier(count: number): string {
  if (count >= 100) return "large";
  if (count >= 10) return "medium";
  return "small";
}

function latLngsOf(way: Way): [number, number][] {
  return way.points.map((p) => [p.lat, p.lon]);
}
