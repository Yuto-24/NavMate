import { useEffect, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { Button, Dialog, IconButton, Input, Section, SegmentedControl, Select } from "./ui";
import { validWbValue, type WbKind, type WbRepository, type WbRow } from "../weightBalance";
import "./WeightBalanceDialog.css";

const tabs = [
  { value: "aircraft", label: "機体" }, { value: "instructor", label: "教官" },
  { value: "baggage", label: "手荷物" }, { value: "profile", label: "個人" },
] as const;
const titles = { aircraft: "機体", instructor: "教官", baggage: "手荷物", profile: "個人プロフィール" };
const messages = {
  loading: "読み込み中…",
  loaded: "",
  saving: "",
  saved: "保存しました。",
  added: "追加しました。",
  conflict: "別の端末または他のアカウントで内容が更新されました。最新の状態を読み込んでから、もう一度保存してください。",
  loadError: "W&B設定を読み込めませんでした。通信状態を確認し、時間をおいてもう一度お試しください。",
  unconfirmed: "保存結果を確認できませんでした。再読込して内容が反映されているか確認してください。",
  duplicate: "同じ機体登録記号がすでに登録されています。別の記号を入力するか、登録済みの機体を選んで更新してください。",
  invalid: "入力内容に誤りがあります。該当箇所を見直してください。",
};
type Draft = Record<string, string>;
function inputs(row?: WbRow): Draft {
  return Object.fromEntries(Object.entries(row?.value ?? {}).map(([key, value]) => [key, String(value)]));
}
function numeric(text: string | undefined) {
  return text?.trim() ? Number(text) : NaN;
}

export function WeightBalanceDialog({ repository, onClose }: { repository: () => WbRepository; onClose: () => void }) {
  const tabGroup = useRef<HTMLDivElement>(null);
  const [kind, setKind] = useState<WbKind>("aircraft");
  const [rows, setRows] = useState<WbRow[]>([]);
  const [selected, setSelected] = useState<WbRow>();
  const [draft, setDraft] = useState<Draft>({});
  const [status, setStatus] = useState<keyof typeof messages>("loading");
  const [reload, setReload] = useState(0);
  const multiple = kind === "aircraft" || kind === "instructor";
  const adding = multiple && !selected;
  const busy = status === "loading" || status === "saving";
  const retry = status === "loadError" || status === "conflict" || status === "unconfirmed";
  const initial = inputs(selected);
  const dirty = Object.keys(draft).some(key => draft[key] !== (initial[key] ?? ""));
  const discard = () => !dirty || window.confirm("保存していない入力内容があります。破棄して続けますか？");
  const close = () => { if (discard()) onClose(); };

  function select(row?: WbRow) {
    setSelected(row);
    setDraft(inputs(row));
    setStatus("loaded");
  }
  function refresh(next: WbKind) {
    if (!discard()) {
      if (next !== kind) tabGroup.current?.querySelector<HTMLInputElement>(`input[value="${kind}"]`)?.focus({ preventScroll: true });
      return;
    }
    if (next !== kind) {
      setKind(next);
      setRows([]);
      select();
    }
    setStatus("loading");
    setReload(value => value + 1);
  }
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const result = await repository().list(kind);
        if (cancelled) return;
        setRows(result);
        select(result.find(item => item.id === selected?.id) ?? result[0]);
      } catch {
        if (!cancelled) setStatus("loadError");
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [repository, kind, reload]);

  const weight = numeric(draft.emptyWeightLb);
  const moment = numeric(draft.momentIndex);
  const arm = moment * 1000 / weight;
  async function save() {
    if (busy || retry) return;
    const id = selected?.id ?? (kind === "aircraft" ? draft.registration?.trim() ?? ""
      : kind === "instructor" ? crypto.randomUUID() : kind);
    const value = kind === "aircraft" ? {
      registration: id, emptyWeightLb: weight, momentIndex: moment, applicability: draft.applicability?.trim() ?? "",
    } : kind === "baggage" ? {
      fixedLb: numeric(draft.fixedLb), perPersonLb: numeric(draft.perPersonLb),
    } : { name: draft.name?.trim() ?? "", weightLb: numeric(draft.weightLb) };
    if (!validWbValue(kind, id, value)) { setStatus("invalid"); return; }
    setStatus("saving");
    try {
      const saved = await repository().save(kind, { id, revision: selected?.revision ?? 0, value });
      if (!saved) { setStatus(adding && kind === "aircraft" ? "duplicate" : "conflict"); return; }
      setRows(selected ? rows.map(item => item.id === id ? saved : item) : [...rows, saved]);
      select(saved);
      setStatus(adding ? "added" : "saved");
    } catch {
      setStatus("unconfirmed");
    }
  }
  function field(key: string, label: string, number = false) {
    return <label>{label}
      <Input name={key} value={draft[key] ?? ""} required type={number ? "number" : "text"}
        inputMode={number ? "decimal" : undefined} min={number ? 0 : undefined} step={number ? "any" : undefined}
        pattern={key === "registration" ? "[A-Z0-9]+(-[A-Z0-9]+)*" : undefined}
        onChange={event => { setDraft({ ...draft, [key]: event.target.value }); setStatus("loaded"); }} />
    </label>;
  }

  return <Dialog open className="compact-modal wb-dialog" labelledBy="wb-title" onClose={close}
    busy={status === "saving"} dismissOnBackdrop={false}>
    <div className="modal-heading">
      <h2 id="wb-title">W&amp;B設定</h2>
      <div className="wb-actions">
        <IconButton aria-label="W&B設定を再読込" disabled={busy} onClick={() => refresh(kind)}><RefreshCw size={17} /></IconButton>
        <IconButton aria-label="W&B設定を閉じる" disabled={status === "saving"} onClick={close}><X size={20} /></IconButton>
      </div>
    </div>
    <div ref={tabGroup}>
      <SegmentedControl label="W&B設定の項目切替" name="wb-kind" options={tabs} value={kind}
        disabled={status === "saving"} onChange={refresh} />
    </div>
    <Section title={titles[kind] + (kind === "profile" ? "（本人のみ）" : "（全員共通）")}
      actions={multiple && selected && <Button disabled={busy || retry} onClick={() => { if (discard()) select(); }}>新規追加</Button>}>
      {messages[status] && <div className="wb-message"
        role={retry || status === "duplicate" || status === "invalid" ? "alert" : "status"}>
        {messages[status]}
        {retry && <Button onClick={() => refresh(kind)}>{status === "loadError" ? "再試行" : "最新を再読込"}</Button>}
      </div>}
      {(!(status === "loading" || status === "loadError") || selected || dirty) &&
        <form autoComplete="off" onSubmit={event => { event.preventDefault(); void save(); }}>
          <fieldset disabled={busy || retry}>
            {multiple && selected && <label>{kind === "aircraft" ? "登録済み機体" : "登録済み教官"}
              <Select value={selected.id} onChange={event => {
                if (discard()) select(rows.find(item => item.id === event.target.value));
              }}>
                {rows.map(({ id, value }) => <option key={id} value={id}>{"name" in value ? value.name : id}</option>)}
              </Select>
            </label>}
            {kind === "aircraft" ? <>
              {adding && field("registration", "機体登録記号")}
              <div className="wb-pair">
                {field("emptyWeightLb", "Basic Empty Weight (lb)", true)}
                {field("momentIndex", "Moment ÷ 1000", true)}
              </div>
              <label>算出 Arm (in)<Input readOnly value={weight > 0 && moment > 0 && Number.isFinite(arm) ? arm.toFixed(1) : "—"} /></label>
              {field("applicability", "資料の適用情報")}
            </> : kind === "baggage" ? <div className="wb-pair">
              {field("fixedLb", "固定手荷物 (lb)", true)}
              {field("perPersonLb", "1人当たり手荷物 (lb)", true)}
            </div> : <div className="wb-pair">
              {field("name", "氏名")}
              {field("weightLb", "体重 (lb)", true)}
            </div>}
          </fieldset>
          <div className="wb-actions">
            {adding && rows.length > 0 && <Button disabled={busy} onClick={() => { if (discard()) select(rows[0]); }}>キャンセル</Button>}
            <Button type="submit" variant="primary" disabled={busy || retry || !dirty}>
              {status === "saving" ? adding ? "追加中…" : "保存中…" : adding ? "追加" : "保存"}
            </Button>
          </div>
        </form>}
    </Section>
  </Dialog>;
}
