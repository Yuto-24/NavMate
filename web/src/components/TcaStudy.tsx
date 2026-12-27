import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { CircleMarker, Polyline, useMap } from "react-leaflet";
import { tcaColors } from "../tca";
import { loadTcaStudy, type Study } from "../tcaStudyData";

const estimate = "#D9480F";
const chart = "#5B4B8A";

export default function TcaStudy({ imagery }: { imagery: boolean }) {
  const map = useMap();
  const [data, setData] = useState<Study | null>();
  const magnetic = new URLSearchParams(location.search).get("bearing") === "magnetic";

  useEffect(() => {
    const controller = new AbortController();
    loadTcaStudy(controller.signal)
      .then(value => { if (!controller.signal.aborted) setData(value); })
      .catch(() => { if (!controller.signal.aborted) setData(null); });
    return () => controller.abort();
  }, []);

  if (data === undefined) return null;
  const existing = imagery ? tcaColors.imagery : tcaColors.standard;
  const legend = createPortal(<div className="tca-study-key" style={{
    position: "absolute", left: 10, bottom: 24, zIndex: 750, pointerEvents: "none",
    background: "rgba(255,255,255,.96)", padding: "6px 9px", border: "1px solid #ccd2d7",
    borderRadius: 4, color: "#183344", fontSize: 12, lineHeight: 1.5,
  }}>
    <strong>TCA 境界比較（検証専用・運航不可）</strong>
    {data ? <>
      <div style={{ display: "flex", gap: 8 }}>
        {[[existing, "dashed", "既存TCA"], [estimate, "solid", "試算線"], [chart, "dotted", "原図"]].map(
          ([color, style, label]) => <span key={label}>
            <span style={{ display: "inline-block", width: 17, marginRight: 3, verticalAlign: "middle",
              borderTop: `3px ${style} ${color}` }} />{label}
          </span>)}
      </div>
      <div>{magnetic ? "無印：局偏差仮定（SDE 9°W・MIS/KMC 8°W）" : "無印：真方位仮定"}</div>
    </> : <div>試算を表示できません。試算データを確認して再読み込みしてください。</div>}
  </div>, map.getContainer());

  return <>
    {legend}
    {data && <>
      <Polyline className="tca-study-trace" positions={Object.values(data.trace).flat()}
        interactive={false} smoothFactor={0}
        pathOptions={{ color: chart, dashArray: "2 4", weight: 1.5, opacity: 0.65 }} />
      <Polyline className="tca-study-lines" positions={Object.values(magnetic ? data.magnetic : data.true).flat()}
        interactive={false} smoothFactor={0}
        pathOptions={{ color: estimate, weight: 2.5, opacity: 0.95 }} />
      {Object.entries(data.stations).map(([name, center]) =>
        <CircleMarker key={name} center={center} radius={4} interactive={false}
          pathOptions={{ color: estimate, weight: 2, fillColor: "#fff", fillOpacity: 1 }} />)}
    </>}
  </>;
}
