import { useEffect, useState } from "react";
import { Eraser, RefreshCw, RotateCcw, X } from "lucide-react";
import { Button, Dialog, IconButton, Input, Section, Select } from "./ui";
import { buildWbInput, ends, loadWbMasters, windDirectionReference, type WbEdits, type WbMasters, type WbValue } from "../weightBalanceInput";
import type { Project, WebState } from "../types";
import type { KyushuForecast } from "../kyushuRunway";
import { airportRunwayDesignators } from "../airportRunways";
import type { WbRepository } from "../weightBalance";
import "./WbConditionsDialog.css";

type Props = {
  state: WebState & { project: Project };
  current: boolean;
  fobGal: number | null;
  repository?: () => WbRepository;
  kyushuForecast?: KyushuForecast;
  onClose: () => void;
};
const seatNames = { frontLeft: "前左席", frontRight: "前右席", rearLeft: "後左席", rearRight: "後右席" };
const sources = { manual: "手動", missing: "未取得", inapplicable: "適用外",
  taf: "TAF", "kyushu-wx": "予報", navlog: "NAV LOG", master: "マスター", ftd: "FTD" };

export function WbConditionsDialog({ state, current, fobGal, repository, kyushuForecast, onClose }: Props) {
  const [edits, setEdits] = useState<WbEdits>({});
  const [masters, setMasters] = useState<WbMasters | null>(null);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(!!repository);
  const [failed, setFailed] = useState(false);
  const [cleared, setCleared] = useState<keyof WbEdits>();
  const [focused, setFocused] = useState<keyof WbEdits>();
  const [manualSeats, setManualSeats] = useState<Partial<Record<keyof typeof seatNames, boolean>>>({});
  useEffect(() => {
    if (!repository) return;
    let active = true;
    setLoading(true);
    setMasters(null);
    setFailed(false);
    void Promise.resolve().then(() => active ? loadWbMasters(repository()) : null)
      .then(result => { if (active) setMasters(result); })
      .catch(() => { if (active) setFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [repository, reload]);

  const { input, invalid, restorable } = buildWbInput(state, current, fobGal, masters, edits, kyushuForecast);
  const { flight } = input;
  function edit(key: keyof WbEdits, value: string) {
    const next = { ...edits };
    if (value) next[key] = value;
    else delete next[key];
    setEdits(next);
  }
  function resetButton(key: keyof WbEdits, label: string) {
    const restore = restorable.has(key);
    const action = label + (restore ? "を自動値に戻す" : "をクリア");
    const Icon = restore ? RotateCcw : Eraser;
    return <IconButton aria-label={action} title={action} onClick={() => edit(key, "")}>
      <Icon aria-hidden="true" size={16} />
    </IconButton>;
  }
  function field(key: keyof WbEdits, label: string, value: WbValue<string | number>, prefix = "", list?: string, forecastTarget?: string) {
    const text = key.endsWith(".name") || key.endsWith(".runway");
    const placeholder = list ? "選択/手入力" : key.endsWith(".runway") || key.endsWith(".qnhInHg") ? "手入力" : undefined;
    const error = invalid.includes(key);
    const manual = value.source === "manual";
    const reference = key.endsWith(".windFromDeg") ? windDirectionReference(value.source) : undefined;
    const status = sources[value.source] + (reference ? "・" + reference : "");
    const id = "wb-" + key;
    const oat = key.endsWith(".oatC");
    const automatic = typeof value.value === "number" && key.endsWith(".qnhInHg")
      ? value.value.toFixed(2) : value.value ?? "";
    const shown = oat && manual && focused !== key && !error ? automatic : edits[key] ?? automatic;
    const provenance = value.source === "kyushu-wx" && forecastTarget
      ? "Kyushu WX 予報（対象: " + forecastTarget.slice(5, 16).replace("T", " ") + " JST"
        + (key.endsWith(".windFromDeg") ? "・風向は磁方位）" : "）") : undefined;
    return <div className="wb-field">
      <label htmlFor={id}>{label} <small id={id + "-source"} title={provenance}>{status}
      </small></label>
      <div className="wb-control">
        <Input id={id} aria-label={prefix + label} inputMode={text ? "text" : "decimal"}
          list={list}
          placeholder={cleared === key ? String(automatic) : placeholder}
          value={cleared === key ? "" : shown} aria-invalid={error}
          aria-describedby={[reference || value.source === "kyushu-wx" ? id + "-source" : "",
            error ? id + "-error" : ""].filter(Boolean).join(" ") || undefined}
          onFocus={() => setFocused(key)}
          onBlur={() => {
            setCleared(undefined);
            setFocused(undefined);
            if (oat && manual && !error && typeof value.value === "number") edit(key, String(value.value));
          }}
          onChange={event => {
            setCleared(event.target.value ? undefined : key);
            edit(key, event.target.value);
          }} />
        {manual && resetButton(key, prefix + label)}
      </div>
      {error && <small id={id + "-error"} role="alert">入力形式を確認してください。</small>}
    </div>;
  }
  const eta = flight && new Date(Date.parse(flight.etaUtc) + 9 * 3600000).toISOString();
  return <Dialog open labelledBy="wb-conditions-title" className="wb-conditions" onClose={onClose} dismissOnBackdrop={false}>
    <header className="wb-heading">
      <h2 id="wb-conditions-title">W&amp;B出力</h2>
      <strong>{input.flightDate} / {input.departure.icao ?? "未設定"} → {input.arrival.icao ?? "未設定"}</strong>
      {repository && <Button disabled={loading} onClick={() => setReload(reload + 1)}>
        <RefreshCw aria-hidden="true" size={16} />{loading ? "読み込み中…" : "マスター再取得"}
      </Button>}
      <IconButton data-modal-autofocus aria-label="W&B出力を閉じる" onClick={onClose}><X size={20} /></IconButton>
    </header>
    <fieldset className="wb-scroll">
      {failed && <p role="alert">マスターを読み込めませんでした。「マスター再取得」をお試しください。手入力はそのまま利用できます。</p>}
      <Section title="飛行条件・燃料">
        {!flight && <p role="status">NAV LOGを計算してください。</p>}
        {flight?.previous && <p role="status">前回計算値です。出力前に再計算してください。</p>}
        <div className="wb-summary">
          <span>ETD<strong>{input.etdJst.slice(11,16)} JST</strong></span>
          <span>ETA<strong>{eta ? eta.slice(5,16).replace("T", " ") + " JST" : "—"}</strong></span>
          <span>ETE<strong>{flight ? (flight.eteSeconds / 60).toFixed(1) + " min" : "—"}</strong></span>
          <span>{flight?.previous ? "現在FOB" : "FOB"}<strong>{input.fob ? input.fob.gal + " gal" : "—"}</strong></span>
          <span>地上燃料<strong>{flight ? flight.ground.gal + " gal" : "—"}</strong></span>
          <span>BOF<strong>{flight ? flight.bof.gal.toFixed(1) + " gal" : "—"}</strong></span>
        </div>
      </Section>
      <Section title="搭乗者（4席）">
        <div className="wb-grid">
          {input.occupants.map(({ seat, name, weightLb, occupied }) => {
            const label = seatNames[seat];
            const selected = edits[`${seat}.person`] ?? (occupied || manualSeats[seat] ? "manual" : "");
            return <div className="wb-seat" key={seat}>
              <label>{label}
                <Select aria-label={label + " 搭乗者区分"} value={selected} onChange={event => {
                  const person = event.target.value;
                  setManualSeats({ ...manualSeats, [seat]: person === "manual" });
                  const next = { ...edits };
                  delete next[`${seat}.name`];
                  delete next[`${seat}.weightLb`];
                  if (person && person !== "manual") next[`${seat}.person`] = person;
                  else delete next[`${seat}.person`];
                  setEdits(next);
                }}>
                  <option value="">空席</option>
                  {(["student", "instructor"] as const).map(kind => {
                    const group = kind === "student" ? "本人・同乗学生" : "教官";
                    const rows = masters?.[kind] ?? [];
                    const missing = selected.startsWith(kind + ":") && !rows.some(row => selected === `${kind}:${row.id}`);
                    return (rows.length > 0 || missing) && <optgroup key={kind} label={group}>
                      {missing && <option value={selected}>{group}（未取得）</option>}
                      {rows.map(row => <option key={row.id} value={`${kind}:${row.id}`}>{row.value.name}</option>)}
                    </optgroup>;
                  })}
                  <option value="manual">手入力</option>
                </Select>
              </label>
              {selected && <>
                {field(`${seat}.name`, "氏名", name, label + " ")}
                {field(`${seat}.weightLb`, "体重 (lb)", weightLb, label + " ")}
              </>}
            </div>;
          })}
        </div>
      </Section>
      <Section title="出発・到着条件">
        <div className="wb-grid">
          {ends.map(end => {
            const weather = input[end];
            const label = end === "departure" ? "出発" : "到着";
            const runways = airportRunwayDesignators(weather.icao);
            const runwaysId = "wb-" + end + "-runways";
            return <div className="wb-weather" key={end}>
              {runways.length > 0 && <datalist id={runwaysId}>
                {runways.map(runway => <option key={runway} value={runway} />)}
              </datalist>}
              <strong>{label}（{weather.icao ?? "未設定"}）</strong>
              {field(`${end}.runway`, "RWY", weather.runway, label + " ",
                runways.length ? runwaysId : undefined, weather.weatherForecast?.targetJst)}
              {field(`${end}.oatC`, "OAT (℃)", weather.oatC, label + " ")}
              {field(`${end}.windFromDeg`, "風向 (°)", weather.windFromDeg, label + " ", undefined, weather.weatherForecast?.targetJst)}
              {field(`${end}.windKt`, "風速 (kt)", weather.windKt, label + " ", undefined, weather.weatherForecast?.targetJst)}
              {field(`${end}.qnhInHg`, "QNH (inHg)", weather.qnhInHg, label + " ")}
            </div>;
          })}
        </div>
      </Section>
    </fieldset>
    <footer className="wb-actions">
      <small>出力・引継ぎ機能は準備中です。変更は保存されません。</small>
      <Button variant="secondary" disabled>Excel出力</Button>
      <Button variant="secondary" disabled>W&amp;B</Button>
    </footer>
  </Dialog>;
}
