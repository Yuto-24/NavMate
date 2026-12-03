import { memo } from "react";
import { CircleMarker, Polygon, Polyline, Tooltip } from "react-leaflet";
import { notamDisplayCopy } from "../notamPresentation";
import type { LocatedNotam } from "./NotamPanel";

export const NotamMapOverlay = memo(function NotamMapOverlay({ item, highlighted = false, onInspect }: {
  item: LocatedNotam; highlighted?: boolean; onInspect: (item: LocatedNotam) => void;
}) {
  const { place, name } = item;
  const eventHandlers = { click: () => onInspect(item) };
  const stateClass = highlighted ? " is-selected" : "";
  const color = "#b24719";
  return <>
    {place.areas.map((area, index) => <Polygon key={index} className={`notam-map-area${stateClass}`}
      positions={area.rings.map(ring => ring.map(([lat, lon]): [number, number] => [lat, lon]))}
      pathOptions={{ color, weight: highlighted ? 3 : 1.5, opacity: highlighted ? 1 : 0.55,
        fillOpacity: highlighted ? 0.18 : 0.07, bubblingMouseEvents: false,
        ...(area.source === "text" && { dashArray: "6 4" }) }}
      eventHandlers={eventHandlers}><Tooltip>{name} · {area.source === "text" ? notamDisplayCopy.textArea : "影響範囲"}</Tooltip></Polygon>)}
    {place.lines.map((line, index) => <Polyline key={index} className={`notam-map-line${stateClass}`}
      positions={line.map(([lat, lon]): [number, number] => [lat, lon])}
      pathOptions={{ color, weight: highlighted ? 4 : 2, opacity: highlighted ? 1 : 0.65,
        bubblingMouseEvents: false }} eventHandlers={eventHandlers}>
      <Tooltip>{name} · {notamDisplayCopy.textLine}</Tooltip>
    </Polyline>)}
    {place.points.map((point, index) => <CircleMarker key={index} className={`notam-map-point${stateClass}`} center={[point.at[0], point.at[1]]}
      radius={highlighted ? (place.areas.length ? 3 : 6) : 4}
      pathOptions={{ color, weight: highlighted ? 2 : 1.5, opacity: highlighted ? 1 : 0.6,
        fillOpacity: highlighted ? 0.8 : 0.35, bubblingMouseEvents: false }}
      eventHandlers={eventHandlers}><Tooltip>{name} · {notamDisplayCopy.coordinate} {point.original}</Tooltip></CircleMarker>)}
  </>;
});
