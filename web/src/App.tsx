import { Button, Dialog, IconButton, Input, Select } from "./components/ui";
import { notamProjectScope } from "./notamPresentation";
import type { NotamExportEntry } from "./notamPresentation";
import { routeEndpointName } from "./routePointDisplay";
import { TransientMessage } from "./components/TransientMessage";
import { StartupRoute } from "./components/StartupRoute";
import type { MapAirport } from "./components/MapRouteBuilder";
import { StartupScreen } from "./components/StartupScreen";
import { flushSync } from "react-dom";
import { useNotificationState } from "./useNotificationState";
import { devSharedMode, localMode, localAccountScope } from "./executionMode";
import type { ReferencePointSnapshot } from "./referencePoints";
import { importCandidateToMapDraft } from "./importRouteDraft";
import { canConfirmMapDraft, canRenameDraftPoint, validMapDraft, moveMapRoutePoint, nextWaypointName, routeDraftFromProject, type MapRoutePoint } from "./mapRouteDraft";
import { projectListReadError } from "./projectStorageDiagnostics";
import { ProjectRecoveryList } from "./components/ProjectRecoveryList";
import { AccountSyncControl } from "./components/AccountSyncControl";
import { useCallback, useSyncExternalStore, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { AlertCircle, CheckCircle2, ExternalLink, Scale, X } from "lucide-react";
import { ApplicationError } from "./application";
import { WorkChangeQueue } from "./workChangeQueue";
import type { AutoNavLogApplication, CalculationProgress, UpdateProjectInput } from "./application";
import { readSession, writeSession, clearSession, RECOVERY_FAILED, emptyCheckPointDraft, projectDraft, restoreArrivalInputs, restoreProjectDraft } from "./applicationSession";
import { hasProjectInputChanges, sameProjectContent, sameProjectDraft } from "./projectLoad";
import type { ApplicationSession, PendingKmz, NodeNameDraft, VorColumn } from "./applicationSession";
import { routeImportInput } from "./fileInput";
import { PlatformError, type PlatformCapabilities, type FileContentSource } from "./platform";
import type { FileInputProps } from "./BrowserFileInput";
import { ShareDialog } from "./components/ProjectShare";
import { shareEnabled, type WorkspaceStart } from "./projectShare";
import { ProjectExportDialog } from "./components/ProjectExportDialog";
import { projectExportFilename } from "./projectExportFilename";
import { exportVerticalProfileKml, kmlCopy } from "./verticalProfileKml";
import {
  candidateFromKey,
  departureAirportForCandidate,
  departureOriginForAirport,
  destinationAirportForCandidate,
  formFromProject,
  ftdWeatherSettings,
  initialPlanningForm,
  patternAltitudeFtMsl,
  touchAndGoCount,
  usableFuelGal,
  validDepartureTimeJst,
  validFlightDate,
} from "./forms";
import type { PlanningForm } from "./forms";
import {
  applyDraftToSection,
  draftFromSection,
  hasNavLogEditErrors,
  validateNavLogDrafts,
} from "./navLogEditing";
import type {
  NavLogEditDrafts, NavLogEditErrors, NavLogEditableField,
} from "./navLogEditing";
import { AccountNotice } from "./components/AccountControl";
import { Header, StartupLayout } from "./components/Header";
import { InformationDialog } from "./components/InformationDialog";
import { ImportCandidateDialog } from "./components/ImportCandidateDialog";
import { ImportPlanPanel } from "./components/ImportPlanPanel";
import { demSource } from "./terrainTransport";
import { SeaPeaks } from "./components/SeaPeak";
import { acquireSea, seaNeedsEvaluation, type SeaPeak } from "./sea";
import { SeaEvaluationCache } from "./seaCache";
import { navLogVorSelection } from "./vorSelection";
import { WbConditionsDialog } from "./components/WbConditionsDialog";
import { NavLogTable } from "./components/NavLogTable";
import { PasteDialog } from "./components/PasteDialog";
import { RouteWorkspace } from "./components/RouteWorkspace";
import { routeGeometry, WxTerrainEnvelope } from "./wxTerrainEnvelope";
import { WxRouteProfile, WxProfiles } from "./components/WxRouteProfile";
import { returnFlightInputs } from "./returnFlight";
import { calculationChanges } from "./calculationChanges";
import { correctionFields, readinessDisplay } from "./readinessDisplay";
import { showFirstCorrection } from "./components/CalculationCorrection";
import { createStatusPanel } from "./components/StatusPanel";
import { CalculationProgressOverlay } from "./components/CalculationProgressOverlay";
import type { CheckPointInput, FlightPhase, NavSection, Project, WebState } from "./types";
import { createInformationState } from "./releaseNotes";
import type { InformationData } from "./releaseNotes";
import releaseNotesData from "./generated/releaseNotes.json";

type ActiveOperation = "calculate" | null;
type DraftSaveWaiter = (saved: boolean) => void;

interface DraftSaveRequest {
  generation: number;
  projectId: string;
  payload: UpdateProjectInput;
  useCanonicalFallback: boolean;
  arrivalInputToSync?: string;
  waiters: DraftSaveWaiter[];
}

const DRAFT_AUTOSAVE_FAILURE = "プロジェクトを自動保存できませんでした。入力内容は画面に保持されています。";

function calculationBlocked(state: WebState) {
  return state.readiness.issues.some(issue => issue.severity === "BLOCKER" && issue.code !== "RECALCULATION_REQUIRED");
}

function inboundMetric(value: number | null, digits = 1): string {
  return value === null ? "—" : value.toFixed(digits);
}

function inboundPoint(latitude: number | null | undefined, longitude: number | null | undefined): string {
  if (latitude === null || latitude === undefined || longitude === null || longitude === undefined) {
    return "—";
  }
  return `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
}

function patternRequestBasis(next: WebState, projectId = next.project?.id): string | null {
  const project = next.project;
  if (!project) return null;
  return [
    projectId,
    project.destination_airport_id,
    project.route_nodes.map((node) => node.id + ":" + node.sequence).join(","),
    project.metadata.ui_state?.arrival_plan?.visual_reporting_point_node_id ?? "",
  ].join("|");
}

type AppProps = { start?: WorkspaceStart; application: AutoNavLogApplication; platform: PlatformCapabilities; FileInput: ComponentType<FileInputProps> };

type ReturnDraft = { point: MapRoutePoint; form: PlanningForm };

function airportPoint(airport: MapAirport): MapRoutePoint {
  return { id: crypto.randomUUID(), name: airport.icao, airport_id: airport.id,
    latitude_deg: airport.latitudeDeg, longitude_deg: airport.longitudeDeg };
}

function App({ start: entry, application, platform, FileInput, initialReturn, onNewWork }: AppProps & {
  initialReturn?: ReturnDraft;
  onNewWork: (draft?: ReturnDraft) => void;
}) {
  const [informationState] = useState(() => createInformationState(platform.persistence.values));
  const { hasUnreadInformation, hasUnreadKnownIssues, markInformationSeen } = informationState;
  const [{ start, recovery }] = useState(() => ({
    start: entry === "resume" ? undefined : entry,
    recovery: readSession(entry === undefined ? platform.session : {
      ...platform.session, isReload: () => entry === "resume",
    }),
  }));
  const previous = recovery.session;
  const restoringRoute = Boolean(previous && (
    previous.working.project !== null || previous.working.import_result !== null ||
    previous.working.last_calculation != null || previous.working.outcome !== null ||
    previous.mapRouteDraft?.length || previous.editingRouteProjectId || previous.pendingImportDraft ||
    previous.pastedKml || previous.pendingKmz || previous.legacyRouteInput
  ));
  const [radReciprocal, setRadReciprocal] = useState(true);
  const [vorColumns, setVorColumns] = useState<VorColumn[]>([]);
  const [checkPointDraft, setCheckPointDraft] = useState(emptyCheckPointDraft);
  const [nodeNameDraft, setNodeNameDraft] = useState<NodeNameDraft>({ id: null, name: "" });
  const [sessionReady, setSessionReady] = useState(false);
  const sessionDiscarded = useRef(false);
  const [workChanges] = useState(() => new WorkChangeQueue());
  const syncResolutionGeneration = useRef(workChanges.capture());
  const latestSession = useRef<ApplicationSession | null>(null);
  const restoredPattern = useRef<string | null>(null);
  const lifecycle = useRef(0);
  const calculationInFlight = useRef(false);
  const cancellableCalculation = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const restoredCandidate = useRef<string | null>(null);
  const [kmzOpen, setKmzOpen] = useState(false);
  const [state, setState] = useState<WebState | null>(null);
  const geometry = routeGeometry(state?.project);
  const terrainEnvelope = useMemo(() => new WxTerrainEnvelope(geometry), [geometry, state?.project?.id]);
  const vorSelection = useMemo(() => state?.project && state.outcome
    ? navLogVorSelection(state.project, state.airports, state.outcome.display_rows, vorColumns) : null,
  [state?.project, state?.airports, state?.outcome?.display_rows, vorColumns]);
  const notamVorUse = useMemo(() => {
    const project = state?.project;
    if (!project) return undefined;
    return [
      ...(vorSelection?.selectedVorStations ?? []).map(station => station?.identifier),
      ...vorColumns.flatMap(column => [column.stationIdentifier, column.automaticStationIdentifier]),
      project.metadata.ui_state?.departure_vor?.identifier,
      ...(state?.airports ?? []).filter(airport => airport.id === project.departure_airport_id
        || airport.id === project.destination_airport_id).map(airport => airport.vorIdentifier),
      ...project.route_nodes.map(node => node.name),
    ].filter((id): id is string => !!id);
  }, [state?.project, state?.airports, vorColumns, vorSelection]);

  const [mapRouteDraft, setMapRouteDraft] = useState<MapRoutePoint[]>(initialReturn ? [initialReturn.point] : []);
  const returnDepartureId = initialReturn?.point.id ?? previous?.returnDepartureId;
  const [draftRename, setDraftRename] = useState<{ id: string; initial: string; value: string } | null>(null);
  const renameTrigger = useRef<HTMLButtonElement>(null);
  const pendingStartupRoute = useRef<MapRoutePoint[] | null>(null);
  const [editingRouteProjectId, updateEditingRouteProjectId] = useState<string | null>(null);
  const editingRouteProjectIdRef = useRef<string | null>(null);
  const setEditingRouteProjectId = (id: string | null) => {
    editingRouteProjectIdRef.current = id;
    updateEditingRouteProjectId(id);
  };
  const [legacyRouteInput, setLegacyRouteInput] = useState(false);
  const [pendingImportDraft, setPendingImportDraft] = useState(false);
  const [importFitCoordinates, setImportFitCoordinates] = useState<[number, number][] | null>(null);
  const [selectedImportCandidate, setSelectedImportCandidate] = useState("");
  const confirmDiscardMapDraft = () => (mapRouteDraft.length === 0 && !pendingImportDraft) || window.confirm("作成中の変更を破棄しますか？");
  const [form, setForm] = useState<PlanningForm>(() => initialReturn?.form ?? initialPlanningForm());
  const [altitudeInputs, setAltitudeInputs] = useState<Record<string, string>>({});
  const altitudeInputsRef = useRef(altitudeInputs);
  altitudeInputsRef.current = altitudeInputs;
  const [seaDetail, setSeaDetail] = useState<{ key: string; focus: boolean } | null>(null);
  const [seaProgress, setSeaProgress] = useState<{ key: string; peak: SeaPeak } | null>(null);
  const [seaBusy, setSeaBusy] = useState(false);
  const [seaPending, setSeaPending] = useState<ReadonlySet<string>>(new Set());
  const [failedSeaIntervals, setFailedSeaIntervals] = useState<ReadonlySet<string> | null>(null);
  const seaControllerRef = useRef<AbortController | null>(null);
  const seaCacheRef = useRef(new SeaEvaluationCache(true));
  const seaAttemptedRef = useRef("");
  const seaGeometryRef = useRef<string | undefined>(undefined);
  const cancelSeaAcquisition = () => {
    seaControllerRef.current?.abort();
    seaControllerRef.current = null;
    setFailedSeaIntervals(null);
    setSeaBusy(false);
    setSeaPending(new Set());
    setSeaProgress(null);
    seaAttemptedRef.current = "";
  };
  useLayoutEffect(() => () => cancelSeaAcquisition(), [state?.project?.id, state?.sea?.geometry_key]);
  const [navLogDrafts, setNavLogDrafts] = useState<NavLogEditDrafts>({});
  const [notamData, setNotamData] = useState<{ scope: string; items: readonly NotamExportEntry[] } | null>(null);
  const reportNotams = useCallback((scope: string, items: readonly NotamExportEntry[]) => {
    setNotamData({ scope, items });
  }, []);
  const [navLogEditErrors, setNavLogEditErrors] = useState<NavLogEditErrors>({});
  const [navLogEditVersion, setNavLogEditVersion] = useState(0);
  const [draftAutosaveVersion, setDraftAutosaveVersion] = useState(0);
  const [loadingProject, setLoadingProject] = useState(false);
  const loadingProjectRef = useRef(false);
  const [calculationInputsAreLocallyCurrent, setCalculationInputsAreLocallyCurrent] =
    useState(true);
  useEffect(() => {
    setSeaDetail(null);
  }, [state?.project?.id, state?.sea?.geometry_key, state?.outcome, calculationInputsAreLocallyCurrent, editingRouteProjectId]);
  const [navLogEditStatus, setNavLogEditStatus] = useState<{
    kind: "idle" | "pending" | "saving" | "saved" | "error";
    message: string;
  }>({ kind: "idle", message: "" });
  const [shareOpen, setShareOpen] = useState<"issue" | "list">();
  const [wbProjectId, setWbProjectId] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [activeOperation, setActiveOperation] = useState<ActiveOperation>(null);
  const [calculationProgress, setCalculationProgress] = useState<CalculationProgress>({
    message: "計算を開始しています。",
  });
  const [error, setError, errorRevision] = useNotificationState();
  const [notice, setNotice, noticeRevision] = useNotificationState();
  const [syncError, setSyncError, syncErrorRevision] = useNotificationState();
  const [syncErrors, setSyncErrors] = useState<string[]>([]);
  const syncNotice = useSyncExternalStore(application.sync?.subscribe ?? (() => () => {}), () => application.sync?.getState().notice ?? null);
  const initialProjectList = useSyncExternalStore(application.sync?.subscribe ?? (() => () => {}),
    () => application.sync?.getState().initialProjectList);
  const [receivedListChecked, setReceivedListChecked] = useState(false);
  const syncListStatus = initialProjectList === "received"
    ? (receivedListChecked ? undefined : "loading") : initialProjectList;
  const savedProjectsStatus = initialProjectList && state?.storageWarning ? "unavailable" : syncListStatus;
  const [operationErrors, setOperationErrors] = useState<Record<string, string>>({});
  const operationErrorsRef = useRef(operationErrors);
  operationErrorsRef.current = operationErrors;
  const recordOperationError = useCallback((key:string, message:string|null) => setOperationErrors(current => {
    if (message === null) {
      if (!(key in current)) return current;
      const next={...current}; delete next[key]; return next;
    }
    return current[key] === message ? current : {...current,[key]:message};
  }), []);
  const [calculationNotice, setCalculationNotice] = useState<{ message: string } | null>(null);
  useEffect(() => {
    if (!calculationNotice) return;
    const timeout = window.setTimeout(() => setCalculationNotice(null), 5_000);
    return () => window.clearTimeout(timeout);
  }, [calculationNotice]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [informationOpen, setInformationOpen] = useState(false);
  const [informationData] = useState<InformationData>(() => releaseNotesData as InformationData);
  const [knownIssuesUnread, setKnownIssuesUnread] = useState(() => hasUnreadKnownIssues(releaseNotesData as InformationData));
  const [informationUnread, setInformationUnread] = useState(() => hasUnreadInformation(releaseNotesData as InformationData));
  const [pastedKml, setPastedKml] = useState("");
  const [importedPaste, setImportedPaste] = useState("");
  const [pasteMessage, setPasteMessage] = useState<string | null>(null);
  const pasteInFlight = useRef(false);
  const pasteReturnFocus = useRef<HTMLElement | null>(null);
  const routeFileInput = useRef<HTMLInputElement | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [projectName, setProjectName] = useState("未保存の新規作業");
  const [pendingKmz, setPendingKmz] = useState<PendingKmz | null>(null);
  const [selectedKmzDocument, setSelectedKmzDocument] = useState("");
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const [bootstrapErrorCode, setBootstrapErrorCode] = useState<string | null>(null);
  const navLogRef = useRef<HTMLDivElement | null>(null);
  const [preserveRouteViewport, setPreserveRouteViewport] = useState(false);
  const planningPanelRef = useRef<HTMLElement>(null);
  const committedPlanningProjectRef = useRef<string | null>(null);
  const planningFocusRequestRef = useRef<{ projectId: string; expectedError?: string } | null>(null);
  const applyPlanningFocus = () => {
    const request = planningFocusRequestRef.current;
    if (!request) return;
    if (request.projectId !== projectIdRef.current) {
      planningFocusRequestRef.current = null;
      return;
    }
    const panel = planningPanelRef.current;
    if (request.projectId !== committedPlanningProjectRef.current || !panel) return;
    if (request.expectedError && request.expectedError !== error) return;
    planningFocusRequestRef.current = null;
    panel.scrollIntoView({ block: "start" });
    panel.querySelector<HTMLInputElement>('input[type="date"]')?.focus({ preventScroll: true });
  };
  const focusPlanning = (expectedError?: string) => {
    const projectId = projectIdRef.current;
    if (!projectId) return;
    planningFocusRequestRef.current = { projectId, expectedError };
    window.requestAnimationFrame(applyPlanningFocus);
  };

  const scrollToCalculatedNavLogRef = useRef<NonNullable<WebState["outcome"]> | null>(null);
  const calculationInputGenerationRef = useRef(0);
  const navLogEditPendingRef = useRef(false);
  const navLogDraftsRef = useRef<NavLogEditDrafts>({});
  const projectIdRef = useRef<string | null | undefined>(undefined);
  const projectGenerationRef = useRef(0);
  const legacyCheckpoint = useRef<Project | null>(null);
  const canonicalProjectRef = useRef<Project | null>(null);
  const draftAutosaveGenerationRef = useRef(0);
  const draftAutosaveTimerRef = useRef<number | null>(null);
  const draftAutosaveQueuedRef = useRef<DraftSaveRequest | null>(null);
  const draftAutosaveRunningRef = useRef<DraftSaveRequest | null>(null);
  const draftAutosaveDrainRef = useRef<Promise<void> | null>(null);
  const navLogRecalculationRef = useRef<Promise<void>>(Promise.resolve());
  const destinationPatternGenerationRef = useRef(0);
  const destinationPatternBasisRef = useRef<string | null | undefined>(undefined);
  const destinationPatternRecalculationRef = useRef<Promise<void>>(Promise.resolve());
  const updatePayloadRef = useRef<(
    sectionOverrides?: NavSection[],
    selectedPatternAltitudeFtMsl?: number,
    invalidFallbackProject?: Project,
    committedProject?: Project,
    continuedFrom?: string[],
  ) => UpdateProjectInput>(() => { throw new Error("プロジェクトがありません。"); });

  const endpointName = useMemo(() => routeEndpointName(state?.project?.route_nodes ?? []), [state?.project?.route_nodes]);
  const displaySea = useMemo(() => state?.sea && ({
    ...state.sea,
    intervals: state.sea.intervals.map(interval => ({
      ...interval,
      peak: failedSeaIntervals?.has(interval.key) ? null : interval.peak,
      from_name: endpointName(interval.from_id, interval.from_name),
      to_name: endpointName(interval.to_id, interval.to_name),
    })),
  }), [state?.sea, endpointName, failedSeaIntervals]);

  const altitudeGuidanceBySection = useMemo(
    () => new Map(
      (state?.altitudeGuidance.sections ?? []).map((guidance) => [
        guidance.sectionId,
        guidance,
      ]),
    ),
    [state?.altitudeGuidance.sections],
  );

  const invalidateCalculationInputs = () => {
    calculationInputGenerationRef.current += 1;
    setCalculationInputsAreLocallyCurrent(false);
    if (navLogEditPendingRef.current) {
      setNavLogEditVersion(calculationInputGenerationRef.current);
    }
    return calculationInputGenerationRef.current;
  };

  const invalidateDestinationPatternRequests = () => {
    destinationPatternGenerationRef.current += 1;
    return destinationPatternGenerationRef.current;
  };

  const cancelPendingRecalculation = () => {
    calculationInputGenerationRef.current += 1;
    navLogEditPendingRef.current = false;
    setNavLogEditVersion(0);
    setNavLogEditStatus({
      kind: "idle",
      message: "",
    });
  };

  const markDraftForAutosave = () => {
    if (!projectIdRef.current) return;
    draftAutosaveGenerationRef.current += 1;
    setDraftAutosaveVersion(draftAutosaveGenerationRef.current);
  };

  const continueProject = (next: WebState) => {
    const current = projectIdRef.current;
    if (!current || !next.project || !next.continuedFrom?.includes(current)) return;
    const id = next.project.id;
    if (editingRouteProjectIdRef.current === current) setEditingRouteProjectId(id);
    const queued = draftAutosaveQueuedRef.current;
    if (queued?.projectId === current) queued.projectId = id;
    setSelectedProjectId(id);
    projectIdRef.current = id;
  };

  const applyState = (
    next: WebState,
    options: {
      syncCalculationInputs?: boolean;
      syncDerivedArrival?: boolean;
      freshImport?: boolean;
      preserveMapDraft?: boolean;
      preserveRouteViewport?: boolean;
    } = {},
  ) => {
    continueProject(next);
    setPreserveRouteViewport(Boolean(options.preserveRouteViewport));
    if (!options.preserveMapDraft && ((next.project?.id ?? null) !== editingRouteProjectIdRef.current || options.freshImport)) {
      setPendingImportDraft(false);
      setMapRouteDraft([]);
      setEditingRouteProjectId(null);
    }
    const nextProjectId = next.project?.id ?? null;
    const nextPatternBasis = patternRequestBasis(next);
    const patternBasisChanged = destinationPatternBasisRef.current !== nextPatternBasis;
    const initialState = projectIdRef.current === undefined;
    const projectChanged = !initialState && projectIdRef.current !== nextProjectId;
    const syncCalculationInputs =
      options.syncCalculationInputs || initialState || projectChanged;
    if (syncCalculationInputs || patternBasisChanged) {
      invalidateDestinationPatternRequests();
    }
    if (syncCalculationInputs) {
      setCalculationInputsAreLocallyCurrent(true);
    }
    if (projectChanged) {
      projectGenerationRef.current += 1;
      cancelPendingRecalculation();
      setVorColumns([]);
      setRadReciprocal(true);
      setCheckPointDraft(emptyCheckPointDraft());
      setNodeNameDraft({ id: null, name: "" });
    }
    const previousProjectName = canonicalProjectRef.current?.name;
    canonicalProjectRef.current = next.project;
    seaGeometryRef.current = next.sea?.geometry_key;
    projectIdRef.current = nextProjectId;
    destinationPatternBasisRef.current = nextPatternBasis;
    if (projectChanged || initialState) {
      setProjectName(next.project?.name ?? "未保存の新規作業");
      setSelectedProjectId(
        nextProjectId && next.savedProjects.some((project) => project.id === nextProjectId)
          ? nextProjectId
          : "",
      );
    } else if (next.project && next.project.name !== previousProjectName) {
      const nextName = next.project.name;
      setProjectName(current => current === previousProjectName ? nextName : current);
    }
    setState((current) => {
      if (
        !syncCalculationInputs &&
        current?.project &&
        next.project &&
        (current.project.id === next.project.id || next.continuedFrom?.includes(current.project.id))
      ) {
        const derivedArrivalSections = options.syncDerivedArrival
          ? new Map(
              next.project.sections
                .filter((section) => section.phase === "VISUAL_ARRIVAL")
                .map((section) => [section.id, section]),
            )
          : null;
        return {
          ...next,
          project: {
            ...next.project,
            sections: current.project.sections.map(
              (section) => derivedArrivalSections?.get(section.id) ?? section,
            ),
          },
        };
      }
      return next;
    });
    const tafGeneration = calculationInputGenerationRef.current;
    const tafEpoch = lifecycle.current;
    const tafCurrent = () => options.syncCalculationInputs === true && lifecycle.current === tafEpoch
      && projectIdRef.current === nextProjectId
      && calculationInputGenerationRef.current === tafGeneration;
    void application.finishDestinationTaf?.(next, tafCurrent).then(updated => {
      if (!updated || !tafCurrent()) return;
      const resolvedError = operationErrorsRef.current["taf-save"];
      recordOperationError("taf-save", null);
      setError(current => current === resolvedError ? null : current);
      if (updated === next) return; // Cached TAF was saved with the initial result.
      setState(current => current && tafCurrent() ? {
        ...current, destinationWind: updated.destinationWind, outcome: updated.outcome,
        workingRecovery: updated.workingRecovery,
      } : current);
    }).catch(reason => {
      if (tafCurrent() && reason instanceof Error) {
        recordOperationError("taf-save", reason.message);
        setError(reason.message);
      }
    });

    setForm((current) => {
      let updated = current;
      if (!current.departureAirportId && next.airports.length) {
        const seeded = initialPlanningForm(next.airports);
        updated = {
          ...current, ...seeded,
          candidateKey: current.candidateKey,
          departureOrigin: current.departureOriginExplicit ? current.departureOrigin : seeded.departureOrigin,
          departureOriginExplicit: current.departureOriginExplicit,
        };
      }
      if (next.project && syncCalculationInputs) {
        updated = formFromProject(next.project, updated, next.airports);
      }
      const selectedExists = next.import.candidates.some(
        (candidate) => `${candidate.kind}:${candidate.index}` === updated.candidateKey,
      );
      if (options.freshImport) {
        const onlyCandidate = next.import.candidates.length === 1
          ? next.import.candidates[0]
          : undefined;
        updated = {
          ...updated,
          candidateKey: onlyCandidate
            ? `${onlyCandidate.kind}:${onlyCandidate.index}`
            : "",
          departureAirportId: "",
          destinationAirportId: "",
          destinationPatternAltitudeFtMsl: "",
          routeUseConfirmed: false,
          polygonRouteConfirmed: false,
        };
      } else if (!selectedExists) {
        const onlyCandidate = next.import.candidates.length === 1
          ? next.import.candidates[0]
          : undefined;
        updated = {
          ...updated,
          candidateKey: onlyCandidate
            ? `${onlyCandidate.kind}:${onlyCandidate.index}`
            : "",
        };
      }
      return updated;
    });
    if (syncCalculationInputs) {
      const drafts = next.project && next.outcome
        ? Object.fromEntries(
            next.project.sections.map((section) => [section.id, draftFromSection(section)]),
          )
        : {};
      navLogDraftsRef.current = drafts;
      navLogEditPendingRef.current = false;
      setNavLogDrafts(drafts);
      setNavLogEditErrors({});
      setAltitudeInputs(
        next.project
          ? Object.fromEntries(
              next.project.sections.map((section) => [
                section.id,
                String(section.planned_altitude_ft_msl),
              ]),
            )
          : {},
      );
    } else if (options.syncDerivedArrival && next.project) {
      setAltitudeInputs((current) => ({
        ...current,
        ...Object.fromEntries(
          next.project!.sections
            .filter((section) => section.phase === "VISUAL_ARRIVAL")
            .map((section) => [section.id, String(section.planned_altitude_ft_msl)]),
        ),
      }));
    }
  };

  useEffect(() => {
    let active = true;
    mounted.current = true;
    lifecycle.current += 1;
    const bootstrap = async () => {
      let restored = recovery.session;
      let failed = recovery.failed;
      let next: WebState;
      try {
        next = await application.bootstrap(start ?? restored?.working, restored?.continuation, restored?.recoveryKey);
      } catch (reason) {
        if (!restored || !(reason instanceof ApplicationError) ||
            !["VALIDATION_FAILED", "SESSION_RECOVERY_INVALID", "PROJECT_NOT_FOUND"].includes(reason.code)) throw reason;
        restored = undefined;
        failed = true;
        clearSession(platform.session.storage);
        next = await application.bootstrap();
      }
      if (!active) return;
      if (application.startup) {
        flushSync(() => application.startup!.complete());
        // Give the completed bar a paint opportunity before replacing it (#467).
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        if (!active) return;
      }
      if (!application.checkpointLoads) legacyCheckpoint.current = next.workingCheckpoint ?? null;
      applyState(next);
      if (restored) setVorColumns(restored.vorColumns);
      if (restored && next.continuedFrom && next.project) {
        // The old form belongs to the predecessor.
        if (restored.editingRouteProjectId && next.continuedFrom.includes(restored.editingRouteProjectId)) {
          setEditingRouteProjectId(next.project.id);
          setMapRouteDraft(restored.mapRouteDraft ?? []);
        }
      } else if (restored) {
        if (next.project) restored = restoreArrivalInputs(restored, next.project);
        // Canonical project remains the validated Application snapshot; raw UI values stay separate.
        if (next.project && restored.projectDraft) {
          setState({ ...next, project: restoreProjectDraft(next.project, restored.projectDraft) });
        }
        if (!localMode || restoringRoute) setMapRouteDraft(restored.mapRouteDraft ?? []);
        setEditingRouteProjectId(restored.editingRouteProjectId ?? null);
        setLegacyRouteInput(restored.legacyRouteInput ?? false);
        const pendingImport = restored.pendingImportDraft ?? Boolean(!next.project && next.import.candidates.length && !restored.mapRouteDraft?.length);
        setPendingImportDraft(pendingImport);
        setSelectedImportCandidate(restored.selectedImportCandidate ?? "");
        const restoredImport = pendingImport ? candidateFromKey(next.import.candidates, restored.form.candidateKey) : null;
        const restoredDraft = restoredImport ? importCandidateToMapDraft(restoredImport, next.airports) : null;
        if (restoredDraft && restoredDraft.status !== "invalid" && validMapDraft(restoredDraft.points)) {
          setMapRouteDraft(restoredDraft.points);
          setPendingImportDraft(false);
        }
        setForm(restored.form);
        restoredPattern.current = restored.form.destinationPatternAltitudeFtMsl;
        restoredCandidate.current = restored.form.candidateKey;
        setAltitudeInputs(restored.altitudeInputs);
        navLogDraftsRef.current = restored.navLogDrafts;
        setNavLogDrafts(restored.navLogDrafts);
        setCalculationInputsAreLocallyCurrent(restored.calculationInputsAreLocallyCurrent);
        setCheckPointDraft(restored.checkPointDraft);
        setNodeNameDraft(restored.nodeNameDraft);
        setPastedKml(restored.pastedKml);
        setImportedPaste(restored.pastedKml);
        if (next.project) setProjectName(restored.projectName === restored.working?.project?.name
          ? next.project.name : restored.projectName);
        setSelectedProjectId(restored.selectedProjectId);
        setPendingKmz(restored.pendingKmz);
        setSelectedKmzDocument(restored.selectedKmzDocument);
      }
      if (failed) { recordOperationError("recovery", RECOVERY_FAILED); setError(RECOVERY_FAILED); }
      setSessionReady(true);
      const points = pendingStartupRoute.current;
      if (points) {
        pendingStartupRoute.current = null;
        void confirmMapPoints(next.airports, points);
      }
    };
    void bootstrap().catch((reason: unknown) => {
      if (!active) return;
      pendingStartupRoute.current = null;
      setBusy(false);
      setError(localMode || !(reason instanceof ApplicationError)
        ? "処理を実行できませんでした。画面を再読み込みしてください。"
        : reason.message);
      setBootstrapErrorCode(reason instanceof ApplicationError && /^[A-Z][A-Z0-9_]{0,63}$/.test(reason.code)
        ? reason.code : "APPLICATION_UNAVAILABLE");
    });
    return () => { active = false; mounted.current = false; lifecycle.current += 1; };
  }, [application, bootstrapAttempt]);

  useLayoutEffect(() => {
    committedPlanningProjectRef.current = state?.project?.id ?? null;
    applyPlanningFocus();
  }, [state?.project?.id, error]);

  useLayoutEffect(() => {
    if (!state?.outcome || state.outcome !== scrollToCalculatedNavLogRef.current) return;
    scrollToCalculatedNavLogRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      if (calculationBlocked(state)) {
        showFirstCorrection();
        return;
      }
      navLogRef.current?.focus({ preventScroll: true });
      navLogRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [state?.outcome]);

  useLayoutEffect(() => {
    // Persist early edits in the existing tab/account slot. A startup retry reloads
    // the document, so it must be able to recover a draft before Python is ready.
    const earlyDraft = localMode && !state && !restoringRoute &&
      (mapRouteDraft.length > 0 || latestSession.current !== null);
    const working = earlyDraft ? {
      version: 1 as const, project: null, outcome: null, destination_wind: null,
      import_result: null, import_filename: null,
    } : sessionReady && state?.workingRecovery;
    if (!working) return;
    const airports = state?.airports ?? [];
    const project = working.project;
    const seed = { ...initialPlanningForm(airports), candidateKey: form.candidateKey,
      departureAirportId: form.departureAirportId, destinationAirportId: form.destinationAirportId,
      departureOrigin: form.departureOrigin, departureOriginExplicit: form.departureOriginExplicit,
      destinationPatternAltitudeFtMsl: String(airports.find(airport => airport.id === form.destinationAirportId)?.patternAltitudeFtMsl ?? ""),
      routeUseConfirmed: form.routeUseConfirmed, polygonRouteConfirmed: form.polygonRouteConfirmed };
    const returning = !project && returnDepartureId && mapRouteDraft[0]?.id === returnDepartureId;
    const snapshot: ApplicationSession = earlyDraft && previous ? { ...previous, mapRouteDraft } : {
      mapRouteDraft, editingRouteProjectId, legacyRouteInput, pendingImportDraft, selectedImportCandidate, vorColumns,
      checkPointDraft: { ...checkPointDraft, name: project?.visual_references.find(item => item.id === checkPointDraft.id)?.name ?? "" },
      nodeNameDraft: { id: null, name: "" },
      version: 1, working, form: project ? formFromProject(project, seed, airports) : returning ? form : seed,
      returnDepartureId: returning ? returnDepartureId : undefined,
      altitudeInputs: Object.fromEntries(project?.sections.map(section => [section.id, String(section.planned_altitude_ft_msl)]) ?? []),
      navLogDrafts: Object.fromEntries(working.outcome && project ? project.sections.map(section => [section.id, draftFromSection(section)]) : []),
      projectDraft: projectDraft(project), calculationInputsAreLocallyCurrent: true, pastedKml: importedPaste,
      projectName: project?.name ?? "", selectedProjectId, pendingKmz, selectedKmzDocument,
    };
    latestSession.current = snapshot;
    // A queued New may suppress storage before this render commits. Keep its
    // failure recovery aligned with committed work even while writes stop.
    if (sessionDiscarded.current) return;
    if (!writeSession(snapshot, platform.session.storage)) {
      const message = "作業状態を一時保存できません。再読み込みすると未保存の作業を失う可能性があります。";
      recordOperationError("session", message);
      setError(message);
    } else {
      recordOperationError("session", null);
      setError(current => current === "作業状態を一時保存できません。再読み込みすると未保存の作業を失う可能性があります。" ? null : current);
    }
  }, [sessionReady, state?.workingRecovery, form.candidateKey, form.routeUseConfirmed, form.polygonRouteConfirmed,
    form.departureAirportId, form.destinationAirportId, form.departureOrigin, form.departureOriginExplicit,
    mapRouteDraft, editingRouteProjectId, legacyRouteInput, pendingImportDraft, selectedImportCandidate, vorColumns,
    checkPointDraft.id, checkPointDraft.latitude, checkPointDraft.longitude, checkPointDraft.linkedSectionId,
    importedPaste, selectedProjectId, pendingKmz, selectedKmzDocument]);

  useEffect(() => {
    if (!state || state.project) return;
    if (restoredCandidate.current === form.candidateKey) return;
    restoredCandidate.current = null;
    const candidate = candidateFromKey(state.import.candidates, form.candidateKey);
    if (!candidate) return;
    const departure = departureAirportForCandidate(candidate, state.airports);
    const destination = destinationAirportForCandidate(candidate, state.airports);
    setForm((current) => {
      const destinationAirportId = destination?.id ?? "";
      const departureAirportId = departure?.id ?? "";
      const destinationPatternAltitudeFtMsl = String(destination?.patternAltitudeFtMsl ?? "");
      if (
        current.destinationAirportId === destinationAirportId &&
        current.departureAirportId === departureAirportId &&
        current.destinationPatternAltitudeFtMsl === destinationPatternAltitudeFtMsl
      ) {
        return current;
      }
      return {
        ...current,
        departureAirportId,
        departureOrigin: departureOriginForAirport(current, departure),
        destinationAirportId,
        destinationPatternAltitudeFtMsl,
      };
    });
  }, [form.candidateKey, state]);

  useEffect(() => {
    if (!pendingKmz) setKmzOpen(false);
  }, [pendingKmz]);

  const applyCommittedFailure = (reason: unknown) => {
    if (reason instanceof ApplicationError && reason.committedState &&
        (reason.committedState.project?.id === projectIdRef.current ||
          (projectIdRef.current && reason.committedState.continuedFrom?.includes(projectIdRef.current)) ||
          (reason.details.operation === "confirmRoute" && projectIdRef.current === null))) {
      // Retain raw UI drafts while advancing canonical recovery and its storage token.
      const newRoute = reason.details.operation === "confirmRoute";
      if (newRoute) { setMapRouteDraft([]); setEditingRouteProjectId(null); }
      applyState(reason.committedState, { syncCalculationInputs: newRoute, preserveRouteViewport: newRoute });
      if (newRoute) focusPlanning(reason.message);
      return true;
    }
    return false;
  };

  const runTask = async <Result,>(
    action: () => Promise<Result>,
    options: {
      apply?: (result: Result) => void;
      success?: string;
      fallbackError?: string;
      isSuccess?: (result: Result) => boolean;
      errorKey?: string;
      operation?: Exclude<ActiveOperation, null>;
    } = {},
  ): Promise<Result | undefined> => {
    const epoch = lifecycle.current;
    planningFocusRequestRef.current = null;
    setBusy(true);
    setActiveOperation(options.operation ?? null);
    setError(null);
    setNotice(null);
    setCalculationNotice(null);
    try {
      const result = await action();
      if (epoch !== lifecycle.current) return undefined;
      options.apply?.(result);
      if (options.isSuccess?.(result) ?? true) {
        recordOperationError(options.errorKey ?? "operation", null);
        if (options.success) setNotice(options.success);
      }
      return result;
    } catch (reason) {
      if (epoch !== lifecycle.current) return undefined;
      if (reason instanceof ApplicationError && reason.code === "CALCULATION_CANCELLED") {
        setNotice(reason.message);
        return undefined;
      }
      applyCommittedFailure(reason);
      const message = reason instanceof Error ? reason.message : options.fallbackError ?? "処理に失敗しました。";
      recordOperationError(options.errorKey ?? "operation", message);
      setError(message);
      return undefined;
    } finally {
      if (epoch === lifecycle.current) {
        setBusy(false);
        setActiveOperation(null);
      }
    }
  };

  const acquireSeaForProject = async (force = true): Promise<void> => {
    if (seaControllerRef.current || !application.seaPlan || !application.updateSea || !state?.project) return;
    const epoch = lifecycle.current;
    const projectId = state.project.id;
    const geometryKey = state.sea?.geometry_key;
    const controller = new AbortController();
    seaControllerRef.current = controller;
    if (force) setSeaDetail(null);
    setSeaBusy(true);
    let pending = new Set(state.sea?.intervals.filter(item => item.geometry_valid
      && (force || seaNeedsEvaluation(item.terrain))).map(item => item.key));
    setSeaPending(pending);
    setFailedSeaIntervals(null);
    const current = () => !controller.signal.aborted && epoch === lifecycle.current
      && projectIdRef.current === projectId && seaGeometryRef.current === geometryKey;
    const adopt = (next: WebState, key: string) => {
      if (!current()) return;
      pending = new Set([...pending].filter(value => value !== key));
      setSeaPending(pending);
      setSeaProgress(null);
      // Only terrain belongs to this background result. Preserve simultaneous inputs,
      // route edits, calculation outcomes and their UI state.
      if (canonicalProjectRef.current && next.project) canonicalProjectRef.current = {
        ...canonicalProjectRef.current,
        metadata: { ...canonicalProjectRef.current.metadata, sea: next.project.metadata.sea },
      };
      setState(previous => previous?.project?.id === projectId && previous.sea?.geometry_key === geometryKey
        && next.project ? { ...previous, sea: next.sea,
          project: { ...previous.project, metadata: { ...previous.project.metadata, sea: next.project.metadata.sea } },
          workingRecovery: previous.workingRecovery?.project && next.workingRecovery ? {
            ...previous.workingRecovery,
            project: { ...previous.workingRecovery.project,
              metadata: { ...previous.workingRecovery.project.metadata, sea: next.project.metadata.sea } },
            // Local persistence advances these even though calculation recovery stays current.
            durableToken: next.workingRecovery.durableToken,
            repositoryRecovery: next.workingRecovery.repositoryRecovery,
          } : previous.workingRecovery,
          savedProjects: next.savedProjects, unavailableProjects: next.unavailableProjects, storageWarning: next.storageWarning,
        } : previous);
    };
    try {
      const plan = await application.seaPlan();
      if (!current() || plan.geometry_key !== geometryKey) return;
      if (force) demSource.clear();
      await acquireSea(plan, AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]), demSource, {
        cache: seaCacheRef.current, force, onTile: terrainEnvelope.observe,
        onPeak: (key, peak) => {
          if (current()) setSeaProgress({ key, peak });
        },
        onInterval: async (key, terrain) => {
          if (!current()) return;
          try {
            const next = await application.updateSea!({ project_id: projectId, geometry_key: plan.geometry_key,
              terrain: { [key]: terrain } });
            adopt(next, key);
          } catch (reason) {
            if (reason instanceof ApplicationError && reason.code === "LOCAL_STORAGE_FAILED" && reason.committedState) {
              adopt(reason.committedState, key);
            }
            throw reason;
          }
        },
      });
      if (current()) {
        clearSeaSaveError();
      }
    } catch (reason) {
      if (seaControllerRef.current === controller && current()) {
        if (reason instanceof ApplicationError && reason.code === "LOCAL_STORAGE_FAILED") {
          recordOperationError("sea-save", reason.message);
          setError(reason.message);
        }
        setFailedSeaIntervals(pending);
      }
    } finally {
      if (seaControllerRef.current === controller) {
        seaControllerRef.current = null;
        setSeaBusy(false);
        setSeaProgress(null);
        setSeaPending(new Set());
        if (controller.signal.aborted) setFailedSeaIntervals(null);
      }
    }
  };

  const clearSeaSaveError = () => {
    const resolvedError = operationErrorsRef.current["sea-save"];
    recordOperationError("sea-save", null);
    setError(current => current === resolvedError ? null : current);
  };

  const seaAwaitingStart = Boolean(state?.project && state.sea && application.seaPlan && application.updateSea &&
    seaAttemptedRef.current !== `${state.project.id}/${state.sea.geometry_key}` &&
    state.sea.intervals.some(item => item.geometry_valid && seaNeedsEvaluation(item.terrain)));

  // A confirmed/restored Project can evaluate terrain before the first NAV LOG.
  // Busy prevents starting during a foreground transition; it never cancels an
  // already running evaluation or disables planning/calculation.
  useEffect(() => {
    if (busy || !state?.project || !state.sea || !seaAwaitingStart) return;
    const key = `${state.project.id}/${state.sea.geometry_key}`;
    // Give the restored map and planning controls a paint before requesting the terrain plan.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        seaAttemptedRef.current = key;
        void acquireSeaForProject(false);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [application, busy, seaAwaitingStart, state?.project?.id, state?.sea?.geometry_key]);

  const run = (
    action: () => Promise<WebState>,
    success?: string,
    options: {
      syncCalculationInputs?: boolean;
      operation?: Exclude<ActiveOperation, null>;
      errorKey?: string;
      freshImport?: boolean;
      preserveMapDraft?: boolean;
      preserveRouteViewport?: boolean;
    } = {},
  ) => {
    const generation = calculationInputGenerationRef.current;
    return runTask(action, {
      apply: (next) => applyState(next, {
        ...options,
        syncCalculationInputs: options.syncCalculationInputs &&
          generation === calculationInputGenerationRef.current,
      }),
      success, operation: options.operation, errorKey: options.errorKey ?? options.operation ?? success ?? "planning",
    });
  };

  const setTrackedForm: typeof setForm = (value) => {
    invalidateCalculationInputs();
    markDraftForAutosave();
    setForm(value);
  };

  const adoptImportCandidate = (next: WebState, key: string) => {
    const candidate = candidateFromKey(next.import.candidates, key);
    if (!candidate) return;
    const draft = importCandidateToMapDraft(candidate, next.airports);
    if (draft.status === "invalid") {
      const message = candidate.vertexCount > 500
        ? "選択した経路は座標数の上限（500点）を超えています。500点以下の経路を選択してください。"
        : "KMLを読み込めません。内容を確認してください。";
      recordOperationError("import-validation", message);
      setError(message);
      setPendingImportDraft(false);
      return;
    }
    recordOperationError("import-validation", null);
    setError(null);
    setImportFitCoordinates(draft.points.map(point => [point.latitude_deg, point.longitude_deg]));
    setForm(current => ({ ...current, candidateKey: key }));
    if (validMapDraft(draft.points)) {
      setMapRouteDraft(draft.points);
      setPendingImportDraft(false);
      setNotice("経路候補を読み込みました。地図と記載順を確認してください。");
    } else {
      setPendingImportDraft(true);
    }
  };

  const stageImportedRoute = (next: WebState) => {
    // A failed/cancelled candidate selection must not erase the current Map Draft.
    applyState(next, { freshImport: true, preserveMapDraft: true });
    setNotice(null);
    setSelectedImportCandidate("");
    setPendingImportDraft(next.import.candidates.length > 0);
    if (!next.import.candidates.length) {
      const message = "KMLを読み込めません。内容を確認してください。";
      recordOperationError("import-validation", message);
      setError(message);
    }
    if (next.import.candidates.length === 1) {
      const candidate = next.import.candidates[0]!;
      adoptImportCandidate(next, `${candidate.kind}:${candidate.index}`);
    }
  };

  const importEncodedFile = async (
    filename: string,
    contentBase64: string,
    kmzDocument?: string,
  ) => {
    if (state?.project) return;
    const epoch = lifecycle.current;
    invalidateDestinationPatternRequests();
    try {
      const next = await application.importRoute({
        filename,
        content_base64: contentBase64,
        kmz_kml_filename: kmzDocument ?? null,
      });
      if (epoch !== lifecycle.current) return;
      stageImportedRoute(next);
      setPendingKmz(null);
      setSelectedKmzDocument("");
      return true;
    } catch (reason) {
      if (epoch !== lifecycle.current) return;
      if (reason instanceof ApplicationError && reason.code === "KMZ_DOCUMENT_SELECTION_REQUIRED") {
        setPendingKmz({ filename, contentBase64, candidates: reason.details.candidates ?? [] });
        setKmzOpen(true);
        setSelectedKmzDocument(reason.details.candidates?.[0] ?? "");
      } else {
        throw reason;
      }
    }
  };

  const handleFile = async (file: FileContentSource) => {
    if (busy || state?.project || pasteInFlight.current || !confirmDiscardMapDraft()) return;
    const epoch = lifecycle.current;
    pasteInFlight.current = true;
    try {
      await runTask(
        async () => {
          const input = routeImportInput(await platform.files.read(file));
          if (epoch !== lifecycle.current) return;
          return importEncodedFile(input.filename, input.content_base64);
        },
        { errorKey: "import", isSuccess: result => result === true, fallbackError: "ファイルを読み込めません。" },
      );
    } finally { pasteInFlight.current = false; }
  };

  const handlePasteImport = async (source: "manual" | "clipboard" = "manual") => {
    if (busy || state?.project || pasteInFlight.current || !confirmDiscardMapDraft()) return;
    const epoch = lifecycle.current;
    if (source === "clipboard") {
      pasteReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    pasteInFlight.current = true;
    try {
      await runTask(async () => {
        let text = pastedKml;
        const showManualPaste = (message: string) => {
          if (epoch !== lifecycle.current) return;
          setPasteMessage(message);
          setPasteOpen(true);
        };
        if (source === "clipboard") {
          try {
            // Keep this call in the click's activation, before any other await.
            text = await platform.clipboard.readText();
          } catch (reason) {
            if (epoch !== lifecycle.current) return;
            // A failed read has no current clipboard content to offer for import.
            setPastedKml("");
            setImportedPaste("");
            const message = reason instanceof PlatformError ? reason.message : "クリップボードを読み取れませんでした。";
            showManualPaste(`${message}下の欄にKMLを貼り付けてください。`);
            return;
          }
        }
        if (epoch !== lifecycle.current) return;
        setPastedKml(text);
        if (!text.trim()) {
          showManualPaste("読み込むテキストがありません。下の欄にKMLを貼り付けてください。");
          return;
        }
        setPasteMessage(null);
        invalidateDestinationPatternRequests();
        let next: WebState;
        try {
          next = await application.importRoute({ filename: "pasted.kml", kml_text: text });
        } catch (reason) {
          showManualPaste(reason instanceof Error ? reason.message : "KMLを読み込めません。内容を確認してください。");
          return;
        }
        if (epoch !== lifecycle.current) return;
        setImportedPaste(text);
        stageImportedRoute(next);
        setPasteOpen(false);
        return true;
      }, { errorKey: "import", isSuccess: result => result === true });
    } finally {
      pasteInFlight.current = false;
    }
  };

  const handleConfirmMapRoute = async () => {
    if (!state || busy) return;
    const pendingCandidate = pendingImportDraft ? candidateFromKey(state.import.candidates, form.candidateKey) : null;
    const pendingDraft = pendingCandidate ? importCandidateToMapDraft(pendingCandidate, state.airports) : null;
    const points = pendingImportDraft ? (pendingDraft?.status === "ready" ? pendingDraft.points : []) : mapRouteDraft;
    if (!canConfirmMapDraft(points)) return;
    await confirmMapPoints(state.airports, points);
  };

  const confirmMapPoints = async (airports: WebState["airports"], points: MapRoutePoint[]) => {
    const defaults = returnDepartureId && points[0]?.id === returnDepartureId ? form : initialPlanningForm(airports);
    const from = airports.find(airport => airport.id === points[0]?.airport_id);
    const confirmed = await run(() => application.confirmRoute({
      departure_origin: departureOriginForAirport(form, from),
      edit_project_id: editingRouteProjectId ?? undefined,
      candidate_kind: "map", map_points: points.map(({ id: _id, user_name, ...point }, index) =>
        user_name && canRenameDraftPoint(points, index) ? { ...point, user_name } : point),
      route_use_confirmed: true, use_penultimate_as_vrep: true,
      flight_date: defaults.flightDate, departure_time_jst: defaults.departureTimeJst,
      weather_mode: defaults.weatherMode, ftd_weather: defaults.weatherMode === "FTD" ? ftdWeatherSettings(defaults) : null,
      total_usable_fuel_gal: Number(defaults.totalUsableFuelGal), run_up_included: defaults.runUpIncluded,
      air_conditioning_enabled: defaults.airConditioningEnabled,
      nose_fairing_enabled: defaults.noseFairingEnabled,
      eoc_one_minute: defaults.eocOneMinute,
      default_variation_deg_east: 0,
    }), "経路を確定しました。飛行計画を入力してください。", { syncCalculationInputs: true, preserveRouteViewport: true });
    if (confirmed?.project) { setMapRouteDraft([]); setEditingRouteProjectId(null); focusPlanning(); }
  };

  const handleConfirmRoute = async () => {
    if (!state) return;
    const fuelGal = usableFuelGal(form);
    if (fuelGal === null) {
      setError("FUELは0より大きく200 gal以下で入力してください。");
      return;
    }
    const tglCount = touchAndGoCount(form);
    if (tglCount === null) {
      setError("TGLは0～20の整数で入力してください。");
      return;
    }
    const candidate = candidateFromKey(state.import.candidates, form.candidateKey);
    if (!candidate) {
      setError("飛行経路候補を選択してください。");
      return;
    }
    if (!form.destinationAirportId) {
      setError("KML終点から5 NM以内に目的空港が見つかりません。経路終点を確認してください。");
      return;
    }
    if (!form.departureAirportId) {
      setError("KML始点から5 NM以内に出発空港が見つかりません。経路始点を確認してください。");
      return;
    }
    const ftdWeather = ftdWeatherSettings(form);
    if (form.weatherMode === "FTD" && ftdWeather === null) {
      setError("FTD固定気象は、地上と5,000 ftの風向・風速を範囲内で入力してください。");
      return;
    }
    cancelPendingRecalculation();
    invalidateDestinationPatternRequests();
    const confirmed = await run(
      () =>
        application.confirmRoute({
          candidate_kind: candidate.kind,
          candidate_index: candidate.index,
          point_indices: [],
          route_use_confirmed: form.routeUseConfirmed,
          polygon_route_confirmed: form.polygonRouteConfirmed,
          flight_date: form.flightDate,
          departure_time_jst: form.departureTimeJst,
          total_usable_fuel_gal: fuelGal,
          default_variation_deg_east: form.variationDegEast,
          weather_mode: form.weatherMode,
          ftd_weather: form.weatherMode === "FTD" ? ftdWeather : null,
          run_up_included: form.runUpIncluded,
          nose_fairing_enabled: form.noseFairingEnabled,
          departure_origin: departureOriginForAirport(
            form, state.airports.find(airport => airport.id === form.departureAirportId),
          ),
          air_conditioning_enabled: form.airConditioningEnabled,
          descent_rate_fpm: form.descentRateFpm,
          eoc_one_minute: form.eocOneMinute,
          tgl_count: tglCount,
          all_leg_altitude_ft_msl: form.allLegAltitudeFtMsl,
          use_penultimate_as_vrep: form.usePenultimateAsVrep,
        }),
      "経路を確定し、目的空港の場周経路高度を適用しました。",
      { syncCalculationInputs: true, preserveRouteViewport: true },
    );
    if (confirmed?.project) {
      setAltitudeInputs(
        Object.fromEntries(
          confirmed.project.sections.map((section) => [
            section.id,
            section.phase === "VISUAL_ARRIVAL"
              ? String(section.planned_altitude_ft_msl)
              : "",
          ]),
        ),
      );
    }
  };

  const handleAltitudeInputChange = (sectionId: string, value: string) => {
    const inputMode = altitudeGuidanceBySection.get(sectionId)?.inputMode;
    if (inputMode !== undefined && inputMode !== "EDITABLE") return;
    invalidateCalculationInputs();
    markDraftForAutosave();
    setAltitudeInputs((current) => ({ ...current, [sectionId]: value }));
    const altitude = Number(value);
    if (value.trim() && Number.isFinite(altitude)) {
      const project = state?.project;
      const section = project?.sections.find((item) => item.id === sectionId);
      if (project && section && state?.outcome) {
        const nextDrafts = {
          ...navLogDraftsRef.current,
          [sectionId]: {
            ...(navLogDraftsRef.current[sectionId] ?? draftFromSection(section)),
            plannedAltitude: value,
          },
        };
        navLogDraftsRef.current = nextDrafts;
        setNavLogDrafts(nextDrafts);
        setNavLogEditErrors(
          validateNavLogDrafts(project.sections, nextDrafts),
        );
      }
      handleSectionChange(sectionId, { planned_altitude_ft_msl: altitude }, false);
    }
  };

  const handleSectionChange = (
    sectionId: string,
    changes: Partial<NavSection>,
    invalidate = true,
  ) => {
    const guidance = altitudeGuidanceBySection.get(sectionId);
    const fixed = guidance !== undefined && guidance.inputMode !== "EDITABLE";
    const safeChanges = fixed
      ? Object.fromEntries(
          Object.entries(changes).filter(
            ([key]) => key !== "planned_altitude_ft_msl" && key !== "phase",
          ),
        ) as Partial<NavSection>
      : changes;
    if (Object.keys(safeChanges).length === 0) return;
    if (invalidate) {
      invalidateCalculationInputs();
      markDraftForAutosave();
    }
    setState((current) => {
      if (!current?.project) return current;
      const currentSection = current.project.sections.find(
        (section) => section.id === sectionId,
      );
      const arrival = current.project.metadata.ui_state?.arrival_plan;
      const changedVrepAltitude =
        currentSection?.phase === "VISUAL_ARRIVAL"
        && typeof safeChanges.planned_altitude_ft_msl === "number"
        && safeChanges.planned_altitude_ft_msl !== currentSection.planned_altitude_ft_msl;
      const nextArrival = changedVrepAltitude && arrival
        ? {
            ...arrival,
            altitude_mode: "MANUAL_NON_STANDARD_ENTRY" as const,
            manual_vrep_altitude_ft_msl: safeChanges.planned_altitude_ft_msl ?? null,
          }
        : arrival;
      return {
        ...current,
        project: {
          ...current.project,
          sections: current.project.sections.map((section) =>
            section.id === sectionId ? { ...section, ...safeChanges } : section,
          ),
          metadata: nextArrival
            ? {
                ...current.project.metadata,
                ui_state: {
                  ...current.project.metadata.ui_state,
                  arrival_plan: nextArrival,
                },
              }
            : current.project.metadata,
        },
      };
    });
  };

  const handleRenameRouteNode = async (nodeId: string, name: string) => {
    const next = await application.renameRouteNode(nodeId, name);
    applyState(next, { syncCalculationInputs: false });
  };

  const updatePayload = (
    sectionOverrides?: NavSection[],
    selectedPatternAltitudeFtMsl?: number,
    invalidFallbackProject?: Project,
    committedProject?: Project,
    continuedFrom?: string[],
  ): UpdateProjectInput => {
    if (!state?.project) throw new Error("プロジェクトがありません。");
    const project = committedProject ?? state.project;
    const inputs = committedProject ? formFromProject(project, form, state.airports) : form;
    const payloadSections = sectionOverrides ?? project.sections;
    const fallbackProject = (invalidFallbackProject?.id === project.id || continuedFrom?.includes(project.id))
      ? invalidFallbackProject : undefined;
    const canonicalSections = new Map(
      (fallbackProject ?? project).sections.map((section) => [section.id, section]),
    );
    const fuelGal = usableFuelGal(inputs) ?? fallbackProject?.total_usable_fuel_gal ?? null;
    if (fuelGal === null) {
      throw new Error("FUELは0より大きく200 gal以下で入力してください。");
    }
    const tglCount = touchAndGoCount(inputs) ?? fallbackProject?.tgl_count ?? null;
    if (tglCount === null) {
      throw new Error("TGLは0～20の整数で入力してください。");
    }
    const flightDate = validFlightDate(inputs.flightDate)
      ? inputs.flightDate
      : fallbackProject?.flight_date;
    if (!flightDate) throw new Error("DATEを入力してください。");
    const departureTimeJst = validDepartureTimeJst(inputs.departureTimeJst)
      ? inputs.departureTimeJst
      : fallbackProject?.planned_departure_time_jst.slice(11, 16);
    if (!departureTimeJst) throw new Error("ETD JSTを入力してください。");
    const destinationAirport = state.airports.find(
      (airport) => airport.id === project.destination_airport_id,
    );
    const destinationElevation = destinationAirport?.elevationFtMsl ?? null;
    const localPatternAltitude = patternAltitudeFtMsl(inputs.destinationPatternAltitudeFtMsl);
    const localPatternIsValid = localPatternAltitude !== null
      && (destinationElevation === null || localPatternAltitude > destinationElevation);
    const localArrival = project.metadata.ui_state?.arrival_plan ?? null;
    const resolvedPatternAltitude = selectedPatternAltitudeFtMsl
      ?? (localPatternIsValid ? localPatternAltitude : undefined)
      ?? fallbackProject?.metadata.ui_state?.arrival_plan?.selected_pattern_altitude_ft_msl
      ?? (destinationAirport?.patternAltitudeFtMsl === null
        && localArrival?.selected_pattern_altitude_ft_msl == null
        && !inputs.destinationPatternAltitudeFtMsl.trim() ? null : undefined);
    if (resolvedPatternAltitude === undefined) {
      throw new Error("場周経路高度は飛行場標高より高い100 ft単位で入力してください。");
    }
    const invalidAltitudeSectionIds = new Set<string>();
    const plannedAltitudes = new Map(
      payloadSections.map((section) => {
        const guidance = altitudeGuidanceBySection.get(section.id);
        const fixed = guidance !== undefined && guidance.inputMode !== "EDITABLE";
        const canonicalSection = canonicalSections.get(section.id) ?? section;
        const rawAltitude = (
          fixed
            ? String(
                guidance.fixedAltitudeFtMsl
                  ?? canonicalSection.planned_altitude_ft_msl,
              )
            : sectionOverrides || committedProject
            ? String(section.planned_altitude_ft_msl)
            : altitudeInputs[section.id] ?? String(section.planned_altitude_ft_msl)
        ).trim();
        if (!rawAltitude) {
          if (fallbackProject && canonicalSection) {
            invalidAltitudeSectionIds.add(section.id);
            return [section.id, canonicalSection.planned_altitude_ft_msl] as const;
          }
          throw new Error("すべてのLegに計画高度を入力してください。");
        }
        const altitude = Number(rawAltitude);
        if (
          !Number.isFinite(altitude) ||
          altitude < 100 ||
          altitude > 25000 ||
          altitude % 100 !== 0
        ) {
          if (fallbackProject && canonicalSection) {
            invalidAltitudeSectionIds.add(section.id);
            return [section.id, canonicalSection.planned_altitude_ft_msl] as const;
          }
          throw new Error("計画高度は100～25,000 ftの範囲で100 ft単位にしてください。");
        }
        return [section.id, altitude] as const;
      }),
    );
    const invalidVrepAltitude = payloadSections.some(
      (section) => section.phase === "VISUAL_ARRIVAL"
        && invalidAltitudeSectionIds.has(section.id),
    );
    const arrival = invalidVrepAltitude && fallbackProject
      ? fallbackProject.metadata.ui_state?.arrival_plan ?? null
      : localArrival;
    let weatherMode = inputs.weatherMode;
    let ftdWeather = ftdWeatherSettings(inputs);
    if (weatherMode === "FTD" && ftdWeather === null && fallbackProject) {
      weatherMode = fallbackProject.weather_mode;
      ftdWeather = fallbackProject.ftd_weather;
    }
    if (weatherMode === "FTD" && ftdWeather === null) {
      throw new Error(
        "FTD固定気象は、地上と5,000 ftの風向・風速を範囲内で入力してください。",
      );
    }
    const orderedNodes = [...project.route_nodes].sort((a, b) => a.sequence - b.sequence);
    const fallbackVrep = orderedNodes.length >= 3 ? orderedNodes.at(-2)?.id ?? null : null;
    return {
      flight_date: flightDate,
      departure_time_jst: departureTimeJst,
      total_usable_fuel_gal: fuelGal,
      default_variation_deg_east: inputs.variationDegEast,
      weather_mode: weatherMode,
      ftd_weather: weatherMode === "FTD" ? ftdWeather : null,
      run_up_included: inputs.runUpIncluded,
      nose_fairing_enabled: inputs.noseFairingEnabled,
      departure_origin: inputs.departureOrigin,
      air_conditioning_enabled: inputs.airConditioningEnabled,
      descent_rate_fpm: inputs.descentRateFpm,
      eoc_one_minute: inputs.eocOneMinute,
      tgl_count: tglCount,
      sections: payloadSections.map((section) => {
        const canonicalSection = canonicalSections.get(section.id) ?? section;
        return {
          section_id: section.id,
          planned_altitude_ft_msl:
            plannedAltitudes.get(section.id) ?? canonicalSection.planned_altitude_ft_msl,
          manual_wind_direction_deg: section.manual_wind_direction_deg,
          manual_wind_speed_kt: section.manual_wind_speed_kt,
          manual_wind_by_phase: section.manual_wind_by_phase ?? {},
          manual_temperature_c: section.manual_temperature_c,
          manual_temperature_c_by_phase: section.manual_temperature_c_by_phase ?? {},
          manual_tas_kt_by_phase: section.manual_tas_kt_by_phase ?? {},
          manual_tas_kt: section.manual_tas_kt,
        };
      }),
      visual_reporting_point_node_id: arrival?.visual_reporting_point_node_id ?? fallbackVrep,
      selected_pattern_altitude_ft_msl: resolvedPatternAltitude,
      arrival_altitude_mode: arrival?.altitude_mode ?? "STANDARD_DISTANCE_RULE",
      manual_vrep_altitude_ft_msl: arrival?.manual_vrep_altitude_ft_msl ?? null,
      manual_vrep_reason: arrival?.manual_override_reason ?? null,
    };
  };

  updatePayloadRef.current = updatePayload;

  // A reverted edit can match the calculated project even when autosave skipped
  // the write. Compare validated inputs, never the autosave fallback payload.
  useEffect(() => {
    if (calculationInputsAreLocallyCurrent || !state?.readiness.calculationIsCurrent ||
        !state.outcome || draftAutosaveVersion || navLogEditPendingRef.current ||
        navLogEditStatus.kind === "error" || loadingProject) return;
    const committed = canonicalProjectRef.current;
    if (!committed || committed.id !== state.project?.id) return;
    try {
      const live = updatePayloadRef.current();
      const saved = updatePayloadRef.current(undefined, undefined, committed, committed);
      if (sameProjectContent(live, saved)) setCalculationInputsAreLocallyCurrent(true);
    } catch {
      // Incomplete or invalid input must keep the calculation action visible.
    }
  }, [calculationInputsAreLocallyCurrent, state, draftAutosaveVersion, navLogEditStatus.kind, loadingProject]);

  const showDraftAutosaveFailure = () => {
    recordOperationError("autosave", DRAFT_AUTOSAVE_FAILURE);
    setError(DRAFT_AUTOSAVE_FAILURE);
  };

  const pendingDraftAutosave = (): DraftSaveRequest | null => (
    draftAutosaveQueuedRef.current
  );

  const drainDraftAutosaves = () => {
    if (draftAutosaveDrainRef.current) return;
    const drain = (async () => {
      while (draftAutosaveQueuedRef.current) {
        const request = draftAutosaveQueuedRef.current;
        draftAutosaveQueuedRef.current = null;
        draftAutosaveRunningRef.current = request;
        let saved = false;
        try {
          const next = await application.updateProject(request.payload);
          saved = true;
          if (request.projectId === projectIdRef.current && next.project) {
            const previousName = canonicalProjectRef.current?.name;
            const nextName = next.project.name;
            setProjectName(current => current === previousName ? nextName : current);
            canonicalProjectRef.current = next.project;
            const queued = pendingDraftAutosave();
            if (queued?.projectId === request.projectId && queued.useCanonicalFallback) {
              queued.payload = updatePayloadRef.current(
                undefined,
                undefined,
                next.project,
                undefined,
                next.continuedFrom,
              );
              if (JSON.stringify(queued.payload) === JSON.stringify(request.payload)) {
                draftAutosaveQueuedRef.current = null;
                request.generation = queued.generation;
                request.arrivalInputToSync = queued.arrivalInputToSync;
                request.waiters.push(...queued.waiters);
              }
            }
          }
          if (
            request.projectId === projectIdRef.current
            && request.generation === draftAutosaveGenerationRef.current
          ) {
            applyState(next, {
              syncCalculationInputs: false,
              syncDerivedArrival: request.arrivalInputToSync !== undefined,
            });
            setDraftAutosaveVersion(0);
            recordOperationError("autosave", null);
            setError((current) => current === DRAFT_AUTOSAVE_FAILURE ? null : current);
          } else if (request.projectId === projectIdRef.current) {
            // Publish committed status while retaining section and arrival edits made during the write.
            continueProject(next);
            const derived = request.arrivalInputToSync === undefined ? undefined
              : next.project?.sections.find(section => section.phase === "VISUAL_ARRIVAL");
            const syncAltitude = derived && altitudeInputsRef.current[derived.id]?.trim() === request.arrivalInputToSync;
            if (syncAltitude) setAltitudeInputs(current => ({ ...current, [derived.id]: String(derived.planned_altitude_ft_msl) }));
            setState(current => {
              if (current?.project?.id !== request.projectId || !next.project) return current;
              const arrival = current.project.metadata.ui_state?.arrival_plan;
              const previousArrival = current.workingRecovery?.project?.metadata.ui_state?.arrival_plan;
              const metadata = arrival && !sameProjectContent(arrival, previousArrival)
                ? { ...next.project.metadata, ui_state: { ...next.project.metadata.ui_state, arrival_plan: arrival } }
                : next.project.metadata;
              const sections = syncAltitude ? current.project.sections.map(section => section.id === derived.id
                ? { ...section, planned_altitude_ft_msl: derived.planned_altitude_ft_msl } : section) : current.project.sections;
              return { ...next, project: { ...next.project, metadata, sections } };
            });
          }
        } catch {
          if (
            request.projectId === projectIdRef.current
            && request.generation === draftAutosaveGenerationRef.current
          ) {
            showDraftAutosaveFailure();
          }
        } finally {
          draftAutosaveRunningRef.current = null;
          request.waiters.forEach((resolve) => resolve(saved));
        }
      }
    })().finally(() => {
      draftAutosaveDrainRef.current = null;
      if (draftAutosaveQueuedRef.current) drainDraftAutosaves();
    });
    draftAutosaveDrainRef.current = drain;
  };

  const enqueueDraftAutosave = (
    generation: number,
    useCanonicalFallback: boolean,
  ): Promise<boolean> => {
    const projectId = projectIdRef.current;
    if (!projectId) return Promise.resolve(true);
    const payload = updatePayloadRef.current(
      undefined,
      undefined,
      useCanonicalFallback ? canonicalProjectRef.current ?? undefined : undefined,
    );
    const pending = draftAutosaveQueuedRef.current ?? draftAutosaveRunningRef.current;
    if (pending?.projectId === projectId && pending.generation === generation &&
        JSON.stringify(payload) === JSON.stringify(pending.payload)) {
      return new Promise(resolve => pending.waiters.push(resolve));
    }
    const committed = canonicalProjectRef.current;
    if (committed && !pending &&
        JSON.stringify(payload) === JSON.stringify(updatePayloadRef.current(undefined, undefined, committed, committed))) {
      setDraftAutosaveVersion(0);
      recordOperationError("autosave", null);
      setError(current => current === DRAFT_AUTOSAVE_FAILURE ? null : current);
      return Promise.resolve(true);
    }
    const visualArrival = state?.project?.sections.find(
      (section) => section.phase === "VISUAL_ARRIVAL",
    );
    const visualArrivalInput = visualArrival
      ? (altitudeInputs[visualArrival.id]
        ?? String(visualArrival.planned_altitude_ft_msl)).trim()
      : "";
    const visualArrivalAltitude = Number(visualArrivalInput);
    const visualArrivalInputIsValid = Boolean(
      visualArrival
      && visualArrivalInput
      && Number.isFinite(visualArrivalAltitude)
      && visualArrivalAltitude >= 100
      && visualArrivalAltitude <= 25000
      && visualArrivalAltitude % 100 === 0,
    );
    const requestedPatternAltitude = payload.selected_pattern_altitude_ft_msl;
    const appliedPatternAltitude = state?.project
      ?.metadata.ui_state?.arrival_plan?.selected_pattern_altitude_ft_msl;
    const syncDerivedArrival = visualArrivalInputIsValid
      && typeof requestedPatternAltitude === "number"
      && requestedPatternAltitude !== appliedPatternAltitude;
    return new Promise((resolve) => {
      const queued = draftAutosaveQueuedRef.current;
      if (queued?.projectId === projectId) {
        queued.generation = generation;
        queued.payload = payload;
        queued.useCanonicalFallback = useCanonicalFallback;
        queued.arrivalInputToSync = syncDerivedArrival ? visualArrivalInput : undefined;
        queued.waiters.push(resolve);
      } else {
        draftAutosaveQueuedRef.current = {
          generation,
          projectId,
          payload,
          useCanonicalFallback,
          arrivalInputToSync: syncDerivedArrival ? visualArrivalInput : undefined,
          waiters: [resolve],
        };
      }
      drainDraftAutosaves();
    });
  };

  const flushDraftAutosave = async (strict: boolean): Promise<boolean> => {
    if (draftAutosaveTimerRef.current !== null) {
      window.clearTimeout(draftAutosaveTimerRef.current);
      draftAutosaveTimerRef.current = null;
    }
    return enqueueDraftAutosave(
      draftAutosaveGenerationRef.current,
      !strict,
    );
  };

  const waitForDraftAutosaves = async (): Promise<void> => {
    while (
      draftAutosaveDrainRef.current
      || draftAutosaveRunningRef.current
      || draftAutosaveQueuedRef.current
    ) {
      if (!draftAutosaveDrainRef.current && draftAutosaveQueuedRef.current) {
        drainDraftAutosaves();
      }
      const drain = draftAutosaveDrainRef.current;
      if (drain) await drain;
    }
  };

  const discardPendingDraftAutosave = async (): Promise<void> => {
    if (draftAutosaveTimerRef.current !== null) {
      window.clearTimeout(draftAutosaveTimerRef.current);
      draftAutosaveTimerRef.current = null;
    }
    draftAutosaveGenerationRef.current += 1;
    setDraftAutosaveVersion(0);
    await waitForDraftAutosaves();
  };

  useEffect(() => {
    if (loadingProject || draftAutosaveVersion === 0 || !state?.project) return;
    if (draftAutosaveTimerRef.current !== null) {
      window.clearTimeout(draftAutosaveTimerRef.current);
    }
    const generation = draftAutosaveVersion;
    draftAutosaveTimerRef.current = window.setTimeout(() => {
      draftAutosaveTimerRef.current = null;
      if (loadingProjectRef.current) return;
      try {
        void enqueueDraftAutosave(generation, true).catch(showDraftAutosaveFailure);
      } catch {
        showDraftAutosaveFailure();
      }
    }, 300);
    return () => {
      if (draftAutosaveTimerRef.current !== null) {
        window.clearTimeout(draftAutosaveTimerRef.current);
        draftAutosaveTimerRef.current = null;
      }
    };
  }, [loadingProject, draftAutosaveVersion, state?.project?.id]);

  const destinationPatternProjectBasis = state ? patternRequestBasis(state) : null;
  const destinationPatternProjectId = state?.project?.id ?? null;
  const destinationPatternDestinationId = state?.project?.destination_airport_id ?? null;
  const destinationPatternApplied = state?.project?.metadata.ui_state?.arrival_plan
    ?.selected_pattern_altitude_ft_msl ?? null;
  const destinationPatternElevation = state?.airports.find(
    (airport) => airport.id === destinationPatternDestinationId,
  )?.elevationFtMsl ?? null;
  const destinationPatternRecalculates = Boolean(state?.outcome);

  useEffect(() => {
    if (loadingProject) return;
    if (restoredPattern.current === form.destinationPatternAltitudeFtMsl) return;
    restoredPattern.current = null;
    const selectedPattern = patternAltitudeFtMsl(form.destinationPatternAltitudeFtMsl);
    if (
      !destinationPatternRecalculates ||
      destinationPatternProjectBasis === null ||
      destinationPatternProjectId === null ||
      destinationPatternDestinationId === null ||
      selectedPattern === null ||
      (destinationPatternElevation !== null && selectedPattern <= destinationPatternElevation) ||
      selectedPattern === destinationPatternApplied
    ) return;
    const requestGeneration = destinationPatternGenerationRef.current;
    const calculationGeneration = calculationInputGenerationRef.current;
    const requestBasis = destinationPatternProjectBasis;
    let cancelled = false;
    const timeout = window.setTimeout(() => {
      destinationPatternRecalculationRef.current =
        destinationPatternRecalculationRef.current.then(async () => {
          if (
            loadingProjectRef.current || cancelled ||
            requestGeneration !== destinationPatternGenerationRef.current ||
            calculationGeneration !== calculationInputGenerationRef.current ||
            requestBasis !== destinationPatternBasisRef.current
          ) return;
          const requestEpoch = lifecycle.current;
          try {
            const next = await (destinationPatternRecalculates
              ? application.updateAndRecalculate(updatePayloadRef.current(undefined, selectedPattern))
              : application.updateProject(updatePayloadRef.current(undefined, selectedPattern)));
            if (
              cancelled ||
              requestGeneration !== destinationPatternGenerationRef.current ||
              calculationGeneration !== calculationInputGenerationRef.current ||
              requestBasis !== destinationPatternBasisRef.current ||
              (patternRequestBasis(next) !== requestBasis &&
                !next.continuedFrom?.some(id => patternRequestBasis(next, id) === requestBasis))
            ) return;
            applyState(next, { syncCalculationInputs: true });
            const resolvedError = operationErrorsRef.current["destination-pattern"];
            recordOperationError("destination-pattern", null);
            setError(current => current === resolvedError ? null : current);
          } catch (reason) {
            if (requestEpoch !== lifecycle.current) return;
            applyCommittedFailure(reason);
            if (
              cancelled ||
              requestGeneration !== destinationPatternGenerationRef.current ||
              calculationGeneration !== calculationInputGenerationRef.current ||
              requestBasis !== destinationPatternBasisRef.current
            ) return;
            const message = reason instanceof Error ? reason.message : "場周経路高度を更新できませんでした。";
            recordOperationError("destination-pattern", message);
            setError(message);
          }
        });
    }, 600);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [
    loadingProject,
    application,
    destinationPatternApplied,
    destinationPatternDestinationId,
    destinationPatternElevation,
    destinationPatternProjectBasis,
    destinationPatternProjectId,
    destinationPatternRecalculates,
    form.destinationPatternAltitudeFtMsl,
  ]);

  const handleNavLogEdit = (
    sectionId: string,
    phase: FlightPhase,
    field: NavLogEditableField,
    value: string,
  ) => {
    if (editingRouteProjectIdRef.current) return;
    const inputSection = state?.project?.sections.find((section) => section.id === sectionId);
    if (!inputSection || !state?.project) return;
    const inputMode = altitudeGuidanceBySection.get(sectionId)?.inputMode;
    if (field === "plannedAltitude" && inputMode !== undefined && inputMode !== "EDITABLE") {
      return;
    }
    const currentDraft =
      navLogDraftsRef.current[sectionId] ?? draftFromSection(inputSection);
    const nextDraft = field === "temperature"
      ? {
          ...currentDraft,
          temperatureByPhase: {
            ...currentDraft.temperatureByPhase,
            [phase]: value,
          },
        }
      : field === "tas"
        ? {
            ...currentDraft,
            tasByPhase: {
              ...currentDraft.tasByPhase,
              [phase]: value,
            },
          }
      : field === "windDirection"
        ? {
            ...currentDraft,
            windDirectionByPhase: {
              ...currentDraft.windDirectionByPhase,
              [phase]: value,
            },
          }
        : field === "windSpeed"
          ? {
              ...currentDraft,
              windSpeedByPhase: {
                ...currentDraft.windSpeedByPhase,
                [phase]: value,
              },
            }
          : { ...currentDraft, [field]: value };
    const next: NavLogEditDrafts = {
      ...navLogDraftsRef.current,
      [sectionId]: nextDraft,
    };
    const errors = validateNavLogDrafts(state.project.sections, next);
    navLogDraftsRef.current = next;
    setNavLogDrafts(next);
    setNavLogEditErrors(errors);
    setNavLogEditStatus(
      hasNavLogEditErrors(errors)
        ? { kind: "error", message: "入力を確認してください。直前の正常な計算結果を表示中です。" }
        : { kind: "pending", message: "入力を更新しました。再計算までは前回の結果を表示しています。" },
    );
    navLogEditPendingRef.current = true;
    calculationInputGenerationRef.current += 1;
    setCalculationInputsAreLocallyCurrent(false);
    setNavLogEditVersion(calculationInputGenerationRef.current);
  };

  useEffect(() => {
    if (loadingProject || !state?.project || !state.outcome || navLogEditVersion === 0) return;
    const requestGeneration = navLogEditVersion;
    const errors = validateNavLogDrafts(state.project.sections, navLogDrafts);
    setNavLogEditErrors(errors);
    if (hasNavLogEditErrors(errors)) return;
    const timeout = window.setTimeout(() => {
      navLogRecalculationRef.current = navLogRecalculationRef.current.then(async () => {
        if (
          loadingProjectRef.current || requestGeneration !== calculationInputGenerationRef.current ||
          !navLogEditPendingRef.current
        ) return;
        setNavLogEditStatus({ kind: "saving", message: "自動再計算中。前回の結果を表示しています。" });
        const requestEpoch = lifecycle.current;
        try {
          const editedSections = state.project!.sections.map((section) =>
            applyDraftToSection(section, navLogDrafts[section.id]),
          );
          const next = await application.updateAndRecalculate(updatePayload(editedSections));
          if (
            requestGeneration !== calculationInputGenerationRef.current ||
            !navLogEditPendingRef.current
          ) return;
          applyState(next, { syncCalculationInputs: true });
          navLogEditPendingRef.current = false;
          setNavLogEditVersion(0);
          setNavLogEditStatus({ kind: "saved", message: "自動再計算しました。" });
        } catch (reason) {
          if (requestEpoch !== lifecycle.current) return;
          const committed = applyCommittedFailure(reason);
          if (requestGeneration !== calculationInputGenerationRef.current) return;
          if (committed) {
            navLogEditPendingRef.current = false;
            setNavLogEditVersion(0);
          }
          setNavLogEditStatus({
            kind: "error",
            message: `${reason instanceof Error ? reason.message : "自動再計算に失敗しました。"} 直前の正常な計算結果を表示中です。`,
          });
        }
      });
    }, 700);
    return () => window.clearTimeout(timeout);
  }, [loadingProject, altitudeInputs, application, form, navLogDrafts, navLogEditVersion, state?.outcome, state?.project]);

  const hasManualWind = (section: NavSection) =>
    section.manual_wind_direction_deg !== null || section.manual_wind_speed_kt !== null ||
    Object.keys(section.manual_wind_by_phase ?? {}).length > 0;

  const handleCalculate = async (roundingMode?: boolean) => {
    if (busy || calculationInFlight.current) return;
    const requestedPattern = patternAltitudeFtMsl(form.destinationPatternAltitudeFtMsl);
    const requestedProjectId = state?.project?.id;
    const project = state?.project;
    const pendingDrafts = navLogEditPendingRef.current ? navLogDraftsRef.current : null;
    if (project && pendingDrafts && hasNavLogEditErrors(validateNavLogDrafts(project.sections, pendingDrafts))) {
      setNavLogEditStatus({ kind: "error", message: "NAV LOGの入力値を確認してください。前回の結果を表示しています。" });
      return;
    }
    const resetWind = roundingMode === undefined && !pendingDrafts
      && calculationInputsAreLocallyCurrent && state?.readiness.calculationIsCurrent;
    const epoch = lifecycle.current;
    const controller = application.supportsCalculationCancellation ? new AbortController() : null;
    cancellableCalculation.current = controller;
    calculationInFlight.current = true;
    cancelPendingRecalculation();
    const generation = calculationInputGenerationRef.current;
    invalidateDestinationPatternRequests();
    scrollToCalculatedNavLogRef.current = null;
    setCalculationNotice(null);
    setCalculationProgress({ percent: 0, message: "入力内容を保存しています。" });
    const calculated = await run(async () => {
      const saved = await flushDraftAutosave(true);
      if (!saved) throw new Error(DRAFT_AUTOSAVE_FAILURE);
      await navLogRecalculationRef.current;
      let windReset: UpdateProjectInput | undefined;
      if (project && pendingDrafts) {
        const edited = await application.updateProject(updatePayload(project.sections.map(
          section => applyDraftToSection(section, pendingDrafts[section.id]),
        )));
        if (epoch === lifecycle.current && generation === calculationInputGenerationRef.current) {
          applyState(edited, { syncCalculationInputs: true });
        }
      } else if (project && resetWind && project.sections.some(hasManualWind)) {
        windReset = updatePayload(project.sections.map(section => ({
          ...section,
          manual_wind_direction_deg: null,
          manual_wind_speed_kt: null,
          manual_wind_by_phase: {},
        })));
        if (!controller) await application.updateProject(windReset);
      }
      controller?.signal.throwIfAborted();
      setCalculationProgress({ percent: 1, message: "計算を開始しています。" });
      const next = await application.calculate(
        progress => setCalculationProgress(previous => ({
          message: progress.message,
          percent: Math.max(previous.percent ?? 0, Math.min(progress.percent ?? 0, 99)),
        })),
        roundingMode === undefined ? undefined : { roundingMode },
        controller ? {
          signal: controller.signal,
          beginCommit: () => { cancellableCalculation.current = null; },
          resetWind: windReset,
        } : undefined,
      );
      if (generation === calculationInputGenerationRef.current && next.readiness.calculationIsCurrent) {
        scrollToCalculatedNavLogRef.current = next.outcome;
      }
      return next;
    }, undefined, {
      syncCalculationInputs: true,
      operation: "calculate",
    });
    if (calculated?.outcome && calculated.readiness.calculationIsCurrent
      && generation === calculationInputGenerationRef.current) {
      setCalculationProgress({ percent: 100, message: "計算が完了しました。" });
      if (requestedPattern !== null
        && calculated.project?.id === requestedProjectId
        && calculated.project?.metadata.ui_state?.arrival_plan?.selected_pattern_altitude_ft_msl === requestedPattern) {
        const resolvedError = operationErrorsRef.current["destination-pattern"];
        recordOperationError("destination-pattern", null);
        setError(current => current === resolvedError ? null : current);
      }
      if (!calculationBlocked(calculated)) {
        setCalculationNotice({ message: "NAV LOGを更新しました" });
      }
    } else {
      scrollToCalculatedNavLogRef.current = null;
    }
    cancellableCalculation.current = null;
    calculationInFlight.current = false;
  };

  const handleProjectExport = async (ids: string[]) => {
    if (busy || !application.exportProject) return;
    setExportOpen(false);
    await runTask(async () => {
      const text = await application.exportProject!(ids);
      const name = ids.length === 1 ? JSON.parse(text).inputs.name : "Projects";
      await platform.files.save({ name: projectExportFilename(name, "json"), mediaType: "application/json",
        content: new TextEncoder().encode(text) });
    }, { errorKey: "project-export", success: `${ids.length}件のProjectをエクスポートしました。` });
  };
  const handleProjectImport = async (file: FileContentSource) => {
    if (busy || !application.importProject) return;
    const epoch = lifecycle.current;
    await runTask(async () => {
      const limit = 10 * 1024 * 1024;
      const tooLarge = "ファイルサイズが上限（10 MiB）を超えています。件数を減らしてやり直してください。";
      if (file.size > limit) throw new Error(tooLarge);
      const input = await platform.files.read(file);
      if (input.content.byteLength > limit) throw new Error(tooLarge);
      const invalidFile = "ファイルを読み込めませんでした。NavMateでエクスポートしたファイルか確認してください。";
      let text: string, document;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(input.content);
        document = JSON.parse(text);
      } catch { throw new Error(invalidFile); }
      if (epoch !== lifecycle.current) return;
      if (document?.format === "autonavlog.navlog") {
        throw new Error("旧NAV LOG形式は読み込めません。NavMateのProjectファイルを選んでください。");
      }
      if (document?.format === "navmate.projects" && document.projects?.length > 50) {
        throw new Error("Project数が上限（50件）を超えています。50件以下に分けてやり直してください。");
      }
      const next = await application.importProject!(text).catch(error => {
        if (error instanceof ApplicationError && error.code === "PROJECT_JSON_INVALID") throw new Error(invalidFile);
        throw error;
      });
      if (epoch !== lifecycle.current) return;
      setState(current => current ? { ...current, savedProjects: next.savedProjects,
        unavailableProjects: next.unavailableProjects, storageWarning: next.storageWarning } : current);
      const { added, duplicate, invalid } = next;
      const excluded = `（重複${duplicate}件・不正${invalid}件を除外）。`;
      setNotice(!added ? `追加できるProjectがありませんでした${excluded}`
        : duplicate || invalid ? `${added}件をインポートしました${excluded}` : `${added}件のProjectをインポートしました。`);
    }, { errorKey: "project-import" });
  };

  const handleSave = async (name: string) => {
    if (!state?.project) return;
    const followsAutomaticName = state.project.metadata.project_name_auto === true
      && state.project.metadata.project_name_generated === state.project.name
      && name === state.project.name;
    invalidateDestinationPatternRequests();
    const saved = await run(
      async () => {
        const draftSaved = await flushDraftAutosave(true);
        if (!draftSaved) throw new Error(DRAFT_AUTOSAVE_FAILURE);
        return application.saveProject(followsAutomaticName
          ? canonicalProjectRef.current?.name ?? name : name);
      },
      "プロジェクトを保存しました。",
    );
    if (saved?.project) {
      if (!application.checkpointLoads) legacyCheckpoint.current = saved.project;
      clearSeaSaveError();
      setProjectName(saved.project.name);
      setSelectedProjectId(saved.project.id);
    }
  };

  const handleReplaceCheckPoints = async (checkPoints: CheckPointInput[]) => {
    const updated = await run(
      () =>
        application.replaceCheckPoints(checkPoints),
      "チェックポイントを更新しました。",
    );
    return updated !== undefined;
  };

  const getLoadInputs = () => ({ form, altitudeInputs, navLogDrafts, checkPointDraft, nodeNameDraft,
    projectName, projectDraft: projectDraft(state?.project ?? null) });
  const hasRouteChanges = () => {
    const project = state?.project;
    if (project && editingRouteProjectId === project.id) {
      return !sameProjectContent(mapRouteDraft, routeDraftFromProject(project, state.airports));
    }
    return mapRouteDraft.length > 0 || pendingImportDraft || Boolean(!project && (pastedKml || pendingKmz));
  };
  const hasOpenChanges = (reference: Project | null) => {
    if (hasRouteChanges()) return true;
    const project = state?.project;
    if (!project) return false;
    if (!reference || project.id !== reference.id) return true;
    return hasProjectInputChanges(getLoadInputs(), project, reference, state.airports);
  };
  const liveOpenChanges = useRef(hasOpenChanges);
  liveOpenChanges.current = hasOpenChanges;
  const handleLoad = async () => {
    if (!selectedProjectId || busy || loadingProjectRef.current) return;
    if (!application.checkpointLoads && hasRouteChanges() && !window.confirm("作成中の変更を破棄しますか？")) return;
    loadingProjectRef.current = true;
    setLoadingProject(true);
    const loaded = await runTask(
      async () => {
        // Drain already-started work, but do not save raw inputs before confirmation.
        await Promise.all([waitForDraftAutosaves(), navLogRecalculationRef.current, destinationPatternRecalculationRef.current]);
        if (!application.checkpointLoads && !await flushDraftAutosave(false)) throw new Error(DRAFT_AUTOSAVE_FAILURE);
        return application.loadProject(selectedProjectId, {
          confirmDiscard: (target, storedChanges, storedDraft) => {
            const current = canonicalProjectRef.current;
            const same = current?.id === target.id;
            const changes = liveOpenChanges.current(same ? target : application.workingCheckpoint ?? null)
              || (storedChanges && (!same || !sameProjectDraft(current, storedDraft)));
            return !changes || window.confirm("作成中の変更を破棄しますか？");
          },
        });
      },
      { errorKey: "load", isSuccess: next => Boolean(next), apply: next => {
        if (!next) return;
        if (!application.checkpointLoads) legacyCheckpoint.current = next.project;
        cancelSeaAcquisition();
        cancelPendingRecalculation();
        invalidateDestinationPatternRequests();
        draftAutosaveGenerationRef.current += 1;
        setDraftAutosaveVersion(0);
        applyState(next, { syncCalculationInputs: true });
        setRadReciprocal(true);
        setProjectName(next.project?.name ?? "未保存の新規作業");
        setCheckPointDraft(emptyCheckPointDraft());
        setNodeNameDraft({ id: null, name: "" });
      } },
    );
    loadingProjectRef.current = false;
    setLoadingProject(false);
    if (!loaded) return;
    setMapRouteDraft([]);
    setEditingRouteProjectId(null);
    setNotice(
      loaded.outcome
        ? loaded.readiness.calculationIsCurrent
          ? "保存済みプロジェクトと最後の計算結果を開きました。"
          : "保存済みプロジェクトと直前の計算結果を開きました。入力が変更されているため再計算してください。"
        : "保存済みプロジェクトを開きました。NAV LOGを計算してください。",
    );
  };

  const handleDelete = async () => {
    if (!selectedProjectId) return;
    const selected = state?.savedProjects.find((project) => project.id === selectedProjectId);
    const selectedName =
      selected?.kind === "LATEST" ? "自動保存" : (selected?.name ?? "選択中の経路");
    if (!window.confirm(`保存済みプロジェクト「${selectedName}」を削除しますか？`)) {
      return;
    }
    cancelPendingRecalculation();
    invalidateDestinationPatternRequests();
    const deletingCurrentProject = selectedProjectId === state?.project?.id;
    const deleted = await runTask(
      async () => {
        if (deletingCurrentProject) {
          await discardPendingDraftAutosave();
        } else {
          const draftSaved = await flushDraftAutosave(false);
          if (!draftSaved) throw new Error(DRAFT_AUTOSAVE_FAILURE);
        }
        return application.deleteProject(selectedProjectId);
      },
      { errorKey: "delete", success: "保存済みプロジェクトを削除しました。", fallbackError: "削除できませんでした。" },
    );
    if (deleted) {
      setSelectedProjectId("");
      applyState(deleted, { syncCalculationInputs: true });
    }
  };

  const handleNew = async (draft?: ReturnDraft) => {
    const reference = application.checkpointLoads ? application.workingCheckpoint : legacyCheckpoint.current;
    if (hasOpenChanges(reference ?? null)) {
      const accepted = state?.project ? window.confirm("現在の未保存入力を閉じて新規作業を始めますか？")
        : window.confirm("作成中の変更を破棄しますか？");
      if (!accepted) return;
    }
    cancelSeaAcquisition();
    cancelPendingRecalculation();
    invalidateDestinationPatternRequests();
    const reset = await runTask(
      () => workChanges.reset(async () => {
        await discardPendingDraftAutosave();
        try {
          clearSession(platform.session.storage);
        } catch {
          throw new Error("作業状態を破棄できませんでした。ブラウザのストレージ設定を確認してください。");
        }
        sessionDiscarded.current = true;
        try {
          await application.newWork();
        } catch (reason) {
          sessionDiscarded.current = false;
          if (latestSession.current) writeSession(latestSession.current, platform.session.storage);
          throw reason;
        }
        return true;
      }),
      { errorKey: "new", fallbackError: "新規作業を開始できませんでした。" },
    );
    if (reset) onNewWork(draft);
  };

  const handleAcknowledge = async (ackKey: string, checked: boolean) => {
    await run(() =>
      application.acknowledge(ackKey, checked),
    );
  };

  const selectedCandidate = candidateFromKey(state?.import.candidates ?? [], form.candidateKey);
  const viewportScope = application.auth?.getState().account
    ? localAccountScope(application.auth.getState().account!.account_id) : "anonymous";
  const buildingRoute = Boolean(editingRouteProjectId) || !state?.project;
  const pendingImportedDraft = pendingImportDraft && state && selectedCandidate
    ? importCandidateToMapDraft(selectedCandidate, state.airports) : null;
  const importPreview = pendingImportedDraft && pendingImportedDraft.status !== "invalid" ? pendingImportedDraft.points : null;
  const importSelectionOpen = pendingImportDraft && (state?.import.candidates.length ?? 0) > 1 && !form.candidateKey;
  const mapBuilder = buildingRoute ? {
    points: importPreview ?? mapRouteDraft, airports: state?.airports ?? __MAP_AIRPORTS__, busy: busy || pendingImportDraft,
    importFitCoordinates: editingRouteProjectId ? null : importFitCoordinates,
    onAirport: (airport: MapAirport) => setMapRouteDraft(current => [...current, airportPoint(airport)]),
    onReference: (reference: ReferencePointSnapshot) => setMapRouteDraft(current => current.length === 0 || current.length >= 500 ? current : [...current, {
      id: crypto.randomUUID(), name: reference.name, airport_id: null,
      latitude_deg: reference.latitude_deg, longitude_deg: reference.longitude_deg,
      reference_snapshot: structuredClone(reference),
    }]),
    onNamedPoint: (name: string, latitude: number, longitude: number) => setMapRouteDraft(current => current.length === 0 || current.length >= 500 ? current : [...current, {
      id: crypto.randomUUID(), name, airport_id: null, latitude_deg: latitude, longitude_deg: longitude,
    }]),
    onPoint: (latitude: number, longitude: number) => setMapRouteDraft(current => [...current, {
      id: crypto.randomUUID(), name: nextWaypointName(current), airport_id: null,
      latitude_deg: latitude, longitude_deg: longitude,
    }]),
    onRemove: (id: string) => setMapRouteDraft(current => current.filter(point => point.id !== id)),
    renameTarget: draftRename && { id: draftRename.id, ref: renameTrigger },
    onEditName: (id: string, name: string) => setDraftRename({ id, initial: name, value: name }),
    onMove: (id: string, offset: -1 | 1) => setMapRouteDraft(current => moveMapRoutePoint(current, id, offset)),
    onClear: () => { if (confirmDiscardMapDraft()) { setMapRouteDraft([]); setPendingImportDraft(false); } },
    onConfirm: () => {
      if (state) void handleConfirmMapRoute();
      else if (!error && !pendingStartupRoute.current && canConfirmMapDraft(mapRouteDraft)) {
        pendingStartupRoute.current = mapRouteDraft;
        setBusy(true);
      }
    },
  } : undefined;

  const trimmedName = draftRename?.value.trim() ?? "";
  const nameError = !trimmedName ? "地点名を入力してください。"
    : [...trimmedName].length > 100 ? "地点名は100文字以内で入力してください。" : null;
  const saveDraftName = () => {
    if (!draftRename || nameError || !mapBuilder || mapBuilder.busy) return;
    if (trimmedName !== draftRename.initial) {
      setMapRouteDraft(current => current.map((point, index) =>
        point.id === draftRename.id && canRenameDraftPoint(current, index)
          ? { ...point, user_name: trimmedName } : point));
    }
    setDraftRename(null);
  };
  const nameDialog = draftRename && mapBuilder && <Dialog open className="compact-modal"
    labelledBy="draft-name-title" returnFocusRef={renameTrigger} onClose={() => setDraftRename(null)}>
    <h2 id="draft-name-title">地点名を変更</h2>
    <label className="field-group"><span>地点名</span>
      <Input data-modal-autofocus value={draftRename.value}
        aria-invalid={!!nameError} aria-describedby={nameError ? "draft-name-error" : undefined}
        onChange={event => setDraftRename({ ...draftRename, value: event.target.value })}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) {
            event.stopPropagation();
          } else if (event.key === "Enter") {
            event.preventDefault();
            saveDraftName();
          }
        }} />
    </label>
    {nameError && <small id="draft-name-error" className="field-error" role="alert">{nameError}</small>}
    <div className="modal-actions">
      <Button variant="secondary" onClick={() => setDraftRename(null)}>取消</Button>
      <Button variant="primary" disabled={mapBuilder.busy || !!nameError} onClick={saveDraftName}>保存</Button>
    </div>
  </Dialog>;

  if (!state) {
    const retry = error && <Button variant="secondary" onClick={() => {
      if (localMode) {
        window.location.reload();
        return;
      }
      setError(null);
      setBootstrapErrorCode(null);
      setBootstrapAttempt(attempt => attempt + 1);
    }}>起動を再試行</Button>;
    const failure = error && <p role="alert">{error}<br /><code>{bootstrapErrorCode}</code></p>;
    return <StartupLayout savedProjectsStatus={savedProjectsStatus}>
      {nameDialog}
      {localMode && !restoringRoute && mapBuilder ? <StartupRoute builder={mapBuilder} storage={platform.persistence.values} scope={viewportScope}
        confirmDisabled={Boolean(error)} retry={retry}>
        {failure}
        {busy && !error && <StartupScreen source={application.startup} />}
      </StartupRoute> : <StartupScreen source={application.startup} showProgress={localMode && !error}>
        {localMode && restoringRoute && <a href={window.location.href} target="_blank" rel="noopener">作業を残して別タブで新規経路を作成</a>}
        {failure}
        {retry}
      </StartupScreen>}
    </StartupLayout>;
  }

  const selectedDestinationAirport = state.airports.find(
    (airport) => airport.id === form.destinationAirportId,
  ) ?? null;
  const selectedDepartureAirport = state.airports.find(
    (airport) => airport.id === form.departureAirportId,
  ) ?? null;
  const selectedArrival = state.project?.metadata.ui_state?.arrival_plan ?? null;
  const destinationPatternAltitude = patternAltitudeFtMsl(
    form.destinationPatternAltitudeFtMsl,
  );
  const validDestinationPatternAltitude = (
    destinationPatternAltitude !== null &&
    (selectedDestinationAirport === null ||
      destinationPatternAltitude > selectedDestinationAirport.elevationFtMsl)
  ) ? destinationPatternAltitude : null;
  const calculationDestinationIsValid = Boolean(
    state.project &&
      selectedArrival?.selected_pattern_altitude_ft_msl !== null &&
      selectedArrival?.selected_pattern_altitude_ft_msl !== undefined &&
      selectedArrival.selected_pattern_altitude_source &&
      state.project.destination_airport_id === form.destinationAirportId &&
      state.project.departure_airport_id === form.departureAirportId &&
      validDestinationPatternAltitude !== null,
  );
  const display = readinessDisplay(state);
  const corrections = correctionFields(state, display.issues, form.weatherMode === "FTD");
  const hasCalculationBlocker = calculationBlocked(state);
  // handleCalculate strictly saves/validates the displayed altitude before calculating.
  // A restored, unapplied altitude must not deadlock the manual retry.
  const canCalculate = calculationDestinationIsValid && !hasCalculationBlocker;
  const validFtdWeather = ftdWeatherSettings(form);
  const canConfirmRoute = Boolean(
    selectedCandidate &&
      form.routeUseConfirmed &&
      (selectedCandidate.kind !== "polygon" || form.polygonRouteConfirmed) &&
      selectedDepartureAirport &&
      selectedDestinationAirport &&
      usableFuelGal(form) !== null &&
      (form.weatherMode !== "FTD" || validFtdWeather !== null),
  );
  const calculationIsCurrent =
    state.readiness.calculationIsCurrent && calculationInputsAreLocallyCurrent;
  const navLogDisabled = busy || !calculationIsCurrent || hasNavLogEditErrors(navLogEditErrors)
    || ["pending", "saving", "error"].includes(navLogEditStatus.kind);
  const canOpenWb = localMode && !buildingRoute && (!devSharedMode || !!application.auth?.getState().account);
  const wbAction = canOpenWb && <Button variant="secondary" aria-haspopup="dialog" disabled={busy || loadingProject}
    onClick={() => setWbProjectId(state.project!.id)}>
    <Scale aria-hidden="true" size={18} />W&amp;B出力
  </Button>;
  const returnInputs = !navLogDisabled && !buildingRoute && canCalculate && !loadingProject &&
    state.savedProjects.some(item => item.id === state.project?.id && item.kind === "SAVED")
    ? returnFlightInputs(state) : null;
  const resetsWind = calculationIsCurrent && Boolean(state.project?.sections.some(hasManualWind));
  const profileStale = Boolean(state.verticalProfileStale) || !calculationInputsAreLocallyCurrent;
  const kmlNotice = !state.verticalProfile ? kmlCopy.unavailable : profileStale ? kmlCopy.staleNotice : null;
  const notamReport = calculationIsCurrent && !buildingRoute && notamData?.scope === notamProjectScope(state.project)
    ? notamData?.items ?? [] : [];
  // A blocked attempt can still present the last successful NAV LOG.
  const showCalculatedRoutePoints = !buildingRoute && calculationIsCurrent && !hasCalculationBlocker;
  const currentRjfmGuidance = calculationIsCurrent
    ? state.outcome?.rjfm_departure_guidance ?? null
    : null;
  const currentRjfmInboundGuidance = calculationIsCurrent
    ? state.outcome?.rjfm_inbound_guidance ?? null
    : null;


  return (
    <div className="app-shell">
      <AccountSyncControl onErrorsChange={setSyncErrors} onErrorChange={setSyncError} notificationsManaged sync={application.sync} onBeforeResolve={conflictId => {
        if (conflictId && conflictId !== projectIdRef.current) return true;
        if (!confirmDiscardMapDraft()) return false;
        syncResolutionGeneration.current = workChanges.capture();
        return true;
      }} onChange={() => {
        const phase = application.sync?.getState().initialProjectList;
        if (application.refreshProjects) void application.refreshProjects().then(next => {
          setState(current => current ? { ...current, savedProjects: next.savedProjects, unavailableProjects: next.unavailableProjects, storageWarning: next.storageWarning } : current);
        }).catch(() => {
          if (phase) setState(current => current && { ...current, storageWarning: current.storageWarning ?? projectListReadError });
        }).finally(() => { if (phase === "received") setReceivedListChecked(true); });
      }} onResolved={async (id, conflictId) => {
        const epoch = lifecycle.current;
        const generation = syncResolutionGeneration.current;
        const active = () => mounted.current && !sessionDiscarded.current && epoch === lifecycle.current
          && (!conflictId || conflictId === projectIdRef.current);
        if (!active() || !workChanges.isCurrent(generation)) return;
        cancelPendingRecalculation();
        await discardPendingDraftAutosave();
        if (!active() || !workChanges.isCurrent(generation)) return;
        const next = await application.refreshProjects?.();
        await workChanges.resolve(generation, async () => {
          if (!active()) return;
          if (next?.savedProjects.some(project => project.id === id)) {
            const loaded = await application.loadProject(id, { restoreDraft: true });
            if (active() && loaded) {
              setMapRouteDraft([]);
              setEditingRouteProjectId(null);
              applyState(loaded, { syncCalculationInputs: true });
              setRadReciprocal(true);
            }
          } else {
            await application.newWork();
            if (!active()) return;
            const blank = await application.bootstrap();
            if (active()) {
              setMapRouteDraft([]);
              setPendingImportDraft(false);
              setEditingRouteProjectId(null);
              applyState(blank, { syncCalculationInputs: true });
            }
          }
        });
      }} />
      {shareEnabled && shareOpen && <ShareDialog mode={shareOpen} clipboard={platform.clipboard}
        key={JSON.stringify([shareOpen, state.project?.id, application.auth?.getState().account?.account_id])}
        account={application.auth?.getState().account?.account_id} project={state.project?.id}
        token={showCalculatedRoutePoints && !busy && !hasNavLogEditErrors(navLogEditErrors)
          && !["pending", "saving", "error"].includes(navLogEditStatus.kind) ? state.workingRecovery?.durableToken : null}
        onClose={() => setShareOpen(undefined)} />}
      {canOpenWb && state.project && wbProjectId === state.project.id &&
        <WbConditionsDialog state={{ ...state, project: state.project }} repository={application.weightBalance}
          fobGal={usableFuelGal(form)} kyushuForecast={application.kyushuForecast}
          current={!navLogDisabled && !hasCalculationBlocker && !draftAutosaveVersion && !loadingProject}
          onClose={() => setWbProjectId(null)} />}
      {exportOpen && <ProjectExportDialog projects={state?.savedProjects ?? []}
        onClose={() => setExportOpen(false)} onExport={handleProjectExport} />}
      <Header
        onRecalculate={!buildingRoute && state.outcome ? () => void handleCalculate() : undefined}
        canCalculate={canCalculate}
        resetsWind={resetsWind}
        onProjectShare={shareEnabled ? setShareOpen : undefined}
        onProjectExport={application.exportProject && (() => setExportOpen(true))}
        onProjectImport={application.importProject && handleProjectImport}
        operationMessages={[...new Set([...Object.values(operationErrors), error].filter((message): message is string => Boolean(message)))]}
        syncMessages={[...new Set([syncNotice, ...syncErrors])].filter((message): message is string => Boolean(message))}
        networkAvailability={platform.networkAvailability}
        onBeforeAccountChange={confirmDiscardMapDraft}
        auth={application.auth}
        weightBalance={application.weightBalance}
        appVersion={state.runtime.appVersion}
        projectName={projectName}
        revision={state.project?.revision ?? null}
        savedProjects={state.savedProjects}
        savedProjectsStatus={savedProjectsStatus}
        selectedProjectId={selectedProjectId}
        busy={busy}
        informationUnread={informationUnread}
        knownIssuesUnread={knownIssuesUnread}
        onInformation={() => {
          setInformationOpen(true);
        }}
        onProjectNameChange={setProjectName}
        onSelectedProjectIdChange={setSelectedProjectId}
        onLoad={handleLoad}
        onDelete={handleDelete}
        onSave={handleSave}
        onNew={handleNew}
      />

      <div id="app-notification-region" className="app-notification-region">
      <AccountNotice auth={application.auth} />
      <div className="calculation-toast-region" role="status" aria-live="polite" aria-atomic="true">
        {calculationNotice && (
          <div className="message-bar message-success calculation-toast">
            <CheckCircle2 aria-hidden="true" size={18} />
            <span>{calculationNotice.message}</span>
            <IconButton
              onClick={() => setCalculationNotice(null)}
              aria-label="メッセージを閉じる"
            >
              <X aria-hidden="true" size={17} />
            </IconButton>
          </div>
        )}
      </div>

      <TransientMessage message={error} revision={errorRevision} />
      <TransientMessage message={notice} revision={noticeRevision} kind="success" />
      <TransientMessage message={syncNotice} className="sync-notification" />
      <TransientMessage message={syncError} revision={syncErrorRevision} className="sync-notification" />

      </div>

      <WxProfiles envelope={terrainEnvelope} seaBusy={seaBusy || seaAwaitingStart} planning={!buildingRoute} state={state} form={form} altitudeInputs={altitudeInputs}
        calculationIsCurrent={calculationIsCurrent && !hasCalculationBlocker} application={application}>
      <main className={`app-workspace${buildingRoute ? " is-route-building" : ""}`}>
        <div className="workspace-storage-notices">
          {state.storageWarning && <div className="message-bar message-error" role="alert">{state.storageWarning}</div>}
          <ProjectRecoveryList sync={application.sync} unavailableProjects={state.unavailableProjects} />
        </div>

        <RouteWorkspace
          notamAirports={{
            from: state.airports.find(airport => airport.id === state.project?.departure_airport_id) ?? null,
            to: state.airports.find(airport => airport.id === state.project?.destination_airport_id) ?? null,
          }}
          notamVorUse={notamVorUse}
          onNotamExport={reportNotams}
          planningPanel={buildingRoute ? <aside className="input-rail map-input-rail" aria-label="経路作成">
          {editingRouteProjectId && <Button variant="secondary" disabled={busy} onClick={() => {
            if (confirmDiscardMapDraft()) { setMapRouteDraft([]); setEditingRouteProjectId(null); }
          }}>キャンセル</Button>}
          {!editingRouteProjectId && <>
          {pastedKml && !pasteOpen && <Button variant="secondary" onClick={() => setPasteOpen(true)}>貼り付けたKMLの編集を続ける</Button>}
          {pendingKmz && !kmzOpen && <Button variant="secondary" onClick={() => setKmzOpen(true)}>KMZからの選択を続ける</Button>}
          {state.import.warnings.map((warning, index) => <p className="inline-warning" key={`${index}:${warning}`}>{warning}</p>)}
          {pendingImportDraft && <Button variant="secondary" disabled={busy} onClick={() => { if (confirmDiscardMapDraft()) setPendingImportDraft(false); }}>キャンセル</Button>}
          {pendingImportedDraft?.status === "unmatched-endpoints" && <p role="alert">{
            pendingImportedDraft.missingEndpoints.includes("departure")
              ? "KML始点から5 NM以内に出発空港が見つかりません。経路始点を確認してください。"
              : "KML終点から5 NM以内に目的空港が見つかりません。経路終点を確認してください。"
          }</p>}
          <div className="draft-import-controls"><FileInput busy={busy} onFile={handleFile} inputRef={routeFileInput} />
          <Button size="import" variant="secondary" aria-label="Google Earth からペースト" disabled={busy} onClick={() => void handlePasteImport("clipboard")}><span>Google Earth</span><span>からペースト</span></Button></div>
          </>}
        </aside> : <ImportPlanPanel
          wbAction={wbAction}
          corrections={corrections.fields}
          panelRef={planningPanelRef}
          importState={state.import}
          airports={state.airports}
          form={form}
          setForm={setTrackedForm}
          projectExists={Boolean(state.project)}
          busy={busy}
          onResumePaste={!state.project && pastedKml && !pasteOpen ? () => setPasteOpen(true) : undefined}
          onResumeKmz={!state.project && pendingKmz && !kmzOpen ? () => setKmzOpen(true) : undefined}
          fileInput={<FileInput busy={busy} onFile={handleFile} inputRef={routeFileInput} />}
          onPaste={() => void handlePasteImport("clipboard")}
        />}
          weatherProfile={!buildingRoute && state.project && <WxRouteProfile key={state.project.id} />}
          readinessPanel={buildingRoute ? undefined : createStatusPanel({
            issues: corrections.remaining,
            blockerCount: display.issues.filter(i => i.severity === "BLOCKER").length,
            invalidPattern: validDestinationPatternAltitude === null,
            nextAction: state.readiness.nextAction,
            developmentWeather: state.runtime.developmentWeather && form.weatherMode !== "FTD",
            current: calculationIsCurrent,
            changes: state.outcome && !calculationIsCurrent
              ? calculationChanges(state, form, altitudeInputs, navLogDrafts) : [],
            resetsWind,
            calculationFailed: Boolean(operationErrors.calculate) || navLogEditStatus.kind === "error",
            canCalculate,
            outcomeExists: Boolean(state.outcome),
            busy,
            activeOperation,
            onCalculate: () => void handleCalculate(),
            onAcknowledge: handleAcknowledge,
          })}
          onEditRoute={state.project && !buildingRoute ? () => {
            if (busy) return;
            const projectGeneration = projectGenerationRef.current;
            cancelPendingRecalculation();
            invalidateDestinationPatternRequests();
            void runTask(async () => {
              await Promise.all([navLogRecalculationRef.current, destinationPatternRecalculationRef.current]);
              return await flushDraftAutosave(true);
            }, { errorKey: "edit-route", apply: saved => {
              const project = canonicalProjectRef.current;
              if (!saved || !project || project.id !== projectIdRef.current || projectGeneration !== projectGenerationRef.current) return;
              setMapRouteDraft(routeDraftFromProject(project, state.airports));
              setEditingRouteProjectId(project.id);
            } });
          } : undefined}
          mapBuilder={mapBuilder}
          viewportStorage={platform.persistence.values}
          preserveRouteViewport={preserveRouteViewport}
          viewportScope={viewportScope}
          onOpenExternalUrl={(url) => {
            try {
              platform.openExternalUrl(url);
              const resolvedError = operationErrorsRef.current["external-link"];
              recordOperationError("external-link", null);
              setError(current => current === resolvedError ? null : current);
            } catch (reason) {
              const message = reason instanceof Error ? reason.message : "外部リンクを開けません。";
              recordOperationError("external-link", message);
              setError(message);
            }
          }}
          checkPointDraft={checkPointDraft}
          setCheckPointDraft={setCheckPointDraft}
          nodeNameDraft={nodeNameDraft}
          setNodeNameDraft={setNodeNameDraft}
          candidate={selectedCandidate}
          project={state.project}
          altitudeGuidance={state.altitudeGuidance}
          rjfmMapReference={state.rjfmMapReference}
          outcome={state.outcome}
          calculationIsCurrent={calculationIsCurrent}
          showCalculatedRoutePoints={showCalculatedRoutePoints}
          seaPeaks={showCalculatedRoutePoints && displaySea && <SeaPeaks intervals={displaySea.intervals}
            pending={seaPending} progress={seaProgress} detail={seaDetail} onDetail={setSeaDetail} />}
          altitudeInputs={altitudeInputs}
          corrections={corrections.fields}
          invalidAltitudes={display.invalidAltitudes}
          destinationAirport={selectedDestinationAirport}
          destinationPatternAltitudeFtMsl={form.destinationPatternAltitudeFtMsl}
          checkPointPlanning={state.checkPointPlanning}
          busy={busy}
          routeUseConfirmed={form.routeUseConfirmed}
          polygonRouteConfirmed={form.polygonRouteConfirmed}
          canConfirmRoute={canConfirmRoute}
          onAltitudeInputChange={handleAltitudeInputChange}
          onDestinationPatternAltitudeChange={(value) => {
            invalidateDestinationPatternRequests();
            invalidateCalculationInputs();
            if (!state?.outcome) markDraftForAutosave();
            setForm((current) => ({
              ...current,
              destinationPatternAltitudeFtMsl: value,
            }));
          }}
          onRenameRouteNode={handleRenameRouteNode}
          onRouteUseConfirmedChange={(checked) =>
            setTrackedForm((current) => ({ ...current, routeUseConfirmed: checked }))
          }
          onPolygonRouteConfirmedChange={(checked) =>
            setTrackedForm((current) => ({
              ...current,
              polygonRouteConfirmed: checked,
            }))
          }
          onConfirmRoute={handleConfirmRoute}
          onReplaceCheckPoints={handleReplaceCheckPoints}
        />

      </main>

      {state.outcome && state.project && vorSelection && (
        <div
          ref={navLogRef}
          className="nav-log-focus-target"
          tabIndex={-1}
          aria-label="計算済みNAV LOG"
        >
          <NavLogTable
            wbAction={wbAction}
            airports={state.airports}
            endpointName={endpointName}
            sea={calculationIsCurrent ? displaySea : null}
            seaDisabled={busy || seaBusy}
            seaPending={seaPending}
            peakSelection={showCalculatedRoutePoints ? { key: seaDetail?.key,
              select: key => setSeaDetail(key ? { key, focus: true } : null) } : undefined}
            seaMessage={failedSeaIntervals ? "地形データを反映できませんでした。現在の経路を確認し、「地形を再取得」を押してください。" : ""}
            onSeaAcquire={application.seaPlan && application.updateSea ? () => acquireSeaForProject(true) : undefined}
            radReciprocal={radReciprocal}
            onRadReciprocalChange={setRadReciprocal}
            exportDisabled={navLogDisabled}
            onReturn={returnInputs ? () => {
              const { airport, ...inputs } = returnInputs;
              const defaults = initialPlanningForm(state.airports);
              void handleNew({ point: airportPoint(airport), form: {
                ...defaults, ...inputs, departureAirportId: airport.id,
                departureOrigin: departureOriginForAirport(defaults, airport),
              } });
            } : undefined}
            savePng={file => platform.files.save({ ...file, name: projectExportFilename(state.project!.name, "png") })}
            onExportMessage={(message, kind) => {
              if (kind === "error") {
                recordOperationError("export-png", message);
                setError(message);
              } else {
                const resolved = operationErrorsRef.current["export-png"];
                recordOperationError("export-png", null);
                setError(current => current === resolved ? null : current);
                setNotice(message);
              }
            }}
            wxResult={intervals => <WxRouteProfile output={{ stale: profileStale, disabled: busy, intervals, seaPending,
              save: create => void runTask(async () => platform.files.save(await create()),
                { errorKey: "export-png", success: "断面図をPNGで保存しました。" }) }} />}
            kmlExport={<>
              <Button variant="primary" size="large" disabled={busy || !state.verticalProfile}
                aria-describedby={kmlNotice ? "kml-export-notice" : undefined}
                onClick={() => void runTask(
                  () => platform.files.save(exportVerticalProfileKml(state.verticalProfile!, profileStale,
                    notamReport.filter(item => Date.parse(item.expires) > Date.now()))),
                  { errorKey: "export-kml", success: kmlCopy.saved },
                )}>Google Earth <ExternalLink aria-hidden="true" size={20} /></Button>
              {kmlNotice && <div className="kml-notices">
                <div id="kml-export-notice" className="message-bar message-warning kml-export-notice" role="status">
                  {kmlNotice}
                </div>
              </div>}
            </>}
            roundingMode={state.roundingMode ?? true}
            roundingDisabled={busy || !calculationInputsAreLocallyCurrent || hasNavLogEditErrors(navLogEditErrors) || (!(state.roundingMode ?? true) && !canCalculate) || navLogEditStatus.kind === "saving"}
            onRoundingChange={(enabled) => void handleCalculate(enabled)}
            vorSelection={vorSelection}
            vorColumns={vorColumns}
            setVorColumns={setVorColumns}
            outcome={state.outcome}
            destinationWind={state.destinationWind}
            altitudeGuidance={state.altitudeGuidance}
            rjfmGuidance={currentRjfmGuidance}
            project={state.project}
            drafts={navLogDrafts}
            editErrors={navLogEditErrors}
            editStatus={(busy && calculationInFlight.current) || (!calculationIsCurrent && navLogEditStatus.kind === "idle")
              ? { kind: "pending", message: "前回の結果を表示しています。" }
              : navLogEditStatus}
            onEdit={handleNavLogEdit}
          />
        </div>
      )}
      </WxProfiles>
      {currentRjfmInboundGuidance && (
        <aside className="rjfm-inbound-guidance" aria-label="RJFM帰路の経路延長案内">
          <div className="rjfm-guidance-heading">
            <div>
              <span className="rjfm-guidance-eyebrow">RJFM INBOUND OPERATIONAL GUIDANCE</span>
              <h3>UMK後の経路延長</h3>
            </div>
            <span className="rjfm-inbound-guidance-status" role="status">
              {currentRjfmInboundGuidance.status}
            </span>
          </div>
          <p className="rjfm-guidance-intro">{currentRjfmInboundGuidance.message}</p>
          {currentRjfmInboundGuidance.status === "AVAILABLE" && (
            <dl className="rjfm-inbound-guidance-metrics" data-testid="rjfm-inbound-guidance-diagnostics">
              <div><dt>推奨 MZE DME</dt><dd>{inboundMetric(currentRjfmInboundGuidance.rounded_dme_nm)} NM</dd></div>
              <div><dt>丸め後延長距離</dt><dd>{inboundMetric(currentRjfmInboundGuidance.extra_distance_nm)} NM</dd></div>
              <div><dt>丸め後予測ETE</dt><dd>{inboundMetric(currentRjfmInboundGuidance.predicted_ete_min)} min</dd></div>
              <div><dt>最小KS4-3余裕</dt><dd>{inboundMetric(currentRjfmInboundGuidance.minimum_boundary_clearance_nm)} NM</dd></div>
              <div><dt>Raw DME / 延長距離</dt><dd>{inboundMetric(currentRjfmInboundGuidance.raw_dme_nm)} NM / {inboundMetric(currentRjfmInboundGuidance.raw_extra_distance_nm)} NM</dd></div>
              <div><dt>Raw ETE / 余裕</dt><dd>{inboundMetric(currentRjfmInboundGuidance.raw_predicted_ete_min)} min / {inboundMetric(currentRjfmInboundGuidance.raw_minimum_boundary_clearance_nm)} NM</dd></div>
              <div><dt>Raw / 丸め後Turn高度</dt><dd>{inboundMetric(currentRjfmInboundGuidance.raw_turn_altitude_ft_msl)} ft / {inboundMetric(currentRjfmInboundGuidance.rounded_turn_altitude_ft_msl)} ft</dd></div>
              <div><dt>探索方位 / 実方位</dt><dd>{inboundMetric(currentRjfmInboundGuidance.bearing_magnetic_deg, 2)}°M / {inboundMetric(currentRjfmInboundGuidance.actual_bearing_magnetic_deg, 2)}°M</dd></div>
              <div><dt>Raw / 丸め後Turn Point</dt><dd>{inboundPoint(currentRjfmInboundGuidance.raw_turn_point?.latitude_deg, currentRjfmInboundGuidance.raw_turn_point?.longitude_deg)} / {inboundPoint(currentRjfmInboundGuidance.rounded_turn_point?.latitude_deg, currentRjfmInboundGuidance.rounded_turn_point?.longitude_deg)}</dd></div>
            </dl>
          )}
          <p className="rjfm-inbound-guidance-note">
            この案内は警告のみです。NAV LOGの物理経路・距離・針路は変更されません。
          </p>
        </aside>
      )}

      {activeOperation === "calculate" && (
        <CalculationProgressOverlay {...calculationProgress} onCancel={cancellableCalculation.current ? () => {
          cancellableCalculation.current?.abort(new ApplicationError("NAV LOGの計算をキャンセルしました。", "CALCULATION_CANCELLED"));
        } : undefined} />
      )}

      <ImportCandidateDialog open={importSelectionOpen} candidates={state.import.candidates}
        selected={selectedImportCandidate} busy={busy} onSelect={setSelectedImportCandidate}
        onCancel={() => setPendingImportDraft(false)}
        onConfirm={() => adoptImportCandidate(state, selectedImportCandidate)} />

      {nameDialog}
      <PasteDialog
        open={pasteOpen}
        value={pastedKml}
        message={pasteMessage}
        returnFocusRef={pasteReturnFocus}
        busy={busy}
        onChange={setPastedKml}
        onClose={() => setPasteOpen(false)}
        onChooseFile={!state.project ? () => {
          setPasteOpen(false);
          routeFileInput.current?.click();
        } : undefined}
        onImport={() => void handlePasteImport()}
      />

      <InformationDialog
        onOpenExternalUrl={(url) => {
          try {
            platform.openExternalUrl(url);
            const resolvedError = operationErrorsRef.current["external-link"];
            recordOperationError("external-link", null);
            setError(current => current === resolvedError ? null : current);
          }
          catch (reason) { const message = reason instanceof Error ? reason.message : "外部リンクを開けません。"; recordOperationError("external-link", message); setError(message); }
        }}
        open={informationOpen}
        releases={informationData.information.releases}
        knownIssues={informationData.information.knownIssues ?? []}
        onClose={() => setInformationOpen(false)}
        onOpened={() => {
          markInformationSeen(informationData);
          setInformationUnread(false);
          setKnownIssuesUnread(false);
        }}
      />

      {pendingKmz && kmzOpen && (
        <Dialog open={kmzOpen} labelledBy="kmz-dialog-title" className="compact-modal"
          busy={busy} onClose={() => setPendingKmz(null)}>
            <div className="modal-heading">
              <div>
                <h2 id="kmz-dialog-title">KMZ内のKMLを選択</h2>
                <p>飛行経路を含む文書を1件選択してください。</p>
              </div>
            </div>
            <label className="field-group">
              <span>KML文書</span>
              <Select
                data-modal-autofocus
                value={selectedKmzDocument}
                onChange={(event) => setSelectedKmzDocument(event.target.value)}
              >
                {pendingKmz.candidates.map((candidate) => (
                  <option key={candidate} value={candidate}>{candidate}</option>
                ))}
              </Select>
            </label>
            <div className="modal-actions">
              <Button
                variant="secondary"
                onClick={() => setPendingKmz(null)}
                disabled={busy}
              >
                キャンセル
              </Button>
              <Button
                variant="primary"
                disabled={!selectedKmzDocument || busy}
                onClick={async () => {
                  await runTask(
                    () => importEncodedFile(
                      pendingKmz.filename,
                      pendingKmz.contentBase64,
                      selectedKmzDocument,
                    ),
                    { errorKey: "import", isSuccess: result => result === true, fallbackError: "KMZを読み込めません。" },
                  );
                }}
              >
                選択したKMLを読み込む
              </Button>
            </div>
        </Dialog>
      )}
    </div>
  );
}

export default function ApplicationWorkspace(props: AppProps) {
  const [workspace, setWorkspace] = useState<{ generation: number; initialReturn?: ReturnDraft }>({ generation: 0 });
  return <App key={workspace.generation} {...props} initialReturn={workspace.initialReturn}
    start={workspace.generation === 0 ? props.start : undefined}
    onNewWork={initialReturn => {
      if (!localMode && !initialReturn) return window.location.reload();
      props.application.startup?.restart();
      setWorkspace(current => ({ generation: current.generation + 1, initialReturn }));
    }} />;
}
