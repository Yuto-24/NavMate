import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button, Dialog, IconButton, Input, Section, Select } from "./ui";
import { buildWbInput, ends, loadWbMasters, readWbEdits, type WbEdits, type WbMasters, type WbValue } from "../weightBalanceInput";
import { sameProjectContent } from "../projectLoad";
import type { Project, WebState } from "../types";
import type { WbRepository } from "../weightBalance";
import "./WbConditionsDialog.css";

type Props = {
  state: WebState & { project: Project };
  original: Project;
  current: boolean;
  fobGal: number | null;
  busy: boolean;
  repository?: () => WbRepository;
  onApply: (edits: WbEdits, fuel: number | null) => Promise<boolean>;
  onClose: () => void;
};
const seatNames = { frontLeft: "前席左", frontRight: "前席右", rearLeft: "後席左", rearRight: "後席右" };
const sources = { manual: "手動", missing: "未取得", inapplicable: "適用外", profile: "本人", project: "自動",
  taf: "TAF", navlog: "NAV LOG", master: "自動", ftd: "FTD" };

export function WbConditionsDialog({ state, original, current, fobGal, busy, repository, onApply, onClose }: Props) {
  const initial = readWbEdits(original);
  const [edits, setEdits] = useState<WbEdits>(initial ?? {});
  const [masters, setMasters] = useState<WbMasters | null>(null);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(!!repository);
  const [failed, setFailed] = useState(false);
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

  const { input, invalid } = buildWbInput(state, current, fobGal, masters, edits);
  const { aircraft, flight, baggage } = input;
  const invalidFuel = fuel !== "" && (!Number.isFinite(+fuel) || +fuel <= 0 || +fuel > 200);
  const dirty = !!fuel || !sameProjectContent(initial ?? {}, edits);
  const close = () => { if (!dirty || window.confirm("変更を破棄しますか？")) onClose(); };
  function edit(key: keyof WbEdits, value: string) {
    const next = { ...edits };
    if (value) next[key] = value;
    else delete next[key];
    setEdits(next);
  }
  function field(key: keyof WbEdits, label: string, value: WbValue<string | number>, prefix = "") {
    const text = key === "registration" || key.endsWith(".name") || key.endsWith(".runway");
    return <label><span>{label} <small>{sources[value.source]}</small></span>
      <Input aria-label={prefix + label} title={value.source === "manual" ? "空欄で自動取得に戻す" : undefined} inputMode={text ? "text" : "decimal"}
        value={edits[key] ?? value.value ?? ""} aria-invalid={invalid.includes(key)}
        onChange={event => edit(key, event.target.value)} />
      {invalid.includes(key) && <small role="alert">入力形式を確認してください。</small>}
    </label>;
  }
  const eta = flight && new Date(Date.parse(flight.etaUtc) + 9 * 3600000).toISOString();
  return <Dialog open labelledBy="wb-conditions-title" className="wb-conditions" onClose={close}
    busy={busy} dismissOnBackdrop={false}>
    <div className="modal-heading">
      <h2 id="wb-conditions-title">W&amp;B条件確認</h2>
      <IconButton aria-label="W&B条件の確認を閉じる" disabled={busy} onClick={close}><X size={20} /></IconButton>
    </div>
    <fieldset disabled={busy || !initial} className="wb-scroll">
      <Section title="フライト・燃料">
        <div className="wb-summary">
          <strong>{input.flightDate}　{input.departure.icao} → {input.arrival.icao}</strong>
          <span>ETD {input.etdJst.slice(11,16)} JST</span>
          <span>ETE {flight ? (flight.eteSeconds / 60).toFixed(1) : "—"} min</span>
          <span>ETA {eta ? eta.slice(5,16).replace("T", " ") : "—"} JST</span>
          {fobGal !== null ? <span>FOB {fobGal} gal</span> :
            <label>FOB (gal) → FUEL<Input type="number" min="0" max="200" step="any"
              value={fuel} onChange={event => setFuel(event.target.value)} aria-invalid={invalidFuel} /></label>}
          <span>地上燃料 {flight?.ground.gal ?? "—"} gal</span>
          <span>BOF {flight?.navBofGal ?? "—"} gal</span>
        </div>
        {invalidFuel && <p role="alert">FUELは0より大きく200 gal以下で入力してください。</p>}
        {!flight && <p role="status">最新の計算結果がありません。条件を確認して再計算してください。</p>}
      </Section>
      <Section title="機体・適用情報" actions={repository &&
        <Button disabled={loading} onClick={() => setReload(reload + 1)}>マスター再読込</Button>}>
        {failed && <p role="alert">登録情報を読み込めませんでした。通信状態を確認して再読込してください。</p>}
        {loading && <p role="status">読み込み中…</p>}
        <div className="wb-grid">
          {field("registration", "登録記号", aircraft.registration)}
          {masters && <label>機体 (SR22 G6)<Select aria-label="機体 (SR22 G6)" value={edits.registration ?? ""}
            onChange={event => edit("registration", event.target.value)}>
            <option value="">自動</option>
            {edits.registration && !masters.aircraft.some(row => row.id === edits.registration) &&
              <option value={edits.registration}>{edits.registration}</option>}
            {masters.aircraft.map(row => <option key={row.id}>{row.id}</option>)}
          </Select></label>}
          {field("emptyWeightLb", "自重 (lb)", aircraft.emptyWeightLb)}
          {field("momentIndex", "Moment/1000", aircraft.momentIndex)}
          <span>適用情報　{aircraft.applicability ?? "—"}</span>
        </div>
      </Section>
      <Section title="搭乗者・手荷物">
        <div className="wb-grid">
          {input.occupants.map(({ seat, name, weightLb }) => {
            const label = seatNames[seat];
            const selected = edits[`${seat}.person`] ?? "";
            return <div className="wb-group" key={seat}>
              <strong>{label}</strong>
              {(masters || selected) && <Select aria-label={label + " 搭乗者"} value={selected}
                onChange={event => edit(`${seat}.person`, event.target.value)}>
                <option value="">手入力</option>
                {(!!masters?.profile.length || selected === "profile") && <option value="profile">本人</option>}
                {selected && selected !== "profile" && !masters?.instructor.some(row => selected === `instructor:${row.id}`) &&
                  <option value={selected}>教官（未取得）</option>}
                {masters?.instructor.map(row => <option key={row.id} value={`instructor:${row.id}`}>教官　{row.value.name}</option>)}
              </Select>}
              {field(`${seat}.name`, "氏名", name, label)}
              {field(`${seat}.weightLb`, "体重 (lb)", weightLb, label)}
            </div>;
          })}
          {field("fixedLb", "手荷物（固定）lb", baggage.fixedLb)}
          {field("perPersonLb", "手荷物（1人あたり）lb", baggage.perPersonLb)}
          <span>手荷物合計 {baggage.totalLb ?? "—"} lb</span>
        </div>
      </Section>
      <Section title="出発・到着条件">
        <div className="wb-grid">
          {ends.map(end => {
            const weather = input[end];
            const label = end === "departure" ? "出発" : "到着";
            return <div className="wb-group" key={end}>
              <strong>{label} {weather.icao}</strong>
              {field(`${end}.runway`, "RWY", weather.runway, label)}
              {field(`${end}.oatC`, "OAT (℃)", weather.oatC, label)}
              {field(`${end}.windFromDeg`, "風向 (°)", weather.windFromDeg, label)}
              {field(`${end}.windKt`, "風速 (kt)", weather.windKt, label)}
              {field(`${end}.qnhInHg`, "QNH (inHg)", weather.qnhInHg, label)}
            </div>;
          })}
        </div>
      </Section>
    </fieldset>
    <div>
      {!initial && <p role="alert">入力形式を確認してください。</p>}
      {saveError && <p role="alert">保存できませんでした。通信状態や入力内容を確認して再度保存してください。</p>}
      <div className="wb-actions">
        <Button disabled={busy} onClick={close}>キャンセル</Button>
        <Button variant="primary" disabled={busy || !initial || !dirty || !!invalid.length || invalidFuel}
          onClick={async () => {
            setSaveError(false);
            if (!await onApply(edits, fuel && fobGal === null ? Number(fuel) : null)) setSaveError(true);
          }}>{fuel && fobGal === null ? "FUELへ反映" : "下書きに反映"}</Button>
      </div>
    </div>
  </Dialog>;
}
