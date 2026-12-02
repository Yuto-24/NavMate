import { CircleMarker, Polygon, Tooltip } from "react-leaflet";
import { notamDisplayCopy } from "../notamPresentation";
import type { SelectedNotam } from "./NotamPanel";

export function NotamMapOverlay({ selected, onInspect }: { selected: SelectedNotam; onInspect: () => void }) {
  const { place, name } = selected;
  const eventHandlers = { click: onInspect };
  return <>
    {place.areas.map((area, index) => <Polygon key={index}
      positions={area.rings.map(ring => ring.map(([lat, lon]): [number, number] => [lat, lon]))}
      pathOptions={{ color: "#b24719", weight: 3, fillOpacity: 0.16, bubblingMouseEvents: false,
        className: "notam-map-area", ...(area.source === "text" && { dashArray: "6 4" }) }}
      eventHandlers={eventHandlers}><Tooltip>{name} · {area.source === "text" ? notamDisplayCopy.textArea : "影響範囲"}</Tooltip></Polygon>)}
    {place.points.map((point, index) => <CircleMarker key={index} center={[point.at[0], point.at[1]]} radius={6}
      pathOptions={{ color: "#b24719", fillOpacity: 0.8, bubblingMouseEvents: false, className: "notam-map-point" }}
      eventHandlers={eventHandlers}><Tooltip>{name} · {notamDisplayCopy.coordinate} {point.original}</Tooltip></CircleMarker>)}
    {place.reference && <CircleMarker center={[place.reference[0], place.reference[1]]} radius={8}
      pathOptions={{ color: "#374151", dashArray: "3 3", fill: false, bubblingMouseEvents: false }}
      eventHandlers={eventHandlers}><Tooltip>{name} · {notamDisplayCopy.airportReference}</Tooltip></CircleMarker>}
  </>;
}
