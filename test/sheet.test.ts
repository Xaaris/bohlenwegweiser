import { expect, it } from "vitest";
import { sheetStops, snapIndex } from "../src/sheet.js";

it("keeps the compact controls and leaves room for map credits", () => {
  expect(sheetStops(800, 160)).toEqual([160, 400, 672]);
  const [compact, half, full] = sheetStops(375, 130);
  expect(half).toBeGreaterThan(compact);
  expect(full).toBeGreaterThan(half);
  expect(375 - full).toBeGreaterThanOrEqual(92);
});

it("snaps a short swipe one step and a long drag across both stops", () => {
  const stops = sheetStops(800, 160);
  expect(snapIndex(stops, 0, 40)).toBe(1);
  expect(snapIndex(stops, 2, -40)).toBe(1);
  expect(snapIndex(stops, 0, 480)).toBe(2);
  expect(snapIndex(stops, 2, -480)).toBe(0);
});

it("ignores small movements and clamps at either end", () => {
  const stops = sheetStops(800, 160);
  expect(snapIndex(stops, 1, 8)).toBe(1);
  expect(snapIndex(stops, 0, -100)).toBe(0);
  expect(snapIndex(stops, 2, 100)).toBe(2);
});
