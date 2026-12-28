import { divIcon, type Marker as LeafletMarker, type Popup as LeafletPopup } from "leaflet";
import { X } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef } from "react";
import { Marker, Popup, useMap } from "react-leaflet";
import type { SeaInterval, SeaPeak } from "../sea";
import { IconButton } from "./ui";

type Point = { interval: SeaInterval; peak: SeaPeak; provisional: boolean };
type Detail = { key: string; focus: boolean };

export function SeaPeaks({ intervals, pending, progress, detail, onDetail }: {
  intervals: SeaInterval[];
  pending: ReadonlySet<string>;
  progress: { key: string; peak: SeaPeak } | null;
  detail: Detail | null;
  onDetail: (detail: Detail | null) => void;
}) {
  const groups = new Map<string, Point[]>();
  for (const interval of intervals) {
    const provisional = pending.has(interval.key);
    const peak = provisional ? (progress?.key === interval.key ? progress.peak : null) : interval.peak;
    if (!peak || !interval.geometry_valid || (!provisional && interval.automatic_ft == null)) continue;
    const key = peak.coordinate.join(",");
    const points = groups.get(key) ?? [];
    points.push({ interval, peak, provisional });
    groups.set(key, points);
  }
  const map = useMap();
  const focusInterval = useEffectEvent((key: string) => {
    const peak = intervals.find(interval => interval.key === key)?.peak;
    if (!peak || pending.has(key)) return;
    const [lon, lat] = peak.coordinate;
    map.getContainer().closest(".route-workspace")?.scrollIntoView({ block: "start" });
    map.setView([lat, lon], Math.max(12, map.getZoom()), { animate: false });
  });
  useLayoutEffect(() => {
    if (detail?.focus) focusInterval(detail.key);
  }, [detail]);

  useEffect(() => {
    if (!detail) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDetail(null);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [detail, onDetail]);

  return <>{[...groups.values()].map(points => {
    const first = points[0]!;
    const selected = points.some(point => point.interval.key === detail?.key);
    return <PeakMarker key={first.interval.key} points={points} selected={selected}
      onClick={() => onDetail(selected ? null : { key: first.interval.key, focus: false })}
      onClose={() => onDetail(null)} />;
  })}</>;
}

function PeakMarker({ points, selected, onClick, onClose }: {
  points: Point[];
  selected: boolean;
  onClick: () => void;
  onClose: () => void;
}) {
  const map = useMap();
  const marker = useRef<LeafletMarker>(null);
  const popup = useRef<LeafletPopup>(null);
  const { peak } = points[0]!;
  const [lon, lat] = peak.coordinate;
  const position = useMemo<[number, number]>(() => [lat, lon], [lat, lon]);
  const count = points.length;
  const provisional = points.some(point => point.provisional);
  const label = points.map(({ interval, peak, provisional }) =>
    `${interval.from_name} → ${interval.to_name}の最高標高地点（${provisional ? "暫定" : "確定"}、標高 ${peak.elevation_m} m）`).join("、");
  const icon = useMemo(() => divIcon({
    className: `sea-peak-marker${provisional ? " is-provisional" : ""}`,
    iconSize: [32, 32],
    html: count > 1 ? `<span>${count}</span>` : "",
  }), [count, provisional]);
  useEffect(() => {
    marker.current?.getElement()?.setAttribute("aria-label", label);
  }, [label, icon]);
  useEffect(() => {
    const element = popup.current?.getElement();
    if (!selected || !element) return;
    // Fit the detail inside the existing viewport without panning or loading more map tiles.
    const fit = () => {
      const point = map.latLngToContainerPoint(position);
      const { x: width, y: height } = map.getSize();
      const half = element.offsetWidth / 2 + 8;
      const shift = Math.max(half - point.x, Math.min(0, width - half - point.x));
      element.style.setProperty("--peak-shift", `${shift}px`);
      const above = point.y - 84;
      const below = height - point.y - 32;
      element.classList.toggle("below", below > above);
      element.style.setProperty("--peak-height", `${Math.max(48, Math.max(above, below) - 28)}px`);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    map.on("moveend resize", fit);
    fit();
    return () => {
      observer.disconnect();
      map.off("moveend resize", fit);
    };
  }, [map, selected, position]);

  return <>
    <Marker ref={marker} autoPanOnFocus={false} position={position} icon={icon} eventHandlers={{ click: onClick }} />
    {selected && <Popup ref={popup} pane="popupPane" position={position} className="sea-peak-popup" offset={[0, -8]}
      autoPan={false} maxWidth={240}
      closeButton={false} closeOnClick={false} closeOnEscapeKey={false}>
      <IconButton aria-label="最高標高地点の詳細を閉じる" onClick={onClose}>
        <X size={16} aria-hidden="true" />
      </IconButton>
      {points.map(({ interval, peak, provisional }) => <div key={interval.key}>
        <strong>{interval.from_name} → {interval.to_name}</strong>
        <div>{provisional ? "暫定" : `SEA ${interval.automatic_ft}${interval.reference ? "*" : ""} ft`}</div>
        <div>最高標高 {peak.elevation_m} m・{peak.source === "KML" ? "KML地形点" : "国土地理院 DEM10B"}</div>
      </div>)}
    </Popup>}
  </>;
}
