import { MAX_LIST_ITEMS } from "./config.js";
import type { Group } from "./types.js";

/** Keep length order, reserving the last slot for a selection beyond the cap. */
export function listedGroups<T extends Pick<Group, "id">>(
  visible: T[],
  selectedId: string | null,
): T[] {
  const shown = visible.slice(0, MAX_LIST_ITEMS);
  if (selectedId && visible.length > MAX_LIST_ITEMS) {
    const selected = visible.find((group) => group.id === selectedId);
    if (selected && !shown.includes(selected)) shown[MAX_LIST_ITEMS - 1] = selected;
  }
  return shown;
}
