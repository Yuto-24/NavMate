import { Checkbox, Disclosure } from "./ui";
import type { CSSProperties } from "react";
import type { Feature } from "geojson";
import type { Layer } from "leaflet";
import { GeoJSON, Pane } from "react-leaflet";
import { aipCategories, type AipLayers } from "../aipAirspace";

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

export function AipAirspaceLayers({ data, hidden, imagery }: { data: AipLayers; hidden: string[]; imagery: boolean }) {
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
  </Pane>;
}

export function AipAirspaceControl({ data, hidden, onChange, pcaVisible, onPcaChange, pcaColor, imagery }: {
  data: AipLayers; hidden: string[]; onChange: (id: string) => void;
  pcaVisible: boolean; onPcaChange: (visible: boolean) => void; pcaColor: string; imagery: boolean;
}) {
  const visibleLayers = aipCategories.filter(([id]) => !hidden.includes(id));
  const failed = visibleLayers.some(([id]) => data[id] === null);
  const loading = visibleLayers.some(([id]) => data[id] === undefined);
  return <Disclosure className="aip-layer-control" title="空域表示">
    <div className={`aip-layer-options${imagery ? " is-imagery" : ""}`}>
      <label style={{ "--airspace-color": pcaColor } as CSSProperties}>
        <Checkbox checked={pcaVisible} onChange={event => onPcaChange(event.target.checked)} />特別管制区（PCA）
      </label>
      {aipCategories.map(([id, label, color, imageryColor]) => <label key={id} style={{ "--airspace-color": imagery ? imageryColor : color } as CSSProperties}>
        <Checkbox checked={!hidden.includes(id)} onChange={() => onChange(id)} />{label}
      </label>)}
      {(failed || loading) && <p role="status">{failed ? "AIP空域を読み込めませんでした。再読み込みしてください。" : "AIP空域を読み込み中…"}</p>}
    </div>
  </Disclosure>;
}
