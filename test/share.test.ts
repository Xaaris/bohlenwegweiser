import { expect, it } from "vitest";
import { pathLink, sharedPath } from "../src/share.js";

const base = "https://example.org/bohlenwegweiser/#path=12";

it("round-trips the selected path and visible map view on a subpath deployment", () => {
  const view = { center: { lat: 53.757634, lon: -9.976512 }, zoom: 16 };
  const url = new URL(pathLink(base, "310826520", view));
  expect(url.pathname).toBe("/bohlenwegweiser/");
  expect(sharedPath(url.hash)).toEqual({ id: "310826520", view });
});

it("replaces a previous selection and leaves framing to the receiving screen", () => {
  expect(pathLink(base, "42")).toBe("https://example.org/bohlenwegweiser/#path=42");
  expect(sharedPath("#path=42")).toEqual({ id: "42" });
});

it.each([
  "lat=91&lon=0&z=12",
  "lat=0&lon=NaN&z=11",
  "lat=42&z=12",
  "lat=1&lon=2&z=4",
  "lat=1&lon=2&z=20",
])("ignores an unusable view %s", (params) => {
  expect(sharedPath(`#path=42&${params}`)).toEqual({ id: "42" });
});

it.each(["", "#about", "#path=0", "#path=abc"])(
  "ignores unrelated or invalid fragments %s",
  (hash) => {
    expect(sharedPath(hash)).toBeNull();
  },
);
