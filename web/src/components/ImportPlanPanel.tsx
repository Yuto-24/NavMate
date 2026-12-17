import { Button, Checkbox, Input, Section, Select } from "./ui";
import { Time24Picker } from "./Time24Picker";
import { ClipboardPaste, Route } from "lucide-react";
import type { Dispatch, ReactNode, Ref, SetStateAction } from "react";
import type { PlanningForm } from "../forms";
import type { AirportOption, ImportState } from "../types";

interface ImportPlanPanelProps {
  panelRef?: Ref<HTMLElement>;
  importState: ImportState;
  airports: AirportOption[];
  form: PlanningForm;
  setForm: Dispatch<SetStateAction<PlanningForm>>;
  projectExists: boolean;
  busy: boolean;
  fileInput: ReactNode;
  onPaste: () => void;
  onResumeKmz?: () => void;
  onResumePaste?: () => void;
}

function destinationAirportLabel(airport: AirportOption): string {
  if (airport.patternAltitudeFtMsl === null) return `${airport.icao} ${airport.name}`;
  const roundedPatternAltitude =
    Math.floor(airport.patternAltitudeFtMsl / 100 + 0.5) * 100;
  const verification =
    airport.patternAltitudeValidationStatus === "VERIFIED" ? "" : "・未検証";
  return `${airport.icao} ${airport.name}（場周 ${roundedPatternAltitude.toLocaleString("ja-JP")} ft${verification}）`;
}

function routeCandidateLabel(
  candidate: ImportState["candidates"][number],
  duplicateName: boolean,
  ordinal: number,
): string {
  const containerLabel = candidate.containerPath?.join(" / ");
  const contextualName = containerLabel && containerLabel !== candidate.name
    ? containerLabel
    : candidate.name;
  const candidateName = duplicateName
    ? `${contextualName}（候補${ordinal + 1}）`
    : candidate.name;
  if (candidate.kind === "connected_lines") {
    const legCount = candidate.legCount ?? Math.max(0, candidate.vertexCount - 1);
    return `${candidateName} · ${legCount} Leg${
      candidate.distanceNm === null ? "" : ` · ${candidate.distanceNm} NM`
    }`;
  }
  return `${candidateName} · ${candidate.vertexCount}点${
    candidate.distanceNm === null ? "" : ` · ${candidate.distanceNm} NM`
  }`;
}

export function ImportPlanPanel({
  panelRef,
  importState,
  airports,
  form,
  setForm,
  projectExists,
  busy,
  fileInput,
  onPaste,
  onResumeKmz,
  onResumePaste,
}: ImportPlanPanelProps) {
  const update = <Key extends keyof PlanningForm>(key: Key, value: PlanningForm[Key]) => {
    setForm((current) => ({
      ...current, [key]: value,
      ...(key === "departureOrigin" ? { departureOriginExplicit: true } : {}),
    }));
  };
  const selectedDeparture = airports.find(
    (airport) => airport.id === form.departureAirportId,
  );
  const selectedDestination = airports.find(
    (airport) => airport.id === form.destinationAirportId,
  );
  const candidateNameCounts = new Map<string, number>();
  for (const candidate of importState.candidates) {
    candidateNameCounts.set(
      candidate.name,
      (candidateNameCounts.get(candidate.name) ?? 0) + 1,
    );
  }
  const routeSelectionRequired = importState.candidates.length > 0 && !form.candidateKey;

  return (
    <aside ref={panelRef} className="input-rail" aria-label="経路と飛行計画">
      {onResumePaste && (
        <Button variant="secondary" onClick={onResumePaste}>貼り付けたKMLの編集を続ける</Button>
      )}
      {onResumeKmz && (
        <Button variant="secondary" onClick={onResumeKmz}>KMZからの選択を続ける</Button>
      )}
      <section className="rail-section" aria-label={projectExists ? "確定済み経路" : "経路を取り込む"}>
        {!projectExists && <div className="section-heading-row"><h2>経路を取り込む</h2></div>}
        {!projectExists && (
          <>
            {fileInput}
            <Button
              variant="secondary" className="full-width"
              onClick={onPaste}
              disabled={busy}
            >
              <ClipboardPaste aria-hidden="true" size={17} />
              Google Earth からペースト
            </Button>
          </>
        )}
        {importState.filename && (
          <div className="imported-file">
            <Route aria-hidden="true" size={18} />
            <div>
              <strong>{importState.filename}</strong>
              {(importState.sourceFiles.join(" / ") || "KML") !== importState.filename && <span>{importState.sourceFiles.join(" / ") || "KML"}</span>}
            </div>
          </div>
        )}
        {!projectExists && importState.candidates.length > 0 && (
          <div className={`field-group candidate-control ${
            routeSelectionRequired ? "is-required" : ""
          }`}>
            <div className="candidate-control-heading">
              <label htmlFor="route-candidate">経路選択</label>
              {routeSelectionRequired && <span className="required-badge">選択必須</span>}
            </div>
            {routeSelectionRequired && (
              <p className="candidate-required-message" id="route-candidate-required">
                使用する飛行経路を選択してください。
              </p>
            )}
            <Select
              id="route-candidate"
              aria-label="飛行経路候補"
              aria-describedby={routeSelectionRequired ? "route-candidate-required" : undefined}
              aria-invalid={routeSelectionRequired}
              required
              value={form.candidateKey}
              onChange={(event) => {
                const candidateKey = event.target.value;
                setForm((current) => ({
                  ...current,
                  candidateKey,
                  departureAirportId: "",
                  destinationAirportId: "",
                  destinationPatternAltitudeFtMsl: "",
                  routeUseConfirmed: false,
                  polygonRouteConfirmed: false,
                }));
              }}
            >
              <option value="">経路を選択</option>
              {importState.candidates.map((candidate, index) => (
                <option
                  key={`${candidate.kind}:${candidate.index}`}
                  value={`${candidate.kind}:${candidate.index}`}
                >
                  {routeCandidateLabel(
                    candidate,
                    (candidateNameCounts.get(candidate.name) ?? 0) > 1,
                    index,
                  )}
                </option>
              ))}
            </Select>
          </div>
        )}
        {importState.warnings.map((warning) => (
          <p className="inline-warning" key={warning}>
            {warning}
          </p>
        ))}
      </section>

      <Section className="flight-plan-section" title="飛行計画"
        actions={projectExists && <span className="quiet-state">経路 確定済み</span>}>
        <div
          className={`form-grid${
            form.weatherMode === "FTD" ? " is-ftd-weather" : " is-forecast-weather"
          }`}
        >
          <div className="plan-upper-band span-two">
            <div className="plan-mode-row">
              <div className="tracking">
                <label className="checkbox-row departure-vor-option">
                  <Checkbox
                    checked={form.departureOrigin === "VOR"}
                    disabled={!selectedDeparture?.vorIdentifier}
                    onChange={(event) =>
                      update("departureOrigin", event.target.checked ? "VOR" : "AIRPORT")
                    }
                  />
                  <span>VOR Tracking Mode</span>
                </label>
              </div>
              <label className="weather-mode-field">
                <span>気象モード</span>
                <Select
                  aria-label="気象モード"
                  value={form.weatherMode}
                  onChange={(event) =>
                    update("weatherMode", event.target.value as "FORECAST" | "FTD")
                  }
                >
                  <option value="FORECAST">予報気象</option>
                  <option value="FTD">FTD固定気象</option>
                </Select>
              </label>
            </div>

            <div className="plan-upper-body">
              <div className="plan-flight-info-block">
                <h3 className="plan-category">日時・空港・航法</h3>
                <label className="flight-date-field">
                  <span>DATE</span>
                  <Input
                    type="date"
                    value={form.flightDate}
                    onChange={(event) => update("flightDate", event.target.value)}
                  />
                </label>
                <Time24Picker
                  value={form.departureTimeJst}
                  onChange={(value) => update("departureTimeJst", value)}
                  disabled={busy}
                />
                <label className="departure-field">
                  <span>FROM</span>
                  <Input
                    aria-label="FROM"
                    type="text"
                    readOnly
                    value={selectedDeparture ? `${selectedDeparture.icao} ${selectedDeparture.name}` : ""}
                    placeholder="経路を選択すると自動設定"
                    aria-invalid={Boolean(form.candidateKey && !selectedDeparture)}
                  />
                </label>
                <label className="destination-field">
                  <span>TO</span>
                  <Input
                    aria-label="TO"
                    type="text"
                    readOnly
                    value={selectedDestination ? destinationAirportLabel(selectedDestination) : ""}
                    placeholder="経路を選択すると自動設定"
                    aria-invalid={Boolean(form.candidateKey && !selectedDestination)}
                  />
                </label>
                {form.candidateKey && (!selectedDeparture || !selectedDestination) && (
                  <small className="field-help field-error span-two">
                    KML端点から5 NM以内に空港が見つかりません。
                  </small>
                )}
              </div>

              {form.weatherMode === "FTD" && (
                <div className="ftd-weather-fields" aria-label="FTD固定気象入力">
                  <span>高度</span><span>風向 (° FROM)</span><span>風速 (kt)</span>
                  <strong>5,000 ft</strong>
                  <label>
                    <span className="visually-hidden">5,000 ft風向 ° FROM</span>
                    <Input
                      type="number"
                      min="1"
                      max="360"
                      step="1"
                      value={form.ftdWind5000Direction}
                      onChange={(event) => update("ftdWind5000Direction", event.target.value)}
                    />
                  </label>
                  <label>
                    <span className="visually-hidden">5,000 ft風速 kt</span>
                    <Input
                      type="number"
                      min="0"
                      max="200"
                      step="1"
                      value={form.ftdWind5000Speed}
                      onChange={(event) => update("ftdWind5000Speed", event.target.value)}
                    />
                  </label>
                  <strong>地上</strong>
                  <label>
                    <span className="visually-hidden">地上風向 ° FROM</span>
                    <Input
                      type="number"
                      min="1"
                      max="360"
                      step="1"
                      value={form.ftdSurfaceWindDirection}
                      onChange={(event) =>
                        update("ftdSurfaceWindDirection", event.target.value)
                      }
                    />
                  </label>
                  <label>
                    <span className="visually-hidden">地上風速 kt</span>
                    <Input
                      type="number"
                      min="0"
                      max="200"
                      step="1"
                      value={form.ftdSurfaceWindSpeed}
                      onChange={(event) => update("ftdSurfaceWindSpeed", event.target.value)}
                    />
                  </label>
                </div>
              )}
            </div>
          </div>

          <div className="plan-aircraft-band span-two">
            <h3 className="plan-category">燃料・機体・運用設定</h3>
            <div className="plan-fuel-group">
              <label className="fuel-field">
                <span>FUEL gal</span>
                <Input
                  type="number"
                  min="0.1"
                  max="200"
                  step="0.1"
                  value={form.totalUsableFuelGal}
                  onChange={(event) => update("totalUsableFuelGal", event.target.value)}
                />
              </label>
              <label className="tgl-field">
                <span>TGL</span>
                <Input
                  type="number"
                  min="0"
                  max="20"
                  step="1"
                  value={form.tglCount}
                  onChange={(event) => update("tglCount", event.target.value)}
                />
              </label>
              <div className="control-offset-row">
                <label className="checkbox-row">
                  <Checkbox
                    checked={form.runUpIncluded}
                    onChange={(event) => update("runUpIncluded", event.target.checked)}
                  />
                  <span>RUN UP あり</span>
                </label>
              </div>
            </div>
            <div className="plan-nav-group">
              <fieldset className="descent-rate-control">
                <legend>降下率</legend>
                <div className="descent-rate-segments">
                  {([500, 1000] as const).map((rate) => (
                    <label key={rate}>
                      <input
                        type="radio"
                        name="descent-rate-fpm"
                        value={rate}
                        checked={form.descentRateFpm === rate}
                        onChange={() => update("descentRateFpm", rate)}
                      />
                      <span>
                        {rate} fpm
                        {rate === 500 && <small>標準</small>}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="control-offset-row">
                <label className="checkbox-row">
                  <Checkbox
                    checked={form.airConditioningEnabled}
                    onChange={(event) => update("airConditioningEnabled", event.target.checked)}
                  />
                  <span>A/C ON <small>(巡航速度 -2 kt)</small></span>
                </label>
              </div>
              <div className="control-offset-row nose-fairing-row">
                <label className="checkbox-row nose-fairing-option">
                  <Checkbox
                    checked={form.noseFairingEnabled}
                    onChange={(event) => update("noseFairingEnabled", event.target.checked)}
                  />
                  <span>ノーズフェアリングあり <small>(OFF: -10 kt)</small></span>
                </label>
              </div>
            </div>
          </div>
        </div>
      </Section>
    </aside>
  );
}
