import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const leaflet = vi.hoisted(() => {
  const container = {};
  const map = {
    setView: vi.fn(),
    getContainer: vi.fn(() => container),
    invalidateSize: vi.fn(),
    on: vi.fn(),
  };

  return { container, map };
});

vi.mock("leaflet", () => ({
  default: {
    map: vi.fn(() => leaflet.map),
    layerGroup: vi.fn(() => ({ addTo: vi.fn(), clearLayers: vi.fn() })),
    tileLayer: vi.fn(() => ({ addTo: vi.fn().mockReturnThis(), on: vi.fn() })),
    control: { scale: vi.fn(() => ({ addTo: vi.fn() })) },
  },
}));

import { BoardwalkMap } from "../src/map.js";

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
