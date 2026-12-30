import { distance } from "./geo.js";
import type { Group, Point, Way } from "./types.js";

// Ways can branch or run in opposite directions. Pin the midpoint of the
// longest continuous way so the pin stays on the path even around bends.
function pin(way: Way): Point {
  let remaining = way.lengthM / 2;
  let previous = way.points[0] as Point;
  for (const point of way.points.slice(1)) {
    const length = distance(previous, point);
    if (length > 0 && length >= remaining) {
      const t = remaining / length;
      return {
        lat: previous.lat + t * (point.lat - previous.lat),
        lon: previous.lon + t * (point.lon - previous.lon),
      };
    }
    remaining -= length;
    previous = point;
  }
  return previous;
}

export function mapLinks(group: Pick<Group, "ways" | "title">) {
  const way = group.ways.reduce((a, b) => (a.lengthM >= b.lengthM ? a : b));
  const { lat, lon } = pin(way);
  const coords = encodeURIComponent(`${lat.toFixed(6)},${lon.toFixed(6)}`);
  return [
    [
      "Apple Karten",
      `https://maps.apple.com/?ll=${coords}&q=${encodeURIComponent(group.title)}`,
    ],
    ["Google Maps", `https://www.google.com/maps/search/?api=1&query=${coords}`],
    ["OpenStreetMap", `https://www.openstreetmap.org/way/${group.ways[0]?.id}`],
  ] as const;
}

export function openMapLinks(group: Group, trigger: HTMLElement, shareUrl: string) {
  const dialog = document.createElement("dialog");
  dialog.className = "map-links";
  dialog.setAttribute("aria-label", `${group.title} öffnen in`);
  for (const [name, url] of mapLinks(group)) {
    const link = document.createElement("a");
    link.className = "map-provider";
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = `${name} ↗`;
    link.addEventListener("click", () => dialog.close());
    dialog.append(link);
  }
  const copy = document.createElement("button");
  copy.className = "map-copy";
  copy.textContent = "Link kopieren";
  copy.setAttribute("aria-live", "polite");
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      copy.textContent = "Link kopiert ✓";
      window.setTimeout(() => dialog.close(), 1200);
    } catch {
      const field = document.createElement("input");
      field.className = "map-copy";
      field.readOnly = true;
      field.value = shareUrl;
      field.setAttribute("aria-label", "Link zum manuellen Kopieren");
      copy.replaceWith(field);
      field.select();
    }
  });
  dialog.append(copy);
  const cancel = document.createElement("button");
  cancel.className = "map-cancel";
  cancel.textContent = "Abbrechen";
  cancel.addEventListener("click", () => dialog.close());
  dialog.append(cancel);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  const rect = trigger.getBoundingClientRect();
  const top =
    rect.bottom + dialog.offsetHeight <= window.innerHeight
      ? rect.bottom
      : rect.top - dialog.offsetHeight;
  dialog.style.setProperty("--menu-top", `${Math.max(0, top)}px`);
  dialog.style.setProperty(
    "--menu-left",
    `${Math.max(0, rect.right - dialog.offsetWidth)}px`,
  );
}
