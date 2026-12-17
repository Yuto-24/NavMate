import type { DisplayIssue } from "../readinessDisplay";
import { Button, Checkbox, Disclosure } from "./ui";
import {
  AlertTriangle,
  Calculator,
  Check,
  XCircle,
} from "lucide-react";
import type {
  BoundaryCondition,
  BoundaryProvenance,
  ReadinessState,
} from "../types";

interface StatusPanelProps {
  issues: DisplayIssue[];
  nextAction: ReadinessState["nextAction"];
  developmentWeather: boolean;
  current: boolean;
  changes: string[];
  resetsWind: boolean;
  canCalculate: boolean;
  outcomeExists: boolean;
  busy: boolean;
  activeOperation: "calculate" | null;
  onCalculate: () => void;
  onAcknowledge: (ackKey: string, checked: boolean) => void;
}

export function revealCalculationDetails() {
  const details = document.querySelector<HTMLDetailsElement>("#readiness-details");
  if (!details) return;
  details.open = true;
  details.querySelector("summary")?.focus({ preventScroll: true });
  const pane = details.closest<HTMLElement>(".planning-pane-scroll");
  if (pane && window.matchMedia("(min-width: 701px)").matches) {
    pane.scrollTop += details.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  } else {
    details.scrollIntoView({ block: "start" });
  }
}

export function createStatusPanel({
  issues,
  nextAction,
  developmentWeather,
  current,
  changes,
  resetsWind,
  canCalculate,
  outcomeExists,
  busy,
  activeOperation,
  onCalculate,
  onAcknowledge,
}: StatusPanelProps) {
  const blockers = issues.filter(issue => issue.severity === "BLOCKER");
  const warnings = issues.filter(issue => issue.severity === "WARNING");
  const blockerKey = blockers.map(issue => issue.ackKey).join("|");
  const latest = outcomeExists && current && canCalculate;
  const stale = outcomeExists && !current;
  const changeSummary = changes.length
    ? `${changes[0]}${changes.length > 1 ? `ほか${changes.length - 1}項目` : ""}を変更`
    : "未反映の変更あり";
  const errorTitle = !canCalculate ? (blockers.length ? `計算エラー ${blockers.length}件` : "計算不可") : "";
  const warningTitle = warnings.length ? `確認事項 ${warnings.length}件` : developmentWeather ? "確認事項" : "";
  const issueTitle = [errorTitle, warningTitle].filter(Boolean).join("・");
  const title = issueTitle || (stale && changes.length > 1 ? "未反映の変更" : "");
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

  const status = !canCalculate ? (
    <span className="readiness-blocked"><XCircle size={15} aria-hidden="true" />計算不可{blockers.length > 0 && ` ${blockers.length}件`}</span>
  ) : warnings.length || developmentWeather ? (
    <span className="readiness-warning"><AlertTriangle size={15} aria-hidden="true" />
      {warnings.length ? `確認事項 ${warnings.length}件` : "開発用気象モード"}
    </span>
  ) : latest ? (
    <span className="readiness-clear"><Check size={15} aria-hidden="true" />最新</span>
  ) : stale ? changeSummary : null;

  const details = title && (
    <Disclosure key={blockerKey || title} id="readiness-details" title={title}
      className={errorTitle ? "has-errors" : warningTitle ? "has-warnings" : ""}
      open={Boolean(errorTitle)}>
      {!canCalculate && !blockers.length && <p>{nextAction}</p>}
      {developmentWeather && (
        <div className="demo-weather-warning">
          <AlertTriangle aria-hidden="true" size={18} />
          <strong>開発用気象モード</strong>
        </div>
      )}
      {stale && (
        <div className="readiness-changes">
          {issueTitle && <strong>未反映の変更</strong>}
          <span>{changes.length ? changes.join("・") : "未反映の変更あり"}</span>
        </div>
      )}
      <div className="issue-list">
        {issues.map(issue => {
          const boundaryProvenance = issue.boundaryProvenance ?? [];
          const axisBoundaries = boundaryProvenance.filter((item) => item.axis !== "POWER_PERCENT");
          const powerBoundaries = boundaryProvenance.filter((item) => item.axis === "POWER_PERCENT");
          return (
            <article
              className={`issue-item ${issue.code === "FORECAST_STALE_RUN" ? "issue-advisory"
                : issue.severity === "BLOCKER" ? "issue-blocker" : "issue-warning"}`}
              data-issue-code={issue.code}
              key={issue.ackKey}
            >
              {issue.severity === "BLOCKER" ? (
                <XCircle aria-hidden="true" size={18} />
              ) : (
                <AlertTriangle aria-hidden="true" size={18} />
              )}
              <div>
                {issue.code === "FORECAST_STALE_RUN" && <strong>Advisory</strong>}
                {issue.descentLegs ? (
                  <>
                    <strong>連続降下を計算できません</strong>
                    <dl className="descent-legs">
                      {issue.descentLegs.map(leg => (
                        <div key={leg.id}>
                          <dt>{leg.name}</dt>
                          <dd>{leg.altitude.toLocaleString("ja-JP")} ft</dd>
                        </div>
                      ))}
                    </dl>
                  </>
                ) : <p>{issue.code === "CALCULATION_OUTPUT_INCOMPLETE"
                  ? "清書に必要な計算値が不足しています" : issue.message}</p>}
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
                {issue.code !== "FORECAST_STALE_RUN" && issue.action &&
                  issue.action !== "入力・原資料・表示値を確認してから再計算してください。" && <small>次の操作: {issue.action}</small>}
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
        })}
      </div>
    </Disclosure>
  );

  const bar = (
    <aside className="status-rail" aria-label="準備状況">
      {title ? (
        <Button
          variant="plain"
          className="readiness-toggle"
          aria-controls="readiness-details"
          onClick={revealCalculationDetails}
        >
          {status}
        </Button>
      ) : status && <span className="readiness-status" role="status">{status}</span>}
      <div className="status-actions">
        <Button
          variant={latest ? "outline" : "primary"} className="full-width"
          aria-describedby={latest && resetsWind ? "wind-reset-notice" : undefined}
          onClick={onCalculate}
          disabled={!canCalculate || busy}
        >
          <Calculator aria-hidden="true" size={18} />
          {activeOperation === "calculate"
            ? "NAV LOGを計算中…"
            : outcomeExists ? "NAV LOGを再計算" : "NAV LOGを作る"}
        </Button>
      </div>
      {latest && resetsWind && (
        <small id="wind-reset-notice">再計算すると手入力の風は自動に戻ります</small>
      )}
    </aside>
  );
  return { details, bar };
}
