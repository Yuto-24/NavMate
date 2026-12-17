import { CorrectionMessage, correctionProps } from "./CalculationCorrection";
import { Button, IconButton, Input, Section, Select } from "./ui";
import { routeNodeName } from "../routePointDisplay";
import { MapResizeHandle } from "./MapResizeHandle";
import { AipAirspaceControl, AipAirspaceLayers } from "./AipAirspace";
import { aipCategories, aipPreferenceKey, defaultHiddenAipCategories, pcaPreferenceKey, pcaColors, loadAipLayer, loadNotamAipReference, type AipLayers, type AipAirspace } from "../aipAirspace";
import { ArrowDownRight, Maximize, Minimize, Pencil, Scan } from "lucide-react";
import { MapDraftLayers, RouteDraftHeading, RouteStrip, type MapRouteBuilderProps } from "./MapRouteBuilder";
import { MapViewport } from "./MapViewport";
import { RouteLabelLayout } from "./RouteLabelLayout";
import { MapBackground } from "./MapBackground";
import type { KeyValueStorage } from "../platform";
import type { ComponentPropsWithoutRef, Dispatch, SetStateAction, ReactNode } from "react";
import type { CheckPointDraft, NodeNameDraft } from "../applicationSession";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CircleMarker,
  MapContainer,
  Pane,
  Polygon,
  Polyline,
  Tooltip,
  useMap,
  useMapEvents,
} from "react-leaflet";
import { latLngBounds, type Map as LeafletMap, type LatLngBoundsExpression } from "leaflet";
import { checkPointRuler } from "../checkPointRuler";
import { planningMapMaxZoom, planningRoutePaths } from "../planningRouteGeometry";
import { patternAltitudeFtMsl } from "../forms";
import { PcaAirspace, miyazakiPca, miyazakiPcaCoordinates } from "./PcaAirspace";
import {
  fetchRjfmTrainingAirspace,
  isApprovedRjfmAirspaceReference,
  type RjfmTrainingAirspaceBoundary,
  type RjfmTrainingAirspacePolygon,
} from "../rjfmAirspace";
import type {
  AltitudeGuidance,
  AltitudeInputMode,
  AirportOption,
  CalculationOutcome,
  CheckPointInput,
  CheckPointPlanning,
  FlightPhase,
  NavSection,
  Project,
  RjfmMapReference,
  RouteCandidate,
} from "../types";
import { CheckPointEditor } from "./CheckPointEditor";
import { rjfmCandidateClass, rjfmStatusLabels } from "./RjfmGuidancePanel";
import { RouteConfirmation } from "./RouteConfirmation";
import "./RouteWorkspacePhase.css";
import { localMode } from "../executionMode";
import { NotamPanel, scrollToNotam, type LocatedNotam } from "./NotamPanel";
import { NotamBandOutline, NotamMapOverlay } from "./NotamMapOverlay";
import { notamProjectScope, type NotamExportEntry } from "../notamPresentation";
import { notamAirportPath, notamDepartureUtc, notamFeedPath, notamFirPath, notamFlightWindow } from "../notamFeed";

const deliveryPreview = import.meta.env.MODE === "notam-delivery-preview";
const airportReview = import.meta.env.MODE === "notam-airport-review";
const reviewViewport = new Map<string, string>();
const airportReviewViewport: KeyValueStorage = {
  getItem: key => reviewViewport.get(key) ?? null,
  setItem: (key, value) => { reviewViewport.set(key, value); },
  removeItem: key => { reviewViewport.delete(key); },
};
const liveAirports = import.meta.env.VITE_NOTAM_AIRPORTS === "1";
const liveFir = import.meta.env.VITE_NOTAM_FIR === "1";
const routeNotamSource = import.meta.env.MODE === "notam-preview" ? "fixture"
  : airportReview ? "airport-review" : import.meta.env.MODE === "notam-source-review" ? "archive"
  : deliveryPreview ? "preview" : liveAirports || liveFir ? "live" : null;
const routeNotamEndpoint = airportReview ? null : routeNotamSource === "fixture" ? notamFeedPath("/demo/notam.json")
  : routeNotamSource === "archive" ? notamFeedPath("/review/notam.json")
  : deliveryPreview || liveFir ? notamFirPath : null;

function destinationAirportLabel(airport: AirportOption): string {
  if (airport.patternAltitudeFtMsl === null) return `${airport.icao} ${airport.name}`;
  const roundedPatternAltitude =
    Math.floor(airport.patternAltitudeFtMsl / 100 + 0.5) * 100;
  const verification =
    airport.patternAltitudeValidationStatus === "VERIFIED" ? "" : "・未検証";
  return `${airport.icao} ${airport.name}（場周 ${roundedPatternAltitude.toLocaleString("ja-JP")} ft${verification}）`;
}

function airportNotamPath(airport: AirportOption | null) {
  return notamAirportPath(airport?.icao);
}

function MapAttributionLayout() {
  const map = useMap();
  useEffect(() => {
    map.attributionControl?.setPrefix(false);
    const attribution = map.attributionControl?.getContainer();
    const frame = map.getContainer().closest<HTMLElement>(".map-frame");
    if (!attribution || !frame) return;
    const updateHeight = () => frame.style.setProperty(
      "--map-attribution-height", `${attribution.getBoundingClientRect().height}px`,
    );
    const observer = new ResizeObserver(updateHeight);
    observer.observe(attribution);
    updateHeight();
    return () => {
      observer.disconnect();
      frame.style.removeProperty("--map-attribution-height");
    };
  }, [map]);
  return null;
}

interface RouteWorkspaceProps {
  planningPanel?: ReactNode;
  notamVorUse?: readonly string[];
  notamAirports?: { from: AirportOption | null; to: AirportOption | null };
  onNotamExport?: (scope: string, items: readonly NotamExportEntry[]) => void;
  readinessPanel?: { details: ReactNode; bar: ReactNode };
  weatherProfile?: ReactNode;
  mapBuilder?: MapRouteBuilderProps;
  onEditRoute?: () => void;
  viewportStorage: KeyValueStorage;
  viewportScope: string;
  preserveRouteViewport: boolean;
  onOpenExternalUrl: (url: string) => void;
  checkPointDraft: CheckPointDraft;
  setCheckPointDraft: Dispatch<SetStateAction<CheckPointDraft>>;
  nodeNameDraft: NodeNameDraft;
  setNodeNameDraft: Dispatch<SetStateAction<NodeNameDraft>>;
  candidate: RouteCandidate | null;
  project: Project | null;
  outcome: CalculationOutcome | null;
  calculationIsCurrent: boolean;
  showCalculatedRoutePoints: boolean;
  altitudeGuidance: AltitudeGuidance;
  rjfmMapReference: RjfmMapReference | null;
  corrections: ReadonlyMap<string, string>;
  invalidAltitudes: ReadonlyMap<string, number>;
  altitudeInputs: Record<string, string>;
  destinationAirport: AirportOption | null;
  destinationPatternAltitudeFtMsl: string;
  checkPointPlanning: CheckPointPlanning;
  busy: boolean;
  routeUseConfirmed: boolean;
  polygonRouteConfirmed: boolean;
  canConfirmRoute: boolean;
  onAltitudeInputChange: (sectionId: string, value: string) => void;
  onDestinationPatternAltitudeChange: (value: string) => void;
  onRenameRouteNode: (nodeId: string, name: string) => Promise<void>;
  onRouteUseConfirmedChange: (checked: boolean) => void;
  onPolygonRouteConfirmedChange: (checked: boolean) => void;
  onConfirmRoute: () => void;
  onReplaceCheckPoints: (checkPoints: CheckPointInput[]) => Promise<boolean>;
}

function AltitudeInput({ value, ...props }: ComponentPropsWithoutRef<"input"> & { value: string }) {
  const [editing, setEditing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Changing from formatted text to a number resets the browser selection.
  useLayoutEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);
  const formatted = !editing && /^\d{1,5}$/.test(value);
  return (
    <span className="altitude-unit-input">
      <Input
        {...props}
        ref={input}
        type={formatted ? "text" : "number"}
        inputMode="numeric"
        min="100"
        max="25000"
        step="100"
        value={formatted ? `${Number(value).toLocaleString("ja-JP")} ft` : value}
        aria-description="単位 ft"
        onFocus={() => setEditing(true)}
        onBlur={() => setEditing(false)}
      />
      {!formatted && <span aria-hidden="true">ft</span>}
    </span>
  );
}

const maxSelectableCruiseAltitudeFtMsl = 13_500;

const altitudeBasisLabels: Record<FlightPhase, string> = {
  CLIMB: "上昇先の巡航高度",
  CRUISE: "このLegの巡航高度",
  DESCENT: "降下開始時の巡航高度",
  VISUAL_ARRIVAL: "場周進入の計画高度",
};

function isFixedAltitudeMode(inputMode: AltitudeInputMode | undefined): boolean {
  return inputMode !== undefined && inputMode !== "EDITABLE";
}

function fixedAltitudeLabels(
  inputMode: AltitudeInputMode,
  altitudeFtMsl: number,
): { primary: string; detail: string; phase: string } {
  const altitude = altitudeFtMsl.toLocaleString("ja-JP");
  if (inputMode === "RJFM_DEPARTURE_TO_UMK_FIXED") {
    return {
      primary: `UMK ${altitude} ft HIT`,
      detail: "RJFM→UMKの到達条件（固定）",
      phase: "上昇（固定）",
    };
  }
  if (inputMode === "RJFM_UMK_TO_OMARU_FIXED") {
    return {
      primary: `${altitude} ft 固定`,
      detail: "UMK→OMARUの巡航高度",
      phase: "巡航（固定）",
    };
  }
  if (inputMode === "RJFM_INBOUND_OMARU_TO_UMK_FIXED") {
    return {
      primary: `${altitude} ft 固定`,
      detail: "RJFM帰路 OMARU→UMKの到達高度",
      phase: "巡航（固定）",
    };
  }
  if (inputMode === "RJFM_INBOUND_UMK_TO_ARITA_FIXED") {
    return {
      primary: `${altitude} - 1,500 ft 固定`,
      detail: "UMK→ARITA専用降下経路の指定高度",
      phase: "降下（固定）",
    };
  }
  return {
    primary: `UMK ${altitude} ft HIT`,
    detail: `RJFM→OMARU親Leg内・OMARUまで${altitude} ft固定`,
    phase: "上昇→UMK/RCA→巡航（固定）",
  };
}

const centerRoutePointLabels = ["UMK", "OVER FIELD", "OMARU"] as const;

type TrainingAirspaceState =
  | { status: "idle" | "loading" | "unavailable"; polygons: []; boundaries: [] }
  | {
      status: "ready";
      polygons: RjfmTrainingAirspacePolygon[];
      boundaries: RjfmTrainingAirspaceBoundary[];
    };

function FitBounds({
  coordinates,
  signature,
}: {
  coordinates: [number, number][];
  signature: string;
}) {
  const map = useMap();
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      map.invalidateSize({ animate: false });
      if (coordinates.length >= 2) {
        map.fitBounds(coordinates as LatLngBoundsExpression, { padding: [28, 28] });
      } else if (coordinates.length === 1 && coordinates[0]) {
        map.setView(coordinates[0], 10);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [map, signature]);
  return null;
}

function CheckPointMapPicker({
  active,
  onPick,
}: {
  active: boolean;
  onPick: (latitude: number, longitude: number) => void;
}) {
  useMapEvents({
    click(event) {
      if (active) onPick(event.latlng.lat, event.latlng.lng);
    },
  });
  return null;
}

export function RouteWorkspace({
  notamAirports, onNotamExport, notamVorUse,
  planningPanel, readinessPanel, weatherProfile,
  mapBuilder, onEditRoute, viewportStorage, viewportScope, preserveRouteViewport,
  onOpenExternalUrl,
  checkPointDraft, setCheckPointDraft, nodeNameDraft: nodeDraft, setNodeNameDraft: setNodeDraft,
  candidate,
  project,
  outcome,
  calculationIsCurrent,
  showCalculatedRoutePoints,
  altitudeGuidance,
  rjfmMapReference,
  corrections,
  invalidAltitudes,
  altitudeInputs,
  destinationAirport,
  destinationPatternAltitudeFtMsl,
  checkPointPlanning,
  busy,
  routeUseConfirmed,
  polygonRouteConfirmed,
  canConfirmRoute,
  onAltitudeInputChange,
  onDestinationPatternAltitudeChange,
  onRenameRouteNode,
  onRouteUseConfirmedChange,
  onPolygonRouteConfirmedChange,
  onConfirmRoute,
  onReplaceCheckPoints,
}: RouteWorkspaceProps) {
  // Device preference: deliberately outside Project, account scope and calculation data.
  const [mapBackground, setMapBackground] = useState(() => {
    try { return viewportStorage.getItem("autonavlog.map-background.v1") === "imagery" ? "imagery" : "map"; }
    catch { return "map"; }
  });
  const imageryAirspace = localMode && mapBackground === "imagery";
  const pcaColor = imageryAirspace ? pcaColors.imagery : pcaColors.standard;
  const [aip, setAip] = useState<AipLayers>({});
  const [hiddenAip, setHiddenAip] = useState<string[]>(() => {
    try {
      const stored = viewportStorage.getItem(aipPreferenceKey);
      if (stored === null) return defaultHiddenAipCategories;
      const value: unknown = JSON.parse(stored);
      return Array.isArray(value) ? value.filter((id): id is string => aipCategories.some(([known]) => known === id)) : defaultHiddenAipCategories;
    } catch { return defaultHiddenAipCategories; }
  });
  const [pcaVisible, setPcaVisible] = useState(() => {
    try { return viewportStorage.getItem(pcaPreferenceKey) !== "false"; }
    catch { return true; }
  });
  const togglePca = (visible: boolean) => {
    setPcaVisible(visible);
    try { viewportStorage.setItem(pcaPreferenceKey, String(visible)); } catch { /* Device storage may be blocked. */ }
  };
  useEffect(() => {
    if (!localMode) return;
    let active = true;
    for (const [id] of aipCategories) {
      if (hiddenAip.includes(id)) continue;
      setAip(current => current[id] === null ? { ...current, [id]: undefined } : current);
      void loadAipLayer(id).catch(() => null).then(data => {
        if (active) setAip(current => current[id] === data ? current : { ...current, [id]: data });
      });
    }
    return () => { active = false; };
  }, [hiddenAip]);
  const [notamAip, setNotamAip] = useState<AipAirspace | null>(null);
  useEffect(() => {
    if (routeNotamEndpoint !== notamFirPath) return;
    let active = true;
    let retry: number | undefined;
    void loadNotamAipReference().then(({ data, failed }) => {
      if (!active) return;
      setNotamAip(data);
      if (failed.length) retry = window.setTimeout(async () => {
        const recovered = await loadNotamAipReference(failed);
        if (active) setNotamAip({
          layers: [...data.layers, ...recovered.data.layers],
          facilityLayers: [...data.facilityLayers, ...recovered.data.facilityLayers],
        });
      }, 3000);
    });
    return () => { active = false; window.clearTimeout(retry); };
  }, []);
  const approach = aip.Approach_control_area_MIL;
  const screeningAip = useMemo(() => approach && !notamAip?.layers.some(layer => layer.id === "Approach_control_area_MIL")
    ? { ...notamAip, layers: [...(notamAip?.layers ?? []), { id: "Approach_control_area_MIL", data: approach }] }
    : notamAip, [approach, notamAip]);
  const toggleAip = (id: string) => {
    const next = hiddenAip.includes(id) ? hiddenAip.filter(value => value !== id) : [...hiddenAip, id];
    setHiddenAip(next);
    try { viewportStorage.setItem(aipPreferenceKey, JSON.stringify(next)); } catch { /* Device storage may be blocked. */ }
  };
  const [pickingCheckPoint, setPickingCheckPoint] = useState(false);
  const [customAltitudeSections, setCustomAltitudeSections] = useState<Record<string, boolean>>({});
  const [legendOpen, setLegendOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const routeBuilding = Boolean(mapBuilder);
  useEffect(() => { if (!routeBuilding) setFullscreen(false); }, [routeBuilding]);
  const mapRef = useRef<LeafletMap>(null);
  const mapFrameRef = useRef<HTMLDivElement>(null);
  const fullscreenButtonRef = useRef<HTMLButtonElement>(null);
  const [checkpointSlots, registerCheckpointSlot] = useCheckpointSlots();
  const [firstCheckpointSlots, registerFirstCheckpointSlot] = useCheckpointSlots();
  const [checkpointAddSlot, setCheckpointAddSlot] = useState<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!fullscreen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = mapFrameRef.current!;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setFullscreen(false); }
      if (event.key !== "Tab") return;
      const focusable = Array.from(frame.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], select, input:not(:disabled), [tabindex="0"]'));
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && (document.activeElement === first || !frame.contains(document.activeElement))) {
        event.preventDefault(); last?.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !frame.contains(document.activeElement))) {
        event.preventDefault(); first?.focus();
      }
    };
    document.addEventListener("keydown", handleKey);
    fullscreenButtonRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKey);
      fullscreenButtonRef.current?.focus({ preventScroll: true });
    };
  }, [fullscreen]);
  const editingNodeId = nodeDraft.id;
  const nodeNameDraft = nodeDraft.name;
  const setEditingNodeId = (id: string | null) => setNodeDraft(current => ({ ...current, id }));
  const setNodeNameDraft = (name: string) => setNodeDraft(current => ({ ...current, name }));
  const [nodeNameError, setNodeNameError] = useState<string | null>(null);
  const [nodeNameSaving, setNodeNameSaving] = useState(false);
  const [pickedCoordinate, setPickedCoordinate] = useState<{
    latitude: number;
    longitude: number;
    revision: number;
  } | null>(null);
  const [trainingAirspace, setTrainingAirspace] = useState<TrainingAirspaceState>({
    status: "idle",
    polygons: [],
    boundaries: [],
  });
  const parsedPatternAltitude = patternAltitudeFtMsl(
    destinationPatternAltitudeFtMsl,
  );
  const patternAltitudeBelowAirport = (
    parsedPatternAltitude !== null &&
    destinationAirport !== null &&
    parsedPatternAltitude <= destinationAirport.elevationFtMsl
  );
  const validPatternAltitude = patternAltitudeBelowAirport
    ? null
    : parsedPatternAltitude;
  const routeNodes = project?.route_nodes;
  const nodes = useMemo(
    () => [...(routeNodes ?? [])].sort((a, b) => a.sequence - b.sequence),
    [routeNodes],
  );
  const sections = useMemo(
    () => [...(project?.sections ?? [])].sort((a, b) => a.sequence - b.sequence),
    [project],
  );
  const nodeById = useMemo(
    () => new Map(nodes.map((node) => [node.id, node])),
    [nodes],
  );
  const sectionByFromNode = useMemo(
    () => new Map(sections.map((section) => [section.from_node_id, section])),
    [sections],
  );
  const guidanceBySection = useMemo(
    () =>
      new Map(
        altitudeGuidance.sections.map((guidance) => [guidance.sectionId, guidance]),
      ),
    [altitudeGuidance.sections],
  );
  useEffect(() => {
    setNodeNameError(null);
  }, [project?.id]);
  const cancelNodeNameEdit = () => {
    if (nodeNameSaving) return;
    setEditingNodeId(null);
    setNodeNameDraft("");
    setNodeNameError(null);
  };
  const saveNodeNameEdit = async () => {
    if (!editingNodeId || nodeNameSaving) return;
    const name = nodeNameDraft.trim();
    if (!name) {
      setNodeNameError("名称を入力してください。");
      return;
    }
    setNodeNameSaving(true);
    setNodeNameError(null);
    try {
      await onRenameRouteNode(editingNodeId, name);
      setEditingNodeId(null);
      setNodeNameDraft("");
    } catch (reason) {
      setNodeNameError(
        reason instanceof Error ? reason.message : "名称を保存できませんでした。",
      );
    } finally {
      setNodeNameSaving(false);
    }
  };
  const checkPoints = useMemo(
    () => (project?.visual_references ?? []).filter((item) => item.role === "CHECK_POINT"),
    [project],
  );
  const rjfmGuidance = calculationIsCurrent
    ? outcome?.rjfm_departure_guidance ?? null
    : null;
  const visibleRjfmCandidates = useMemo(
    () => (rjfmGuidance?.candidates ?? []).filter(
      (item) => item.status !== "UNAVAILABLE" && item.path.length >= 2,
    ),
    [rjfmGuidance],
  );
  const civilAirspaceReference = rjfmMapReference?.civilTrainingTestAirspace ?? null;
  const civilAirspaceReferenceIsApproved = civilAirspaceReference !== null
    && isApprovedRjfmAirspaceReference(civilAirspaceReference);
  // Only the strictly allowlisted source URLs enter Leaflet's HTML attribution.
  const airspaceAttribution = civilAirspaceReferenceIsApproved
    ? `<span class="rjfm-airspace-credit"><a data-airspace-source href="${civilAirspaceReference.sourcePageUrl}" target="_blank" rel="noopener noreferrer">国土交通省</a>・<a data-airspace-source href="${civilAirspaceReference.layerMetadataUrl}" target="_blank" rel="noopener noreferrer">国土地理院</a>データを加工</span>`
    : undefined;
  const civilAirspaceRequestKey = civilAirspaceReference === null
    ? ""
    : JSON.stringify({
        availability: civilAirspaceReference.availability,
        dataUse: civilAirspaceReference.dataUse,
        contentFingerprintScope: civilAirspaceReference.contentFingerprintScope,
        sourcePageUrl: civilAirspaceReference.sourcePageUrl,
        layerMetadataUrl: civilAirspaceReference.layerMetadataUrl,
        tileUrlTemplate: civilAirspaceReference.tileUrlTemplate,
        tiles: civilAirspaceReference.tiles,
        tileUrls: civilAirspaceReference.tileUrls,
        featureNamePrefix: civilAirspaceReference.featureNamePrefix,
      });
  useEffect(() => {
    if (localMode || civilAirspaceReference === null) {
      setTrainingAirspace({ status: "idle", polygons: [], boundaries: [] });
      return undefined;
    }
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8_000);
    setTrainingAirspace({ status: "loading", polygons: [], boundaries: [] });
    void fetchRjfmTrainingAirspace(civilAirspaceReference, controller.signal)
      .then(({ polygons, boundaries }) => {
        if (active) setTrainingAirspace({ status: "ready", polygons, boundaries });
      })
      .catch(() => {
        controller.abort();
        if (active) {
          setTrainingAirspace({ status: "unavailable", polygons: [], boundaries: [] });
        }
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [civilAirspaceRequestKey]);
  const pcaCoordinates = useMemo(() => rjfmMapReference ? miyazakiPcaCoordinates : [], [rjfmMapReference]);
  const coordinates = useMemo<[number, number][]>(
    () =>
      nodes.length
        ? nodes.map((node) => [node.latitude_deg, node.longitude_deg])
        : candidate?.coordinates ?? [],
    [candidate, nodes],
  );
  const showPlanningRoute = !mapBuilder && nodes.length >= 2;
  const checkpointPickerActive = !busy && !mapBuilder && (pickingCheckPoint || pickedCoordinate !== null || Boolean(checkPointDraft.id));
  const notamRouteKey = useMemo(() => coordinates.map(([lat, lon]) => `${lat},${lon}`).join(";"), [coordinates]);
  const plannedEteSeconds = calculationIsCurrent ? outcome?.sections.at(-1)?.cumulative_ete_seconds : undefined;
  const notamDuration = plannedEteSeconds?.adopted_source === "MANUAL" ? plannedEteSeconds.manual_override
    : plannedEteSeconds?.automatic_value ?? null;
  const notamKey = project && !mapBuilder
    ? `${project.id}:${project.departure_airport_id}:${project.destination_airport_id}:${notamRouteKey}` : null;
  const notamScope = notamProjectScope(project);
  const reportNotams = useCallback((items: readonly NotamExportEntry[]) => onNotamExport?.(notamScope, items),
    [notamScope, onNotamExport]);
  const [notamSelection, setNotamSelection] = useState<{ key: string; item: LocatedNotam } | null>(null);
  const [notamLayers, setNotamLayers] = useState<{ key: string; items: readonly LocatedNotam[] } | null>(null);
  const reportMapNotams = useCallback((items: readonly LocatedNotam[]) => {
    if (notamKey) setNotamLayers({ key: notamKey, items });
  }, [notamKey]);
  const mapNotams = notamKey && notamLayers?.key === notamKey ? notamLayers.items : undefined;
  const selectedNotam = notamSelection?.key === notamKey
    ? mapNotams?.find(item => item.detailId === notamSelection.item.detailId && item.notice.id === notamSelection.item.notice.id)
    : undefined;
  const mapShapes = useMemo(() => {
    const shapes = new Map<string, LocatedNotam>();
    for (const item of mapNotams ?? []) {
      // Airport and FIR feeds can carry the same notice. Keep one visible
      // shape, but let a pin from either row point back to the selected row.
      const key = JSON.stringify([item.name, item.place]);
      if (!shapes.has(key) || item === selectedNotam) shapes.set(key, item);
    }
    return [...shapes.values()].filter(item => item !== selectedNotam);
  }, [mapNotams, selectedNotam]);
  const selectNotam = (item: LocatedNotam) => {
    if (notamKey) setNotamSelection({ key: notamKey, item });
  };
  const showNotam = (item: LocatedNotam) => {
    selectNotam(item);
    const map = mapRef.current;
    if (!map) return;
    const coordinates: [number, number][] = [
      ...item.place.areas.flatMap(area => area.rings.flatMap(ring => ring.map(([lat, lon]): [number, number] => [lat, lon]))),
      ...item.place.lines.flatMap(line => line.coordinates.map(([lat, lon]): [number, number] => [lat, lon])),
      ...item.place.points.map(({ at }): [number, number] => [at[0], at[1]]),
    ];
    if (!item.place.areas.length && coordinates.length === 1) {
      // Center a single location at a local scale even when it was already in view.
      // Do not zoom out of a closer view the user has chosen.
      map.setView(coordinates[0]!, Math.max(15, map.getZoom()), { animate: false });
    } else if (coordinates.length) {
      const bounds = latLngBounds(coordinates);
      const maxZoom = item.place.areas.length || item.place.lines.length ? 15 : 13;
      if (map.getZoom() < maxZoom || !map.getBounds().pad(-0.12).contains(bounds)) {
        map.fitBounds(bounds, { maxZoom, padding: [24, 24], animate: false });
      }
    }
  };
  const inspectNotam = useCallback((item: LocatedNotam) => {
    if (!notamKey) return;
    const target = document.getElementById(item.detailId);
    if (!target) return;
    setNotamSelection({ key: notamKey, item });
    const group = target.closest<HTMLDetailsElement>("details.notam-disclosure");
    if (group) group.open = true;
    const details = target.querySelector<HTMLDetailsElement>("details.notam-notice");
    if (details && !details.open) details.querySelector("summary")?.click();
    scrollToNotam(target, "nearest");
    target.focus({ preventScroll: true });
  }, [notamKey]);
  const notamFlight = useMemo(() => project ? notamFlightWindow(project.planned_departure_time_jst, notamDuration)
    : undefined, [project?.planned_departure_time_jst, notamDuration]);
  const planningPaths = useMemo(
    () => showPlanningRoute ? planningRoutePaths(coordinates) : [],
    [coordinates, showPlanningRoute],
  );
  function fitPlanningRoute() {
    const map = mapRef.current;
    const frame = mapFrameRef.current;
    if (!map || !frame) return;
    const bounds = latLngBounds(planningPaths.flat());
    if (!bounds.isValid()) return;
    const view = map.getContainer().getBoundingClientRect();
    const toolbar = frame.querySelector(".map-toolbar")!.getBoundingClientRect();
    const legend = frame.querySelector(".rjfm-map-legend")?.getBoundingClientRect();
    const credit = map.attributionControl?.getContainer()?.getBoundingClientRect();
    const zoom = map.zoomControl?.getContainer()?.getBoundingClientRect();
    const bottom = Math.min(legend?.top ?? view.bottom, credit?.top ?? view.bottom);
    map.fitBounds(bounds, {
      animate: false,
      paddingTopLeft: [Math.max(28, (zoom?.right ?? view.left) - view.left + 8), toolbar.bottom - view.top + 12],
      paddingBottomRight: [28, Math.max(28, view.bottom - bottom + 12)],
      maxZoom: bounds.getSouthWest().equals(bounds.getNorthEast(), 0) ? 10 : map.getMaxZoom(),
    });
  }
  const coordinateSignature = useMemo(
    () =>
      [
        ...coordinates,
        ...checkPoints.map<[number, number]>((item) => [item.latitude_deg, item.longitude_deg]),
        ...checkPointPlanning.projections.map<[number, number]>((item) => [
          item.abeam_latitude_deg,
          item.abeam_longitude_deg,
        ]),
        ...(rjfmGuidance?.center_route ?? []).map<[number, number]>((item) => [
          item.latitude_deg,
          item.longitude_deg,
        ]),
        ...visibleRjfmCandidates.flatMap((item) =>
          item.path.map<[number, number]>((point) => [
            point.latitude_deg,
            point.longitude_deg,
          ]),
        ),
        ...pcaCoordinates,
      ].map(([latitude, longitude]) => `${latitude},${longitude}`).join(";"),
    [
      checkPointPlanning.projections,
      checkPoints,
      coordinates,
      pcaCoordinates,
      rjfmGuidance,
      visibleRjfmCandidates,
    ],
  );
  const fitCoordinates = useMemo<[number, number][]>(
    () => [
      ...coordinates,
      ...checkPoints.map<[number, number]>((item) => [item.latitude_deg, item.longitude_deg]),
      ...checkPointPlanning.projections.map<[number, number]>((item) => [
        item.abeam_latitude_deg,
        item.abeam_longitude_deg,
      ]),
      ...(rjfmGuidance?.center_route ?? []).map<[number, number]>((item) => [
        item.latitude_deg,
        item.longitude_deg,
      ]),
      ...visibleRjfmCandidates.flatMap((item) =>
        item.path.map<[number, number]>((point) => [
          point.latitude_deg,
          point.longitude_deg,
        ]),
      ),
      ...pcaCoordinates,
    ],
    [
      checkPointPlanning.projections,
      checkPoints,
      coordinates,
      pcaCoordinates,
      rjfmGuidance,
      visibleRjfmCandidates,
    ],
  );
  const projections = checkPointPlanning.projections;
  const projectionById = useMemo(
    () => new Map(projections.map((item) => [item.checkpoint_id, item])),
    [projections],
  );
  const checkPointRulers = useMemo(() => {
    if (!showPlanningRoute || projections.length === 0) return [];
    const sectionById = new Map(sections.map(section => [section.id, section]));
    return projections.flatMap(projection => {
      const section = sectionById.get(projection.section_id);
      if (!section) return [];
      const start = nodeById.get(section.from_node_id);
      const end = nodeById.get(section.to_node_id);
      if (!start || !end) return [];
      const ruler = checkPointRuler(
        [start.latitude_deg, start.longitude_deg],
        [end.latitude_deg, end.longitude_deg],
        projection.along_track_fraction,
      );
      return ruler ? [{
        id: projection.checkpoint_id,
        paths: [ruler.axis, ...ruler.ticks].flatMap(planningRoutePaths),
      }] : [];
    });
  }, [nodeById, projections, sections, showPlanningRoute]);
  const handleMapPick = useCallback((latitude: number, longitude: number) => {
    setPickedCoordinate((current) => ({
      latitude,
      longitude,
      revision: (current?.revision ?? 0) + 1,
    }));
  }, []);
  const handlePickingChange = useCallback((active: boolean) => {
    setPickingCheckPoint(active);
  }, []);
  const clearPickedCoordinate = useCallback(() => {
    setPickedCoordinate(null);
  }, []);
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
    <section className={`route-workspace${mapBuilder ? " is-route-building" : weatherProfile ? " has-wx-profile" : ""}`} aria-label="経路地図とLeg設定"
      onClickCapture={(event) => {
        const link = event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[data-airspace-source]")
          : null;
        if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpenExternalUrl(link.href);
      }}
    >
      {mapBuilder && <RouteDraftHeading />}
      <div
        ref={mapFrameRef}
        id="route-map-frame"
        role={fullscreen ? "dialog" : undefined}
        aria-modal={fullscreen || undefined}
        aria-label={fullscreen ? "全画面の経路地図" : undefined}
        className={`map-frame${fullscreen ? " is-fullscreen" : ""}${pickingCheckPoint ? " is-picking-checkpoint" : ""}${checkpointPickerActive ? " is-notam-click-through" : ""}${imageryAirspace ? " is-imagery" : ""}`}
      >
        <div className="map-toolbar">
      {localMode && <label className="map-background-picker">
        <span>背景地図</span>
        <Select value={mapBackground} onChange={(event) => {
          const value = event.target.value;
          setMapBackground(value);
          try { viewportStorage.setItem("autonavlog.map-background.v1", value); }
          catch { /* A blocked preference store must not prevent switching the map. */ }
        }}>
          <option value="map">標準地図</option>
          <option value="imagery">衛星・空中写真</option>
        </Select>
      </label>}
        {project && showPlanningRoute && <Button variant="secondary" className="map-fit-route"
          aria-label="経路全体を表示" title="経路全体を表示" onClick={fitPlanningRoute}>
          <Scan aria-hidden="true" size={22}>
            <path d="m7 15 4-5 6 2" />
            <circle cx="7" cy="15" r="1.5" fill="currentColor" />
            <circle cx="17" cy="12" r="1.5" fill="currentColor" />
          </Scan>
        </Button>}
        {mapBuilder && <button ref={fullscreenButtonRef} type="button" className="map-fullscreen-toggle" disabled={busy && !fullscreen} aria-label={fullscreen ? "地図の全画面表示を終了" : "地図を全画面表示"} aria-pressed={fullscreen} onClick={() => setFullscreen(value => !value)}>
          {fullscreen ? <Minimize aria-hidden="true" size={18} /> : <Maximize aria-hidden="true" size={18} />}
        </button>}
        </div>
        {!mapBuilder && onEditRoute && <div className="map-route-edit"><Button variant="secondary" disabled={busy} onClick={onEditRoute}>経路を編集</Button></div>}
        <MapContainer
          ref={mapRef}
          trackResize={false}
          // Local Account changes may unmount immediately; Leaflet zoom timers outlive remove().
          zoomAnimation={!localMode}
          center={[31.8772, 131.4486]}
          zoom={9}
          minZoom={0}
          maxZoom={localMode ? planningMapMaxZoom : 18}
          scrollWheelZoom
          className="route-map"
          aria-label="飛行経路地図"
        >
          <MapBackground imagery={imageryAirspace} />
          <MapAttributionLayout />
          <RouteLabelLayout />
          {routeNotamSource && <>
            <NotamBandOutline imagery={imageryAirspace} />
            <Pane name="notam-visible" style={{ zIndex: 410 }}>
              {mapShapes.map(item => <NotamMapOverlay key={item.detailId} item={item} imagery={imageryAirspace} onInspect={inspectNotam} />)}
            </Pane>
            <Pane name="notam-selected" style={{ zIndex: 411 }}>
              {selectedNotam && <NotamMapOverlay key={selectedNotam.detailId} item={selectedNotam} imagery={imageryAirspace} highlighted onInspect={inspectNotam} />}
            </Pane>
          </>}
          {localMode && <AipAirspaceLayers data={aip} hidden={hiddenAip} imagery={imageryAirspace} />}
          {(!localMode || pcaVisible) && <PcaAirspace color={pcaColor} reference={rjfmMapReference} />}
          {trainingAirspace.polygons.map((airspace) => (
            <Polygon
              key={airspace.id}
              className="rjfm-training-airspace"
              attribution={airspaceAttribution}
              interactive={false}
              positions={airspace.positions}
              pathOptions={{
                fillColor: "#5b83cf",
                fillOpacity: 0.1,
                stroke: false,
              }}
            />
          ))}
          {trainingAirspace.boundaries.map((boundary) => (
            <Polyline
              key={boundary.id}
              className="rjfm-training-airspace-boundary"
              attribution={airspaceAttribution}
              interactive={false}
              positions={boundary.positions}
              pathOptions={{
                color: "#315caa",
                opacity: 0.82,
                weight: 2,
              }}
            />
          ))}
          {!mapBuilder && coordinates.length >= 2 && (
            <Polyline
              className="planning-route-line"
              positions={showPlanningRoute ? planningPaths : coordinates}
              smoothFactor={0.5}
              pathOptions={{ color: "#173b5e", weight: 4 }}
            />
          )}
          {rjfmGuidance && rjfmGuidance.center_route.length >= 2 && (
            <Polyline
              className="rjfm-center-route"
              positions={rjfmGuidance.center_route.map<[number, number]>((point) => [
                point.latitude_deg,
                point.longitude_deg,
              ])}
              pathOptions={{
                color: "#287a45",
                dashArray: "8 6",
                opacity: 0.95,
                weight: 4,
              }}
            />
          )}
          {visibleRjfmCandidates.map((item) => (
            <Polyline
              key={`rjfm-path-${item.runway}`}
              className={`rjfm-guidance-path ${rjfmCandidateClass(item)}`}
              positions={item.path.map<[number, number]>((point) => [
                point.latitude_deg,
                point.longitude_deg,
              ])}
              pathOptions={{
                color: item.status === "HARD_INVALID"
                  ? "#b42318"
                  : item.runway === "09" ? "#2368a2" : "#6e4aa0",
                dashArray: item.status === "WARNING" ? "9 5" : undefined,
                opacity: item.status === "HARD_INVALID" ? 0.82 : 0.92,
                weight: item.status === "HARD_INVALID" ? 3 : 4,
              }}
            />
          ))}
          {rjfmGuidance?.center_route.map((point, index) => (
            <CircleMarker
              key={`rjfm-center-${point.latitude_deg}-${point.longitude_deg}`}
              className="rjfm-center-marker"
              center={[point.latitude_deg, point.longitude_deg]}
              radius={index === 1 ? 7 : 6}
              pathOptions={{
                color: "#1f663a",
                fillColor: "#effaf3",
                fillOpacity: 1,
                weight: 3,
              }}
            >
              <Tooltip direction="right" offset={[7, 0]}>
                {centerRoutePointLabels[index] ?? `CENTER ${index + 1}`}
              </Tooltip>
            </CircleMarker>
          ))}
          {!mapBuilder && nodes.map((node, index) => {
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
          })}
          {showCalculatedRoutePoints && outcome?.derived_points.map((point) => (
            <CircleMarker
              key={`${point.type}-${point.along_route_distance_nm}`}
              center={[point.latitude_deg, point.longitude_deg]}
              radius={7}
              pathOptions={{
                color: point.type === "RCA" ? "#0c7c78" : "#b42318",
                fillColor: "#ffffff",
                fillOpacity: 1,
                weight: 3,
              }}
            >
              <Tooltip className="route-map-label" permanent direction="bottom" offset={[0, 7]}>
                {point.type}
              </Tooltip>
            </CircleMarker>
          ))}
          {checkPointRulers.map(({ id, paths }) => (
            <Polyline
              key={id}
              className="checkpoint-distance-ruler"
              positions={paths}
              interactive={false}
              smoothFactor={0.5}
              pathOptions={{ color: "#415666", weight: 1.5, opacity: 0.8 }}
            />
          ))}
          {checkPoints.map((checkPoint) => {
            const projection = projectionById.get(checkPoint.id);
            return (
              <Fragment key={checkPoint.id}>
                {projection && (
                  <Polyline
                    positions={[
                      [checkPoint.latitude_deg, checkPoint.longitude_deg],
                      [projection.abeam_latitude_deg, projection.abeam_longitude_deg],
                    ]}
                    pathOptions={{ color: "#9b5b13", weight: 2, dashArray: "5 5" }}
                  />
                )}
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
                {projection && (
                  <CircleMarker
                    center={[projection.abeam_latitude_deg, projection.abeam_longitude_deg]}
                    radius={4}
                    pathOptions={{
                      color: "#9b5b13",
                      fillColor: "#9b5b13",
                      fillOpacity: 1,
                      weight: 2,
                    }}
                  >
                    <Tooltip direction="bottom">abeam {checkPoint.name}</Tooltip>
                  </CircleMarker>
                )}
              </Fragment>
            );
          })}
          {pickedCoordinate && (
            <CircleMarker
              className="checkpoint-draft-marker"
              center={[pickedCoordinate.latitude, pickedCoordinate.longitude]}
              radius={9}
              pathOptions={{
                color: "#6e4aa0",
                dashArray: "4 3",
                fillColor: "#f4edfb",
                fillOpacity: 0.95,
                weight: 3,
              }}
            >
              <Tooltip className="route-map-label" permanent direction="right" offset={[10, 0]}>
                仮CP（未保存）
              </Tooltip>
            </CircleMarker>
          )}
          {mapBuilder && <MapDraftLayers {...mapBuilder} />}
          <MapViewport storage={airportReview ? airportReviewViewport : viewportStorage} scope={viewportScope} projectId={project?.id ?? null} coordinates={fitCoordinates} preserveViewport={preserveRouteViewport} importFitCoordinates={mapBuilder?.importFitCoordinates} />
          <CheckPointMapPicker active={checkpointPickerActive} onPick={handleMapPick} />
          {!mapBuilder && !project && <FitBounds
            coordinates={fitCoordinates}
            signature={coordinateSignature}
          />}
        </MapContainer>
        {!localMode && (rjfmMapReference || rjfmGuidance) && (
          <div
            className="rjfm-map-legend"
            role="group"
            aria-label="RJFMガイダンス凡例"
          >
            <button type="button" className="legend-toggle" aria-label={legendOpen ? "RJFM空域凡例を最小化" : "RJFM空域凡例を表示"} aria-expanded={legendOpen} onClick={() => setLegendOpen(v => !v)}>RJFM空域 <span aria-hidden="true">{legendOpen ? "−" : "+"}</span></button>
            {rjfmMapReference && (
              <span className="rjfm-airspace-status" aria-live="polite">
                {trainingAirspace.status === "loading"
                  ? "空域情報を取得中…"
                  : trainingAirspace.status === "unavailable"
                    ? "空域情報を取得できず非表示"
                    : ""}
              </span>
            )}
            {legendOpen && <>
            {rjfmMapReference && (
              <>
                <span>
                  <i className="is-pca" aria-hidden="true" style={{ borderColor: pcaColor }} />
                  PCA（地理院地図）：{miyazakiPca.lower}–{miyazakiPca.upper}
                </span>
              </>
            )}
            {rjfmGuidance && (
              <>
                <span><i className="is-center" aria-hidden="true" />Newta CENTER</span>
                {visibleRjfmCandidates.map((item) => (
                  <span key={`legend-${item.runway}`}>
                    <i className={rjfmCandidateClass(item)} aria-hidden="true" />
                    RWY {item.runway} {rjfmStatusLabels[item.status]}
                  </span>
                ))}
              </>
            )}

            </>}
          </div>
        )}
        {!mapBuilder && !coordinates.length && (
          <div className="map-empty">
            <strong>経路はまだありません</strong>
            <span>KML/KMZを読み込み、飛行経路候補を選択してください。</span>
          </div>
        )}
        {!fullscreen && <MapResizeHandle />}
      </div>

      <RouteConfirmation
        visible={Boolean(candidate && !project && !mapBuilder)}
        polygon={candidate?.kind === "polygon"}
        routeUseConfirmed={routeUseConfirmed}
        polygonRouteConfirmed={polygonRouteConfirmed}
        canConfirm={canConfirmRoute}
        busy={busy}
        onRouteUseConfirmedChange={onRouteUseConfirmedChange}
        onPolygonRouteConfirmedChange={onPolygonRouteConfirmedChange}
        onConfirm={onConfirmRoute}
      />

      <div className="planning-pane"><div className="planning-pane-scroll">

      {!mapBuilder && planningPanel}
      {mapBuilder && <RouteStrip {...mapBuilder} originalNodes={nodeById}>{planningPanel}</RouteStrip>}
      {!mapBuilder && <Section title="経路" actions={project && (
        <div className="route-timeline-actions"><span ref={setCheckpointAddSlot} /></div>
      )}>
      {project && (
        <CheckPointEditor
          slots={checkpointSlots}
          firstSlots={firstCheckpointSlots}
          addButtonSlot={checkpointAddSlot}
          draft={checkPointDraft}
          setDraft={setCheckPointDraft}
          nodes={nodes}
          sections={sections}
          checkPoints={checkPoints}
          planning={checkPointPlanning}
          busy={busy}
          pickedCoordinate={pickedCoordinate}
          pickingFromMap={pickingCheckPoint}
          onPickingFromMapChange={handlePickingChange}
          onPickedCoordinateClear={clearPickedCoordinate}
          onReplace={onReplaceCheckPoints}
        />
      )}
      <ol className="route-timeline">
            {!mapBuilder && nodes.map((node, index) => {
              const displayName = routeNodeName(node);
              const section = sectionByFromNode.get(node.id);
              const legResults = section ? outcome?.sections.filter(r => r.section_id === section.id) ?? [] : [];
              const currentLeg = calculationIsCurrent ? legResults[0] : null;
              const currentDistance = calculationIsCurrent && legResults.length ? legResults.reduce((total,r)=>total+(r.zone_distance_nm.automatic_value ?? 0),0) : null;
              const guidance = section
                ? guidanceBySection.get(section.id)
                : undefined;
              const fixedAltitude = section && isFixedAltitudeMode(guidance?.inputMode)
                ? guidance?.fixedAltitudeFtMsl ?? section.planned_altitude_ft_msl
                : null;
              const fixedLabels = fixedAltitude !== null && guidance
                ? fixedAltitudeLabels(guidance.inputMode, fixedAltitude)
                : null;
              const enteredAltitude = section ? altitudeInputs[section.id] : undefined;
              const effectiveAltitude = section
                ? enteredAltitude === undefined
                  ? section.planned_altitude_ft_msl
                  : enteredAltitude.trim() === ""
                    ? null
                    : Number(enteredAltitude)
                : null;
              const correction = section && (!invalidAltitudes.has(section.id) || invalidAltitudes.get(section.id) === effectiveAltitude)
                ? corrections.get(section.id) : undefined;
              // Both conflicting heights share one explanation between the legs.
              const firstConflict = invalidAltitudes.keys().next().value;
              const descriptionKey = section && firstConflict && invalidAltitudes.has(section.id) &&
                corrections.get(firstConflict) === correction &&
                Number(altitudeInputs[firstConflict] ?? invalidAltitudes.get(firstConflict)) === invalidAltitudes.get(firstConflict)
                ? firstConflict : section?.id;
              const isCandidateAltitude = Boolean(
                effectiveAltitude !== null &&
                Number.isFinite(effectiveAltitude) &&
                guidance?.candidateAltitudesFtMsl.some(
                  (candidateAltitude) =>
                    candidateAltitude === effectiveAltitude,
                ),
              );
              const useCustomAltitude = !isCandidateAltitude ||
                effectiveAltitude === null ||
                effectiveAltitude > maxSelectableCruiseAltitudeFtMsl ||
                Boolean(section && customAltitudeSections[section.id]);
              const airport = index === 0 ? notamAirports?.from
                : node.role === "DESTINATION" ? destinationAirport : null;
              const airportLabel = airport && (index === 0
                ? `${airport.icao} ${airport.name}`
                : destinationAirportLabel(airport));
              const pointContent = (
                <div className="route-point-content" id={`route-point-${node.id}`}>
                  <span className="point-index" aria-hidden="true" />
                  {editingNodeId === node.id ? (
                    <div className="route-name-editor">
                      <Input
                        aria-label={`${displayName}の名称`}
                        autoFocus
                        disabled={busy || nodeNameSaving}
                        value={nodeNameDraft}
                        onChange={(event) => setNodeNameDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void saveNodeNameEdit();
                          }
                          if (event.key === "Escape") {
                            event.preventDefault();
                            cancelNodeNameEdit();
                          }
                        }}
                      />
                      <Button
                        variant="primary" className="route-name-save"
                        disabled={busy || nodeNameSaving}
                        onClick={() => void saveNodeNameEdit()}
                      >
                        {nodeNameSaving ? "保存中" : "保存"}
                      </Button>
                      <Button
                        variant="secondary" className="route-name-cancel"
                        disabled={busy || nodeNameSaving}
                        onClick={cancelNodeNameEdit}
                      >
                        取消
                      </Button>
                      {nodeNameError && <small className="field-error">{nodeNameError}</small>}
                    </div>
                  ) : (
                    <div className="route-name-display">
                      <strong title={airportLabel ?? undefined}>{displayName}</strong>
                      {node.role !== "AIRPORT" && node.role !== "DESTINATION" && (
                        <IconButton
                          className="route-name-edit"
                          aria-label={`${displayName}を編集`} title="名称を編集"
                          disabled={busy}
                          onClick={() => {
                            setEditingNodeId(node.id);
                            setNodeNameDraft(node.name);
                            setNodeNameError(null);
                          }}
                        >
                          <Pencil aria-hidden="true" size={15} />
                        </IconButton>
                      )}
                    </div>
                  )}
                </div>
              );
              const isVrepAltitude = node.role === "VISUAL_REPORTING_POINT" && section?.phase === "VISUAL_ARRIVAL";
              const altitudeControl = (
                    <div className="timeline-altitude">
                      {isVrepAltitude && <div className="timeline-altitude-label">VREP通過高度</div>}
                      {section && fixedLabels ? (
                        <div
                          className="fixed-altitude-control"
                          aria-label={`${displayName}出発Legの固定高度`}
                        >
                          <strong>{fixedLabels.primary}</strong>
                          <small>{fixedLabels.detail}</small>
                        </div>
                      ) : section ? (
                        <div className="altitude-controls">
                          <div className="altitude-input-row">
                            {guidance?.appliesToCruisingAltitudeInput && (
                              <Select
                                className="table-select altitude-candidate-select"
                                {...correctionProps(section.id, useCustomAltitude ? undefined : correction, descriptionKey)}
                                aria-label={
                                  section.phase === "CRUISE"
                                    ? displayName + "出発Legの巡航高度候補"
                                    : displayName +
                                      "出発Legの" +
                                      altitudeBasisLabels[section.phase] +
                                      "候補"
                                }
                                value={useCustomAltitude ? "custom" : String(effectiveAltitude)}
                                onChange={(event) => {
                                  setCustomAltitudeSections(prev => ({...prev, [section.id]: event.target.value === "custom"}));
                                  if (event.target.value !== "custom") {
                                    onAltitudeInputChange(section.id, event.target.value);
                                  }
                                }}
                              >
                                {guidance.candidateAltitudesFtMsl
                                  .filter((altitude) => altitude <= maxSelectableCruiseAltitudeFtMsl)
                                  .map((altitude) => (
                                    <option key={altitude} value={altitude}>
                                      {altitude.toLocaleString("ja-JP")} ft
                                    </option>
                                  ))}
                                <option value="custom">任意値</option>
                              </Select>
                            )}
                            {(!guidance?.appliesToCruisingAltitudeInput || useCustomAltitude) && (
                              <AltitudeInput
                                className="table-number-input"
                                {...correctionProps(section.id, correction, descriptionKey)}
                                aria-label={isVrepAltitude ? displayName + "のVREP通過高度" : displayName + "出発Legの計画高度"}
                                value={altitudeInputs[section.id] ?? String(section.planned_altitude_ft_msl)}
                                placeholder="入力"
                                onChange={(event) => {
                                  setCustomAltitudeSections(current => ({ ...current, [section.id]: true }));
                                  onAltitudeInputChange(section.id, event.target.value);
                                }}
                              />
                            )}
                          </div>
                        </div>
                      ) : node.role === "DESTINATION" ? (
                        <div className="arrival-altitude-control">
                          <label>
                            <span>場周高度</span>
                            <AltitudeInput
                              className="arrival-pattern-input"
                              aria-label="今回採用する場周経路高度"
                              aria-describedby={`${node.id}-pattern-altitude-help`}
                              data-correction={validPatternAltitude === null || corrections.has("pattern") ? "pattern" : undefined}
                              aria-invalid={validPatternAltitude === null || corrections.has("pattern")}
                              value={destinationPatternAltitudeFtMsl}
                              onChange={(event) =>
                                onDestinationPatternAltitudeChange(event.target.value)
                              }
                            />
                          </label>
                          <div className="arrival-airport-reference">
                            <span>飛行場標高</span>
                            <strong>
                              {destinationAirport?.elevationFtMsl.toLocaleString("ja-JP") ?? "—"}
                              {" ft MSL"}
                            </strong>
                          </div>

                          <small
                            id={`${node.id}-pattern-altitude-help`}
                            className={`arrival-altitude-help ${validPatternAltitude === null || corrections.has("pattern") ? "field-error" : ""}`}
                          >
                            {validPatternAltitude === null
                              ? patternAltitudeBelowAirport
                                ? "採用場周経路高度は飛行場標高より高くしてください。"
                                : "100～25,000 ftの範囲で100 ft単位の整数を入力してください。"
                              : corrections.get("pattern") ?? (destinationAirport?.patternAltitudeFtMsl != null &&
                                destinationAirport.patternAltitudeValidationStatus !== "VERIFIED"
                                ? destinationAirportLabel(destinationAirport)
                                : "")}
                          </small>
                        </div>
                      ) : (
                        "—"
                      )}
                    </div>
              );
              const hasSectionCheckPoints = Boolean(
                section && checkPoints.some((item) => item.linked_section_id === section.id),
              );
              const legMetrics = (currentLeg || currentDistance != null) ? (
                <div className="timeline-leg-metrics">
                  {currentLeg && (
                    <>
                      <span>TC {currentLeg.true_course_deg.automatic_value?.toFixed(0)}°</span>
                      <span>MC {currentLeg.magnetic_course_deg.automatic_value?.toFixed(0)}°</span>
                    </>
                  )}
                  {currentDistance != null && <span>Dist {currentDistance.toFixed(1)} NM</span>}
                </div>
              ) : null;
              return (
                <li key={node.id} className="timeline-stop" data-node-id={node.id} data-node-role={node.role}>
                  <div className={`timeline-node${isVrepAltitude || node.role === "DESTINATION" ? " has-node-altitude" : ""}`}>{pointContent}{(isVrepAltitude || node.role === "DESTINATION") && <div className="timeline-node-altitude">{altitudeControl}</div>}<small className="timeline-node-kind">{index === 0 ? "FROM" : node.role === "DESTINATION" ? "TO" : node.role === "VISUAL_REPORTING_POINT" ? "VREP" : "WP"}</small></div>
                  <section className={section ? `timeline-leg${isVrepAltitude ? " is-visual-arrival" : ""}${hasSectionCheckPoints ? " has-checkpoints" : ""}` : "timeline-arrival"} aria-label={section ? `${displayName}から次の地点までの区間` : "到着空港の高度"} data-section-id={section?.id} data-from-node-id={section?.from_node_id} data-to-node-id={section?.to_node_id}>
                    {section && !isVrepAltitude && hasSectionCheckPoints && legMetrics}
                    {section && (
                      <div className="timeline-leg-row">
                        {isVrepAltitude ? (
                          <strong className="timeline-approach">
                            進入 <ArrowDownRight aria-hidden="true" size={14} />
                          </strong>
                        ) : (
                          <>
                            {hasSectionCheckPoints && (
                              <CheckpointSlot
                                className="timeline-cps timeline-cps-lead"
                                sectionId={section.id}
                                register={registerFirstCheckpointSlot}
                              />
                            )}
                            <div className="timeline-leg-controls">
                              {altitudeControl}
                              {fixedLabels && (
                                <div className="timeline-phase">
                                  <span className="fixed-phase" aria-label={`${displayName}出発Legの固定Phase`}>
                                    {fixedLabels.phase}
                                  </span>
                                </div>
                              )}
                            </div>
                          </>
                        )}
                        {(isVrepAltitude || !hasSectionCheckPoints) && legMetrics}
                      </div>
                    )}
                    {section && descriptionKey === section.id && <CorrectionMessage field={section.id} message={correction} />}
                    {section && <CheckpointSlot sectionId={section.id} register={registerCheckpointSlot} />}
                  </section>
                </li>
              );
            })}
      </ol>
      </Section>}
      {localMode && <AipAirspaceControl key={mapBuilder ? "draft" : "planning"} data={aip} hidden={hiddenAip} onChange={toggleAip} pcaVisible={pcaVisible} onPcaChange={togglePca} pcaColor={pcaColor} imagery={imageryAirspace} />}
      {routeNotamSource && showPlanningRoute && project && notamKey && <NotamPanel
        key={notamKey}
        route={coordinates}
        endpoint={routeNotamEndpoint}
        aip={screeningAip}
        vorUse={notamVorUse}
        airports={notamAirports}
        airportPath={deliveryPreview || airportReview || liveAirports ? airportNotamPath : undefined}
        source={routeNotamSource}
        flight={notamFlight}
        departure={notamDepartureUtc(project.planned_departure_time_jst)}
        onOpenExternalUrl={onOpenExternalUrl}
        onShow={showNotam}
        onSelect={(item, open) => {
          if (!open) {
            setNotamSelection(current => current?.item.detailId === item.detailId ? null : current);
            return;
          }
          if (window.matchMedia("(max-width: 700px)").matches && mapNotams?.some(n => n.detailId === item.detailId)) showNotam(item);
          else selectNotam(item);
        }}
        onMapReport={reportMapNotams}
        onReport={routeNotamSource === "live" || routeNotamSource === "preview" ? reportNotams : undefined}
      />}
      {readinessPanel?.details}
      </div><div className="planning-pane-footer">{readinessPanel?.bar}</div></div>
      {weatherProfile}
    </section>
  );
}

function useCheckpointSlots() {
  const [slots, setSlots] = useState<Record<string, HTMLElement>>({});
  const register = useCallback((id: string, element: HTMLDivElement | null) => {
    setSlots(current => {
      if (current[id] === element || (!element && !current[id])) return current;
      const next = { ...current };
      if (element) next[id] = element; else delete next[id];
      return next;
    });
  }, []);
  return [slots, register] as const;
}

function CheckpointSlot({ sectionId, register, className = "timeline-cps" }: { sectionId: string; register: (id: string, element: HTMLDivElement | null) => void; className?: string }) {
  const ref = useCallback((element: HTMLDivElement | null) => register(sectionId, element), [register, sectionId]);
  return <div className={className} ref={ref} />;
}
