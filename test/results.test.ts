import { expect, it } from "vitest";
import { MAX_LIST_ITEMS } from "../src/config.js";
import { listedGroups } from "../src/results.js";

const groups = Array.from({ length: MAX_LIST_ITEMS + 2 }, (_, i) => ({ id: String(i) }));

it("reserves one slot for a selected path beyond the list limit without changing map order", () => {
  const last = groups.at(-1);
  const shown = listedGroups(groups, String(groups.length - 1));
  expect(shown).toEqual([...groups.slice(0, MAX_LIST_ITEMS - 1), last]);
  expect(groups[MAX_LIST_ITEMS - 1]?.id).toBe(String(MAX_LIST_ITEMS - 1));
});

it.each([null, "0", "missing"])("keeps the longest paths for selection %s", (id) => {
  expect(listedGroups(groups, id)).toEqual(groups.slice(0, MAX_LIST_ITEMS));
});
