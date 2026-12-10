import { memo } from "react";
import { Polygon, Polyline, Tooltip } from "react-leaflet";
import records from "../data/gsi-pca.json";
import type { RjfmMapReference } from "../types";

const miyazaki = "宮崎特別管制区";
export const miyazakiPca = records.find(area => area.name === miyazaki && area.kind === "Polygon")!;
export const miyazakiPcaCoordinates = miyazakiPca.positions.flat() as [number, number][];

const attribution = '<a href="https://maps.gsi.go.jp/#8/31.89/131.62/&ls=std%7Ckokuarea_tokubetsukanseiku&disp=11" target="_blank" rel="noopener noreferrer">特別管制区：国土交通省航空局（地理院地図配信）</a>';

export const PcaAirspace = memo(function PcaAirspace({ color, reference }: { color: string; reference: RjfmMapReference | null }) {
  return <>{records.map((area, index) => {
    const polygon = area.kind === "Polygon";
    const Shape = polygon ? Polygon : Polyline;
    const operational = area.name === miyazaki && reference?.pca;
    return <Shape key={index} positions={area.positions as [number, number][][]}
      smoothFactor={0} attribution={attribution}
      className={!polygon && area.name === miyazaki ? "pca-airspace rjfm-pca-boundary" : "pca-airspace"}
      pathOptions={{ color, stroke: !polygon, weight: 1.5, opacity: 0.95, fill: polygon, fillColor: "#f2a43a", fillOpacity: 0.12 }}>
      <Tooltip sticky>
        <span>{area.name}（PCA）<br />
          高度範囲（地理院地図） {area.lower}–{area.upper}
          {operational && <><br />運用判定 {operational.operationalAltitudeLowerFtMsl.toLocaleString("ja-JP")}
            –{operational.operationalAltitudeUpperFtMsl.toLocaleString("ja-JP")} ft MSL（利用者承認値）</>}
        </span>
      </Tooltip>
    </Shape>;
  })}</>;
});
