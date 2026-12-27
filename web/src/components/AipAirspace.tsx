import { lazy, Suspense } from "react";
import { Checkbox, Disclosure } from "./ui";
import type { Feature } from "geojson";
import type { Layer } from "leaflet";
import { tcaColors, tcaSectors } from "../tca";
import { GeoJSON, Pane, Polygon } from "react-leaflet";
import { aipCategories, type AipLayers } from "../aipAirspace";

const Study = import.meta.env?.MODE === "tca-study" && import.meta.env.VITE_CALCULATION_MODE === "local"
  && location.hostname === "127.0.0.1" ? lazy(() => import("./TcaStudy")) : null;

function bindRestrictedTooltip(feature: Feature, layer: Layer) {
  const attributes = feature.properties?.source_attributes ?? {};
  const value = (key: string) => typeof attributes[key] === "string" && attributes[key].trim()
    ? attributes[key] : "記載なし";
  const content = document.createElement("div");
  content.style.whiteSpace = "pre-line";
  content.style.width = "max-content";
  content.style.maxWidth = "260px";
  content.style.overflowWrap = "anywhere";
  const title = document.createElement("strong");
  title.textContent = typeof attributes.ID_NAME === "string" && attributes.ID_NAME.trim()
    ? attributes.ID_NAME : "飛行制限空域";
  content.append(title, document.createTextNode([
    "",
    `区分: ${value("AREA")}`,
    `下限: ${value("ALT_LOWER")}`,
    `上限: ${value("ALT_UPPER")}`,
    "使用状況・NOTAMは別途確認",
  ].join("\n")));
  layer.bindTooltip(content, { sticky: true });
}

export function AipAirspaceLayers({ data, hidden, imagery, tcaVisible }: { tcaVisible: boolean; data: AipLayers; hidden: string[]; imagery: boolean }) {
  return <Pane name="aip-airspace" style={{ zIndex: 350, pointerEvents: "none" }}>
    {aipCategories.map(([id, , color, imageryColor]) => {
      const layer = data[id];
      if (!layer || hidden.includes(id)) return null;
      const restricted = id === "Restricted_area_Airspace_restrictions";
      return <GeoJSON
        key={id} data={layer} interactive={restricted}
        bubblingMouseEvents={true}
        onEachFeature={restricted ? bindRestrictedTooltip : undefined}
        style={{ className: `aip-airspace aip-${id}`, color: imagery ? imageryColor : color, weight: imagery ? 2.5 : 1.5, opacity: 1, fillOpacity: 0.04 }}
      />;
    })}
    {tcaVisible && tcaSectors.map(({ area, sector, positions }) => (
      <Polygon key={area + sector} positions={positions} interactive={false} smoothFactor={0}
        className="tca-airspace" pathOptions={{
          color: imagery ? tcaColors.imagery : tcaColors.standard, dashArray: "6 4",
          weight: imagery ? 2 : 1.75, fillOpacity: imagery ? 0.09 : 0.06,
        }} />
    ))}
    {Study && tcaVisible && <Suspense fallback={null}><Study imagery={imagery} /></Suspense>}
  </Pane>;
}

export function AipAirspaceControl({ data, hidden, onChange, pcaVisible, onPcaChange, pcaColor, tcaVisible, onTcaChange, imagery }: {
  tcaVisible: boolean; onTcaChange: (visible: boolean) => void;
  data: AipLayers; hidden: string[]; onChange: (id: string) => void;
  pcaVisible: boolean; onPcaChange: (visible: boolean) => void; pcaColor: string; imagery: boolean;
}) {
  const visibleLayers = aipCategories.filter(([id]) => !hidden.includes(id));
  const failed = visibleLayers.some(([id]) => data[id] === null);
  const loading = visibleLayers.some(([id]) => data[id] === undefined);
  return <Disclosure className="aip-layer-control" title="空域表示">
    <div className="aip-layer-options">
      <label>
        <Checkbox swatch={pcaColor} contrast={imagery} checked={pcaVisible} onChange={event => onPcaChange(event.target.checked)} />特別管制区（PCA）
      </label>
      <label>
        <Checkbox swatch={imagery ? tcaColors.imagery : tcaColors.standard} contrast={imagery}
          checked={tcaVisible} onChange={event => onTcaChange(event.target.checked)} />TCA（一部収録）
      </label>
      {aipCategories.map(([id, label, color, imageryColor]) => <label key={id}>
        <Checkbox swatch={imagery ? imageryColor : color} contrast={imagery} checked={!hidden.includes(id)} onChange={() => onChange(id)} />{label}
      </label>)}
      {(failed || loading) && <p role="status">{failed ? "AIP空域を読み込めませんでした。再読み込みしてください。" : "AIP空域を読み込み中…"}</p>}
    </div>
  </Disclosure>;
}
