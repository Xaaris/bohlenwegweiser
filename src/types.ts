/**
 * Shared data types.
 *
 * Reading these first is the quickest way to understand the app: data flows
 * dataset JSON -> RawWay[] -> Way[] -> Group[] -> UI.
 */

/** A geographic point. Note `lon`, not Leaflet's `lng`. */
export type Point = {
  lat: number;
  lon: number;
};

/** A bounding box. */
export type Bounds = {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
};

/** OSM tags are arbitrary key/value strings. */
export type Tags = Record<string, string | undefined>;

/** A way as it comes out of the dataset, before we measure it. */
export type RawWay = {
  id: number;
  /**
   * Id of the group this way belongs to, assigned by tools/build-dataset.
   *
   * Equal to `id` for a way that starts its own group. The browser trusts this
   * instead of recomputing which ways touch; see groupWays in boardwalks.ts.
   */
  groupId: number;
  tags: Tags;
  points: Point[];
};

/**
 * What kind of wooden structure this is.
 *
 * Most of the data is not a boardwalk: of 8022 groups, 3237 are wooden bridges
 * (median 40 m) and 572 are wooden stairs (median 41 m), so calling everything a
 * "Bohlenweg" would be wrong more often than right.
 */
export type Kind = "boardwalk" | "pier" | "bridge" | "steps" | "path";

/** A single OSM way that looks like a boardwalk. */
export type Way = {
  id: number;
  groupId: number;
  tags: Tags;
  points: Point[];
  /** Length of the way in metres. */
  lengthM: number;
  kind: Kind;
};

/**
 * One or more connected ways that form a single boardwalk.
 *
 * OSM often splits a path into several ways (a bridge section, a change of
 * surface, ...), so we merge them back together for display.
 */
export type Group = {
  /** Stable id derived from the member way ids. */
  id: string;
  title: string;
  ways: Way[];
  /** Combined length of all member ways in metres. */
  lengthM: number;
  /** The kind that accounts for most of the group's length. */
  kind: Kind;
  /**
   * Every kind the group is made of, longest first.
   *
   * The card lists these, because a fifth of groups are more than one thing and
   * the map cannot show it: the median minority stretch is 10.7 m, under 2 px at
   * zoom 14. Kinds too small to be worth a word are filtered out, so this is
   * usually one entry and never more than a handful. `kind` is the first of them.
   */
  composition: Kind[];
  bounds: Bounds;
  /** Compact `key=value` list shown on the result card. */
  tagSummary: string[];
};

/** Paths summarised as one count bubble when zoomed out. */
export type Cluster = {
  count: number;
  /** Mean of the members' centres; where the bubble sits. */
  center: Point;
  /** Union of the members' bounds. */
  bounds: Bounds;
};
