import type { SeaInterval } from "../sea";
import { seaValueText } from "./SeaCell";
import { Button } from "./ui";
import { useSyncExternalStore, createContext, useContext, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { AutoNavLogApplication } from "../application";
import { wxForecastInput, type WxForecastInput, type WxForecastResult } from "../wxForecast";
import { fetchWxDewPointPreview, moistureField, wxDewPointBoundary, wxDewPointPreviewEnabled, wxPreviewCeiling, wxTemperatureBoundary } from "../wxDewPointPreview";
import type { PlanningForm } from "../forms";
import { ftdWeatherSettings } from "../forms";
import type { CalculationOutcome, Project, VerticalProfile, WebState } from "../types";
import {
  calculatedWxRouteProfile, previewWxRouteProfile, wxElapsedSecondsAtDistance, wxFtdWindAtAltitude,
  wxPlanningCheckPoints, wxWindMidpoints,
} from "../wxRouteProfile";
import { readWxTiles, wxTerrainSamples, type WxGround } from "../wxTerrainProfile";
import { routeGeometry, WxTerrainEnvelope } from "../wxTerrainEnvelope";
import { wxProfilePng } from "../wxProfilePng";
import type { PlatformFile } from "../platform";
import "./WxRouteProfile.css";
import "./WxRouteProfile.dark.css";

// UI copy is provisional pending the repository's Gemini wording review.
const copy = {
  heading: "WX 断面図",
  chart: "経路の距離と高度",
  preview: "暫定（GS 150 kt）",
  calculated: "計算後（参考）",
  calculatedAltitude: "高度変更は表示用に上昇 900／降下 500 ft/min、VREP 以降の高度は距離で補間します。実際の飛行経路の予測ではありません。RCA・EOC は計算結果です。",
  profileValues: "断面図の距離・高度・通過時刻",
  point: "点",
  transitTime: "通過時刻（JST）",
  plannedAltitude: "計画入力高度（上昇・降下位置は未確定）",
  ftd: "FTD 設定風",
  windFrom: "° FROM / kt",
  ftdWindAxis: "FTD 風",
  ftdUnavailable: "地上と 5,000 ft の風を入力すると表示します。",
  forecastUnavailable: "予報風を取得できません。",
  forecastLoading: "WX を取得しています",
  forecastWind: "予報風（kt）",
  forecastMissing: "— は欠測。風向は吹いてくる真方位です。",
  forecastRetry: "再取得",
  timingUnavailable: "DATE・ETD を入力すると通過時刻を表示します。",
  distanceUnit: "NM",
  altitudeUnit: "ft MSL",
  timeZone: "JST",
  calm: "静穏",
};

const jst = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const jstTime = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

interface Props {
  envelope: WxTerrainEnvelope;
  seaBusy: boolean;
  state: WebState;
  form: PlanningForm;
  altitudeInputs: Readonly<Record<string, string>>;
  calculationIsCurrent: boolean;
  application: Pick<AutoNavLogApplication, "getWxProfile" | "getWxMoisture">;
}

function useWxData(envelope: WxTerrainEnvelope, seaBusy: boolean, application: Props["application"], project: Project | null,
  profile: ReturnType<typeof calculatedWxRouteProfile>, { weatherMode, flightDate, departureTimeJst }:
    Pick<PlanningForm, "weatherMode" | "flightDate" | "departureTimeJst">, visual?: VerticalProfile, acquireGround = true) {
  const pin = profile?.kind === "calculated" ? profile.forecast : null;
  const windDistances = useMemo(() => profile ? wxWindMidpoints(profile) : [], [profile]);

  // Terrain is a read-only ground reference, independent of the forecast and SEA.
  const terrainKey = useMemo(() => project && profile?.kind ? JSON.stringify(
    wxTerrainSamples(project.route_nodes, profile?.kind === "calculated" ? visual ?? undefined : undefined),
  ) : null, [project?.route_nodes, profile?.kind, visual]);
  const [terrain, setTerrain] = useState<{ key: string; complete: boolean; result: ReturnType<WxGround["profile"]> } | null>(null);
  useEffect(() => {
    if (!terrainKey || !acquireGround) return;
    envelope.ground.setSamples(JSON.parse(terrainKey));
    let complete = false;
    const update = () => {
      const result = envelope.ground.profile();
      if (complete || result.some(Boolean)) setTerrain({ key: terrainKey, complete, result });
    };
    envelope.ground.onChange = update;
    update();
    const controller = new AbortController();
    const finish = () => {
      if (controller.signal.aborted) return;
      complete = true;
      update();
    };
    if (!seaBusy) void readWxTiles(envelope.ground.missingTiles(), controller.signal,
      (tile, dem) => envelope.observe(tile.x, tile.y, dem)).then(finish, finish);
    return () => {
      controller.abort();
      envelope.ground.onChange = undefined;
    };
  }, [terrainKey, envelope, acquireGround, seaBusy]);
  const planningGround = terrain?.key === terrainKey ? terrain?.result : undefined;
  const ground = terrain?.complete ? planningGround : undefined;


  // The atmospheric request never depends on entered altitude. Preview
  // uses the working route and GS 150 kt; only a current completed calculation
  // supplies canonical locations/ETOs and a fixed model/Run.
  const input = useMemo(() => {
    if (!project || weatherMode !== "FORECAST" || !application.getWxProfile) return null;
    const model = pin?.model, run = pin?.runId;
    const canonical = profile?.kind === "calculated" && visual && model && run &&
      project.weather_mode === "FORECAST" ? { profile: visual, model, run } : undefined;
    const query = wxForecastInput(project, flightDate, departureTimeJst, canonical, windDistances);
    return query ? JSON.stringify(query) : null;
  }, [project, weatherMode, flightDate, departureTimeJst, profile?.kind,
    visual, pin, application, windDistances]);
  type ProfileResponse = Exclude<WxForecastResult, { prefetched: true }>;
  const [response, setResponse] = useState<{ key: string; result: ProfileResponse } | null>(null);
  const [retry, setRetry] = useState(0);
  const key = input === null ? null : `${retry}:${input}`;
  useEffect(() => {
    if (!input || !key) { setResponse(null); return; }
    const request = JSON.parse(input) as Exclude<WxForecastInput, { prefetch: true }>;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const complete = (value: WxForecastResult) => {
        if (controller.signal.aborted || "prefetched" in value) return;
        const result = "error" in value || !request.run ||
          (value.run === request.run && value.model === (request.model ?? "MSM"))
          ? value : { error: { code: "WX_RUN_MISMATCH" } };
        setResponse({ key, result });
      };
      void application.getWxProfile?.(request, controller.signal).then(complete, () => complete({ error: { code: "WX_UNAVAILABLE" } }));
    }, 350);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [application, input, key]);
  const windStations = useMemo(() => input ? (JSON.parse(input) as { wind_stations?: import("../wxForecast").WxStation[] }).wind_stations : undefined, [input]);
  const result = key && response?.key === key ? response.result : null;
  const forecast = result && !("error" in result) ? result : null;
  const moistureStationsKey = useMemo(() => {
    if (!project || weatherMode !== "FORECAST") return null;
    const model = pin?.model, run = pin?.runId;
    const canonical = profile?.kind === "calculated" && visual && model && run &&
      project.weather_mode === "FORECAST" ? { profile: visual, model, run } : undefined;
    const samples = wxForecastInput(project, flightDate, departureTimeJst, canonical, undefined, 5)?.stations;
    return samples ? JSON.stringify(samples) : null;
  }, [project, weatherMode, flightDate, departureTimeJst, profile?.kind, visual, pin]);
  const [moistureRetry, setMoistureRetry] = useState(0);
  const [dewPoint, setDewPoint] = useState<{
    forecast: typeof forecast; stations: string; retry: number;
    field: Awaited<ReturnType<typeof fetchWxDewPointPreview>>; failed: boolean;
  } | null>(null);
  useEffect(() => {
    if (!forecast || !moistureStationsKey) return;
    const controller = new AbortController();
    const stations = JSON.parse(moistureStationsKey) as import("../wxForecast").WxStation[];
    const complete = (field: Awaited<ReturnType<typeof fetchWxDewPointPreview>>, failed: boolean) => {
      if (!controller.signal.aborted) setDewPoint({ forecast, stations: moistureStationsKey, retry: moistureRetry, field, failed });
    };
    async function acquire() {
      if (!forecast) return;
      if (wxDewPointPreviewEnabled) {
        const field = await fetchWxDewPointPreview(forecast, controller.signal, stations);
        complete(field, !field);
        return;
      }
      const data = await application.getWxMoisture?.({ moisture: true, stations,
        model: forecast.model, run: forecast.run }, controller.signal);
      if (!data || data.model !== forecast.model || data.run !== forecast.run || data.stations.length !== stations.length) {
        complete(null, true);
        return;
      }
      complete(moistureField(data), data.errors.length > 0);
    }
    void acquire().catch(() => complete(null, true));
    return () => controller.abort();
  }, [application, forecast, moistureStationsKey, moistureRetry]);
  const moisture = dewPoint && dewPoint.forecast === forecast && dewPoint.stations === moistureStationsKey &&
    dewPoint.retry === moistureRetry ? dewPoint : null;
  const field = moisture?.field;
  const forecastPending = Boolean(key && !result);
  const moisturePending = Boolean(forecast && moistureStationsKey && !moisture);
  const showDewCoverage = Boolean(moisture);
  return { profile, weatherMode, ground, planningGround, windDistances, forecast, forecastPending, result, windStations,
    moisture, moisturePending, showDewCoverage, field, setMoistureRetry, setRetry };
}

type ChartData = ReturnType<typeof useWxData> & { settings: Project["ftd_weather"] };
const WxContext = createContext<{ planning: ChartData; calculated: ChartData; ceiling: number;
  projectName: string; envelope: WxTerrainEnvelope; visual?: VerticalProfile } | null>(null);

export function WxProfiles({ envelope, seaBusy, state, form, altitudeInputs, calculationIsCurrent, application, planning, children }:
  Props & { planning: boolean; children: ReactNode }) {
  const last = state.workingRecovery?.last_calculation as { project?: Project; outcome?: CalculationOutcome } | null;
  const visual = state.verticalProfile ?? undefined;
  const saved = state.outcome && visual && last?.project && last.project.id === state.project?.id &&
    Array.isArray(last.project.route_nodes) && Array.isArray(last.outcome?.sections) ? last.project : null;
  const outcome = last?.outcome;
  const calculated = useMemo(() => saved && outcome && visual
    ? calculatedWxRouteProfile(visual, outcome, saved.weather_mode, saved.route_nodes) : null,
  [saved, outcome, visual]);
  const savedGeometry = routeGeometry(saved);
  const sameRoute = savedGeometry === envelope.geometry;
  const shared = Boolean(sameRoute && calculationIsCurrent && !state.verticalProfileStale && calculated && form.weatherMode === saved?.weather_mode);
  const [previous, setPrevious] = useState(envelope);
  const savedEnvelope = sameRoute ? envelope : previous.geometry === savedGeometry
    ? previous : new WxTerrainEnvelope(savedGeometry);
  if (previous !== savedEnvelope) setPrevious(savedEnvelope);
  const data = useWxData(savedEnvelope, seaBusy, application, calculated ? saved : null, calculated, saved ? {
    weatherMode: saved.weather_mode, flightDate: saved.flight_date,
    departureTimeJst: saved.planned_departure_time_jst.slice(11, 16),
  } : form, visual, planning && shared);
  const project = planning && !shared ? state.project : null;
  const preview = useMemo(() => project && previewWxRouteProfile({
    project, guidance: state.altitudeGuidance.sections, altitudeInputs,
    checkPoints: wxPlanningCheckPoints(project, state.checkPointPlanning.projections),
    flightDate: form.flightDate, departureTimeJst: form.departureTimeJst,
  }), [project, state.altitudeGuidance.sections, state.checkPointPlanning.projections, altitudeInputs,
    form.flightDate, form.departureTimeJst]);
  const draft = useWxData(envelope, seaBusy, application, project, preview, form);
  const fillTerrain = planning && shared && !seaBusy && data.ground !== undefined;
  useEffect(() => {
    if (!fillTerrain) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]);
    void savedEnvelope.fillMissing(signal);
    return () => controller.abort();
  }, [savedEnvelope, fillTerrain]);
  const altitudes = saved ? outcome!.sections.map(({ planned_altitude_ft_msl: value }) =>
    value.adopted_source === "MANUAL" ? value.manual_override : value.automatic_value) : [];
  const ceiling = Math.max(...altitudes.filter((h): h is number => h !== null && Number.isFinite(h))) + 2000;
  const current = shared ? data : draft;
  return <WxContext.Provider value={{
    planning: { ...current, ground: current.planningGround, settings: form.weatherMode === "FTD" ? ftdWeatherSettings(form) : null },
    calculated: { ...data, settings: saved?.weather_mode === "FTD" ? saved.ftd_weather : null },
    projectName: visual?.project_name ?? "", ceiling, visual, envelope: savedEnvelope,
  }}>{children}</WxContext.Provider>;
}

interface ExportProps {
  intervals: SeaInterval[];
  seaPending: ReadonlySet<string>;
  stale: boolean;
  disabled: boolean;
  save: (create: () => Promise<PlatformFile>) => void;
}

function TerrainLegend({ stale, intervals, seaPending }: ExportProps) {
  return <div className="wx-terrain-legend">
    <span>茶破線は全経路で左右3 NMを約1 NMごとに横断した最高地形（長距離では間隔が広がる）</span>
    <span>SEAは巡航のみ区間全体の地形を基準とするため、茶破線と値が異なることがある</span>
    {!stale && intervals.length > 0 && <>
      <table>
        <caption>巡航区間のSEA根拠</caption>
        <thead><tr><th scope="col">区間</th><th scope="col">DEM最高 ft</th><th scope="col">SEA ft</th></tr></thead>
        <tbody>{intervals.map(interval => {
          const pending = seaPending.has(interval.key);
          const t = interval.terrain;
          const dem = interval.automatic_ft === null || t.maximum_m === null
            ? pending ? "取得中" : t.evaluated && t.missing === t.required && t.required > 0 ? "DEM欠測" : "未確定"
            : (t.maximum_m / 0.3048).toLocaleString("ja-JP") + (t.missing ? " 部分欠測" : "");
          return <tr key={interval.key}>
            <th scope="row">{interval.from_name} → {interval.to_name}</th>
            <td>{dem}</td>
            <td>{pending && interval.automatic_ft === null ? "取得中" : seaValueText(interval)}</td>
          </tr>;
        })}</tbody>
      </table>
      <span>* は欠損を含む参考値。海域例外があり、旧地形点KMLが高ければSEAに採用</span>
      <span>地形データの取得時期で差が出ることがある</span>
    </>}
  </div>;
}

export function WxRouteProfile({ output }: { output?: ExportProps }) {
  const { planning, calculated, ceiling, projectName, visual, envelope } = useContext(WxContext)!;
  if (output && (!calculated.profile || !Number.isFinite(ceiling))) return null;
  return <WxChart data={output ? calculated : planning} output={output}
    limit={output ? ceiling : undefined} projectName={projectName} envelope={envelope} visual={output ? visual : undefined} />;
}

const ignoreTerrain = () => () => {};

function WxChart({ data, output, limit, projectName, visual, envelope }: {
  data: ChartData; output?: ExportProps; limit?: number; projectName: string; envelope: WxTerrainEnvelope; visual?: VerticalProfile;
}) {
  const { profile, weatherMode, ground: directGround, windDistances, forecast, forecastPending, result, windStations,
    moisture, moisturePending, showDewCoverage, field, setMoistureRetry, setRetry, settings } = data;
  const plotRef = useRef<HTMLDivElement>(null);
  const [{ width, height }, setPlotSize] = useState({ width: 540, height: 224 });
  useEffect(() => {
    const plotArea = plotRef.current;
    if (!plotArea) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setPlotSize({
        width: Math.max(410, Math.floor(entry.contentRect.width)),
        height: Math.max(160, Math.floor(entry.contentRect.height)),
      });
    });
    observer.observe(plotArea);
    return () => observer.disconnect();
  }, [Boolean(profile)]);
  const titleId = useId();
  const captionId = useId();
  const plotClipId = useId();
  const contourId = useId();
  const dewMissingId = useId();
  const dewHatchId = useId();
  const revision = useSyncExternalStore(output ? envelope.subscribe : ignoreTerrain, envelope.version);
  const ridge = useMemo(() => visual ? envelope.profile(visual) : [], [visual, envelope, revision]);
  const ground = useMemo(() => directGround ?? (visual ? envelope.profile(visual, true) : undefined),
    [directGround, visual, envelope, revision]);
  const windSamples = forecast?.wind.filter(cell => cell.altitude_ft_msl <= (limit ?? (wxDewPointPreviewEnabled ? wxPreviewCeiling : Infinity))) ?? [];
  const heights = forecast ? [...new Set(windSamples.map(wind => wind.altitude_ft_msl))].sort((a, b) => a - b) : [];
  const sectionAltitudes = [
    ...(profile?.lines.flat().map(point => point.altitudeFtMsl) ?? []),
    ...ridge.flatMap(point => point ? [point.feet] : []),
    ...(ground?.flatMap(point => point ? [point.feet] : []) ?? []),
  ];
  const maxAltitude = Math.max(11000, ...heights, ...sectionAltitudes);
  const ceiling = limit ?? (wxDewPointPreviewEnabled ? wxPreviewCeiling : Math.ceil(maxAltitude / 1000) * 1000);
  const floor = Math.floor(Math.min(0, ...sectionAltitudes) / 1000) * 1000;
  const plot = { left: 62, right: width - (settings ? 98 : 33), top: 31, bottom: height - 31 };
  const y = (altitude: number) => plot.bottom - (altitude - floor) * (plot.bottom - plot.top) / (ceiling - floor);
  const maxIntervals = Math.max(1, Math.floor((plot.bottom - plot.top) / 15));
  const step = Math.ceil((ceiling - floor) / maxIntervals / 1000) * 1000;
  const ticks = new Set([floor, ceiling]);
  for (let h = floor + step; h < ceiling; h += step) {
    if (y(h) - plot.top >= 13) ticks.add(h);
  }
  const altitudes = [...new Set([...ticks, ...heights])].sort((a, b) => a - b);
  const x = (distance: number) => plot.left + distance * (plot.right - plot.left) / profile!.distanceNm;
  // Only thin the painted wind columns. Forecast requests and the data table still use every sample.
  const visibleWindStations: { station: number; left: number; right: number; primary: boolean }[] = [];
  if (forecast && profile) {
    const centers = wxWindMidpoints(profile, true);
    const columns = windDistances.map((distance, station) => {
      const cx = x(distance);
      const leftLabel = plot.right - cx < 32;
      return { station, left: cx - (leftLabel ? 30 : 8), right: cx + (leftLabel ? 8 : 30),
        primary: centers.some(center => Math.abs(distance - center) < 1e-6) };
    });
    const hasWind = new Set(windSamples.map(cell => cell.station));
    for (const col of columns.sort((a, b) => Number(b.primary) - Number(a.primary))) {
      if (!hasWind.has(col.station)) continue;
      if (visibleWindStations.every(other => col.right <= other.left || other.right <= col.left)) {
        visibleWindStations.push(col);
      }
    }
  }
  const visibleWindIds = new Set(visibleWindStations.map(col => col.station));
  const displayedWind = windSamples.filter(cell => visibleWindIds.has(cell.station));
  const overflow = new Set<number>();
  const terrainPieces = (points: typeof ground) => {
    const pieces: { x: number; y: number }[][] = [];
    let connected = false;
    for (const point of points ?? []) {
      if (point && profile) {
        const cx = x(point.fraction * profile.distanceNm);
        if (point.feet > ceiling && output) {
          overflow.add(cx);
          connected = false;
          continue;
        }
        if (!connected) pieces.push([]);
        pieces.at(-1)!.push({ x: cx, y: y(point.feet) });
      }
      connected = point !== null;
    }
    return pieces;
  };
  const groundPieces = terrainPieces(ground);
  const ridgePieces = terrainPieces(ridge);
  const gaps = !ground?.length || ground.includes(null) || !ridge.length || ridge.includes(null);
  const departure = profile?.departureMs ?? null;
  const windRows = settings ? altitudes.map(altitude => {
    const wind = wxFtdWindAtAltitude(settings, altitude);
    const direction = wind.directionFrom === null ? null : (Math.round(wind.directionFrom) % 360 || 360);
    return { altitude, direction, label: direction === null ? copy.calm : `${direction}° / ${Math.round(wind.speedKt)} kt` };
  }) : [];
  // Keep forecast samples and markers at their actual coordinates; only move the label.
  const windBox = displayedWind.flatMap(cell => {
    const distance = windDistances[cell.station];
    if (distance === undefined || !profile) return [];
    const cx = x(distance);
    const cy = y(cell.altitude_ft_msl);
    const leftFacing = plot.right - cx < 32;
    return [{ left: cx - (leftFacing ? 29 : 7), right: cx + (leftFacing ? 7 : 29),
      top: cy - 9, bottom: cy + 9 }];
  });
  const markerLabel = (cx: number, cy: number) => {
    const baseline = cy - 9;
    for (const py of [baseline, baseline + 28, baseline - 18]) {
      if (py - 12 < plot.top || py + 3 > plot.bottom) continue;
      const active = windBox.filter(box => py + 3 > box.top && py - 12 < box.bottom);
      const candidates = [cx, ...active.flatMap(box => [box.left - 14, box.right + 14])]
        .sort((a, b) => Math.abs(a - cx) - Math.abs(b - cx));
      for (const px of candidates) {
        if (px - 14 < plot.left || px + 14 > plot.right) continue;
        if (active.every(box => px + 14 <= box.left + 1e-7 || px - 14 >= box.right - 1e-7)) {
          return { x: px, y: py };
        }
      }
    }
    return { x: Math.min(plot.right - 14, Math.max(plot.left + 14, cx)), y: plot.top - 18 };
  };
  const lines = profile?.lines.flatMap(line => line.map(point => ({ label: "高度線", point }))) ?? [];
  const markers = profile?.kind === "calculated" ? profile.markers.map(({ kind, point }) => ({ label: kind, point })) : [];
  const bounds = profile ? [{ label: "出発", distance: 0, seconds: 0 }, {
    label: "到着", distance: profile.distanceNm, seconds: profile.elapsedSeconds,
  }] : [];
  const routeRows = profile ? profile.waypoints.map(({ label, distanceNm }) => ({
    label, distance: distanceNm, seconds: wxElapsedSecondsAtDistance(profile, distanceNm),
  })) : [];
  const values = [...[...bounds, ...routeRows].map(({ label, distance, seconds }) => ({
    label, distance, altitude: null, seconds,
  })), ...[...lines, ...markers].map(({ label, point }) => ({
    label, distance: point.distanceNm, altitude: point.altitudeFtMsl, seconds: point.elapsedSeconds,
  })).sort((a, b) => a.distance - b.distance)];
  const modeLabel = profile?.kind === "calculated" ? copy.calculated : copy.preview;
  const waypoints = profile?.waypoints ?? [];
  const waypointLabels = waypoints.filter((point, index) => {
    if (!profile || index === 0 || index === waypoints.length - 1) return true;
    const previous = waypoints[index - 1]!;
    const last = waypoints.at(-1)!;
    return x(point.distanceNm) - x(previous.distanceNm) >= 45 &&
      x(last.distanceNm) - x(point.distanceNm) >= 45;
  });

  const xTicks = profile && weatherMode === "FORECAST"
    ? [...new Set([0, ...waypointLabels.map(point => point.distanceNm / profile.distanceNm), 1])]
    : [0, 0.25, 0.5, 0.75, 1];

  const heading = output ? "高度・気象・地形断面図" : copy.heading;
  const chartName = output ? (output.stale ? "再計算前の断面図" : "NAV LOG 高度・気象・地形断面図") : copy.chart;
  return <section className={output ? "wx-result" : wxDewPointPreviewEnabled ? "wx-profile wx-profile--compact" : "wx-profile"} aria-label={heading}>
    {profile && <figure aria-label={chartName} className="wx-profile-chart" data-profile-kind={profile.kind}
      data-moisture={weatherMode === "FORECAST" ? "true" : undefined} data-dew-stations={field?.stationCount} data-dew-point-preview={wxDewPointPreviewEnabled && weatherMode === "FORECAST" ? "true" : undefined}>
      <figcaption id={captionId}>
        <strong className="wx-profile-heading">{heading}</strong>
        {output && <>
          {output.stale && <strong role="status" className="wx-stale">再計算前の結果を表示中</strong>}
          <span className="wx-profile-altitude-key" title={copy.calculatedAltitude}><i />計算高度</span>
          <span className="wx-profile-terrain-key">直下地形</span>
          <span className="wx-ridge-key" title="角の両横断と外側扇形を含み、横断に欠測がある位置は表示しません">左右各3 NM最高地形</span>
          {overflow.size > 0 && <span>▲ 上限超過</span>}
          {gaps && <span>欠測（線の途切れ）</span>}
        </>}
        {wxDewPointPreviewEnabled && weatherMode === "FORECAST" && <span className="wx-profile-archive"
          title="過去の予報を再生する試作です。運航判断には使えません。">過去データ</span>}
        {weatherMode === "FORECAST" && !forecast && <span aria-live="polite">
          {forecastPending ? copy.forecastLoading : result ? copy.forecastUnavailable : copy.timingUnavailable}
        </span>}
        {weatherMode === "FTD" && !settings && <span>{copy.ftdUnavailable}</span>}
        <div className="wx-profile-actions">
          <details className="wx-profile-legend">
            <summary>凡例</summary>
            <div className="wx-profile-legend-content">
              <span className="wx-profile-altitude-key" title={profile.kind === "preview" ? copy.plannedAltitude : copy.calculatedAltitude}>
                <i aria-hidden="true" />{modeLabel}
              </span>
              {weatherMode === "FORECAST" && <span className="wx-profile-wind-key"
                title={forecast ? `${forecast.model} · ${forecast.run} UTC。 ${copy.forecastMissing}` : undefined}>
                {forecastPending ? copy.forecastLoading : forecast ? copy.forecastWind : result ? copy.forecastUnavailable : copy.timingUnavailable}
              </span>}

              {weatherMode === "FORECAST" && moisture && (
                field?.shading.length ? <span className="wx-profile-dew-legend" title="濃いほど露点差が小さく、斜線は露点差を描けない範囲です。3℃線は雲の境界ではありません。">湿域（T−Td） <i aria-hidden="true" /><b aria-hidden="true" />{wxDewPointBoundary}℃</span>
                  : <span className="wx-profile-missing">湿域データなし</span>
              )}
              {Boolean(field?.estimatedEdges.length) && <span className="wx-profile-estimated-key"
                title="MSMの地上1.5 mと最も低い有効な気圧面の間を補間した目安です。雲の有無を示すものではありません。地形高：気象庁のMSM地形データ（MERIT-DEM加工・CC BY 4.0）。">低層は補間値</span>}
              {showDewCoverage && <span className="wx-profile-missing-key">露点差欠測</span>}
              {ground !== undefined && <span className="wx-profile-terrain-key"
                title="出典：国土地理院 標高タイル（DEM10B）。経路直下を約1 NM間隔で抜き出した参考断面です。取得できない範囲は線をつなぎません。">
                {groundPieces.length ? "地形（地理院）" : "地形データなし"}</span>}
              {output && <TerrainLegend {...output} />}
              {Boolean(field?.temperatureContour.length) && <span className="wx-profile-isotherm-key">気温 +{wxTemperatureBoundary}℃</span>}
            </div>
          </details>
          {output && <Button aria-label="断面図をPNGで保存" disabled={output.disabled}
            onClick={() => output.save(() => wxProfilePng(plotRef.current!.querySelector("svg")!, projectName, [
              [output.stale ? "※再計算前の結果" : "", "NAV LOG 断面図", jst.format(departure!) + " JST", projectName].filter(Boolean).join("  "),
              "紫実線 計算高度 ／ 薄茶面 直下地形 ／ 茶破線 左右各3 NM最高地形",
              "茶破線は全経路の約1 NMごとの横断、SEAは巡航区間全体が基準",
              "▲ 上限超過 ／ 線の途切れ・空欄 欠測 ／ 地形出典 国土地理院 DEM10B",
              weatherMode === "FTD" ? copy.ftd : forecast
                ? [forecast.model, forecast.run, "UTC", copy.forecastWind, field?.shading.length ? "湿域（T−Td）" : "湿域データなし"].join("  ")
                : copy.forecastUnavailable,
            ]))}>PNG保存</Button>}
          {moisture?.failed && <Button variant="plain" className="wx-profile-retry" onClick={() => setMoistureRetry(value => value + 1)}>湿域を再取得</Button>}
          {moisturePending && <span aria-live="polite">湿域を取得しています</span>}
          {result && "error" in result && <Button variant="plain" className="wx-profile-retry" onClick={() => setRetry(value => value + 1)}>
            {copy.forecastRetry}
          </Button>}
        </div>
      </figcaption>
      <div className="wx-profile-plot-area" ref={plotRef}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={titleId} aria-describedby={captionId}>
        <title id={titleId}>{chartName}</title>
        <text className="wx-profile-unit" x="8" y="12">{copy.altitudeUnit}</text>
        {settings && <text className="wx-profile-unit" x={plot.right + 9} y="12">{copy.ftdWindAxis}</text>}
        <rect className="wx-profile-plot" x={plot.left} y={plot.top}
          width={plot.right - plot.left} height={plot.bottom - plot.top} />
        <defs><clipPath id={plotClipId}><rect x={plot.left} y={plot.top}
          width={plot.right - plot.left} height={plot.bottom - plot.top} /></clipPath>
          {showDewCoverage && <>
            <pattern id={dewHatchId} patternUnits="userSpaceOnUse" width="7" height="7">
              <path d="M-2 2 L2 -2 M0 7 L7 0 M5 9 L9 5" stroke="var(--wx-hatch, #c3cbd3)" strokeWidth="1" />
            </pattern>
            <mask id={dewMissingId} maskUnits="userSpaceOnUse" x={plot.left} y={plot.top}
              width={plot.right - plot.left} height={plot.bottom - plot.top}>
              <rect x={plot.left} y={plot.top} width={plot.right - plot.left} height={plot.bottom - plot.top} fill="white" />
              {forecast && field?.coverage.map((points, index) => <polygon key={index} fill="black"
                points={points.map(p => `${x(p.station * profile.distanceNm / (field.stationCount - 1))},${y(p.altitude)}`).join(" ")} />)}
            </mask>
          </>}
        </defs>
        {showDewCoverage && <rect className="wx-profile-dew-missing" x={plot.left} y={plot.top}
          width={plot.right - plot.left} height={plot.bottom - plot.top}
          mask={`url(#${dewMissingId})`} fill={`url(#${dewHatchId})`} />}
        {forecast && field && <g clipPath={`url(#${plotClipId})`}>
          {field.shading.map(({ points, opacity, interpolated }, index) => <polygon key={index} className={interpolated ? "wx-profile-dew-band wx-profile-dew-interpolated" : "wx-profile-dew-band"}
            points={points.map(p => `${x(p.station * profile.distanceNm / (field.stationCount - 1))},${y(p.altitude)}`).join(" ")}
            fillOpacity={opacity} />)}
          <use href={`#${contourId}`} className="wx-profile-contour-edge" aria-hidden="true" />
          <g id={contourId}>
            {field.contour.map(([a, b], index) => <line key={index} className="wx-profile-dew-contour"
              x1={x(a.station * profile.distanceNm / (field.stationCount - 1))}
              x2={x(b.station * profile.distanceNm / (field.stationCount - 1))}
              y1={y(a.altitude)} y2={y(b.altitude)} />)}
            {field.temperatureContour.map(([a, b], index) => <line key={`isotherm-${index}`} className="wx-profile-isotherm"
              x1={x(a.station * profile.distanceNm / (field.stationCount - 1))}
              x2={x(b.station * profile.distanceNm / (field.stationCount - 1))}
              y1={y(a.altitude)} y2={y(b.altitude)} />)}
          </g>
        </g>}
        {groundPieces.length > 0 && <g clipPath={`url(#${plotClipId})`}>
          {groundPieces.map((points, index) => points.length === 1
            ? <circle className="wx-profile-terrain-point" key={index} cx={points[0]!.x} cy={points[0]!.y} r="1.2" />
            : <polygon className="wx-profile-terrain" key={index}
              points={[`${points[0]!.x},${plot.bottom}`, ...points.map(p => `${p.x},${p.y}`),
                `${points.at(-1)!.x},${plot.bottom}`].join(" ")} />)}
        </g>}
        {ridgePieces.map((points, index) => points.length === 1
          ? <circle className="wx-ridge-point" key={index} cx={points[0]!.x} cy={points[0]!.y} r="1.6" />
          : <polyline className="wx-ridge" key={index} points={points.map(p => `${p.x},${p.y}`).join(" ")} />)}
        {[...overflow].map(cx => <path key={cx} fill="#91440d" d={`M${cx} ${plot.top}l4 8h-8Z`} />)}
        {waypoints.map((point, index) => <line key={index} className="wx-profile-waypoint"
          x1={x(point.distanceNm)} x2={x(point.distanceNm)} y1={plot.top} y2={plot.bottom} />)}
        {waypointLabels.map((point, index) => {
          const distance = point.distanceNm;
          const label = [...point.label];
          return <text key={index} className="wx-profile-waypoint-label"
            x={x(distance)} y={plot.top - 6}
            textAnchor={distance === 0 ? "start" : distance === profile.distanceNm ? "end" : "middle"}>
            {label.length <= 8 ? point.label : `${label.slice(0, 7).join("")}…`}
            <title>{point.label}</title>
          </text>;
        })}
        {altitudes.map((altitude, index) => {
          const vertical = y(altitude);
          const wind = windRows[index];
          return <g key={altitude}>
            <line className="wx-profile-grid" x1={plot.left} x2={plot.right} y1={vertical} y2={vertical} />
            {ticks.has(altitude) &&
              <text x="50" y={vertical + 3} textAnchor="end">{altitude.toLocaleString("ja-JP")}</text>}
            {wind && <g className="wx-profile-ftd-wind">
              {wind.direction !== null && <path className="wx-profile-wind-arrow"
                d="M0 -6 V6 M-3 3 L0 6 L3 3"
                transform={`translate(${plot.right + 12} ${vertical}) rotate(${wind.direction})`} />}
              <text x={plot.right + 21} y={vertical + 3}>
                {wind.label}
              </text>
            </g>}
          </g>;
        })}
        {xTicks.map(fraction => {
          const distance = fraction * profile.distanceNm;
          const horizontal = x(distance);
          const seconds = wxElapsedSecondsAtDistance(profile, distance);
          return <g key={fraction}>
            {weatherMode !== "FORECAST" && <line className="wx-profile-grid" x1={horizontal} x2={horizontal} y1={plot.top} y2={plot.bottom} />}
            <text x={horizontal} y={plot.bottom + 14} textAnchor={fraction === 1 ? "end" : "middle"}>{Number(distance.toFixed(1))}</text>
            {departure !== null && seconds !== null && <text x={horizontal} y={plot.bottom + 27} textAnchor="middle">
              {jstTime.format(departure + seconds * 1000)}
            </text>}
          </g>;
        })}
        <text className="wx-profile-unit" x="8" y={plot.bottom + 14}>{copy.distanceUnit}</text>
        {departure !== null && <text className="wx-profile-unit" x="8" y={plot.bottom + 27}>{copy.timeZone}</text>}
        {displayedWind.map(cell => {
          if (!forecast || windDistances[cell.station] === undefined) return null;
          const distance = windDistances[cell.station]!;
          const horizontal = x(distance);
          const vertical = y(cell.altitude_ft_msl);
          const isLast = plot.right - horizontal < 32;
          const label = cell.speed_kt === null ? "—" : Math.round(cell.speed_kt).toString();
          return <g className="wx-profile-forecast-wind" key={`${cell.station}:${cell.altitude_ft_msl}`} data-distance-nm={distance}>
            {cell.direction_from !== null && <path className="wx-profile-wind-arrow"
              d="M0 -6 V6 M-3 3 L0 6 L3 3"
              transform={`translate(${horizontal} ${vertical}) rotate(${cell.direction_from})`} />}
            <text x={horizontal + (isLast ? -8 : 8)} y={vertical + 3} textAnchor={isLast ? "end" : "start"}>{label}</text>
          </g>;
        })}
        <g clipPath={output || wxDewPointPreviewEnabled ? `url(#${plotClipId})` : undefined}>
        {profile.lines.map((line, index) => {
          const first = line[0];
          if (!first) return null;
          return line.length === 1 ? <circle key={index} className="wx-profile-input-point"
            cx={x(first.distanceNm)} cy={y(first.altitudeFtMsl)} r="3">
            <title>VREP {first.altitudeFtMsl.toLocaleString("ja-JP")} {copy.altitudeUnit}</title>
          </circle> : <polyline key={index} className="wx-profile-line"
            points={line.map(point => `${x(point.distanceNm)},${y(point.altitudeFtMsl)}`).join(" ")}>
            <title>{first.altitudeFtMsl.toLocaleString("ja-JP")} {copy.altitudeUnit}</title>
          </polyline>;
        })}
        </g>
        {profile.kind === "calculated" && profile.markers.map(({ kind, point }, index) => {
          const cx = x(point.distanceNm), cy = y(point.altitudeFtMsl);
          if ((output || wxDewPointPreviewEnabled) && (cy < plot.top || cy > plot.bottom)) return null;
          const label = markerLabel(cx, cy);
          return <g key={`${kind}:${index}`}>
            <circle className="wx-profile-input-point" cx={cx} cy={cy} r="3" />
            {(Math.abs(label.x - cx) > 38 || label.y < plot.top) && <line x1={cx} y1={cy} x2={label.x}
              y2={label.y + 3} stroke="currentColor" strokeOpacity={0.36} strokeDasharray="2 3" />}
            <text className="wx-profile-marker" textAnchor="middle" x={label.x} y={label.y}>{kind}</text>
          </g>;
        })}
      </svg>
      </div>
      <div className="visually-hidden">
        <table>
          <caption>{copy.profileValues}</caption>
          <thead><tr><th scope="col">{copy.point}</th><th scope="col">{copy.distanceUnit}</th>
            <th scope="col">{copy.altitudeUnit}</th><th scope="col">{copy.transitTime}</th></tr></thead>
          <tbody>{values.map(({ label, distance, altitude, seconds }, index) => <tr key={index}>
            <th scope="row">{label}</th><td>{Number(distance.toFixed(1))}</td>
            <td>{altitude === null ? "—" : Math.round(altitude).toLocaleString("ja-JP")}</td>
            <td>{departure === null || seconds === null ? "—" : jst.format(departure + seconds * 1000)}</td>
          </tr>)}</tbody>
        </table>
        {settings && <table>
          <caption>{copy.ftd}</caption>
          <thead><tr><th scope="col">{copy.altitudeUnit}</th><th scope="col">{copy.windFrom}</th></tr></thead>
          <tbody>{windRows.map(({ altitude, label }) => <tr key={altitude}>
            <th scope="row">{altitude.toLocaleString("ja-JP")}</th><td>{label}</td>
          </tr>)}</tbody>
        </table>}
        {forecast && <table>
          <caption>{copy.forecastWind}</caption>
          <thead><tr><th scope="col">{copy.distanceUnit}</th><th scope="col">{copy.transitTime}</th>
            <th scope="col">{copy.altitudeUnit}</th><th scope="col">{copy.windFrom}</th></tr></thead>
          <tbody>{windSamples.map(cell => <tr key={`${cell.station}:${cell.altitude_ft_msl}`}>
            <th scope="row">{Number(windDistances[cell.station]?.toFixed(1))}</th>
            <td>{windStations?.[cell.station] ? jst.format(Date.parse(windStations[cell.station]!.time)) : "—"}</td>
            <td>{cell.altitude_ft_msl}</td>
            <td>{cell.speed_kt === null ? "欠測" : cell.direction_from === null ? copy.calm :
              `${Math.round(cell.direction_from)}° / ${Math.round(cell.speed_kt)} kt`}</td>
          </tr>)}</tbody>
        </table>}
      </div>
    </figure>}
  </section>;
}
