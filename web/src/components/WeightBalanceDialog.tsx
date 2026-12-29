import { useEffect, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { Button, Dialog, Disclosure, IconButton, Input, Section, SegmentedControl, Select } from "./ui";
import { validWbValue, type WbAction, type WbKind, type WbRepository, type WbRow } from "../weightBalance";
import { WeightBalanceChange, WeightBalanceHistory } from "./WeightBalanceChanges";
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
  withdrawn: "取り下げました。",
  restored: "復元しました。",
  archived: "同じ機番は取り下げ済みです（復元できます）。",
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
  const [archivedId, setArchivedId] = useState("");
  const reviewTrigger = useRef<HTMLElement | null>(null);
  const [pending, setPending] = useState<{ row: WbRow; action: WbAction }>();
  const [draft, setDraft] = useState<Draft>({});
  const [status, setStatus] = useState<keyof typeof messages>("loading");
  const [reload, setReload] = useState(0);
  const multiple = kind === "aircraft" || kind === "instructor";
  const active = rows.filter(row => !row.withdrawn);
  const archived = rows.filter(row => row.withdrawn);
  const retired = archived.find(row => row.id === archivedId) ?? archived[0];
  const adding = multiple && !selected;
  const busy = status === "loading" || status === "saving";
  const retry = status === "loadError" || status === "conflict" || status === "unconfirmed";
  const initial = inputs(selected);
  const dirty = Object.keys(draft).some(key => draft[key] !== (initial[key] ?? ""));
  const discard = () => !dirty || window.confirm("保存していない入力内容があります。破棄して続けますか？");
  const close = () => {
    if (pending) {
      setPending(undefined);
      requestAnimationFrame(() => reviewTrigger.current?.focus({ preventScroll: true }));
    } else if (discard()) onClose();
  };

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
        const result = await repository().list(kind, true);
        if (cancelled) return;
        setRows(result);
        const available = result.filter(item => !item.withdrawn);
        select(available.find(item => item.id === selected?.id) ?? available[0]);
      } catch {
        if (!cancelled) setStatus("loadError");
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [repository, kind, reload]);

  const weight = numeric(draft.emptyWeightLb);
  const moment = numeric(draft.momentIndex);
  function confirmChange(action: WbAction, row: WbRow) {
    reviewTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPending({ action, row });
  }
  function review() {
    if (busy || retry || pending || !dirty) return;
    const id = selected?.id ?? (kind === "aircraft" ? draft.registration?.trim() ?? ""
      : kind === "instructor" ? crypto.randomUUID() : kind);
    const value = kind === "aircraft" ? {
      registration: id, emptyWeightLb: weight, momentIndex: moment, applicability: draft.applicability?.trim() ?? "",
    } : kind === "baggage" ? {
      fixedLb: numeric(draft.fixedLb), perPersonLb: numeric(draft.perPersonLb),
    } : { name: draft.name?.trim() ?? "", weightLb: numeric(draft.weightLb) };
    if (!validWbValue(kind, id, value)) { setStatus("invalid"); return; }
    if (adding && archived.some(item => item.id === id)) { setStatus("archived"); return; }
    confirmChange("save", { id, revision: selected?.revision ?? 0, value });
  }
  async function save() {
    if (!pending || busy || retry) return;
    const { row, action } = pending;
    setStatus("saving");
    try {
      const saved = await repository().save(kind, row, action);
      if (!saved) { setStatus(action === "save" && adding && kind === "aircraft" ? "duplicate" : "conflict"); return; }
      const next = row.revision ? rows.map(item => item.id === row.id ? saved : item) : [...rows, saved];
      setRows(next);
      if (saved.withdrawn) setArchivedId(saved.id);
      select(saved.withdrawn ? next.find(item => !item.withdrawn) : saved);
      setStatus(action === "withdraw" ? "withdrawn" : action === "restore" ? "restored" : adding ? "added" : "saved");
    } catch {
      setStatus("unconfirmed");
    } finally {
      setPending(undefined);
    }
  }
  function history(row: WbRow) {
    return kind !== "profile" && <WeightBalanceHistory key={`${kind}-${row.id}-${row.revision}`}
      repository={repository} kind={kind} id={row.id} />;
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
        <IconButton aria-label="W&B設定を再読込" disabled={busy || !!pending} onClick={() => refresh(kind)}><RefreshCw size={17} /></IconButton>
        <IconButton aria-label="W&B設定を閉じる" disabled={status === "saving"} onClick={close}><X size={20} /></IconButton>
      </div>
    </div>
    <div ref={tabGroup}>
      <SegmentedControl label="W&B設定の項目切替" name="wb-kind" options={tabs} value={kind}
        disabled={status === "saving" || !!pending} onChange={refresh} />
    </div>
    <Section title={titles[kind] + (kind === "profile" ? "（本人のみ）" : "（全員共通）")}
      actions={multiple && selected && !pending && <Button disabled={busy || retry} onClick={() => { if (discard()) select(); }}>新規追加</Button>}>
      {!pending && messages[status] && <div className="wb-message"
        role={retry || status === "archived" || status === "duplicate" || status === "invalid" ? "alert" : "status"}>
        {messages[status]}
        {retry && <Button onClick={() => refresh(kind)}>{status === "loadError" ? "再試行" : "最新を再読込"}</Button>}
      </div>}
      {pending && <div className="wb-review" role="group" aria-labelledby="wb-review-title">
        <strong id="wb-review-title">変更内容の確認</strong>
        {pending.action === "withdraw" && <p>
          {kind === "aircraft" ? "この機体を取り下げますか。" : "この教官を取り下げますか。"}
          通常の選択一覧には表示されなくなります。
        </p>}
        {pending.action === "restore" && <p>この対象を通常の選択一覧へ戻しますか。</p>}
        <WeightBalanceChange before={pending.action === "save" ? selected ?? null : pending.row}
          after={{ ...pending.row, withdrawn: pending.action === "withdraw" || undefined }} />
        <div className="wb-actions">
          <Button autoFocus disabled={busy} onClick={close}>入力に戻る</Button>
          <Button variant={pending.action === "withdraw" ? "danger" : "primary"} disabled={busy} onClick={() => void save()}>
            {busy ? "保存中…" : pending.action === "withdraw" ? "取り下げを実行" : pending.action === "restore"
              ? "復元を実行" : adding ? "この内容で追加" : "この内容で保存"}
          </Button>
        </div>
      </div>}
      <div hidden={!!pending}>
        {(!(status === "loading" || status === "loadError") || selected || dirty) &&
          <form autoComplete="off" onSubmit={event => { event.preventDefault(); review(); }}>
            <fieldset disabled={busy || retry}>
              {multiple && selected && <label>{kind === "aircraft" ? "登録済み機体" : "登録済み教官"}
                <Select value={selected.id} onChange={event => {
                  if (discard()) select(active.find(item => item.id === event.target.value));
                }}>
                  {active.map(({ id, value }) => <option key={id} value={id}>{"name" in value ? value.name : id}</option>)}
                </Select>
              </label>}
              {kind === "aircraft" ? <>
                {adding && field("registration", "機体登録記号")}
                <div className="wb-pair">
                  {field("emptyWeightLb", "Basic Empty Weight (lb)", true)}
                  {field("momentIndex", "Moment ÷ 1000", true)}
                </div>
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
              {adding && rows.length > 0 && <Button disabled={busy} onClick={() => { if (discard()) select(active[0]); }}>キャンセル</Button>}
              {multiple && selected && <Button disabled={busy || retry || dirty}
                onClick={() => confirmChange("withdraw", selected)}>取り下げ</Button>}
              <Button type="submit" variant="primary" disabled={busy || retry || !dirty}>
                {adding ? "追加内容を確認" : "保存内容を確認"}
              </Button>
            </div>
          </form>}
        {selected && !busy && !retry && history(selected)}
        {multiple && retired && !busy && !retry && <Disclosure key={kind} title="取り下げ済み">
          <label>{kind === "aircraft" ? "取り下げ済みの機体" : "取り下げ済みの教官"}
            <Select value={retired.id} onChange={event => setArchivedId(event.target.value)}>
              {archived.map(({ id, value }) => <option key={id} value={id}>{"name" in value ? value.name : id}</option>)}
            </Select>
          </label>
          <div className="wb-actions">
            <Button disabled={dirty} onClick={() => confirmChange("restore", retired)}>復元する</Button>
          </div>
          {history(retired)}
        </Disclosure>}
      </div>
    </Section>
  </Dialog>;
}
