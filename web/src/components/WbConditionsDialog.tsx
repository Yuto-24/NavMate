import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { Button, Dialog, IconButton, Input, Section, Select } from "./ui";
import { buildWbInput, ends, loadWbMasters, readWbEdits, type WbEdits, type WbMasters, type WbValue } from "../weightBalanceInput";
import { sameProjectContent } from "../projectLoad";
import type { PlatformFile } from "../platform";
import { ApplicationError } from "../application";
import type { Project, WebState } from "../types";
import type { WbRepository } from "../weightBalance";
import "./WbConditionsDialog.css";

type Props = {
  state: WebState & { project: Project };
  original: Project;
  current: boolean;
  fobGal: number | null;
  busy: boolean;
  excel?: { read: () => Promise<WebState & { project: Project }>; save: (file: PlatformFile) => Promise<void> };
  repository?: () => WbRepository;
  onApply: (edits: WbEdits, fuel: number | null) => Promise<boolean>;
  onClose: () => void;
};
const seatNames = { frontLeft: "前左席", frontRight: "前右席", rearLeft: "後左席", rearRight: "後右席" };
const sources = { manual: "手動", missing: "未取得", inapplicable: "適用外", profile: "本人", project: "自動",
  taf: "TAF", navlog: "NAV LOG", master: "マスター", ftd: "FTD" };

export function WbConditionsDialog({ state, original, current, fobGal, busy: parentBusy, excel, repository, onApply, onClose }: Props) {
  const initial = readWbEdits(original);
  const [edits, setEdits] = useState<WbEdits>(initial ?? {});
  const [masters, setMasters] = useState<WbMasters | null>(null);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(!!repository);
  const [failed, setFailed] = useState(false);
  const [cleared, setCleared] = useState<keyof WbEdits>();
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

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const busy = parentBusy || exporting;
  const { input, confirmed, invalid } = buildWbInput(state, current, fobGal, masters, edits);
  const { aircraft, flight, baggage } = input;
  const invalidFuel = fuel !== "" && (!Number.isFinite(+fuel) || +fuel <= 0 || +fuel > 200);
  const dirty = !!fuel || !sameProjectContent(initial ?? {}, edits);
  const close = () => { if (!dirty || window.confirm("未反映の変更を破棄しますか？")) onClose(); };
  function edit(key: keyof WbEdits, value: string) {
    const next = { ...edits };
    if (value) next[key] = value;
    else delete next[key];
    setEdits(next);
  }
  function field(key: keyof WbEdits, label: string, value: WbValue<string | number>, prefix = "") {
    const registration = key === "registration";
    const text = registration || key.endsWith(".name") || key.endsWith(".runway");
    const error = invalid.includes(key);
    const manual = value.source === "manual";
    const id = "wb-" + key;
    const automatic = value.value ?? "";
    return <div className="wb-field">
      <label htmlFor={id}>{label} <small>{sources[value.source]}</small></label>
      <div className="wb-control">
        <Input id={id} aria-label={prefix + label} inputMode={text ? "text" : "decimal"}
          list={registration && masters ? "wb-registrations" : undefined}
          placeholder={cleared === key ? String(automatic) : registration && masters ? "候補を選択または手入力" : undefined}
          value={edits[key] ?? (cleared === key ? "" : automatic)} aria-invalid={error}
          aria-describedby={error ? id + "-error" : undefined}
          onBlur={() => setCleared(undefined)}
          onChange={event => {
            setCleared(event.target.value ? undefined : key);
            edit(key, event.target.value);
          }} />
        {manual && <IconButton aria-label={prefix + label + "を自動値に戻す"} title="自動に戻す"
          onClick={() => edit(key, "")}><X size={16} /></IconButton>}
      </div>
      {error && <small id={id + "-error"} role="alert">入力形式を確認してください。</small>}
    </div>;
  }
  const latest = useRef(confirmed);
  useLayoutEffect(() => {
    latest.current = parentBusy || !initial || failed || loading ? null : confirmed;
    return () => { latest.current = null; };
  });
  async function exportExcel() {
    if (import.meta.env.MODE !== "wb-preview" || !excel || !confirmed || busy) return;
    setExporting(true);
    setExportError("");
    try {
      const { trialWorkbook } = await import("../wbTrialWorkbook");
      const refreshed = repository ? await loadWbMasters(repository()) : null;
      const snapshot = await excel.read();
      const checked = buildWbInput(snapshot, current, fobGal, refreshed, edits).confirmed;
      if (!checked || !sameProjectContent(latest.current, confirmed) || !sameProjectContent(checked, confirmed)) {
        setMasters(refreshed);
        setExportError("内容が更新されました。最新の状態を確認のうえ、再度出力してください。");
        return;
      }
      await excel.save(trialWorkbook(checked));
    } catch (error) {
      setExportError(error instanceof ApplicationError && error.code === "PROJECT_REVISION_CONFLICT"
        ? "別タブでの更新または同期競合があります。最新状態を開き直してください。"
        : "出力に失敗しました。通信状況と入力内容を確認して再度お試しください。");
    } finally {
      setExporting(false);
    }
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
        {!flight && <p role="status">最新の計算結果がありません。条件を確認して再計算してください。</p>}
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
          {field("registration", "登録記号", aircraft.registration)}
          {masters && <datalist id="wb-registrations">
            {masters.aircraft.map(row => <option key={row.id} value={row.id} />)}
          </datalist>}
          {field("emptyWeightLb", "空虚重量 (lb)", aircraft.emptyWeightLb)}
          {field("momentIndex", "Moment / 1000", aircraft.momentIndex)}
          <span>適用情報<strong>{aircraft.applicability ?? "—"}</strong></span>
        </div>
      </Section>
      <Section title="搭乗者・手荷物">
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
        <div className="wb-baggage">
          {field("fixedLb", "固定手荷物 (lb)", baggage.fixedLb)}
          {field("perPersonLb", "1人あたり手荷物 (lb)", baggage.perPersonLb)}
          <span>搭乗人数<strong>{input.occupants.filter(p => p.occupied).length}名</strong></span>
          <span>手荷物合計<strong>{baggage.totalLb ?? "—"} lb</strong></span>
        </div>
      </Section>
      <Section title="滑走路・気象・QNH">
        <div className="wb-grid">
          {ends.map(end => {
            const weather = input[end];
            const label = end === "departure" ? "出発" : "到着";
            return <div className="wb-weather" key={end}>
              <strong>{label}（{weather.icao ?? "未設定"}）</strong>
              {field(`${end}.runway`, "RWY", weather.runway, label + " ")}
              {field(`${end}.oatC`, "OAT (℃)", weather.oatC, label + " ")}
              {field(`${end}.windFromDeg`, "風向 (°)", weather.windFromDeg, label + " ")}
              {field(`${end}.windKt`, "風速 (kt)", weather.windKt, label + " ")}
              {field(`${end}.qnhInHg`, "QNH (inHg)", weather.qnhInHg, label + " ")}
            </div>;
          })}
        </div>
      </Section>
    </fieldset>
    <div>
      {!initial && <p role="alert">入力形式を確認してください。</p>}
      {saveError && <p role="alert">保存できませんでした。通信状態や入力内容を確認して再度保存してください。</p>}
      {exportError && <p role="alert">{exportError}</p>}
      <div className="wb-actions">
        {excel && <Button className="wb-excel" disabled={busy || loading || failed || !initial || !confirmed}
          onClick={exportExcel}>{exporting ? "出力中..." : "Excel出力（試用）"}</Button>}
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
