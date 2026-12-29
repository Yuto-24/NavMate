import { Tooltip, type Map as LeafletMap } from "leaflet";
import { useEffect } from "react";
import { useMap } from "react-leaflet";

const directions = [[0, -1], [1, 0], [-1, 0], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1]] as const;

function placeLabels(map: LeafletMap, compact: boolean) {
  const container = map.getContainer();
  const frame = container.getBoundingClientRect();
  const labels: { element: HTMLElement; x: number; y: number }[] = [];
  map.eachLayer(layer => {
    if (!(layer instanceof Tooltip)) return;
    const element = layer.getElement();
    const location = layer.getLatLng();
    if (!element?.classList.contains("route-map-label") || !location) return;
    const point = map.latLngToContainerPoint(location);
    element.style.removeProperty("translate");
    element.style.removeProperty("--leader-length");
    if (point.x >= 0 && point.x <= frame.width && point.y >= 0 && point.y <= frame.height) {
      labels.push({ element, x: point.x + frame.left, y: point.y + frame.top });
    }
  });
  const arrange = compact || window.matchMedia("(max-width: 700px)").matches;
  container.classList.toggle("arrange-labels", arrange);
  if (!arrange) return;

  const obstacles = Array.from(container.closest(".map-frame")!.querySelectorAll(
    ".map-toolbar, .map-route-edit, .leaflet-control",
  ), el => el.getBoundingClientRect());
  for (const { x, y } of labels) obstacles.push(new DOMRect(x - 9, y - 9, 18, 18));

  // Keep Leaflet's positioning transform intact during pan and animated zoom.
  const measured = labels.map(label => ({ ...label, rect: label.element.getBoundingClientRect() }));
  for (const { element, x, y, rect } of measured) {
    let bestScore = Infinity;
    let best = rect;
    for (const distance of [16, 24, 36]) {
      for (const [dx, dy] of directions) {
        const gap = dx && dy ? distance / Math.SQRT2 : distance;
        const box = new DOMRect(
          x + dx * gap + (dx - 1) * rect.width / 2,
          y + dy * gap + (dy - 1) * rect.height / 2,
          rect.width, rect.height,
        );
        const overlap = (other: DOMRect) =>
          Math.max(0, Math.min(box.right, other.right) - Math.max(box.left, other.left)) *
          Math.max(0, Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top));
        let score = 2 * (box.width * box.height - overlap(frame));
        for (const obstacle of obstacles) score += overlap(obstacle);
        if (score < bestScore) {
          best = box;
          bestScore = score;
        }
        if (!score) break;
      }
      if (!bestScore) break;
    }
    obstacles.push(new DOMRect(best.left - 4, best.top - 4, best.width + 8, best.height + 8));
    const ax = Math.max(best.left, Math.min(best.right, x));
    const ay = Math.max(best.top, Math.min(best.bottom, y));
    element.style.translate = `${best.left - rect.left}px ${best.top - rect.top}px`;
    element.style.setProperty("--leader-x", `${ax - best.left - 1}px`);
    element.style.setProperty("--leader-y", `${ay - best.top - 1}px`);
    element.style.setProperty("--leader-angle", `${Math.atan2(y - ay, x - ax)}rad`);
    element.style.setProperty("--leader-length", `${Math.max(0, Math.hypot(y - ay, x - ax) - 8)}px`);
  }
}

export function RouteLabelLayout({ compact = false }: { compact?: boolean }) {
  const map = useMap();
  useEffect(() => {
    let frame = 0;
    const observer = new MutationObserver(schedule);
    function observe() {
      observer.observe(map.getPanes().tooltipPane, {
        childList: true, characterData: true, subtree: true,
        ...(compact && { attributeFilter: ["style"] }),
      });
    }
    function schedule() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        observer.disconnect();
        placeLabels(map, compact);
        observe();
      });
    }
    observe();
    map.on("moveend resize", schedule);
    schedule();
    return () => {
      observer.disconnect();
      map.off("moveend resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, [map, compact]);
  return null;
}
