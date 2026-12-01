import { Control, DomEvent, latLngBounds } from "leaflet";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useMap } from "react-leaflet";

export function FitRouteControl({ coordinates }: { coordinates: [number, number][] }) {
  const map = useMap();
  const [container] = useState(() => document.createElement("div"));
  useEffect(() => {
    const control = new Control({ position: "bottomright" });
    control.onAdd = () => container;
    DomEvent.disableClickPropagation(container);
    DomEvent.disableScrollPropagation(container);
    control.addTo(map);
    return () => {
      control.remove();
      DomEvent.off(container);
    };
  }, [container, map]);

  function fitRoute() {
    const bounds = latLngBounds(coordinates);
    if (!bounds.isValid()) return;
    const singleLocation = bounds.getSouthWest().equals(bounds.getNorthEast(), 0);
    map.fitBounds(bounds, {
      animate: false,
      padding: [28, 28],
      maxZoom: singleLocation ? 10 : map.getMaxZoom(),
    });
  }

  return createPortal(
    <button type="button" className="secondary-button map-fit-route" disabled={!coordinates.length} onClick={fitRoute}>
      経路全体を表示
    </button>,
    container,
  );
}
