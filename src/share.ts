import { MIN_ZOOM_FOR_RESULTS } from "./config.js";
import type { Point } from "./types.js";

type View = { center: Point; zoom: number };

export function pathLink(base: string, id: string, view?: View): string {
  const url = new URL(base);
  const params = new URLSearchParams({ path: id });
  if (view) {
    params.set("lat", view.center.lat.toFixed(6));
    params.set("lon", view.center.lon.toFixed(6));
    params.set("z", String(view.zoom));
  }
  url.hash = params.toString();
  return url.href;
}

export function sharedPath(hash: string): { id: string; view?: View } | null {
  const params = new URLSearchParams(hash.slice(1));
  const id = params.get("path");
  if (!id || !/^[1-9]\d*$/.test(id)) return null;
  const lat = Number(params.get("lat") || Number.NaN);
  const lon = Number(params.get("lon") || Number.NaN);
  const zoom = Number(params.get("z"));
  if (
    Math.abs(lat) <= 85.051129 &&
    Math.abs(lon) <= 180 &&
    Number.isInteger(zoom) &&
    zoom >= MIN_ZOOM_FOR_RESULTS &&
    zoom <= 19
  ) {
    return { id, view: { center: { lat, lon }, zoom } };
  }
  return { id };
}
