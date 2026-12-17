import { Button, Checkbox } from "./ui";
import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Calculator,
  Check,
  ChevronDown,
  CloudSun,
  Database,
  XCircle,
} from "lucide-react";
import type {
  BoundaryCondition,
  BoundaryProvenance,
  ReadinessState,
  RuntimeState,
} from "../types";

interface StatusPanelProps {
  runtime: RuntimeState;
  readiness: ReadinessState;
  projectExists: boolean;
  weatherMode: "FORECAST" | "FTD";
  forecastRunId: string | null;
  canCalculate: boolean;
  outcomeExists: boolean;
  busy: boolean;
  activeOperation: "calculate" | null;
  onCalculate: () => void;
  onAcknowledge: (ackKey: string, checked: boolean) => void;
}

export function StatusPanel({
  runtime,
  readiness,
  projectExists,
  weatherMode,
  forecastRunId,
  canCalculate,
  outcomeExists,
  busy,
  activeOperation,
  onCalculate,
  onAcknowledge,
}: StatusPanelProps) {
  const blockers = readiness.issues.filter((issue) => issue.severity === "BLOCKER");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const manuallyOpened = useRef(false);
  const detailsRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const needsRecalculation = blockers.some(issue => issue.code === "RECALCULATION_REQUIRED");
  const blockerKey = blockers
    .filter(issue => issue.code !== "RECALCULATION_REQUIRED")
    .map(issue => issue.code ?? issue.message)
    .join("|");
  const recalculationOnly = needsRecalculation && !blockerKey;
  useEffect(() => {
    if (blockerKey) {
      setDetailsOpen(true);
    } else if (!manuallyOpened.current) {
      // Do not leave keyboard focus inside the automatically hidden details.
      if (detailsRef.current?.contains(document.activeElement)) toggleRef.current?.focus({ preventScroll: true });
      setDetailsOpen(false);
    }
  }, [blockerKey]);
  const warnings = readiness.issues.filter((issue) => issue.severity === "WARNING");
  const formatCondition = (condition: BoundaryCondition) => (
    <>PA {condition.pressureAltitudeFt?.toLocaleString()} ft / ISA {condition.isaDeviationC}°C</>
  );
  const boundaryAxisLabel = (axis: BoundaryProvenance["axis"]) => {
    if (axis === "PRESSURE_ALTITUDE_FT") {
      return "気圧高度（PA）の境界値";
    }
    if (axis === "ISA_DEVIATION_C") {
      return "ISA偏差の境界値";
    }
    return "補間に使用した境界値";
  };
  const boundaryUnit = (axis: BoundaryProvenance["axis"]) => {
    if (axis === "PRESSURE_ALTITUDE_FT") {
      return " ft";
    }
    if (axis === "ISA_DEVIATION_C") {
      return "°C";
    }
    return "%";
  };

  return (
    <aside className="status-rail" aria-label="準備状況">
      <Button
        variant="plain"
        ref={toggleRef}
        className="readiness-toggle"
        aria-expanded={detailsOpen}
        aria-controls="readiness-details"
        onClick={() => {
          manuallyOpened.current = !detailsOpen;
          setDetailsOpen(!detailsOpen);
        }}
      >
        {recalculationOnly ? (
          <>未反映の変更があります{warnings.length > 0 && `・確認事項 ${warnings.length}`}</>
        ) : blockers.length === 0 && warnings.length === 0 ? (
          <span className="readiness-clear"><Check size={14} aria-hidden="true" />要対応・確認事項なし</span>
        ) : `要対応 ${blockers.length}・確認事項 ${warnings.length}`}
        <span className="readiness-detail-label">詳細<ChevronDown size={13} aria-hidden="true" /></span>
      </Button>
      <div ref={detailsRef} id="readiness-details" className="readiness-expanded" hidden={!detailsOpen}>
      <h2>準備状況</h2>
      {!recalculationOnly && <div className="next-action">
        <span>次の操作</span>
        <strong>{readiness.nextAction}</strong>
      </div>}

      <dl className="provenance-list">
        <div>
          <dt><CloudSun aria-hidden="true" size={16} />気象</dt>
          <dd>{weatherMode === "FTD" ? "FTD固定気象" : runtime.weatherLabel}</dd>
        </div>
      </dl>
      <details className="provenance-details">
        <summary>詳細</summary>
        <dl className="provenance-list">
          <div>
            <dt><Database aria-hidden="true" size={16} />参照</dt>
            <dd>{runtime.referenceRevision}</dd>
          </div>
          <div>
            <dt><Database aria-hidden="true" size={16} />性能</dt>
            <dd>{runtime.performanceRevision ?? "未確定"}</dd>
          </div>
          {forecastRunId === "ftd-fixed-v1" && (
            <div>
              <dt>予報実行ID</dt>
              <dd>{forecastRunId}</dd>
            </div>
          )}
        </dl>
      </details>

      {runtime.developmentWeather && weatherMode !== "FTD" && (
        <div className="demo-weather-warning">
          <AlertTriangle aria-hidden="true" size={18} />
          <p>
            <strong>開発用気象モード</strong>
          </p>
        </div>
      )}


      <div className="issue-list">
        {readiness.issues.length === 0 && projectExists && (
          <p className="no-issues">対応が必要な項目や確認事項はありません。</p>
        )}
        {readiness.issues.map((issue) => (
          (() => {
            if (issue.code === "RECALCULATION_REQUIRED") {
              return (
                <article className="issue-item" key={issue.ackKey}>
                  <Calculator aria-hidden="true" size={18} />
                  <p>入力変更を反映するには再計算してください。</p>
                </article>
              );
            }
            const boundaryProvenance = issue.boundaryProvenance ?? [];
            const axisBoundaries = boundaryProvenance.filter((item) => item.axis !== "POWER_PERCENT");
            const powerBoundaries = boundaryProvenance.filter((item) => item.axis === "POWER_PERCENT");
            return (
              <article
                className={`issue-item ${issue.code === "FORECAST_STALE_RUN" ? "issue-advisory"
                  : issue.severity === "BLOCKER" ? "issue-blocker" : "issue-warning"}`}
                key={issue.ackKey}
              >
                {issue.severity === "BLOCKER" ? (
                  <XCircle aria-hidden="true" size={18} />
                ) : (
                  <AlertTriangle aria-hidden="true" size={18} />
                )}
                <div>
                  <strong>{issue.code === "FORECAST_STALE_RUN" ? "Advisory" : issue.code}</strong>
                  <p>{issue.message}</p>
                  {(boundaryProvenance.length > 0 || issue.calculationCondition || issue.selectedCondition) && (
                    <div className="boundary-provenance" aria-label="巡航性能の境界詳細">
                      {issue.location && (
                        <p className="boundary-location">
                          <strong>{issue.location.fromName} → {issue.location.toName}</strong>
                          {issue.location.zoneCount > 1 && (
                            <> · 巡航 Zone {issue.location.zoneOrdinal}/{issue.location.zoneCount}</>
                          )}
                          {(issue.location.zoneFromName !== issue.location.fromName ||
                            issue.location.zoneToName !== issue.location.toName) && (
                            <>（{issue.location.zoneFromName} → {issue.location.zoneToName}）</>
                          )}
                        </p>
                      )}
                      {issue.calculationCondition && (
                        <dl>
                          <div><dt>計算条件</dt><dd>{formatCondition(issue.calculationCondition)}</dd></div>
                        </dl>
                      )}
                      {issue.selectedCondition && (
                        <dl>
                          <div><dt>採用した表の条件</dt><dd>{formatCondition(issue.selectedCondition)}</dd></div>
                        </dl>
                      )}
                      {axisBoundaries.map((boundary) => (
                        <dl key={boundary.axis}>
                          <div><dt>{boundaryAxisLabel(boundary.axis)}</dt><dd>{boundary.requestedValue}{boundaryUnit(boundary.axis)} → {boundary.adoptedValue}{boundaryUnit(boundary.axis)}</dd></div>
                          <div><dt>収録範囲</dt><dd>{boundary.availableMin}–{boundary.availableMax}{boundaryUnit(boundary.axis)}</dd></div>
                        </dl>
                      ))}
                      {powerBoundaries.map((corner) => (
                        <dl key={`${corner.pressureAltitudeFt}-${corner.isaDeviationC}`}>
                          <div><dt>{boundaryAxisLabel(corner.axis)}</dt><dd>PA {corner.pressureAltitudeFt?.toLocaleString()} ft / ISA {corner.isaDeviationC}°C</dd></div>
                          <div><dt>要求値</dt><dd>{corner.requestedValue}%</dd></div>
                          <div><dt>収録範囲</dt><dd>{corner.availableMin}–{corner.availableMax}%</dd></div>
                          {corner.extrapolated && (
                            <>
                              <div><dt>外挿根拠のPWR</dt><dd>{corner.supportingLowerValue}–{corner.supportingUpperValue}%</dd></div>
                              <div><dt>計算方法</dt><dd>線形外挿 (比率: {corner.supportingFraction})</dd></div>
                            </>
                          )}
                          <div><dt>採用値</dt><dd>{corner.adoptedValue}%</dd></div>
                        </dl>
                      ))}
                    </div>
                  )}
                  {issue.code !== "FORECAST_STALE_RUN" && <small>次の操作: {issue.action}</small>}
                  {issue.acknowledgementRequired && (
                    <label className="checkbox-row issue-acknowledgement">
                      <Checkbox
                        checked={issue.acknowledged}
                        onChange={(event) =>
                          onAcknowledge(issue.ackKey, event.target.checked)
                        }
                        disabled={busy}
                      />
                      <span>確認済みにする</span>
                    </label>
                  )}
                </div>
              </article>
            );
          })()
        ))}
      </div>

      </div>
      <div className="status-actions">
        <Button
          variant="primary" className="full-width"
          onClick={onCalculate}
          disabled={!canCalculate || busy}
        >
          <Calculator aria-hidden="true" size={18} />
          {activeOperation === "calculate"
            ? "NAV LOGを計算中…"
            : outcomeExists ? "NAV LOGを再計算" : "NAV LOGを作る"}
        </Button>
      </div>
    </aside>
  );
}
