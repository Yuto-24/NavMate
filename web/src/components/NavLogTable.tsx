import { Button, ModeCheckbox, SegmentedControl, Input, Select } from "./ui";
import { type navLogVorSelection, resolveVorStations, retainVorStations, selectVorStation as updateVorSelection } from "../vorSelection";
import type { ComponentPropsWithoutRef, CSSProperties, Dispatch, ReactNode, SetStateAction } from "react";
import type { VorColumn } from "../applicationSession";
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Download, Plus, Trash2 } from "lucide-react";

import {
  formatVorRadialDistance,
  VOR_AUTO_SELECTION,
  VOR_DATASET_EFFECTIVE_CYCLE,
} from "../vorRadial";
import { draftFromSection } from "../navLogEditing";
import { roundHalfUp } from "../displayRounding";
import { exportNavLogPng } from "../navLogPng";
import { routeNodeName } from "../routePointDisplay";
import type { PlatformFile } from "../platform";
import type { PublicShare } from "../projectShare";
import { buildFuelPlanDisplay, snapshotFuelFields, type FuelPlanDisplay } from "../fuelPlanDisplay";
import type {
  NavLogEditDrafts,
  NavLogEditErrors,
  NavLogEditableField,
} from "../navLogEditing";
import type {
  AdoptedValue, AirportOption, AltitudeGuidance, CalculationOutcome, DestinationWindForecast,
  NavSection, Project, RjfmDepartureGuidance,
  FlightPhase,
  NavLogDisplayCell, NavLogDisplayRow, SectionResult,
} from "../types";
import { SeaCell, type SeaPeakSelection } from "./SeaCell";
import { seaCruiseCautions, seaCruiseIntervals, seaIntervalsByRow, seaOnlyRowsByParent } from "../seaDisplay";
import { SeaPanel } from "./SeaPanel";
import type { SeaPlan } from "../sea";
import { RjfmGuidancePanel } from "./RjfmGuidancePanel";

function adopted<T>(value: AdoptedValue<T>): T | null {
  return value.adopted_source === "MANUAL"
    ? value.manual_override
    : value.automatic_value;
}

interface FormattedValue {
  text: string;
  manual: boolean;
  unavailable: boolean;
}

type NumberFormatter = (value: number) => string;

function fixedQuantum(quantum: number, fractionDigits: number): NumberFormatter {
  return (value) => roundHalfUp(value, quantum).toFixed(fractionDigits);
}

const integer = fixedQuantum(1, 0);
const TIME_COLUMN_WIDTH = 36;
const NAV_LOG_COLUMN_WIDTHS_PX = {
  vor: 90,
  from: 110,
  to: 110,
  sea: 80,
  pa: 70,
  toat: 60,
  cas: 60,
  tas: 60,
  tc: 45,
  variation: 45,
  mc: 45,
  wind: 120,
  wca: 45,
  mh: 45,
  distance: 90,
  gs: 45,
  ete: 90,
  eto: TIME_COLUMN_WIDTH,
  ato: TIME_COLUMN_WIDTH,
  ate: TIME_COLUMN_WIDTH,
  fuel: 90,
  cut: 65,
} as const;
const { vor: VOR_COLUMN_WIDTH_PX, ...baseColumns } = NAV_LOG_COLUMN_WIDTHS_PX;
const BASE_NAV_LOG_WIDTH_PX = Object.values(baseColumns).reduce((total, width) => total + width, 0);
const BASE_NAV_LOG_COLUMN_COUNT = Object.keys(baseColumns).length;

function numberValue(
  value: AdoptedValue<number>,
  formatter: NumberFormatter = integer,
): FormattedValue {
  const selected = adopted(value);
  return {
    text: selected === null ? "未取得" : formatter(selected),
    manual: value.adopted_source === "MANUAL",
    unavailable: selected === null,
  };
}

function BufferedNumberInput({
  committed, startValue, onCommit, ...props
}: Omit<ComponentPropsWithoutRef<"input">, "value" | "onChange" | "type"> & {
  committed: string;
  startValue: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const initial = useRef("");
  return <Input density="table"
    {...props}
    type="number"
    value={draft ?? committed}
    onFocus={event => {
      initial.current = /^-?\d+(?:\.\d+)?$/.test(startValue) ? startValue : "";
      flushSync(() => setDraft(initial.current));
      event.currentTarget.select();
    }}
    onChange={event => setDraft(event.currentTarget.value)}
    onBlur={event => {
      const value = event.currentTarget.value;
      if (value !== initial.current) onCommit(value);
      setDraft(null);
    }}
    onKeyDown={event => {
      if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.currentTarget.blur();
      }
    }}
  />;
}

function EditableNumberCell({
  value,
  draftValue,
  field,
  label,
  error,
  onChange,
  min,
  max,
  step,
  formatter = integer,
  displayPlaceholder,
  projectedValue,
  pending = false,
  required = false,
}: {
  value: AdoptedValue<number>;
  draftValue: string;
  field: NavLogEditableField;
  label: string;
  error?: string;
  onChange: (field: NavLogEditableField, value: string) => void;
  min: number;
  max: number;
  step: number;
  formatter?: NumberFormatter;
  displayPlaceholder?: string;
  projectedValue?: string;
  pending?: boolean;
  required?: boolean;
}) {
  const formatted = numberValue(value, formatter);
  return (
    <td
      className={`nav-log-editable-cell ${error ? "nav-log-invalid-cell" : ""}`}
      data-display-text={displayPlaceholder ?? formatted.text}
    >
      <BufferedNumberInput
        className="nav-log-number-input"
        min={min}
        max={max}
        step={step}
        required={required}
        aria-label={label}
        aria-invalid={Boolean(error)}
        title={error ?? (required ? "この値は必須です。" : "空欄にすると自動値へ戻ります。")}
        committed={!pending && draftValue && projectedValue !== undefined ? projectedValue : draftValue}
        startValue={pending ? draftValue : projectedValue ?? (draftValue || displayPlaceholder || formatted.text)}
        placeholder={pending ? "" : displayPlaceholder ?? formatted.text}
        onCommit={value => onChange(field, value)}
      />
      {error && <small className="nav-log-field-error">要確認</small>}
      {!error && !required && draftValue.trim() && <small>手入力</small>}
    </td>
  );
}

function EditableWindCell({
  direction,
  speed,
  directionValue,
  speedValue,
  directionPending,
  speedPending,
  label,
  errors,
  displayText,
  roundingMode,
  onChange,
}: {
  direction: AdoptedValue<number>;
  speed: AdoptedValue<number>;
  directionValue: string;
  speedValue: string;
  directionPending: boolean;
  speedPending: boolean;
  label: string;
  errors: Partial<Record<NavLogEditableField, string>>;
  displayText?: string;
  roundingMode?: boolean;
  onChange: (field: NavLogEditableField, value: string) => void;
}) {
  const invalid = Boolean(errors.windDirection || errors.windSpeed);
  const automaticDirection = adopted(direction);
  const automaticSpeed = adopted(speed);
  const [displayDirection, displaySpeed] = displayText?.includes("/")
    ? displayText.split("/", 2)
    : [undefined, displayText === "CALM" ? "0" : undefined];
  const directionPlaceholder = displayDirection ?? (
    automaticDirection === null
      ? "DIR"
      : integer(((automaticDirection % 360) + 360) % 360).padStart(3, "0")
  );
  const speedPlaceholder = displaySpeed ?? (
    automaticSpeed === null ? "kt" : integer(automaticSpeed)
  );
  return (
    <td
      className={`nav-log-editable-cell ${invalid ? "nav-log-invalid-cell" : ""}`}
      data-display-text={displayText ?? ""}
    >
      <div className="nav-log-wind-editor">
        <div className="nav-log-wind-inputs">
          <BufferedNumberInput
            className="nav-log-number-input"
            min="1"
            max="360"
            step="1"
            aria-label={`${label} 手動風向`}
            aria-invalid={Boolean(errors.windDirection)}
            title={errors.windDirection ?? "空欄にすると自動値へ戻ります。"}
            committed={roundingMode && directionValue && !directionPending ? directionPlaceholder : directionValue}
            startValue={!directionPending && (roundingMode || !directionValue)
              ? directionPlaceholder === "000" ? "360" : directionPlaceholder : directionValue}
            placeholder={directionPending ? "" : directionPlaceholder}
            onCommit={value => onChange("windDirection", value)}
          />
          <span>/</span>
          <BufferedNumberInput
            className="nav-log-number-input"
            min="0"
            max="200"
            step="1"
            aria-label={`${label} 手動風速`}
            aria-invalid={Boolean(errors.windSpeed)}
            title={errors.windSpeed ?? "空欄にすると自動値へ戻ります。"}
            committed={roundingMode && speedValue && !speedPending ? speedPlaceholder : speedValue}
            startValue={speedPending ? speedValue : roundingMode ? (Number.isFinite(Number(speedPlaceholder))
              ? integer(Number(speedPlaceholder)) : "") : speedValue || speedPlaceholder}
            placeholder={speedPending ? "" : speedPlaceholder}
            onCommit={value => onChange("windSpeed", value)}
          />
        </div>
      </div>
      {invalid && <small className="nav-log-field-error">風向・風速を確認</small>}
      {!invalid && (directionValue.trim() || speedValue.trim()) && <small>手入力</small>}
    </td>
  );
}

function FuelTime({ minutes }: { minutes?: number | null }) {
  if (minutes == null) return <div className="fuel-time" />;
  const sign = minutes < 0 ? "-" : "";
  const absoluteMinutes = Math.abs(minutes);
  const hours = Math.floor(absoluteMinutes / 60);
  const remaining = absoluteMinutes % 60;
  return (
    <div className="fuel-time">
      <span>{sign}{hours}</span>
      <span>:</span>
      <span>{remaining.toString().padStart(2, "0")}</span>
    </div>
  );
}

function FuelAmount({ amount }: { amount?: number | null }) {
  if (amount === undefined) return null;
  return (
    <div className="fuel-amount">
      <span>{amount === null ? "" : amount.toFixed(1)}</span>
      <span>G</span>
    </div>
  );
}

function noticeText(outcome: CalculationOutcome, code: string) {
  return outcome.issues.find(issue => issue.code === code)?.message.replace(/^Caution\s+/, "");
}

function FuelPlanTable({ display, shortage }: { display: Partial<FuelPlanDisplay>; shortage?: string }) {
  const bofRows = [
    ["CLIMB", display.climbMinutes, display.climbGal],
    ["CRUISE", display.cruiseMinutes, display.cruiseGal],
    ["DESCENT", display.descentMinutes, display.descentGal],
    ["TGL", display.tglMinutes, display.tglGal],
    ["ADDITIONAL", display.additionalMinutes, display.additionalGal],
  ] as const;
  return (
    <section className="fuel-plan-section" aria-labelledby="fuel-plan-title">
      <div className="fuel-plan-heading">
        <h3 id="fuel-plan-title">TIME / FUEL PLAN</h3>
        {shortage && <span className="fuel-shortage" role="status">{shortage}</span>}
      </div>
      <table className="fuel-plan-table">
        <colgroup><col /><col /><col /><col /><col /></colgroup>
        <thead><tr><th colSpan={3} /><th>TIME</th><th>FUEL</th></tr></thead>
        <tbody>
          <tr>
            <td className="fuel-gray" />
            <td colSpan={2} className="fuel-strong">TAXI・RUN UP</td>
            <td><FuelTime minutes={display.taxiRunupMinutes} /></td>
            <td><FuelAmount amount={display.taxiRunupGal} /></td>
          </tr>
          {bofRows.map(([label, minutes, amount], index) => (
            <tr key={label}>
              {index === 0 && <td rowSpan={6} className="fuel-gray" />}
              {index === 0 && (
                <td rowSpan={5} className="fuel-bof">
                  BOF<br /><small>{display.bofGal == null ? "" : `${display.bofGal.toFixed(1)} G`}</small>
                </td>
              )}
              <td className="fuel-phase">{label}</td>
              <td><FuelTime minutes={minutes} /></td>
              <td><FuelAmount amount={amount} /></td>
            </tr>
          ))}
          <tr className="fuel-reserve-row">
            <td colSpan={2} className="fuel-strong">RESERVE</td>
            <td><FuelTime minutes={display.reserveMinutes} /></td>
            <td><FuelAmount amount={display.reserveGal} /></td>
          </tr>
          <tr className="fuel-min-row">
            <td colSpan={3} className="fuel-gray fuel-strong">MIN REQUIRED</td>
            <td className="fuel-gray"><FuelTime minutes={display.minRequiredMinutes} /></td>
            <td className="fuel-gray"><FuelAmount amount={display.minRequiredGal} /></td>
          </tr>
          <tr className="fuel-extra-row">
            <td colSpan={3} className="fuel-strong">EXTRA</td>
            <td><FuelTime minutes={display.extraMinutes} /></td>
            <td><FuelAmount amount={display.extraGal} /></td>
          </tr>
          <tr>
            <td colSpan={3} className="fuel-strong">TOTAL</td>
            <td><FuelTime minutes={display.totalMinutes} /></td>
            <td><FuelAmount amount={display.totalGal} /></td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}

function displayCellClass(cell: NavLogDisplayCell): string {
  return [
    "derived-readonly-cell",
    `display-${cell.state.toLowerCase().replaceAll("_", "-")}`,
    cell.state === "UNAVAILABLE" ? "unavailable-value" : "",
    cell.manual ? "manual-value" : "",
  ].filter(Boolean).join(" ");
}

export function DisplayCell({
  cell,
  extraClass = "",
  paired = false,
  omitIntegralDecimal = false,
}: {
  cell: NavLogDisplayCell;
  extraClass?: string;
  paired?: boolean;
  omitIntegralDecimal?: boolean;
}) {
  const text = omitIntegralDecimal
    ? (cell.text ?? "").replace(/\.0(?=\s*(?:\/|$))/g, "")
    : cell.text ?? "";
  const values = text.split(" / ");
  const alignPair = paired && /^-?\d+(?:\.\d+)?$/.test(values[0]!);
  return (
    <td
      className={`${displayCellClass(cell)} ${extraClass}`.trim()}
      title={cell.reason_code ?? "計算結果から生成した表示専用セルです。"}
      data-display-text={text}
      data-cell-state={cell.state}
    >
      {alignPair ? (
        <span className="nav-log-pair">
          <span className="nav-log-zone-value">{values[0]}</span>
          <span>{values.length > 1 ? " / " : ""}</span>
          <span>{values[1] ?? ""}</span>
        </span>
      ) : text}
      {cell.manual && <small>手入力</small>}
    </td>
  );
}

function isVisibleCell(cell: NavLogDisplayCell): boolean {
  return cell.state === "DISPLAY_VALUE" || cell.state === "UNAVAILABLE";
}

function DisplayResultCells({
  inputLabel,
  roundingMode,
  row,
  source,
  inputSection,
  windInputSection,
  altitudeFixed,
  drafts,
  editErrors,
  onEdit,
}: {
  roundingMode: boolean;
  inputLabel: string;
  row: NavLogDisplayRow;
  source?: SectionResult;
  inputSection?: NavSection;
  windInputSection?: NavSection;
  altitudeFixed: boolean;
  drafts: NavLogEditDrafts;
  editErrors: NavLogEditErrors;
  onEdit: (
    sectionId: string,
    phase: FlightPhase,
    field: NavLogEditableField,
    value: string,
  ) => void;
}) {
  const editable = source !== undefined && inputSection !== undefined && row.phase !== null;
  // The outcome still describes the previous inputs while an edit is recalculating.
  const applied = inputSection && draftFromSection(inputSection);
  const draft = inputSection && (drafts[inputSection.id] ?? applied);
  const errors = inputSection === undefined ? {} : editErrors[inputSection.id] ?? {};
  const appliedWind = windInputSection === inputSection ? applied : windInputSection && draftFromSection(windInputSection);
  const windDraft = windInputSection && (drafts[windInputSection.id] ?? appliedWind);
  const windErrors = windInputSection === undefined
    ? {}
    : editErrors[windInputSection.id] ?? {};
  const isVisualArrival = row.phase === "VISUAL_ARRIVAL";
  const windEditable = source !== undefined
    && windInputSection !== undefined
    && row.phase !== null;
  const altitudeEditable = editable
    && !altitudeFixed
    && row.phase === "CRUISE"
    && row.pa_display_kind === "NUMERIC"
    && isVisibleCell(row.pa);
  const change = (field: NavLogEditableField, value: string) => {
    if (inputSection !== undefined && row.phase !== null) {
      onEdit(inputSection.id, row.phase, field, value);
    }
  };
  const changeWind = (field: NavLogEditableField, value: string) => {
    if (windInputSection !== undefined && row.phase !== null) {
      onEdit(windInputSection.id, row.phase, field, value);
    }
  };
  return (
    <ResultCells row={row}
      pa={!altitudeEditable || source === undefined || draft === undefined ? null : (
        <EditableNumberCell
          value={source.planned_altitude_ft_msl}
          draftValue={draft.plannedAltitude}
          field="plannedAltitude"
          label={`${inputLabel} 計画高度`}
          error={errors.plannedAltitude}
          min={100}
          max={25_000}
          step={100}
          displayPlaceholder={row.pa.text ?? undefined}
          required
          onChange={change}
        />
      )}
      toat={editable && source !== undefined && draft !== undefined && isVisibleCell(row.toat) && !(
        row.row_type === "PHYSICAL_LEG_SUMMARY" && source.phase === "CLIMB"
      ) ? (
        <EditableNumberCell
          value={source.temperature_c}
          draftValue={draft.temperatureByPhase[row.phase!] ?? ""}
          field="temperature"
          label={`${inputLabel} 手動気温`}
          error={errors.temperature}
          min={-80}
          max={60}
          step={roundingMode ? 1 : 0.1}
          displayPlaceholder={row.toat.text ?? undefined}
          projectedValue={roundingMode ? row.toat.text ?? undefined : undefined}
          pending={(draft.temperatureByPhase[row.phase!] ?? "") !== (applied?.temperatureByPhase[row.phase!] ?? "")}
          onChange={change}
        />
      ) : null}
      tas={isVisualArrival || !editable || source === undefined || draft === undefined || !isVisibleCell(row.tas) ? null : (
        <EditableNumberCell
          value={source.tas_kt}
          draftValue={draft.tasByPhase[row.phase ?? source.phase] ?? ""}
          field="tas"
          label={`${inputLabel} 手動TAS`}
          error={errors.tas}
          min={1}
          max={300}
          step={1}
          displayPlaceholder={row.tas.text ?? undefined}
          onChange={change}
        />
      )}
      wind={isVisualArrival || !windEditable || source === undefined || windDraft === undefined || !isVisibleCell(row.wind) ? null : (
        <EditableWindCell
          roundingMode={roundingMode}
          direction={source.wind_direction_deg_from}
          speed={source.wind_speed_kt}
          directionValue={windDraft.windDirectionByPhase[row.phase!] ?? ""}
          speedValue={windDraft.windSpeedByPhase[row.phase!] ?? ""}
          directionPending={(windDraft.windDirectionByPhase[row.phase!] ?? "") !== (appliedWind?.windDirectionByPhase[row.phase!] ?? "")}
          speedPending={(windDraft.windSpeedByPhase[row.phase!] ?? "") !== (appliedWind?.windSpeedByPhase[row.phase!] ?? "")}
          label={inputLabel}
          errors={windErrors}
          displayText={row.wind.text ?? undefined}
          onChange={changeWind}
        />
      )}
    />
  );
}

function ResultCells({ row, pa, toat, tas, wind }: {
  row: NavLogDisplayRow;
  pa?: ReactNode;
  toat?: ReactNode;
  tas?: ReactNode;
  wind?: ReactNode;
}) {
  return (
    <>
      {pa ?? <DisplayCell cell={row.pa} />}
      {toat ?? <DisplayCell cell={row.toat} />}
      <DisplayCell cell={row.cas} />
      {tas ?? <DisplayCell cell={row.tas} />}
      <DisplayCell cell={row.tc} />
      <DisplayCell cell={row.variation} />
      <DisplayCell cell={row.mc} />
      {wind ?? <DisplayCell cell={row.wind} />}
      <DisplayCell cell={row.wca} />
      <DisplayCell cell={row.mh} />
      <DisplayCell cell={row.distance} paired omitIntegralDecimal />
      <DisplayCell cell={row.gs} />
      <DisplayCell cell={row.ete} paired omitIntegralDecimal />
      <DisplayCell cell={row.eto} extraClass="manual-entry-cell" />
      <DisplayCell cell={row.ato} extraClass="manual-entry-cell" />
      <DisplayCell cell={row.ate} extraClass="manual-entry-cell" />
      <DisplayCell cell={row.fuel} paired />
      <td className="derived-readonly-cell nav-log-cut-cell">
        {row.row_type === "PHYSICAL_LEG_SUMMARY"
          ? (Number.isInteger(row.thirty_degree_cut_seconds) && (row.thirty_degree_cut_seconds ?? -1) >= 0
            ? row.thirty_degree_cut_seconds : "—")
          : ""}
      </td>
    </>
  );
}

function formatJst(value: string): string {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

const destinationWindUnavailableLabels: Record<string, string> = {
  "TAF_FETCH_FAILED": "取得失敗（通信・応答エラー）",
  "TAF_FETCH_TIMEOUT": "取得失敗（タイムアウト）",
  "TAF_FETCH_CAPACITY_UNAVAILABLE": "取得できません（混雑中）",
  "TAF_PROXY_NOT_CONFIGURED": "取得先が未設定です",
  "TAF_UNAVAILABLE": "対象空港のTAFがありません",
  "TAF_TIME_OUT_OF_RANGE": "到着予定時刻の予報を確認できません",
  "TAF_WIND_UNAVAILABLE": "風の予報を確認できません",
  "DESTINATION_ICAO_INVALID": "空港識別符号を確認してください"
};

function DestinationWindSummary({
  forecast,
}: {
  forecast: DestinationWindForecast | null;
}) {
  if (forecast === null || forecast.reason_code === "TAF_PENDING") return null;
  const available =
    forecast.availability === "AVAILABLE" && forecast.wind_speed_kt !== null;
  const wind =
    !available
      ? (destinationWindUnavailableLabels[forecast.reason_code ?? ""] ?? "風の予報を利用できません")
      : forecast.wind_speed_kt === 0
        ? "CALM"
        : `${
            forecast.variable_direction
              ? "VRB"
              : String(forecast.wind_direction_deg_from ?? 0).padStart(3, "0")
          }/${forecast.wind_speed_kt}${
            forecast.wind_gust_kt === null ? "" : `G${forecast.wind_gust_kt}`
          } kt`;
  return (
    <section className="destination-wind-summary" aria-label="目的地空港の風予報">
      <strong>目的地風: {wind}</strong>
      <span>{forecast.airport_icao}</span>
      {forecast.valid_time_utc && (
        <span>到着予定 {formatJst(forecast.valid_time_utc)} JST</span>
      )}
      {available && forecast.forecast_change && (
        <span>区分: {forecast.forecast_change}</span>
      )}
      {forecast.raw_taf && (
        <details>
          <summary>TAF原文</summary>
          <code>{forecast.raw_taf}</code>
        </details>
      )}
    </section>
  );
}

export function NavLogTotals({ summary }: Pick<CalculationOutcome, "summary">) {
  return (
    <dl className="nav-log-summary-totals">
      <div>
        <dt>TTL DIST</dt>
        <dd>{summary?.distance.text ? `${summary.distance.text} NM` : "未取得"}</dd>
      </div>
      <div>
        <dt>TTL TIME</dt>
        <dd>{summary?.time.text ?? "未取得"}</dd>
      </div>
    </dl>
  );
}

type LogSnapshot = PublicShare["calculation"];

function NavLogSummary({ outcome, destinationWind }: {
  outcome: LogSnapshot;
  destinationWind?: DestinationWindForecast | null;
}) {
  return (
    <div className="nav-log-summary">
      <NavLogTotals summary={outcome.summary} />
      {(destinationWind !== undefined || outcome.selected_forecast_run_id) && <div className="nav-log-weather">
        <span aria-label="使用Forecast">
          {outcome.selected_forecast_run_id === "ftd-fixed-v1" ? "FTD固定気象" : (
            <>Forecast: {outcome.selected_forecast_model ?? "未選択"} / Run: {outcome.selected_forecast_run_id ?? "未選択"}</>
          )}
        </span>
        {destinationWind !== undefined && <DestinationWindSummary forecast={destinationWind} />}
      </div>}
    </div>
  );
}

function snapshotShortage(extra: number | null) {
  if (extra == null || extra >= 0) return undefined;
  const amount = extra > -0.05 ? "< 0.1" : roundHalfUp(-extra, 0.1).toFixed(1);
  return `燃料不足 ${amount} gal`;
}

export function ReadOnlyNavLog({ outcome, endpointName }: {
  outcome: LogSnapshot;
  endpointName: (id: string | null, label: string) => string;
}) {
  return (
    <section className="nav-log-section" aria-labelledby="nav-log-title">
      <h2 id="nav-log-title" className="visually-hidden">NAV LOG</h2>
      <header className="nav-log-heading">
        <div className="nav-log-toolbar" />
        <NavLogSummary outcome={outcome} />
      </header>
      <NavLogGrid displayRows={outcome.display_rows} endpointName={endpointName} />
      <div className="nav-log-footer">
        <FuelPlanTable display={snapshotFuelFields(outcome)}
          shortage={snapshotShortage(outcome.fuel_plan.extra_gal)} />
      </div>
    </section>
  );
}

export function NavLogTable({
  sea, seaDisabled = true, seaPending = new Set<string>(), seaMessage, onSeaAcquire, peakSelection,
  roundingMode = true, roundingDisabled = true, onRoundingChange,
  radReciprocal = true, onRadReciprocalChange, exportDisabled = true, onReturn, savePng, onExportMessage, kmlExport, kmlNotice, wbAction, wxResult,
  airports, endpointName, vorSelection, vorColumns: optionalColumns, setVorColumns,
  outcome,
  destinationWind,
  altitudeGuidance,
  rjfmGuidance,
  project,
  drafts,
  editErrors,
  editStatus,
  onEdit,
}: {
  airports: readonly AirportOption[];
  endpointName: (id: string | null, label: string) => string;
  sea?: SeaPlan | null;
  seaDisabled?: boolean;
  seaPending?: ReadonlySet<string>;
  seaMessage?: string;
  peakSelection?: SeaPeakSelection;
  onSeaAcquire?: () => Promise<void>;
  roundingMode?: boolean;
  radReciprocal?: boolean;
  onRadReciprocalChange?: (enabled: boolean) => void;
  exportDisabled?: boolean;
  onReturn?: () => void;
  savePng?: (file: PlatformFile) => Promise<void>;
  onExportMessage?: (message: string, kind: "success" | "error") => void;
  kmlExport?: ReactNode;
  kmlNotice?: ReactNode;
  wbAction?: ReactNode;
  wxResult?: (intervals: SeaPlan["intervals"]) => ReactNode;
  roundingDisabled?: boolean;
  onRoundingChange?: (enabled: boolean) => void;
  vorSelection: ReturnType<typeof navLogVorSelection>;
  vorColumns: VorColumn[];
  setVorColumns: Dispatch<SetStateAction<VorColumn[]>>;
  outcome: CalculationOutcome;
  destinationWind: DestinationWindForecast | null;
  altitudeGuidance: AltitudeGuidance;
  rjfmGuidance: RjfmDepartureGuidance | null;
  project: Project;
  drafts: NavLogEditDrafts;
  editErrors: NavLogEditErrors;
  editStatus: { kind: "idle" | "pending" | "saving" | "saved" | "error"; message: string };
  onEdit: (
    sectionId: string,
    phase: FlightPhase,
    field: NavLogEditableField,
    value: string,
  ) => void;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const [exporting, setExporting] = useState(false);
  const exportPng = async () => {
    if (!sectionRef.current || !savePng || exporting || exportDisabled) return;
    setExporting(true);
    try {
      const nodes = [...project.route_nodes].sort((a, b) => a.sequence - b.sequence);
      const icao = (id: string) => airports.find(airport => airport.id === id)?.icao;
      await savePng(await exportNavLogPng(sectionRef.current, {
        route: nodes.slice(1, -1).map(routeNodeName),
        flightDate: project.flight_date,
        departure: icao(project.departure_airport_id) ?? nodes[0]!.name,
        destination: icao(project.destination_airport_id) ?? nodes[nodes.length - 1]!.name,
      }));
      onExportMessage?.("PNGのダウンロードを開始しました。", "success");
    } catch {
      onExportMessage?.("PNGを保存できませんでした。もう一度お試しください。", "error");
    } finally {
      setExporting(false);
    }
  };
  const displayRows: NavLogDisplayRow[] = outcome.display_rows;
  const visibleSea = sea ? { ...sea, intervals: seaCruiseIntervals(sea.intervals,
    project.sections, project.route_nodes, outcome.sections) } : null;
  const variationNotice = noticeText(outcome, "VARIATION_DATE_OUT_OF_RANGE");
  const seaCautions = sea ? seaCruiseCautions(sea.intervals,
    project.sections, project.route_nodes, outcome.sections) : [];
  const seaByRow = seaIntervalsByRow(displayRows, visibleSea?.intervals ?? []);
  const seaOnlyByParent = seaOnlyRowsByParent(displayRows, visibleSea?.intervals ?? []);
  const { fixedStations, orderedVorStations, automaticCandidates, vorSelectionKey, selectedVorStations } = vorSelection;
  const vorColumns = [...optionalColumns, ...fixedStations.map(station => ({ id: station.identifier }))];
  const addVorColumn = () => {
    setVorColumns((current) => [
      {
        id: current.reduce((maxId, column) => Math.max(maxId, column.id), -1) + 1,
        stationIdentifier: "",
      },
      ...retainVorStations(current, automaticCandidates, vorSelectionKey),
    ]);
  };
  const removeVorColumn = (columnId: number) => {
    setVorColumns((current) => (
      retainVorStations(current, automaticCandidates, vorSelectionKey).filter((column) => column.id !== columnId)
    ));
  };
  const selectVorStation = (columnId: number, stationIdentifier: string) => {
    setVorColumns((current) => updateVorSelection(
      current, columnId, stationIdentifier === VOR_AUTO_SELECTION ? null : stationIdentifier,
      automaticCandidates, vorSelectionKey,
    ));
  };

  const inputSections = new Map(project.sections.map((section) => [section.id, section]));
  const altitudeGuidanceBySection = new Map(
    altitudeGuidance.sections.map((guidance) => [guidance.sectionId, guidance]),
  );
  const sourceResults = new Map(
    outcome.sections.map((section) => [section.sequence, section]),
  );
  const profile = wxResult?.(visibleSea?.intervals ?? []);
  const actions = (
    <div className="navlog-export-actions nav-log-download-actions">
      {wbAction}
      <Button variant="secondary" size="large" disabled={!onReturn || exporting} onClick={onReturn}>復路を作成</Button>
      <div className="nav-log-file-actions">
        <Button variant="primary" size="large" disabled={exportDisabled || exporting || !savePng}
          onClick={() => void exportPng()}>{exporting ? "PNGを作成中…" : "PNG"}<Download aria-hidden="true" size={20} /></Button>
        {kmlExport}
      </div>
      {kmlNotice}
    </div>
  );
  return (
    <section ref={sectionRef} className="nav-log-section" aria-labelledby="nav-log-title">
      <h2 id="nav-log-title" className="visually-hidden">NAV LOG</h2>
      <header className="nav-log-heading">
        <div className="nav-log-toolbar">
          <div className="nav-log-column-actions">
            <Button
              variant="secondary" className="nav-log-add-column-button" aria-label="VOR/DME列を追加"
              onClick={addVorColumn}
            >
              <Plus aria-hidden="true" size={15} />
              <span>VOR/DME<span className="toolbar-long-label">列を追加</span></span>
            </Button>
            <ModeCheckbox className="nav-log-rad-control" aria-label="RAD反方位"
              checked={radReciprocal} disabled={exporting}
              onChange={event => onRadReciprocalChange?.(event.target.checked)}>
              <span className="toolbar-long-label">RAD</span>反方位
            </ModeCheckbox>
          </div>
          <SegmentedControl className="nav-log-rounding-control nav-log-rounding-options" label="四捨五入モード" name="nav-log-rounding-mode"
            options={[{ value: false, label: "通常" }, { value: true, label: "四捨五入" }]}
            value={roundingMode} disabled={roundingDisabled} onChange={enabled => onRoundingChange?.(enabled)} />
        </div>
        <NavLogSummary outcome={outcome} destinationWind={destinationWind} />
      </header>
      {outcome.forecast_provenance?.fallback === true && (
        <p className="forecast-fallback" role="note" aria-label="Forecast切替理由">
          GSM日本域を使用しています。MSMでは今回の経路・時刻・高度に必要な予報範囲を満たせないため、
          NAV LOG全体をGSMで計算しました。
          {Array.isArray(outcome.forecast_provenance.coverage_reason_codes) && (
            <span> 理由: {outcome.forecast_provenance.coverage_reason_codes.map((code: string) => (
              ({
                ALTITUDE_OUTSIDE_HGT_RANGE: "必要高度が予報の高度範囲外",
                OUTSIDE_DOMAIN: "経路が予報の対象領域外",
                NO_SPEC_COMPATIBLE_RUN: "必要時刻全体を覆うRunがない",
                UNSUPPORTED_VARIABLE: "必要な気象要素が対象外",
                PRESSURE_LEVEL_UNSUPPORTED: "必要な気圧面が対象外",
              } as Record<string, string>)[code] ?? code
            )).join("、")}</span>
          )}
        </p>
      )}
      <div className="nav-log-edit-guide" id="nav-log-edit-guide">
        <span className={`nav-log-edit-status nav-log-edit-status-${editStatus.kind}`} role="status" aria-live="polite">
          {editStatus.message}
        </span>
      </div>
      <NavLogGrid displayRows={displayRows} endpointName={endpointName} sea={sea}
        vorColumns={vorColumns}
        vorHeaders={<>
          {optionalColumns.map((column, index, vorColumns) => (
            <th className="vor-reference-header" key={column.id}
              data-png-text={selectedVorStations[index] ? `VOR/DME ${selectedVorStations[index]!.identifier} ${selectedVorStations[index]!.name}` : ""}>
              <div className="vor-reference-heading">
                <label htmlFor={`nav-log-vor-station-${column.id}`}>
                  {vorColumns.length === 1 ? "VOR/DME" : `VOR/DME ${index + 1}`}
                </label>
                <button
                  className="vor-column-remove-button"
                  type="button"
                  aria-label={`VOR/DME ${index + 1}列目を削除`}
                  title="このVOR/DME列を削除"
                  onClick={() => removeVorColumn(column.id)}
                >
                  <Trash2 aria-hidden="true" size={12} />
                </button>
              </div>
              <Select density="table"
                id={`nav-log-vor-station-${column.id}`}
                aria-label={index === 0 ? "VOR基準局" : `VOR基準局 ${index + 1}`}
                title={`AIP ${selectedVorStations[index]?.effective_cycle ?? VOR_DATASET_EFFECTIVE_CYCLE} / ${radReciprocal ? "RAD反方位" : "局からTOへのRAD"}・距離`}
                value={column.stationIdentifier === null ? VOR_AUTO_SELECTION : selectedVorStations[index]?.identifier ?? ""}
                onChange={(event) => selectVorStation(column.id, event.target.value)}
              >
                <option value="">局を選択</option>
                <option value={VOR_AUTO_SELECTION}>
                  {`自動 ${resolveVorStations(
                    updateVorSelection(vorColumns, column.id, null, automaticCandidates, vorSelectionKey),
                    automaticCandidates, vorSelectionKey,
                  )[index]?.identifier ?? "未選択"}`}
                </option>
                {orderedVorStations.filter((station) => (
                  selectedVorStations[index]?.identifier === station.identifier
                  || !selectedVorStations.some((selected, selectedIndex) => (
                    selectedIndex !== index && selected?.identifier === station.identifier
                  ))
                )).map((station) => (
                  <option key={station.identifier} value={station.identifier}>
                    {`${station.identifier} — ${station.name} (${station.type})`}
                  </option>
                ))}
              </Select>
            </th>
          ))}
          {fixedStations.map(station => (
            <th key={station.identifier} className="vor-reference-header"
              data-png-text={`VOR/DME ${station.identifier} ${station.name}`}>
              VOR/DME<br />{station.identifier} {station.name}
            </th>
          ))}
        </>}
        renderRow={(row, fromName, toName) => {
          const source = row.source_result_sequence === null
            ? undefined
            : sourceResults.get(row.source_result_sequence);
          const inputSection = row.section_id === null
            ? undefined
            : inputSections.get(row.section_id);
          const windInputSection = row.wind_source_section_id === null
            ? inputSection
            : inputSections.get(row.wind_source_section_id);
          const seaInterval = seaOnlyByParent.has(row.sequence) ? undefined : seaByRow.get(row.sequence);
          const hideVorReference = row.row_type === "CALCULATION_ZONE"
            && row.to_node_id === null
            && row.to_name.split(" / ").some(marker => marker === "RCA" || marker === "EOC");
          return {
            vor: selectedVorStations.map((station, index) => {
              const vorReference = hideVorReference ? "" : station === null
                ? "—"
                : formatVorRadialDistance(
                    station,
                    row.to_latitude_deg,
                    row.to_longitude_deg,
                    roundingMode,
                    radReciprocal,
                  );
              return (
                <td
                  className="vor-reference-cell derived-readonly-cell"
                  key={vorColumns[index]!.id}
                  title={station == null
                    ? "VOR/DME基準局を選択してください。"
                    : `${station.identifier} ${radReciprocal ? "RAD反方位" : "局からTOへのRAD"} / 距離（表示専用セル）`}
                  data-display-text={vorReference}
                  data-vor-column={index + 1}
                >
                  {vorReference}
                </td>
              );
            }),
            cells: <>
              <SeaCell selection={peakSelection} interval={seaInterval} loading={seaInterval && seaPending.has(seaInterval.key)} />
              <DisplayResultCells
                inputLabel={source
                  ? `${endpointName(source.from_node_id, source.from_name)}→${endpointName(source.to_node_id, source.to_name)}`
                  : `${fromName}→${toName}`}
                roundingMode={roundingMode}
                row={row}
                source={source}
                inputSection={inputSection}
                windInputSection={windInputSection}
                altitudeFixed={
                  inputSection !== undefined
                  && altitudeGuidanceBySection.get(inputSection.id)?.inputMode !== undefined
                  && altitudeGuidanceBySection.get(inputSection.id)?.inputMode !== "EDITABLE"
                }
                drafts={drafts}
                editErrors={editErrors}
                onEdit={onEdit}
              />
            </>,
            extra: seaOnlyByParent.get(row.sequence)?.map(interval => (
              <tr className="nav-leg-detail-row" key={interval.key} data-sea-only="true">
                {vorColumns.map(column => <td key={column.id} />)}
                <td className="route-name-cell route-from-cell" />
                <td className="route-name-cell route-to-cell" data-display-text={interval.to_name}>{interval.to_name}</td>
                <SeaCell selection={peakSelection} interval={interval} loading={seaPending.has(interval.key)} />
                {Array.from({ length: BASE_NAV_LOG_COLUMN_COUNT - 3 }, (_, index) => <td key={index} />)}
              </tr>
            )),
          };
        }}
      />
      {onSeaAcquire && visibleSea?.intervals.some(interval => interval.reference && interval.automatic_ft !== null) &&
        <p className="sea-reference-note">* 地形データに一部欠損がある参考値です。実際のSEAは表示値より高い可能性があります。</p>}
      {variationNotice && <p className="variation-notice" role="status">{variationNotice}</p>}
      <div className="nav-log-footer">
        {seaCautions.length > 0 && (
          <aside className="sea-caution-panel" role="status" aria-labelledby="sea-caution-title">
            <strong id="sea-caution-title">巡航高度が自動SEA未満</strong>
            {seaCautions.map(({ interval, altitude }) => <p className="sea-caution" key={interval.key}>
              <span>{interval.from_name} → {interval.to_name}</span>{" "}
              <span>巡航 {altitude} ft &lt; SEA {interval.automatic_ft} ft</span>
            </p>)}
          </aside>
        )}
        <FuelPlanTable display={buildFuelPlanDisplay(outcome)} shortage={noticeText(outcome, "INSUFFICIENT_FUEL")} />
        {!wbAction && profile}
        <div className="nav-log-footer-details">
          {visibleSea && onSeaAcquire && <SeaPanel plan={visibleSea}
            disabled={seaDisabled} pending={seaPending} onAcquire={onSeaAcquire} />}
          {seaMessage && <p role="status">{seaMessage}</p>}
          {outcome.issues.filter(issue => issue.code === "FORECAST_STALE_RUN"
            || issue.code === "VISUAL_ARRIVAL_SURFACE_TEMPERATURE").map(issue => (
            <aside className="forecast-advisory" key={issue.code} aria-label="Advisory">
              <strong>Advisory</strong>
              <p>{issue.message}</p>
            </aside>
          ))}
          {!wbAction && actions}
        </div>
        {wbAction && profile}
      </div>
      {wbAction && actions}
      {rjfmGuidance && <RjfmGuidancePanel guidance={rjfmGuidance} />}
    </section>
  );
}

function NavLogGrid({ displayRows, endpointName, sea, vorColumns = [], vorHeaders, renderRow }: {
  displayRows: NavLogDisplayRow[];
  endpointName: (id: string | null, label: string) => string;
  sea?: SeaPlan | null;
  vorColumns?: { id: string | number }[];
  vorHeaders?: ReactNode;
  renderRow?: (row: NavLogDisplayRow, fromName: string, toName: string) => {
    vor: ReactNode; cells: ReactNode; extra: ReactNode;
  };
}) {
  const readOnly = !renderRow;
  const tableRef = useRef<HTMLTableElement>(null);
  const [nameWidths, setNameWidths] = useState({ from: 110, to: 110 });
  useLayoutEffect(() => {
    let cancelled = false;
    const measure = () => {
      if (cancelled || !tableRef.current) return;
      const context = document.createElement("canvas").getContext("2d");
      if (!context) return;
      const widths = { from: 64, to: 64 };
      const limit = readOnly ? Math.min(160, document.documentElement.clientWidth / 4) : 160;
      for (const side of ["from", "to"] as const) {
        for (const cell of tableRef.current.querySelectorAll(`.route-${side}-cell`)) {
          const style = getComputedStyle(cell);
          // Match CSS whitespace collapsing without discarding nonbreaking spaces.
          const text = (cell.textContent ?? "").replace(/[\t\n\f\r ]+/g, " ").replace(/^ | $/g, "");
          context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const spacing = parseFloat(style.letterSpacing) || 0;
          const width = context.measureText(text).width + text.length * spacing
            + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
            + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
          widths[side] = Math.min(limit, Math.max(widths[side], Math.ceil(width)));
        }
      }
      setNameWidths(previous => previous.from === widths.from && previous.to === widths.to ? previous : widths);
    };
    measure();
    // Re-measure after the bundled Japanese font replaces the initial fallback.
    void document.fonts.ready.then(measure);
    if (readOnly) window.addEventListener("resize", measure);
    return () => {
      cancelled = true;
      if (readOnly) window.removeEventListener("resize", measure);
    };
  }, [displayRows, endpointName, sea, readOnly]);
  const navLogColumnCount = BASE_NAV_LOG_COLUMN_COUNT + vorColumns.length - (readOnly ? 1 : 0);
  const navLogWidth = BASE_NAV_LOG_WIDTH_PX
    - NAV_LOG_COLUMN_WIDTHS_PX.from - NAV_LOG_COLUMN_WIDTHS_PX.to
    + nameWidths.from + nameWidths.to
    - (readOnly ? NAV_LOG_COLUMN_WIDTHS_PX.sea : 0)
    + vorColumns.length * VOR_COLUMN_WIDTH_PX;
  return (
    <div className="table-scroll nav-log-scroll">
      <div className="nav-log-tables">
        <table
          ref={tableRef}
          className="nav-log-table official-nav-log-table"
          style={{ width: navLogWidth, minWidth: navLogWidth,
            "--nav-log-time-width": `${TIME_COLUMN_WIDTH}px`,
            "--nav-log-from-width": `${nameWidths.from}px`,
            "--nav-log-to-width": `${nameWidths.to}px`,
          } as CSSProperties}
        >
          <colgroup>
            {vorColumns.map((column) => <col key={column.id} className="nav-log-vor-column" />)}
            <col className="nav-log-from-column" /><col className="nav-log-to-column" />
            {!readOnly && <col className="nav-log-sea-column" />}<col className="nav-log-pa-column" /><col className="nav-log-toat-column" />
            <col className="nav-log-cas-column" /><col className="nav-log-tas-column" />
            <col className="nav-log-tc-column" /><col className="nav-log-variation-column" />
            <col className="nav-log-mc-column" /><col className="nav-log-wind-column" />
            <col className="nav-log-wca-column" /><col className="nav-log-mh-column" />
            <col className="nav-log-distance-column" /><col className="nav-log-gs-column" />
            <col className="nav-log-ete-column" /><col className="nav-log-eto-column" />
            <col className="nav-log-ato-column" /><col className="nav-log-ate-column" />
            <col className="nav-log-fuel-column" />
            <col className="nav-log-cut-column" />
          </colgroup>
          <thead>
            <tr>
              {vorHeaders}
              <th className="route-name-header route-from-cell">FROM</th>
              <th className="route-name-header route-to-cell">TO</th>
              {!readOnly && <th>SEA<br /><small>ft MSL</small></th>}
              <th>PA<br /><small>ft</small></th>
              <th>TOAT<br /><small>°C</small></th>
              <th>CAS<br /><small>kt</small></th>
              <th>TAS<br /><small>kt</small></th>
              <th>TC</th>
              <th>VAR</th>
              <th>MC</th>
              <th>WIND</th>
              <th>WCA</th>
              <th>MH</th>
              <th>ZONE / CUM<br /><small>DIST NM</small></th>
              <th>GS<br /><small>kt</small></th>
              <th>ZONE / CUM<br /><small>ETE min</small></th>
              <th>ETO</th>
              <th>ATO</th>
              <th>ATE</th>
              <th>SECT / REM<br /><small>FUEL gal</small></th>
              <th>30° CUT<br /><small>sec</small></th>
            </tr>
          </thead>
          <tbody>
            {!readOnly && displayRows.length === 0 && (
              <tr><td colSpan={navLogColumnCount} className="unavailable-value">表示行を再計算してください</td></tr>
            )}
            {displayRows.map((row, index) => {
              if (row.row_type === "LEG_SEPARATOR") {
                if (index === displayRows.length - 1) return null;
                return (
                  <tr
                    className="nav-leg-spacer-row"
                    aria-hidden="true"
                    key={row.sequence}
                    data-row-type={row.row_type}
                    data-row-sequence={row.sequence}
                  >
                    {Array.from({ length: navLogColumnCount }, (_, index) => (
                      <td
                        key={index}
                        className={index === vorColumns.length
                          ? "route-name-cell route-from-cell"
                          : index === vorColumns.length + 1
                            ? "route-name-cell route-to-cell"
                            : undefined}
                      />
                    ))}
                  </tr>
                );
              }
              const fromName = endpointName(row.from_node_id, row.from_name);
              const toName = endpointName(row.to_node_id, row.to_name);
              const parts = renderRow?.(row, fromName, toName);
              const rowClass = row.row_type === "PHYSICAL_LEG_SUMMARY"
                ? "nav-leg-heading-row"
                : row.row_type === "DESTINATION_INFO"
                  ? "nav-destination-info-row"
                  : "nav-leg-detail-row";
              return (
                <Fragment key={row.sequence}>
                  <tr
                    className={rowClass}
                    data-row-type={row.row_type}
                    data-row-sequence={row.sequence}
                  >
                    {parts?.vor}
                    <td
                      className="route-name-cell route-from-cell"
                      data-display-text={fromName}
                    >
                      {fromName}
                    </td>
                    <td
                      className="route-name-cell route-to-cell"
                      data-display-text={toName}
                    >
                      {toName}
                    </td>
                    {parts?.cells ?? <ResultCells row={row} />}
                  </tr>
                  {parts?.extra}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
