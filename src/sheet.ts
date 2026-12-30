import { SHEET_SWIPE_PX } from "./config.js";

export function sheetStops(viewport: number, compact: number): [number, number, number] {
  // Leave room for zoom controls and credits even on short screens.
  const full = Math.max(compact, Math.min(viewport - 92, Math.round(viewport * 0.84)));
  return [
    compact,
    Math.min(
      Math.round((compact + full) / 2),
      Math.max(compact + 100, Math.round(viewport * 0.5)),
    ),
    full,
  ];
}

export function snapIndex(stops: number[], current: number, delta: number): number {
  const target = (stops[current] ?? 0) + delta;
  let nearest = current;
  for (const [index, height] of stops.entries()) {
    if (Math.abs(height - target) < Math.abs((stops[nearest] ?? 0) - target))
      nearest = index;
  }
  if (nearest === current && Math.abs(delta) >= SHEET_SWIPE_PX) {
    return Math.max(0, Math.min(2, current + Math.sign(delta)));
  }
  return nearest;
}

export function setupSheet(
  panel: HTMLElement,
  handle: HTMLButtonElement,
  content: HTMLElement,
) {
  const label = handle.querySelector(".sheet-label");
  const controls = panel.querySelector<HTMLElement>(".controls");
  const header = panel.querySelector("header");
  if (!label || !controls || !header) throw new Error("Missing sheet controls");
  const shell = panel.parentElement;
  if (!shell) throw new Error("Missing sheet container");
  const mobile = () => handle.offsetHeight > 0;
  let position = 1;
  let stops = sheetStops(window.innerHeight, 0);
  let drag: { id: number; y: number; height: number } | null = null;
  let moved = false;

  const setPosition = (index: number) => {
    position = index;
    shell.style.setProperty("--drawer-height", `${stops[index] ?? stops[1]}px`);
    content.inert = mobile() && index === 0;
    handle.setAttribute("aria-expanded", String(index !== 0));
    label.textContent =
      ["Liste anzeigen", "Liste vergrößern", "Liste einklappen"][index] ?? "";
  };

  const measure = () => {
    const compact =
      Math.ceil(
        handle.getBoundingClientRect().height +
          controls.getBoundingClientRect().height +
          header.getBoundingClientRect().height,
      ) + 1;
    stops = sheetStops(window.innerHeight, compact);
    if (!drag) setPosition(position);
  };
  const observer = new ResizeObserver(measure);
  for (const node of [header, controls, handle]) observer.observe(node);
  window.addEventListener("resize", measure);
  measure();

  handle.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    moved = false;
    drag = {
      id: event.pointerId,
      y: event.clientY,
      height: panel.getBoundingClientRect().height,
    };
    handle.setPointerCapture(event.pointerId);
  });
  handle.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const delta = drag.y - event.clientY;
    if (!moved && Math.abs(delta) < 5) return;
    moved = true;
    shell.classList.add("dragging");
    const height = Math.max(stops[0], Math.min(stops[2], drag.height + delta));
    shell.style.setProperty("--drawer-height", `${height}px`);
  });
  const finish = (event: PointerEvent) => {
    if (!drag || drag.id !== event.pointerId) return;
    const delta = drag.y - event.clientY;
    drag = null;
    shell.classList.remove("dragging");
    setPosition(
      moved && event.type === "pointerup" ? snapIndex(stops, position, delta) : position,
    );
  };
  handle.addEventListener("pointerup", finish);
  handle.addEventListener("lostpointercapture", finish);
  handle.addEventListener("pointercancel", finish);
  handle.addEventListener("click", (event) => {
    if (!moved || event.detail === 0) setPosition((position + 1) % 3);
  });
  handle.addEventListener("keydown", (event) => {
    if (event.key === "ArrowUp") setPosition(Math.min(2, position + 1));
    else if (event.key === "ArrowDown") setPosition(Math.max(0, position - 1));
    else if (event.key === "Escape") setPosition(0);
    else return;
    event.preventDefault();
  });
  return {
    coveredHeight() {
      return mobile() ? (stops[position] ?? 0) : 0;
    },
    showResults() {
      if (mobile() && position === 0) setPosition(1);
    },
    // Reopen enough map to show a selected path or location.
    prepareMapView() {
      if (!mobile()) return 0;
      if (position === 2) setPosition(1);
      return stops[position] ?? 0;
    },
  };
}
