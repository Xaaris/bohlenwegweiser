/**
 * Everything Leaflet-specific.
 *
 * The rest of the app works with plain `{lat, lon}` points, so this is the only
 * file that needs to know about Leaflet's `LatLng`, layers and styling.
 */

import L from "leaflet";
import "leaflet/dist/leaflet.css";

import { KIND_LABELS } from "./boardwalks.js";
import { DEFAULT_CENTER, DEFAULT_ZOOM, TILE_ATTRIBUTION, TILE_URL } from "./config.js";
import { formatDistance } from "./geo.js";
import type { Bounds, Cluster, Group, Point } from "./types.js";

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

/* Rust, the one colour outside the wood family, so a selection reads clearly
 * against every other line. */
const SELECTED_STYLE: L.PolylineOptions = { color: "#a44a3f", weight: 7, opacity: 0.96 };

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
  private resultLayer = L.layerGroup();
  private clusterLayer = L.layerGroup();
  private lines = new Map<string, { group: Group; layers: L.Polyline[] }>();

  constructor(containerId: string, callbacks: MapCallbacks) {
    this.map = L.map(containerId).setView(
      [DEFAULT_CENTER.lat, DEFAULT_CENTER.lon],
      DEFAULT_ZOOM,
    );

    // 19, not the style's 20. Both serve tiles fine, but z20 is a 5 m scale bar:
    // one footpath, no boardwalk, and four tiles fetched for the view that 19
    // covered in one.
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

  /** Tells Leaflet the container size changed, e.g. after the sheet moved. */
  invalidateSize(): void {
    this.map.invalidateSize();
  }

  /**
   * Moves the view; the resulting moveend triggers a redraw.
   *
   * `offsetY` is how much of the map is covered by the bottom sheet, so the
   * target lands in the visible part rather than behind it.
   */
  moveTo(point: Point, zoom = this.map.getZoom(), offsetY = 0): void {
    const target = L.latLng(point.lat, point.lon);

    if (offsetY === 0) {
      this.map.setView(target, zoom);
      return;
    }

    // Convert to pixels at the target zoom, shift, and convert back.
    const shifted = this.map.unproject(
      this.map.project(target, zoom).add([0, offsetY / 2]),
      zoom,
    );
    this.map.setView(shifted, zoom);
  }

  fitTo(bounds: Bounds, maxZoom = 15, offsetY = 0): void {
    this.map.fitBounds(
      L.latLngBounds([bounds.minLat, bounds.minLon], [bounds.maxLat, bounds.maxLon]).pad(
        0.1,
      ),
      { maxZoom, paddingBottomRight: [0, offsetY] },
    );
  }

  /** Replaces all drawn results with count bubbles; used when zoomed out. */
  drawClusters(clusters: Cluster[]): void {
    this.resultLayer.clearLayers();
    this.clusterLayer.clearLayers();
    this.lines.clear();

    for (const cluster of clusters) {
      // Diameter grows with the log of the count, so 1 and 3000 are both legible.
      const size = Math.round(26 + 8 * Math.log10(cluster.count));
      const label = `${cluster.count} ${cluster.count === 1 ? "Weg" : "Wege"}`;
      const icon = L.divIcon({
        className: "cluster",
        html: `<span>${cluster.count}</span>`,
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
    this.resultLayer.clearLayers();
    this.lines.clear();

    for (const group of groups) {
      const layers = group.ways.map((way) => {
        const line = L.polyline(
          way.points.map((p) => [p.lat, p.lon] as [number, number]),
          LINE_STYLE,
        );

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
    for (const [id, { layers }] of this.lines) {
      const style = id === groupId ? SELECTED_STYLE : LINE_STYLE;
      for (const layer of layers) {
        layer.setStyle(style);
        if (id === groupId) layer.bringToFront();
      }
    }

    const selected = groupId ? this.lines.get(groupId) : undefined;
    if (selected && zoomTo) this.fitTo(selected.group.bounds, 16, offsetY);
  }
}
