import { divIcon } from "leaflet";
import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo } from "react";
import { Marker, Popup, useMap } from "react-leaflet";
import type { SeaInterval } from "../sea";
import { IconButton } from "./ui";

const icon = divIcon({ className: "sea-peak-marker", iconSize: [20, 18] });

export function SeaPeak({ interval, peak, onClose }: {
  interval: SeaInterval;
  peak: NonNullable<SeaInterval["peak"]>;
  onClose: () => void;
}) {
  const map = useMap();
  const [lon, lat] = peak.coordinate;
  const position = useMemo<[number, number]>(() => [lat, lon], [lat, lon]);
  useLayoutEffect(() => {
    map.getContainer().closest(".route-workspace")?.scrollIntoView({ block: "start" });
    map.setView(position, Math.max(12, map.getZoom()), { animate: false });
  }, [map, position]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [onClose]);

  return <>
    <Marker position={position} icon={icon} interactive={false} keyboard={false} />
    <Popup position={position} className="sea-peak-popup" offset={[0, -8]}
      autoPanPaddingTopLeft={[12, 84]} maxWidth={240} closeButton={false}
      closeOnClick={false} closeOnEscapeKey={false}>
      <IconButton aria-label="最高標高地点の表示を閉じる" onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </IconButton>
      <strong>{interval.from_name} → {interval.to_name}</strong>
      <div>SEA {interval.automatic_ft}{interval.reference ? "*" : ""} ft</div>
      <div>最高標高 {peak.elevation_m} m・{peak.source === "KML" ? "KML地形点" : "国土地理院 DEM10B"}</div>
    </Popup>
  </>;
}
