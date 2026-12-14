import { memo } from "react";
import { CircleMarker, Polygon, Polyline, Tooltip } from "react-leaflet";
import { notamDisplayCopy } from "../notamPresentation";
import type { LocatedNotam } from "./NotamPanel";

const outlineColor = (imagery: boolean) => imagery ? "#f6ed13" : "#0046bf";

// A band is assembled from overlapping strips and turn sectors. Stroke
// its combined silhouette so the joints don't look like extra boundaries.
export function NotamBandOutline({ imagery }: { imagery: boolean }) {
  return <svg width={0} height={0} aria-hidden="true" style={{ position: "absolute" }}>
    <defs>{[false, true].map(selected =>
      <filter key={String(selected)} id={selected ? "notam-band-selected" : "notam-band"} x="-30%" y="-30%" width="160%" height="160%">
        <feMorphology in="SourceAlpha" operator="dilate" radius={selected ? 1.5 : 1} result="expanded" />
        <feComposite in="expanded" in2="SourceAlpha" operator="out" result="rim" />
        <feFlood floodColor={outlineColor(imagery)} floodOpacity={selected ? 1 : 0.8} result="color" />
        <feComposite in="color" in2="rim" operator="in" result="outline" />
        <feComponentTransfer in="SourceGraphic" result="fill">
          <feFuncA type="linear" slope={selected ? 0.48 : 0.24} />
        </feComponentTransfer>
        <feMerge><feMergeNode in="fill" /><feMergeNode in="outline" /></feMerge>
      </filter>
    )}</defs>
  </svg>;
}

export const NotamMapOverlay = memo(function NotamMapOverlay({ item, imagery, highlighted = false, onInspect }: {
  item: LocatedNotam; imagery: boolean; highlighted?: boolean; onInspect: (item: LocatedNotam) => void;
}) {
  const { place, name } = item;
  const eventHandlers = { click: () => onInspect(item) };
  const stateClass = (item.distant ? " notam-map-distant" : "") + (highlighted ? " is-selected" : "");
  const muted = imagery ? (highlighted ? "#f1f5f9" : "#cbd5e1") : (highlighted ? "#334155" : "#64748b");
  const opacity = highlighted ? 0.95 : imagery ? 0.5 : 0.45;
  const fillOpacity = highlighted ? (imagery ? 0.30 : 0.28) : (imagery ? 0.12 : 0.10);
  const color = item.distant ? muted : item.referenceOnly ? "#9a5200" : outlineColor(imagery);
  const fillColor = item.distant ? (highlighted ? (imagery ? "#cbd5e1" : "#64748b") : "#94a3b8") : item.referenceOnly ? "#f4ab3e" : imagery ? color : "#3779ff";
  return <>
    {place.areas.map((area, index) => {
      const rings = area.rings.map(ring => ring.map(([lat, lon]): [number, number] => [lat, lon]));
      return <Polygon key={`${index}:${area.union ? "band" : "area"}`} className={`notam-map-area${area.union && !item.distant ? " notam-map-band" : ""}${stateClass}`}
        positions={area.union ? rings.map(ring => [ring]) : rings}
        pathOptions={{ color, weight: highlighted ? 3 : 1.5, opacity: item.distant ? opacity : highlighted ? 1 : 0.55,
          fillColor, ...((area.inferred || area.outline) && { dashArray: "5 4" }), fillOpacity: area.outline ? 0 : item.distant ? fillOpacity : area.union ? 1 : highlighted ? 0.48 : 0.24, bubblingMouseEvents: false,
          ...(area.union && { stroke: false, fillRule: "nonzero" }) }}
        eventHandlers={eventHandlers}><Tooltip>{name} · {area.inferred ? notamDisplayCopy.inferredArea : area.source === "text" ? notamDisplayCopy.textArea : "影響範囲"}</Tooltip></Polygon>;
    })}
    {place.lines.map((line, index) => <Polyline key={index} className={`notam-map-line${stateClass}`}
      positions={line.coordinates.map(([lat, lon]): [number, number] => [lat, lon])}
      pathOptions={{ color, weight: highlighted ? 4 : 2, opacity: item.distant ? opacity : highlighted ? 1 : 0.65,
        bubblingMouseEvents: false }} eventHandlers={eventHandlers}>
      <Tooltip>{name} · {line.source === "text" ? notamDisplayCopy.textLine : "影響範囲"}</Tooltip>
    </Polyline>)}
    {place.points.map((point, index) => <CircleMarker key={index} className={"notam-map-point" + (item.referenceOnly ? " notam-map-reference-point" : "") + stateClass} center={[point.at[0], point.at[1]]}
      radius={highlighted ? (place.areas.length ? 3 : 6) : 4}
      pathOptions={{ color, weight: highlighted ? 2 : 1.5, opacity: item.distant ? (highlighted ? 1 : opacity + 0.1) : highlighted ? 1 : 0.6,
        fillColor, fillOpacity: item.distant ? (highlighted ? (imagery ? 0.95 : 0.90) : opacity) : highlighted ? 1 : 0.8, bubblingMouseEvents: false }}
      eventHandlers={eventHandlers}><Tooltip>{name} · {item.referenceOnly ? "参考座標（影響範囲未確定）" : point.original ? notamDisplayCopy.coordinate : "影響範囲"} {point.original}</Tooltip></CircleMarker>)}
  </>;
});
