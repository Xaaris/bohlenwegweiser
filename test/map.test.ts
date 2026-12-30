import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const leaflet = vi.hoisted(() => {
  const container = {};
  const map = {
    setView: vi.fn(),
    getContainer: vi.fn(() => container),
    fitBounds: vi.fn(),
    invalidateSize: vi.fn(),
    on: vi.fn(),
    latLngToContainerPoint: vi.fn(() => ({ x: 0, y: 0 })),
  };
  const line = {
    bindTooltip: vi.fn(),
    on: vi.fn(),
    addTo: vi.fn(),
    getElement: vi.fn(),
    setStyle: vi.fn(),
    bringToFront: vi.fn(),
  };
  const paddedBounds = {};
  const bounds = { pad: vi.fn(() => paddedBounds) };

  return { container, map, line, bounds, paddedBounds };
});

vi.mock("leaflet", () => ({
  default: {
    map: vi.fn(() => leaflet.map),
    layerGroup: vi.fn(() => ({ addTo: vi.fn(), clearLayers: vi.fn() })),
    polyline: vi.fn(() => leaflet.line),
    circleMarker: vi.fn(() => ({ addTo: vi.fn().mockReturnThis(), remove: vi.fn() })),
    latLngBounds: vi.fn(() => leaflet.bounds),
    tileLayer: vi.fn(() => ({ addTo: vi.fn().mockReturnThis(), on: vi.fn() })),
    control: { scale: vi.fn(() => ({ addTo: vi.fn() })) },
  },
}));

import { BoardwalkMap } from "../src/map.js";
import type { Group } from "../src/types.js";

let resizeCallback: ResizeObserverCallback | undefined;
let resizeObserver: TestResizeObserver;

class TestResizeObserver {
  observe = vi.fn();
  disconnect = vi.fn();

  constructor(callback: ResizeObserverCallback) {
    resizeCallback = callback;
    resizeObserver = this;
  }
}

const callbacks = {
  onViewChange: vi.fn(),
  onGroupClick: vi.fn(),
  onClusterClick: vi.fn(),
  onTileError: vi.fn(),
};

function createMap(): BoardwalkMap {
  return new BoardwalkMap("map", callbacks);
}

function mapEventListener(event: string): (() => void) | undefined {
  const call = leaflet.map.on.mock.calls.find(([name]) => name === event);
  return call?.[1] as (() => void) | undefined;
}

describe("BoardwalkMap container resizing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resizeCallback = undefined;
    leaflet.map.setView.mockReturnValue(leaflet.map);
    leaflet.map.getContainer.mockReturnValue(leaflet.container as HTMLElement);
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
  });

  describe("BoardwalkMap groups", () => {
    const group: Group = {
      id: "1",
      title: "<img src=x onerror=alert(1)>",
      kind: "boardwalk",
      composition: ["boardwalk"],
      lengthM: 100,
      bounds: { minLat: 0, minLon: 0, maxLat: 1, maxLon: 1 },
      ways: [
        {
          id: 1,
          groupId: 1,
          tags: {},
          points: [{ lat: 0, lon: 0 }],
          lengthM: 100,
          kind: "boardwalk",
        },
      ],
    };

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("renders untrusted names as text rather than HTML", () => {
      const tooltip = { textContent: "" };
      vi.stubGlobal("document", { createElement: vi.fn(() => tooltip) });
      leaflet.map.setView.mockReturnValue(leaflet.map);
      createMap().draw([group]);

      expect(tooltip.textContent).toContain(group.title);
      expect(leaflet.line.bindTooltip).toHaveBeenCalledWith(tooltip, { sticky: true });
    });

    it("highlights a hovered group without overriding the selection", () => {
      vi.stubGlobal("document", { createElement: vi.fn(() => ({ textContent: "" })) });
      const map = createMap();
      map.draw([group]);
      const lastStyle = () => leaflet.line.setStyle.mock.lastCall?.[0];

      map.hover(group.id);
      expect(lastStyle()).toMatchObject({ color: "#532d14", weight: 8 });

      map.select(group.id);
      map.hover(null);
      map.hover(group.id);
      expect(lastStyle()).toMatchObject({ color: "#ce5726" });
    });

    it("only restyles the previous and next selections", () => {
      vi.stubGlobal("document", { createElement: vi.fn(() => ({ textContent: "" })) });
      const map = createMap();
      map.draw([group, { ...group, id: "2" }, { ...group, id: "3" }]);
      map.select("1");
      expect(leaflet.line.setStyle).toHaveBeenCalledTimes(1);
      map.select("2");
      expect(leaflet.line.setStyle).toHaveBeenCalledTimes(3);
      expect(leaflet.line.setStyle).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ weight: 5 }),
      );
      expect(leaflet.line.setStyle).toHaveBeenLastCalledWith(
        expect.objectContaining({ color: "#ce5726" }),
      );
    });

    it("fits selected groups above the mobile sheet", () => {
      vi.stubGlobal("document", { createElement: vi.fn(() => ({ textContent: "" })) });
      const map = createMap();
      map.draw([group]);

      map.select(group.id, true, 400);

      expect(leaflet.map.fitBounds).toHaveBeenCalledWith(leaflet.paddedBounds, {
        maxZoom: 16,
        paddingBottomRight: [0, 400],
      });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("invalidates Leaflet size after initial and subsequent container resizes", () => {
    createMap();

    expect(resizeObserver.observe).toHaveBeenCalledWith(leaflet.container);

    resizeCallback?.([], resizeObserver as unknown as ResizeObserver);
    resizeCallback?.([], resizeObserver as unknown as ResizeObserver);

    expect(leaflet.map.invalidateSize).toHaveBeenNthCalledWith(1, {
      animate: false,
      debounceMoveend: true,
    });
    expect(leaflet.map.invalidateSize).toHaveBeenNthCalledWith(2, {
      animate: false,
      debounceMoveend: true,
    });
  });

  it("disconnects the observer when Leaflet unloads", () => {
    createMap();

    mapEventListener("unload")?.();

    expect(resizeObserver.disconnect).toHaveBeenCalledOnce();
  });

  it("keeps the existing moveend view-change callback", () => {
    createMap();

    mapEventListener("moveend")?.();

    expect(callbacks.onViewChange).toHaveBeenCalledOnce();
  });
});
