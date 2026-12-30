/**
 * Loading and searching the prebuilt dataset.
 *
 * The browser downloads the static dataset once and filters it in memory
 * rather than querying a public service on every map move.
 *
 * Rebuild the file with: go run ./tools/build-dataset
 */

import { DATASET_URL } from "./config.js";
import regions from "./regions.json";
import type { Bounds, Point, RawWay } from "./types.js";

/** An error with a message that is safe and useful to show the user. */
export class SearchError extends Error {
  /** Whether retrying might work. */
  readonly retryable: boolean;

  constructor(message: string, retryable = false) {
    super(message);
    this.name = "SearchError";
    this.retryable = retryable;
  }
}

/** The dataset file as written by tools/build-dataset. */
type DatasetFile = {
  generated: string;
  osmBase?: string;
  /** minLat, minLon, maxLat, maxLon. */
  bbox: [number, number, number, number];
  ways: {
    i: number;
    n?: string;
    t?: Record<string, string>;
    /** Geometry as [lat, lon] pairs. */
    g: [number, number][];
    /** Group id; omitted when the way starts its own group. */
    c?: number;
  }[];
};

export type Dataset = {
  /** When the dataset was built. */
  generated: Date | null;
  /** Timestamp of the underlying OSM data. */
  osmBase: Date | null;
  bbox: [number, number, number, number];
  ways: RawWay[];
};

/** Shared so a second search reuses the first load instead of fetching again. */
const pending = new Map<string, Promise<Dataset>>();

export function regionsFor(bounds?: Bounds) {
  return regions
    .filter(
      (region) =>
        !bounds ||
        (region.boxes as Dataset["bbox"][]).some(
          (box) =>
            box[0] <= bounds.maxLat &&
            box[2] >= bounds.minLat &&
            box[1] <= bounds.maxLon &&
            box[3] >= bounds.minLon,
        ),
    )
    .map((region) => region.file + "?v=" + encodeURIComponent(region.osmBase));
}

export function loadDataset(url = DATASET_URL): Promise<Dataset> {
  let request = pending.get(url);
  if (!request) {
    request = fetchDataset(url).catch((error: unknown) => {
      pending.delete(url);
      throw error;
    });
    pending.set(url, request);
  }
  return request;
}

async function fetchDataset(url: string): Promise<Dataset> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    throw new SearchError("Die Wegedaten konnten nicht geladen werden.", true);
  }

  if (!response.ok) {
    throw new SearchError(
      `Die Wegedaten sind nicht verfügbar (HTTP ${response.status}).`,
      true,
    );
  }

  let file: DatasetFile;
  try {
    file = (await response.json()) as DatasetFile;
  } catch {
    throw new SearchError("Die Wegedaten sind beschädigt.", true);
  }

  if (!Array.isArray(file?.ways) || !Array.isArray(file?.bbox)) {
    throw new SearchError("Die Wegedaten haben ein unerwartetes Format.", true);
  }

  return {
    generated: parseDate(file.generated),
    osmBase: parseDate(file.osmBase),
    bbox: file.bbox,
    ways: file.ways.map(
      (w): RawWay => ({
        id: w.i,
        // The builder omits the group ID when it matches the way ID.
        groupId: w.c ?? w.i,
        tags: { ...w.t, ...(w.n ? { name: w.n } : {}) },
        points: w.g.map(([lat, lon]) => ({ lat, lon })),
      }),
    ),
  };
}

function parseDate(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Whether the point lies inside the region the dataset covers. */
export function isCovered(dataset: Dataset, point: Point): boolean {
  const [minLat, minLon, maxLat, maxLon] = dataset.bbox;
  return (
    point.lat >= minLat &&
    point.lat <= maxLat &&
    point.lon >= minLon &&
    point.lon <= maxLon
  );
}
