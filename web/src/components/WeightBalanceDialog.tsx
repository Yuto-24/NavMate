import { useEffect, useRef, useState } from "react";
import { ChevronRight, RefreshCw, X } from "lucide-react";
import { Button, Dialog, Disclosure, IconButton, Input, Section, SegmentedControl, Select } from "./ui";
import { validWbValue, type WbAction, type WbKind, type WbRepository, type WbRow } from "../weightBalance";
import { changedFields, wbTarget, WeightBalanceChange, WeightBalanceHistory } from "./WeightBalanceChanges";
import "./WeightBalanceDialog.css";

const tabs = [
  { value: "student", label: "学生" }, { value: "instructor", label: "教官" },
  { value: "baggage", label: "手荷物" }, { value: "aircraft", label: "機体" },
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
  const [listFocus, setListFocus] = useState<"add" | { id: string }>();
  const [editingPerson, setEditingPerson] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [archivedId, setArchivedId] = useState("");
  const reviewTrigger = useRef<HTMLElement | null>(null);
  const [pending, setPending] = useState<{ row: WbRow; action: WbAction }>();
  const [draft, setDraft] = useState<Draft>({});
  const [status, setStatus] = useState<keyof typeof messages>("loading");
  const [reload, setReload] = useState(0);
  const people = kind === "student" || kind === "instructor";
  const personList = people && !editingPerson && !selected;
  const multiple = kind !== "baggage";
  const active = rows.filter(row => !row.withdrawn);
  const archived = rows.filter(row => row.withdrawn);
  const retired = archived.find(row => row.id === archivedId) ?? archived[0];
  const adding = multiple && !selected;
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
    setEditingPerson(false);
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
      setArchivedId("");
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
        if (!people) setShowDeleted(false);
        const available = result.filter(item => !!item.withdrawn === (people && showDeleted));
        select(available.find(item => item.id === selected?.id) ?? (people ? undefined : available[0]));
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
      : multiple ? crypto.randomUUID() : kind);
    const name = draft.name === initial.name ? initial.name ?? "" : draft.name?.trim() ?? "";
    const value = kind === "aircraft" ? {
      registration: id, emptyWeightLb: weight, momentIndex: moment,
    } : kind === "baggage" ? {
      fixedLb: numeric(draft.fixedLb), perPersonLb: numeric(draft.perPersonLb),
    } : { name, weightLb: numeric(draft.weightLb) };
    if (!validWbValue(kind, id, value)) { setStatus("invalid"); return; }
    if (adding && archived.some(item => item.id === id)) { setStatus("archived"); return; }
    confirmChange("save", { id, revision: selected?.revision ?? 0, value });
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
      if (saved.withdrawn && people) setListFocus("add");
      if (saved.withdrawn && kind === "aircraft") setArchivedId(saved.id);
      select(saved.withdrawn ? (people ? undefined : next.find(item => !item.withdrawn)) : saved);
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
    return <label>{label}
      <Input autoFocus={people && key === "name"} name={key} value={draft[key] ?? ""} required type={number ? "number" : "text"}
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
    <Section title={titles[kind] + (kind === "student" ? "（本人のみ）" : "（全員共通）")}
      actions={multiple && !pending && !busy && !retry && !editingPerson && <div className="wb-actions">
        {people && selected ? <Button autoFocus onClick={() => {
          setListFocus({ id: selected.id });
          select();
        }}>一覧へ戻る</Button> : <>
          {kind !== "student" && <Button onClick={() => {
            if (!discard()) return;
            setListFocus(undefined);
            select(people ? undefined : selected ?? active[0]);
            setShowDeleted(!showDeleted);
          }}>{showDeleted ? "登録済みに戻る" : `削除済み（${archived.length}）`}</Button>}
          {!showDeleted && (personList || selected) && <Button autoFocus={personList && listFocus === "add"} onClick={() => {
            if (!discard()) return;
            if (people) setListFocus("add");
            select();
            setEditingPerson(people);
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
        {personList ? !busy && !retry && <PersonList rows={showDeleted ? archived : active} onSelect={select} returnId={listFocus === "add" ? undefined : listFocus?.id}
          empty={showDeleted ? "削除済みの教官はありません。" : `${titles[kind]}はまだ登録されていません。`} />
        : people && selected && !editingPerson ? <div className="wb-person-detail">
          <WeightBalanceChange before={null} after={selected} />
          {!busy && !retry && <>
            <div className="wb-actions">
              {selected.withdrawn ? <Button onClick={() => confirmChange("restore", selected)}>復元</Button> : <>
                <Button variant="primary" onClick={() => setEditingPerson(true)}>変更</Button>
                <Button variant="danger" onClick={() => confirmChange("withdraw", selected)}>この{titles[kind]}を削除</Button>
              </>}
            </div>
            {history(selected)}
          </>}
        </div> : showDeleted ? <div className="wb-deleted">
          {retired ? <>
            <label>削除済みの機体
              <Select value={retired.id} disabled={busy || retry} onChange={event => setArchivedId(event.target.value)}>
                {archived.map(row => <option key={row.id} value={row.id}>{wbTarget(row)}</option>)}
              </Select>
            </label>
            <WeightBalanceChange before={null} after={retired} />
            <div className="wb-actions">
              <Button disabled={busy || retry} onClick={() => confirmChange("restore", retired)}>復元</Button>
            </div>
            {!busy && !retry && history(retired)}
          </> : <p>削除済みの項目はありません。</p>}
        </div> : <>
          {(!(status === "loading" || status === "loadError") || selected || dirty) &&
            <form autoComplete="off" onSubmit={event => { event.preventDefault(); review(); }}>
              <fieldset disabled={busy || retry}>
                {kind === "aircraft" && selected && <label>登録済み機体
                  <Select value={selected.id} onChange={event => {
                    if (discard()) select(active.find(item => item.id === event.target.value));
                  }}>
                    {active.map(({ id }) => <option key={id} value={id}>{id}</option>)}
                  </Select>
                </label>}
                {kind === "aircraft" ? <>
                  {adding && field("registration", "機体登録記号")}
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
                {(people || (adding && active.length > 0)) && <Button disabled={busy || (people && retry)}
                  onClick={() => { if (discard()) select(people ? selected : active[0]); }}>キャンセル</Button>}
                <Button type="submit" variant="primary" disabled={busy || retry || !dirty}>
                  {adding ? "追加内容を確認" : "保存内容を確認"}
                </Button>
              </div>
              {kind === "aircraft" && selected && !busy && !retry && <Disclosure key={selected.id} title="詳細">
                <div className="wb-actions">
                  <Button variant="danger" disabled={dirty} onClick={() => confirmChange("withdraw", selected)}>
                    この{titles[kind]}を削除
                  </Button>
                </div>
              </Disclosure>}
            </form>}
          {!people && selected && !busy && !retry && history(selected)}
        </>}
      </div>
    </Section>
  </Dialog>;
}

function PersonList({ rows, empty, onSelect, returnId }: {
  rows: WbRow[]; empty: string; onSelect: (row: WbRow) => void; returnId?: string;
}) {
  if (!rows.length) return <p className="wb-empty">{empty}</p>;
  return <ul className="wb-people">
    {rows.map(row => <li key={row.id}>
      <Button variant="plain" size="large" className="wb-person" autoFocus={row.id === returnId} onClick={() => onSelect(row)}>
        <strong>{wbTarget(row)}</strong>
        <span>{"weightLb" in row.value && row.value.weightLb} lb</span>
        <ChevronRight size={17} aria-hidden="true" />
      </Button>
    </li>)}
  </ul>;
}
