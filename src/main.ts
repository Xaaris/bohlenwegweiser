/**
 * App wiring: draws whatever boardwalks are in view, renders the list.
 *
 * The interesting logic lives in boardwalks.ts (labelling, grouping and the
 * viewport filter) and dataset.ts (loading). This file is mostly DOM plumbing.
 */

import "./styles.css";

import {
  clusterGroups,
  groupsInBounds,
  groupWays,
  KIND_LABELS,
  parseWays,
} from "./boardwalks.js";
import { DEFAULT_MIN_LENGTH_M, MIN_LENGTH_M, MIN_ZOOM_FOR_RESULTS } from "./config.js";
import {
  type Dataset,
  isCovered,
  loadDataset,
  regionsFor,
  SearchError,
} from "./dataset.js";
import { formatCount, formatDistance } from "./geo.js";
import { BoardwalkMap } from "./map.js";
import { openMapLinks } from "./map-links.js";
import { listedGroups } from "./results.js";
import { pathLink, sharedPath } from "./share.js";
import { setupSheet } from "./sheet.js";
import type { Group } from "./types.js";

/** Everything the UI needs to know. */
const state = {
  minLengthM: DEFAULT_MIN_LENGTH_M,
  /** Loaded once, then reused for every redraw. */
  datasets: [] as Dataset[],
  /**
   * Every group in the dataset, assembled once.
   *
   * Grouping the whole dataset up front rather than per viewport is what keeps a
   * group's length and identity stable while panning; see boardwalks.ts.
   */
  allGroups: [] as Group[],
  /** All groups in view, before the minimum-length filter. */
  groups: [] as Group[],
  /** Groups currently shown, after the filter. */
  visible: [] as Group[],
  selectedId: null as string | null,
  /** Groups counted in the bubbles while zoomed out; 0 when zoomed in. */
  clusteredTotal: 0,
};

const el = {
  locate: byId<HTMLButtonElement>("locateButton"),
  minLength: byId<HTMLSelectElement>("minLengthSelect"),
  status: byId<HTMLParagraphElement>("status"),
  results: byId<HTMLOListElement>("results"),
  mapBusy: byId<HTMLDivElement>("mapBusy"),
  tileHint: byId<HTMLDivElement>("tileHint"),
  panel: byId<HTMLElement>("panel"),
  content: byId<HTMLElement>("sheetContent"),
  sheetToggle: byId<HTMLButtonElement>("sheetToggle"),
};

function byId<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing element #${id}`);
  return found as T;
}

const sheet = setupSheet(el.panel, el.sheetToggle, el.content);

const map = new BoardwalkMap("map", {
  onViewChange: refresh,
  onGroupClick: (id) => select(id, false),
  onClusterClick: (bounds) =>
    map.fitTo(bounds, MIN_ZOOM_FOR_RESULTS + 1, sheet.prepareMapView()),
  // Only the base map is gone; the boardwalks are local and still drawn.
  onTileError: () => {
    el.tileHint.hidden = false;
  },
});

el.locate.addEventListener("click", () => void locate());

el.results.addEventListener("mouseleave", () => map.hover(null));

el.minLength.addEventListener("change", () => {
  // Clamped, because the dataset contains nothing shorter: the builder filtered
  // those out. A lower value here would just promise results that cannot exist.
  state.minLengthM = Math.max(MIN_LENGTH_M, Number(el.minLength.value));
  refresh();
});

/** Asks the browser for the user's position and moves there. */
async function locate(): Promise<void> {
  if (el.locate.disabled) return;
  if (!navigator.geolocation) {
    setStatus("Dieser Browser kann den Standort nicht bestimmen.", "error");
    return;
  }

  el.locate.disabled = true;
  setStatus("Warte auf Standortfreigabe …", "busy");

  try {
    const position = await new Promise<GeolocationPosition>((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: false,
        timeout: 20_000,
        maximumAge: 300_000,
      });
    });

    // moveTo triggers a moveend, which redraws for the new view.
    map.moveTo(
      { lat: position.coords.latitude, lon: position.coords.longitude },
      Math.max(map.zoom, 13),
      sheet.prepareMapView(),
    );
  } catch (error) {
    setStatus(locationErrorMessage(error), "error");
  } finally {
    el.locate.disabled = false;
  }
}

/**
 * Turns a GeolocationPositionError into something actionable.
 *
 * Worth distinguishing: a blocked permission is fixed in the browser settings,
 * a timeout by trying again.
 */
function locationErrorMessage(error: unknown): string {
  const code = (error as GeolocationPositionError | undefined)?.code;

  switch (code) {
    case 1: // PERMISSION_DENIED
      return "Standortzugriff ist blockiert. In den Browser-Einstellungen für diese Seite erlauben.";
    case 2: // POSITION_UNAVAILABLE
      return "Standort ließ sich nicht bestimmen. Ortungsdienste prüfen.";
    case 3: // TIMEOUT
      return "Standortabfrage hat zu lange gedauert. Noch einmal versuchen.";
    default:
      return "Standort nicht verfügbar. Karte verschieben oder hineinzoomen.";
  }
}

let generation = 0;
let active = "";
let restoring = false;
void initialize(true);
async function initialize(restore = false): Promise<void> {
  const request = ++generation;
  const shared = restore ? sharedPath(location.hash) : null;
  restoring = !!shared;
  if (shared?.view)
    map.moveTo(shared.view.center, shared.view.zoom, sheet.prepareMapView(), {
      animate: false,
    });
  const urls = regionsFor(shared && !shared.view ? undefined : map.bounds);
  const key = JSON.stringify(urls);
  el.mapBusy.hidden = false;
  setStatus("Lade Wegedaten …", "busy");
  try {
    const datasets = await Promise.all(urls.map((url) => loadDataset(url)));
    if (request !== generation) return;
    const ways = new Map<number, Dataset["ways"][number]>();
    for (const dataset of datasets)
      for (const way of dataset.ways) if (!ways.has(way.id)) ways.set(way.id, way);
    state.allGroups = groupWays(parseWays([...ways.values()]));
    state.datasets = datasets;
    active = key;
  } catch (error) {
    if (request !== generation) return;
    active = "";
    state.allGroups = [];
    state.datasets = [];
    draw();
    el.results.replaceChildren();
    setStatus(
      error instanceof SearchError ? error.message : "Die Suche ist fehlgeschlagen.",
      "error",
      true,
    );
    return;
  } finally {
    if (request === generation) {
      el.mapBusy.hidden = true;
      restoring = false;
    }
  }
  if (!shared || !restorePath()) draw();
}

window.addEventListener("hashchange", () => void initialize(true));

function restorePath(): boolean {
  const shared = sharedPath(location.hash);
  if (!shared) return false;
  const group = state.allGroups.find((candidate) => candidate.id === shared.id);
  if (!group) {
    refresh();
    setStatus("Der geteilte Weg ist nicht mehr verfügbar.", "error");
    return true;
  }
  if (group.lengthM < state.minLengthM) {
    state.minLengthM = MIN_LENGTH_M;
    el.minLength.value = String(MIN_LENGTH_M);
  }
  sheet.showResults();
  const offset = sheet.prepareMapView();
  if (shared.view)
    map.moveTo(shared.view.center, shared.view.zoom, offset, { animate: false });
  // A narrower screen may no longer include a path near the edge of the view.
  if (!shared.view || !map.inView(group.bounds, offset)) {
    map.fitTo(group.bounds, 16, offset, { animate: false });
  }
  state.selectedId = group.id;
  refresh();
  el.results.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  return true;
}

function refresh(): void {
  if (restoring) return;
  if (active !== JSON.stringify(regionsFor(map.bounds)) || !el.mapBusy.hidden) {
    void initialize();
    return;
  }
  draw();
}
function draw(): void {
  const bounds = map.bounds;
  const meetsMinimum = (group: Group) => group.lengthM >= state.minLengthM;
  if (map.zoom < MIN_ZOOM_FOR_RESULTS) {
    // Counts instead of lines: drawing every way this far out stalls the UI (see
    // MIN_ZOOM_FOR_RESULTS), and a count says more than a smear of overlapping lines.
    const long = state.allGroups.filter(meetsMinimum);
    const clusters = clusterGroups(long, bounds, map.zoom);
    state.clusteredTotal = clusters.reduce((sum, cluster) => sum + cluster.count, 0);
    // Only an empty cluster view needs to distinguish filtered from absent paths.
    state.groups = clusters.length ? [] : groupsInBounds(state.allGroups, bounds);
    state.selectedId = null;
    state.visible = [];
    map.drawClusters(clusters);
  } else {
    state.clusteredTotal = 0;
    state.groups = groupsInBounds(state.allGroups, bounds);
    state.visible = state.groups.filter(meetsMinimum);
    if (!state.visible.some((group) => group.id === state.selectedId))
      state.selectedId = null;
    map.draw(state.visible);
    if (state.selectedId) map.select(state.selectedId);
  }
  render();
  reportCount();
}

function select(groupId: string, zoomTo: boolean): void {
  state.selectedId = groupId;
  map.select(groupId, zoomTo, zoomTo ? sheet.prepareMapView() : 0);
  render();
  if (!zoomTo) {
    sheet.showResults();
    el.results.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }
}

/** Renders the result list. */
function render(): void {
  el.results.replaceChildren();

  if (state.clusteredTotal > 0) {
    el.results.append(introCard());
    return;
  }

  if (state.visible.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = emptyReason();
    el.results.append(empty);
    return;
  }

  const shown = listedGroups(state.visible, state.selectedId);
  for (const group of shown) el.results.append(resultCard(group));

  if (state.visible.length > shown.length) {
    const more = document.createElement("li");
    more.className = "empty";
    more.textContent = `… und ${formatCount(state.visible.length - shown.length)} weitere. Hineinzoomen oder Mindestlänge erhöhen.`;
    el.results.append(more);
  }
}

/**
 * What the list shows while the map only has count bubbles: what the app is for
 * and how to get to results. The status line already carries the count, so
 * repeating it here left the panel saying the same sentence twice.
 */
function introCard(): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "intro";

  const heading = document.createElement("h2");
  heading.textContent = "Bohlenwege, Stege und Holzbrücken in deiner Nähe";

  const text = document.createElement("p");
  text.textContent =
    "Die Zahlen auf der Karte zeigen, wie viele es in jeder Gegend gibt. Eine Zahl auswählen oder hineinzoomen, um die Wege zu sehen.";

  item.append(heading, text);
  return item;
}

/**
 * Builds one result card.
 *
 * Built with createElement and textContent rather than innerHTML, so OSM names
 * can never be interpreted as HTML.
 */
function resultCard(group: Group): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "card";
  if (group.id === state.selectedId) item.classList.add("selected");

  // A real button, so it works with keyboard and screen readers.
  const button = document.createElement("button");
  button.type = "button";
  button.className = "card-body";
  button.addEventListener("click", () => select(group.id, true));
  // Hover and focus both point the group out on the map, which is what ties a
  // card to one of many identical brown lines.
  button.addEventListener("mouseenter", () => map.hover(group.id));
  button.addEventListener("focus", () => map.hover(group.id));
  button.addEventListener("blur", () => map.hover(null));

  const top = document.createElement("span");
  top.className = "card-top";
  top.append(
    span("card-title", group.title),
    span("card-length", formatDistance(group.lengthM)),
  );

  const meta = document.createElement("span");
  meta.className = "card-meta";
  for (const kind of group.composition) {
    meta.append(span(`pill ${kind}`, KIND_LABELS[kind]));
  }

  button.append(top, meta);

  const maps = document.createElement("button");
  maps.className = "card-link";
  maps.textContent = "Öffnen in … ▾";
  maps.setAttribute("aria-label", `${group.title} öffnen in …`);
  maps.setAttribute("aria-haspopup", "dialog");
  maps.addEventListener("click", () => {
    const view =
      state.selectedId === group.id
        ? { center: map.visibleCenter(sheet.coveredHeight()), zoom: map.zoom }
        : undefined;
    openMapLinks(group, maps, pathLink(location.href, group.id, view));
  });
  item.append(button, maps);
  return item;
}

function span(className: string, text: string): HTMLSpanElement {
  const node = document.createElement("span");
  node.className = className;
  node.textContent = text;
  return node;
}

function setStatus(
  message: string,
  kind: "" | "busy" | "error" = "",
  retry = false,
): void {
  el.status.className = `status ${kind}`;
  el.status.textContent = message;

  if (retry) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "retry";
    button.textContent = "Erneut versuchen";
    button.addEventListener("click", () => void initialize(!!sharedPath(location.hash)));
    el.status.append(" ", button);
  }
}

/**
 * Why there is nothing to show. Shared by the list and the status line so the
 * two cannot contradict each other.
 */
function emptyReason(): string {
  if (state.clusteredTotal > 0) {
    const label = state.clusteredTotal === 1 ? "Weg" : "Wege";
    return `${formatCount(state.clusteredTotal)} ${label} in dieser Ansicht.`;
  }
  if (state.groups.length > 0) {
    return "Keine Treffer über der Mindestlänge. Mindestlänge verringern.";
  }
  if (!state.datasets.some((dataset) => isCovered(dataset, map.center))) {
    // Outside the dataset's region there is nothing to say about boardwalks, so
    // "none here" would claim more than we know.
    return "Dieser Bereich liegt außerhalb des Datengebiets.";
  }
  return "In den geladenen Daten sind hier keine Bohlenwege verzeichnet.";
}

/** Puts the current result count into the status line. */
function reportCount(): void {
  const longestGroup = state.visible[0];
  if (longestGroup) {
    // "Treffer", not "Bohlenwege": most results are bridges or stairs, and the
    // kind of each is on its card.
    const longest = formatDistance(longestGroup.lengthM);
    setStatus(`${formatCount(state.visible.length)} Treffer, längster ${longest}.`);
    return;
  }

  setStatus(emptyReason());
}
