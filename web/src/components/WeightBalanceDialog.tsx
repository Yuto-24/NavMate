import { useEffect, useRef, useState } from "react";
import { ChevronRight, RefreshCw, X } from "lucide-react";
import { Button, Dialog, IconButton, Input, Section, SegmentedControl } from "./ui";
import { validWbValue, type WbAction, type WbKind, type WbRepository, type WbRow } from "../weightBalance";
import { changedFields, wbTarget, WeightBalanceChange, WeightBalanceHistory } from "./WeightBalanceChanges";
import "./WeightBalanceDialog.css";

const tabs = [
  { value: "student", label: "学生" }, { value: "instructor", label: "教官" },
  { value: "aircraft", label: "機体" }, { value: "baggage", label: "手荷物" },
] as const;
const titles = { aircraft: "機体", instructor: "教官", baggage: "手荷物", student: "学生" };
const messages = {
  loading: "読み込み中…",
  loaded: "",
  saving: "",
  saved: "保存しました。",
  added: "追加しました。",
  withdrawn: "削除しました。",
  restored: "復元しました。",
  archived: "この登録記号は削除済みです。「削除済み」から復元してください。",
  conflict: "内容が更新または削除されました。最新の状態を読み込んでから、もう一度保存してください。",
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
  const [kind, setKind] = useState<WbKind>("student");
  const [rows, setRows] = useState<WbRow[]>([]);
  const [selected, setSelected] = useState<WbRow>();
  const [listFocus, setListFocus] = useState<"add" | "history" | { id: string }>();
  const [view, setView] = useState<"browse" | "edit" | "history">("browse");
  const [showDeleted, setShowDeleted] = useState(false);
  const reviewTrigger = useRef<HTMLElement | null>(null);
  const [pending, setPending] = useState<{ row: WbRow; action: WbAction }>();
  const [draft, setDraft] = useState<Draft>({});
  const [status, setStatus] = useState<keyof typeof messages>("loading");
  const [reload, setReload] = useState(0);
  const multiple = kind !== "baggage";
  const active = rows.filter(row => !row.withdrawn);
  const archived = rows.filter(row => row.withdrawn);
  const sharedList = kind === "instructor" || kind === "aircraft";
  const adding = multiple && view === "edit" && !selected;
  const busy = status === "loading" || status === "saving";
  const retry = status === "loadError" || status === "conflict" || status === "unconfirmed";
  const initial = inputs(selected);
  const dirty = Object.keys(draft).some(key => draft[key] !== (initial[key] ?? ""));
  const unchanged = pending?.action === "save" && !!selected && !changedFields(selected, pending.row).length;
  const discard = () => !dirty || window.confirm("保存していない入力内容があります。破棄して続けますか？");
  const close = () => {
    if (pending) {
      setPending(undefined);
      requestAnimationFrame(() => reviewTrigger.current?.focus({ preventScroll: true }));
    } else if (discard()) onClose();
  };

  function select(row?: WbRow) {
    setView("browse");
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
      setShowDeleted(false);
      setKind(next);
      setRows([]);
      select();
    }
    setListFocus(undefined);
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
        if (view === "history") setStatus("loaded");
        else select(kind === "baggage" ? result[0]
          : result.find(item => item.id === selected?.id && !!item.withdrawn === showDeleted));
      } catch {
        if (!cancelled) setStatus("loadError");
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [repository, kind, reload]);

  const weight = numeric(draft.emptyWeightLb);
  const moment = numeric(draft.momentIndex);
  function confirmChange(action: WbAction, row: WbRow, trigger: HTMLElement | null) {
    reviewTrigger.current = trigger;
    setPending({ action, row });
  }
  function review(trigger: HTMLElement | null) {
    if (busy || retry || pending || !dirty) return;
    const id = selected?.id ?? (kind === "aircraft" ? draft.registration?.trim() ?? ""
      : multiple ? crypto.randomUUID() : kind);
    const name = draft.name === initial.name ? initial.name ?? "" : draft.name?.trim() ?? "";
    const value = kind === "aircraft" ? {
      registration: id, emptyWeightLb: weight, momentIndex: moment,
    } : kind === "baggage" ? {
      fixedLb: numeric(draft.fixedLb), perPersonLb: numeric(draft.perPersonLb),
    } : { name, weightLb: numeric(draft.weightLb) };
    if (!validWbValue(kind, id, value)) { setStatus("invalid"); return; }
    if (adding && archived.some(item => item.id === id)) { setStatus("archived"); return; }
    confirmChange("save", { id, revision: selected?.revision ?? 0, value }, trigger);
  }
  async function save() {
    if (!pending || busy || retry || unchanged) return;
    const { row, action } = pending;
    setStatus("saving");
    try {
      const saved = await repository().save(kind, row, action);
      if (!saved) { setStatus(action === "save" && adding && kind === "aircraft" ? "duplicate" : "conflict"); return; }
      const next = kind === "student" && saved.withdrawn ? rows.filter(item => item.id !== saved.id)
        : row.revision ? rows.map(item => item.id === row.id ? saved : item) : [...rows, saved];
      setRows(next);
      setShowDeleted(false);
      if (saved.withdrawn) setListFocus("add");
      if (adding) setListFocus({ id: saved.id });
      select(adding || saved.withdrawn ? undefined : saved);
      setStatus(action === "withdraw" ? "withdrawn" : action === "restore" ? "restored" : adding ? "added" : "saved");
    } catch {
      setStatus("unconfirmed");
    } finally {
      setPending(undefined);
    }
  }
  function history(row: WbRow) {
    return kind !== "student" && <WeightBalanceHistory key={`${kind}-${row.id}-${row.revision}`}
      repository={repository} kind={kind} id={row.id} />;
  }
  function field(key: string, label: string, number = false) {
    const first = kind === "aircraft" ? (adding ? "registration" : "emptyWeightLb") : "name";
    return <label>{label}
      <Input autoFocus={key === first} name={key} value={draft[key] ?? ""} required type={number ? "number" : "text"}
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
      <SegmentedControl size="large" label="W&B設定の項目切替" name="wb-kind" options={tabs} value={kind}
        disabled={status === "saving" || !!pending} onChange={refresh} />
    </div>
    <Section title={kind === "student" ? titles[kind] : titles[kind] + (view === "history" ? "の全履歴" : "（全員共通）")}
      actions={multiple && !pending && !busy && !retry && view !== "edit" && <div className="wb-actions">
        {selected || view === "history" ? <Button autoFocus onClick={() => {
          setListFocus(selected ? { id: selected.id } : "history");
          select();
        }}>一覧へ戻る</Button> : <>
          {sharedList && !showDeleted && <Button autoFocus={listFocus === "history"} onClick={() => {
            setStatus("loaded");
            setView("history");
          }}>全履歴</Button>}
          {sharedList && <Button onClick={() => {
            setListFocus(undefined);
            setStatus("loaded");
            setShowDeleted(!showDeleted);
          }}>{showDeleted ? "登録済みに戻る" : `削除済み（${archived.length}）`}</Button>}
          {!showDeleted && <Button autoFocus={listFocus === "add"} onClick={() => {
            setListFocus("add");
            setStatus("loaded");
            setView("edit");
          }}>追加</Button>}
        </>}
      </div>}>
      {!pending && messages[status] && <div className="wb-message"
        role={retry || status === "archived" || status === "duplicate" || status === "invalid" ? "alert" : "status"}>
        {messages[status]}
        {retry && <Button onClick={() => refresh(kind)}>{status === "loadError" ? "再試行" : "最新を再読込"}</Button>}
      </div>}
      {pending && <div className="wb-review" role="group" aria-labelledby="wb-review-title">
        <strong id="wb-review-title">{pending.action === "withdraw" ? "削除の確認"
          : pending.action === "restore" ? "復元の確認" : "変更内容の確認"}</strong>
        {pending.action === "save" ? <>
          <strong>{wbTarget(pending.row)}</strong>
          <WeightBalanceChange before={selected ?? null} after={pending.row} />
        </> : <>
          {kind === "student" ? <p>「{wbTarget(pending.row)}」の登録を削除しますか？ 削除した内容は元に戻せません。</p>
            : pending.action === "withdraw"
            ? <p>「{wbTarget(pending.row)}」を削除しますか？ 全員の選択一覧から外れますが、「削除済み」から復元できます。</p>
            : <p>「{wbTarget(pending.row)}」を元の内容で復元しますか？ 全員の選択一覧に戻ります。</p>}
          <WeightBalanceChange before={null} after={pending.row} />
        </>}
        <div className="wb-actions">
          <Button autoFocus disabled={busy} onClick={close}>{pending.action === "save" ? "入力に戻る" : "キャンセル"}</Button>
          <Button variant={pending.action === "withdraw" ? "danger" : "primary"} disabled={busy || unchanged} onClick={() => void save()}>
            {busy ? "保存中…" : pending.action === "withdraw" ? "削除する" : pending.action === "restore"
              ? "復元する" : adding ? "この内容で追加" : "この内容で保存"}
          </Button>
        </div>
      </div>}
      <div hidden={!!pending}>
        {sharedList && view === "history" ? !busy && !retry &&
          <WeightBalanceHistory repository={repository} kind={kind} />
        : multiple && view === "browse" ? selected ? <div className="wb-detail">
          {kind === "aircraft" && <strong>{wbTarget(selected)}</strong>}
          <WeightBalanceChange before={null} after={selected} />
          {!busy && !retry && <>
            <div className="wb-actions">
              {selected.withdrawn ? <Button onClick={event => confirmChange("restore", selected, event.currentTarget)}>復元</Button>
                : <Button variant="primary" onClick={() => { setStatus("loaded"); setView("edit"); }}>変更</Button>}
            </div>
            {history(selected)}
          </>}
        </div> : !busy && !retry && <RecordList rows={showDeleted ? archived : active} onSelect={select}
          returnId={typeof listFocus === "object" ? listFocus.id : undefined}
          empty={showDeleted ? `削除済みの${titles[kind]}はありません。` : `${titles[kind]}はまだ登録されていません。`} />
        : <>
          {(!(status === "loading" || status === "loadError") || selected || dirty) &&
            <form autoComplete="off" onSubmit={event => {
              event.preventDefault();
              review((event.nativeEvent as SubmitEvent).submitter);
            }}>
              <fieldset disabled={busy || retry}>
                {kind === "aircraft" ? <>
                  {selected ? <strong>{wbTarget(selected)}</strong> : field("registration", "機体登録記号")}
                  <div className="wb-pair">
                    {field("emptyWeightLb", "自重 (lb)", true)}
                    {field("momentIndex", "Moment ÷ 1000", true)}
                  </div>
                </> : kind === "baggage" ? <div className="wb-pair">
                  {field("fixedLb", "全機共通の固定分 (lb)", true)}
                  {field("perPersonLb", "搭乗者1人あたり (lb)", true)}
                </div> : <div className="wb-pair">
                  {field("name", "氏名")}
                  {field("weightLb", "体重 (lb)", true)}
                </div>}
              </fieldset>
              <div className="wb-actions">
                {multiple && <Button disabled={busy || retry}
                  onClick={() => { if (discard()) select(selected); }}>キャンセル</Button>}
                <Button type="submit" variant="primary" disabled={busy || retry || !dirty}>
                  {adding ? "追加内容を確認" : "保存内容を確認"}
                </Button>
              </div>
              {multiple && selected && !busy && !retry && <div className="wb-delete">
                <Button variant="danger" disabled={dirty} onClick={event => confirmChange("withdraw", selected, event.currentTarget)}>
                  この{titles[kind]}を削除
                </Button>
              </div>}
            </form>}
          {kind === "baggage" && selected && !busy && !retry && history(selected)}
        </>}
      </div>
    </Section>
  </Dialog>;
}

function RecordList({ rows, empty, onSelect, returnId }: {
  rows: WbRow[]; empty: string; onSelect: (row: WbRow) => void; returnId?: string;
}) {
  if (!rows.length) return <p className="wb-empty">{empty}</p>;
  return <ul className="wb-records">
    {rows.map(row => <li key={row.id}>
      <Button variant="plain" size="large" className="wb-record" autoFocus={row.id === returnId} onClick={() => onSelect(row)}>
        <strong>{wbTarget(row)}</strong>
        <span>{"weightLb" in row.value ? row.value.weightLb : "emptyWeightLb" in row.value && row.value.emptyWeightLb} lb</span>
        <ChevronRight size={17} aria-hidden="true" />
      </Button>
    </li>)}
  </ul>;
}
