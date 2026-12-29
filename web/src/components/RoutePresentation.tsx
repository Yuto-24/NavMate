import { ArrowDownRight } from "lucide-react";
import { Input, Section } from "./ui";
import { useEffect, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { CircleMarker, Polyline, Tooltip } from "react-leaflet";
import type { NavSection, RouteNode, VisualReference } from "../types";

export function RouteLine({ positions }: { positions: [number, number][] | [number, number][][] }) {
  return (
    <Polyline
      className="planning-route-line"
      positions={positions}
      smoothFactor={0.5}
      pathOptions={{ color: "#173b5e", weight: 4 }}
    />
  );
}

export function RouteMarkers({ nodes }: { nodes: RouteNode[] }) {
  return nodes.map((node) => {
    const isVrep = node.role === "VISUAL_REPORTING_POINT" || node.reference_snapshot?.kind === "VISUAL_REPORTING_POINT";
    const isAirport = node.role === "AIRPORT" || node.role === "DESTINATION";
    return (
      <CircleMarker
        key={node.id}
        center={[node.latitude_deg, node.longitude_deg]}
        radius={isAirport ? 9 : isVrep ? 8 : 6}
        pathOptions={{
          color: isVrep ? "#0c7c78" : "#0b1f33",
          fillColor: isVrep ? "#0c7c78" : isAirport ? "#0b1f33" : "#ffffff",
          fillOpacity: 1,
          weight: 3,
        }}
      >
        <Tooltip className="route-map-label" permanent direction="top" offset={[0, -7]}>
          {isVrep ? node.name + " (VREP)" : node.name}
        </Tooltip>
      </CircleMarker>
    );
  });
}

export function CheckPointMarker({ checkPoint }: { checkPoint: VisualReference }) {
  return (
    <CircleMarker
      className="checkpoint-confirmed-marker"
      center={[checkPoint.latitude_deg, checkPoint.longitude_deg]}
      radius={7}
      pathOptions={{
        color: "#9b5b13",
        fillColor: "#fff7e8",
        fillOpacity: 1,
        weight: 3,
      }}
    >
      <Tooltip className="route-map-label" permanent direction="right" offset={[8, 0]}>
        CP {checkPoint.name}
      </Tooltip>
    </CircleMarker>
  );
}

function RouteTimelineNode({ node, index, altitude, children }: {
  node: RouteNode;
  index: number;
  altitude?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`timeline-node${altitude ? " has-node-altitude" : ""}`}>
      {children}
      {altitude && <div className="timeline-node-altitude">{altitude}</div>}
      <small className="timeline-node-kind">
        {index === 0 ? "FROM" : node.role === "DESTINATION" ? "TO" : node.role === "VISUAL_REPORTING_POINT" ? "VREP" : "WP"}
      </small>
    </div>
  );
}

export function AltitudeInput({ value, ...props }: ComponentPropsWithoutRef<"input"> & { value: string }) {
  const formatted = /^\d{1,5}$/.test(value);
  return (
    <span className="altitude-unit-input">
      <Input
        {...props}
        type="number"
        inputMode="numeric"
        min="100"
        max="25000"
        step="100"
        value={value}
        aria-description="単位 ft"
      />
      <span aria-hidden="true">ft</span>
      {formatted && (
        <span aria-hidden="true" className="altitude-readout">{Number(value).toLocaleString("ja-JP")} ft</span>
      )}
    </span>
  );
}

export function RouteWorkspaceLayout({ children, map, footer, weatherProfile, building, hasProject, onClickCapture }: {
  children: ReactNode;
  map: ReactNode;
  footer?: ReactNode;
  weatherProfile?: ReactNode;
  building?: boolean;
  hasProject: boolean;
  onClickCapture?: React.MouseEventHandler<HTMLElement>;
}) {
  useEffect(() => {
    const workspace = document.querySelector<HTMLElement>(".app-workspace");
    if (!workspace) return;
    const update = () => workspace.style.setProperty("--workspace-top", `${workspace.getBoundingClientRect().top + window.scrollY}px`);
    const observer = new ResizeObserver(update);
    const observeSiblings = () => {
      observer.disconnect();
      for (let sibling = workspace.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        observer.observe(sibling);
      }
      update();
    };
    const mutation = new MutationObserver(observeSiblings);
    mutation.observe(workspace.parentElement!, { childList: true });
    observeSiblings();
    window.addEventListener("resize", update);
    return () => { observer.disconnect(); mutation.disconnect(); window.removeEventListener("resize", update); };
  }, []);

  return (
    <section className={`route-workspace${building ? " is-route-building" : hasProject ? " has-project" : ""}${weatherProfile ? " has-wx-profile" : ""}`}
      aria-label="経路地図とLeg設定" onClickCapture={onClickCapture}>
      {map}
      <div className="planning-pane">
        <div className="planning-pane-scroll">{children}</div>
        {footer !== undefined && <div className="planning-pane-footer">{footer}</div>}
      </div>
      {weatherProfile}
    </section>
  );
}

export function RouteTimeline({ children, actions, editor }: {
  children: ReactNode; actions?: ReactNode; editor?: ReactNode;
}) {
  return (
    <Section title="経路" actions={actions}>
      {editor}
      <ol className="route-timeline">{children}</ol>
    </Section>
  );
}

export function RouteTimelineStop({ node, index, section, displayName, altitude, metrics, phase,
  leadCheckPoint, children, details }: {
  node: RouteNode;
  index: number;
  section?: NavSection;
  displayName: string;
  altitude?: ReactNode;
  metrics?: ReactNode;
  phase?: string;
  leadCheckPoint?: ReactNode;
  children: ReactNode;
  details?: ReactNode;
}) {
  const approach = node.role === "VISUAL_REPORTING_POINT" && section?.phase === "VISUAL_ARRIVAL";
  return (
    <li className="timeline-stop" data-node-id={node.id} data-node-role={node.role}>
      <RouteTimelineNode node={node} index={index}
        altitude={approach || node.role === "DESTINATION" ? altitude : undefined}>
        {children}
      </RouteTimelineNode>
      <section className={section ? `timeline-leg${approach ? " is-visual-arrival" : ""}${leadCheckPoint ? " has-checkpoints" : ""}` : "timeline-arrival"}
        aria-label={section ? `${displayName}から次の地点までの区間` : "到着空港の高度"}
        data-section-id={section?.id} data-from-node-id={section?.from_node_id} data-to-node-id={section?.to_node_id}>
        {section && !approach && leadCheckPoint && metrics}
        {section && (
          <div className="timeline-leg-row">
            {approach ? (
              <strong className="timeline-approach">
                進入 <ArrowDownRight aria-hidden="true" size={14} />
              </strong>
            ) : (
              <>
                {leadCheckPoint}
                <div className="timeline-leg-controls">
                  {altitude}
                  {phase && (
                    <div className="timeline-phase">
                      <span className="fixed-phase" aria-label={`${displayName}出発Legの固定Phase`}>{phase}</span>
                    </div>
                  )}
                </div>
              </>
            )}
            {(approach || !leadCheckPoint) && metrics}
          </div>
        )}
        {details}
      </section>
    </li>
  );
}
