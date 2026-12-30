import { expect, it } from "vitest";
import { lineLength } from "../src/geo.js";
import { mapLinks } from "../src/map-links.js";
import type { Point, Way } from "../src/types.js";

function way(id: number, points: Point[]): Way {
  return {
    id,
    groupId: 1,
    tags: {},
    kind: "bridge",
    points,
    lengthM: lineLength(points),
  };
}

it("keeps the provider order and pins the longest way along its bends", () => {
  const links = mapLinks({
    title: "Steg & Brücke",
    ways: [
      way(1, [
        { lat: 0, lon: -1 },
        { lat: 0, lon: 0 },
      ]),
      way(2, [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 1 },
        { lat: 3, lon: 1 },
      ]),
    ],
  });
  expect(links.map(([name]) => name)).toEqual([
    "Apple Karten",
    "Google Maps",
    "OpenStreetMap",
  ]);
  const apple = new URL(links[0][1]);
  expect(apple.searchParams.get("q")).toBe("Steg & Brücke");
  expect(apple.searchParams.get("ll")).toBe("1.000000,1.000000");
  expect(new URL(links[1][1]).searchParams.get("query")).toBe("1.000000,1.000000");
  expect(links[2][1]).toBe("https://www.openstreetmap.org/way/1");
});
