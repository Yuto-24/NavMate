import { useEffect, useState } from "react";
import { Eraser, RefreshCw, RotateCcw, X } from "lucide-react";
import rjfmReference from "../../../data/reference/rjfm/rjfm-reference.json";
import { Button, Dialog, Disclosure, IconButton, Input, Section, Select } from "./ui";
import { buildWbInput, ends, loadWbMasters, readWbEdits, type WbEdits, type WbMasters, type WbValue } from "../weightBalanceInput";
import { sameProjectContent } from "../projectLoad";
import type { Project, WebState } from "../types";
import type { KyushuForecast } from "../kyushuRunway";
import type { WbRepository } from "../weightBalance";
import "./WbConditionsDialog.css";

type Props = {
  state: WebState & { project: Project };
  original: Project;
  current: boolean;
  fobGal: number | null;
  busy: boolean;
  repository?: () => WbRepository;
  kyushuForecast?: KyushuForecast;
  onApply: (edits: WbEdits, fuel: number | null) => Promise<boolean>;
  onClose: () => void;
};
const rjfmRunways = Object.keys(rjfmReference.runway.ends).sort();
const seatNames = { frontLeft: "前左席", frontRight: "前右席", rearLeft: "後左席", rearRight: "後右席" };
const sources = { manual: "手動", missing: "未取得", inapplicable: "適用外", profile: "本人", project: "自動",
  taf: "TAF", "kyushu-wx": "予報", navlog: "NAV LOG", master: "マスター", ftd: "FTD" };

export function WbConditionsDialog({ state, original, current, fobGal, busy, repository, kyushuForecast, onApply, onClose }: Props) {
  const initial = readWbEdits(original);
  const [edits, setEdits] = useState<WbEdits>(initial ?? {});
  const [masters, setMasters] = useState<WbMasters | null>(null);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(!!repository);
  const [failed, setFailed] = useState(false);
  const [cleared, setCleared] = useState<keyof WbEdits>();
  const [focused, setFocused] = useState<keyof WbEdits>();
  const [manualSeats, setManualSeats] = useState<Partial<Record<keyof typeof seatNames, boolean>>>({});
  const [fuel, setFuel] = useState("");
  const [saveError, setSaveError] = useState(false);
  useEffect(() => {
    if (!repository) return;
    let active = true;
    setLoading(true);
    setMasters(null);
    setFailed(false);
    void Promise.resolve().then(() => loadWbMasters(repository()))
      .then(result => { if (active) setMasters(result); })
      .catch(() => { if (active) setFailed(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [repository, reload]);

  const { input, invalid, restorable, previousFobMismatch } = buildWbInput(state, current, fobGal, masters, edits, kyushuForecast);
  const { aircraft, flight, baggage } = input;
  const manualAircraft = !!(edits.emptyWeightLb || edits.momentIndex);
  const missingAircraft = !loading && aircraft.registration.value && aircraft.emptyWeightLb.source === "missing";
  const invalidFuel = fuel !== "" && (!Number.isFinite(+fuel) || +fuel <= 0 || +fuel > 200);
  const dirty = !!fuel || !sameProjectContent(initial ?? {}, edits);
  const close = () => { if (!dirty || window.confirm("未反映の変更を破棄しますか？")) onClose(); };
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
    const registration = key === "registration";
    const text = registration || key.endsWith(".name") || key.endsWith(".runway");
    const placeholder = list ? (registration ? "候補を選択または手入力" : "選択/手入力")
      : key.endsWith(".runway") || key.endsWith(".qnhInHg") ? "手入力" : undefined;
    const error = invalid.includes(key);
    const manual = value.source === "manual";
    const baggageField = key === "fixedLb" || key === "perPersonLb";
    const status = baggageField && value.source === "master" ? "共通マスター"
      : baggageField && manual ? "手動（このProject）"
      : sources[value.source];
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
          aria-describedby={error ? id + "-error" : value.source === "kyushu-wx" ? id + "-source" : undefined}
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
  return <Dialog open labelledBy="wb-conditions-title" className="wb-conditions" onClose={close}
    busy={busy} dismissOnBackdrop={false}>
    <header className="wb-heading">
      <h2 id="wb-conditions-title">W&amp;B・離着陸性能 入力確認</h2>
      <strong>{input.flightDate} / {input.departure.icao ?? "未設定"} → {input.arrival.icao ?? "未設定"}</strong>
      {repository && <Button disabled={busy || loading} onClick={() => setReload(reload + 1)}>
        <RefreshCw aria-hidden="true" size={16} />{loading ? "読み込み中…" : failed ? "再試行" : "マスター再取得"}
      </Button>}
      <IconButton data-modal-autofocus aria-label="W&B入力確認を閉じる" disabled={busy} onClick={close}><X size={20} /></IconButton>
    </header>
    <fieldset disabled={busy || !initial} className="wb-scroll">
      {failed && <p role="alert">登録済みマスターを読み込めませんでした。通信状況を確認して再試行するか、このまま手入力してください。</p>}
      <Section title="飛行・燃料条件">
        {!flight && <p role="status">計算結果がありません。</p>}
        {flight?.previous && <p role="status">前回計算値</p>}
        {previousFobMismatch && <p role="status">FOBが前回計算時と異なるため確定できません。再計算してください。</p>}
        <div className="wb-summary">
          <span>ETD<strong>{input.etdJst.slice(11,16)} JST</strong></span>
          <span>ETA<strong>{eta ? eta.slice(5,16).replace("T", " ") + " JST" : "—"}</strong></span>
          <span>ETE<strong>{flight ? (flight.eteSeconds / 60).toFixed(1) + " min" : "—"}</strong></span>
          {fobGal !== null ? <span>FOB<strong>{fobGal} gal</strong></span> :
            <label>FOB（FUEL）gal<Input type="number" min="0" max="200" step="any"
              value={fuel} onChange={event => setFuel(event.target.value)} aria-invalid={invalidFuel} /></label>}
          <span>地上燃料<strong>{flight ? flight.ground.gal + " gal" : "—"}</strong></span>
          <span>BOF<strong>{flight ? flight.bof.gal.toFixed(1) + " gal" : "—"}</strong></span>
        </div>
        {invalidFuel && <p role="alert">0より大きく200以下の数値（gal）を入力してください。</p>}
      </Section>
      <Section title="機体">
        <div className="wb-aircraft">
          {field("registration", "登録記号", aircraft.registration, "", masters ? "wb-registrations" : undefined)}
          {masters && <datalist id="wb-registrations">
            {masters.aircraft.map(row => <option key={row.id} value={row.id} />)}
          </datalist>}
        </div>
        {(missingAircraft || manualAircraft) && <Disclosure title={manualAircraft ? "自重・Moment（手動）" : "自重・Momentを手入力"}>
          <div className="wb-grid">
            {field("emptyWeightLb", "空虚重量 (lb)", aircraft.emptyWeightLb)}
            {field("momentIndex", "Moment / 1000", aircraft.momentIndex)}
          </div>
        </Disclosure>}
      </Section>
      <Section title="搭乗者">
        <div className="wb-grid">
          {input.occupants.map(({ seat, name, weightLb, occupied }) => {
            const label = seatNames[seat];
            const selected = edits[`${seat}.person`] ?? (occupied || manualSeats[seat] ? "manual" : "");
            return <div className="wb-seat" key={seat}>
              <label>{label}
                <Select aria-label={label + " 搭乗者区分"} value={selected} onChange={event => {
                  const person = event.target.value;
                  setManualSeats({ ...manualSeats, [seat]: person === "manual" });
                  if (person) edit(`${seat}.person`, person === "manual" ? "" : person);
                  else {
                    const next = { ...edits };
                    delete next[`${seat}.person`];
                    delete next[`${seat}.name`];
                    delete next[`${seat}.weightLb`];
                    setEdits(next);
                  }
                }}>
                  <option value="">空席</option>
                  {(!!masters?.profile.length || selected === "profile") && <option value="profile">本人</option>}
                  {selected.startsWith("instructor:") && !masters?.instructor.some(row => selected === `instructor:${row.id}`) &&
                    <option value={selected}>教官（未取得）</option>}
                  {masters?.instructor.map(row => <option key={row.id} value={`instructor:${row.id}`}>教官　{row.value.name}</option>)}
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
      <Section title="手荷物">
        <div className="wb-baggage">
          {field("fixedLb", "固定 (lb)", baggage.fixedLb)}
          {field("perPersonLb", "1人当たり (lb)", baggage.perPersonLb)}
          <span>搭乗人数<strong>{input.occupants.filter(p => p.occupied).length}名</strong></span>
          <span>合計<strong>{baggage.totalLb ?? "—"} lb</strong></span>
        </div>
      </Section>
      <Section title="滑走路・気象・QNH">
        <datalist id="wb-rjfm-runways">
          {rjfmRunways.map(runway => <option key={runway} value={runway} />)}
        </datalist>
        <div className="wb-grid">
          {ends.map(end => {
            const weather = input[end];
            const label = end === "departure" ? "出発" : "到着";
            return <div className="wb-weather" key={end}>
              <strong>{label}（{weather.icao ?? "未設定"}）</strong>
              {field(`${end}.runway`, "RWY", weather.runway, label + " ",
                weather.icao === rjfmReference.airport.icao ? "wb-rjfm-runways" : undefined, weather.weatherForecast?.targetJst)}
              {field(`${end}.oatC`, "OAT (℃)", weather.oatC, label + " ")}
              {field(`${end}.windFromDeg`, "風向 (°)", weather.windFromDeg, label + " ", undefined, weather.weatherForecast?.targetJst)}
              {field(`${end}.windKt`, "風速 (kt)", weather.windKt, label + " ", undefined, weather.weatherForecast?.targetJst)}
              {field(`${end}.qnhInHg`, "QNH (inHg)", weather.qnhInHg, label + " ")}
            </div>;
          })}
        </div>
      </Section>
    </fieldset>
    <div>
      {!initial && <p role="alert">入力形式を確認してください。</p>}
      {saveError && <p role="alert">保存できませんでした。通信状態や入力内容を確認して再度保存してください。</p>}
      <div className="wb-actions">
        <Button variant="plain" disabled={busy} onClick={close}>キャンセル</Button>
        <Button variant="primary" disabled={busy || !initial || !dirty || !!invalid.length || invalidFuel}
          onClick={async () => {
            setSaveError(false);
            if (!await onApply(edits, fuel && fobGal === null ? Number(fuel) : null)) setSaveError(true);
          }}>{fuel && fobGal === null ? "FUELへ反映" : "下書きに反映"}</Button>
      </div>
    </div>
  </Dialog>;
}
