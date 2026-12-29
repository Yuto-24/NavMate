import { useEffect, useState } from "react";
import type { WbChange, WbRepository, WbRow, WbShared } from "../weightBalance";
import { Button, Disclosure } from "./ui";

export function wbTarget({ value }: WbRow) {
  if ("registration" in value) return value.registration;
  if ("name" in value) return value.name;
  return "手荷物（全機共通）";
}

function fields({ value }: WbRow) {
  if ("registration" in value) return [
    ["自重", value.emptyWeightLb + " lb"], ["Moment ÷ 1000", String(value.momentIndex)],
  ] as const;
  if ("name" in value) return [["氏名", value.name], ["体重", value.weightLb + " lb"]] as const;
  return [["固定分", value.fixedLb + " lb"], ["搭乗者1人あたり", value.perPersonLb + " lb"]] as const;
}

export function changedFields(before: WbRow | null, after: WbRow) {
  const prior = new Map<string, string>(before ? fields(before) : []);
  return fields(after).filter(([label, value]) => prior.get(label) !== value)
    .map(([label, value]) => ({ label, value, previous: prior.get(label) }));
}

export function WeightBalanceChange({ before, after }: Pick<WbChange, "before" | "after">) {
  const changed = changedFields(before, after);
  if (!changed.length) return <span>変更なし</span>;
  return <dl className="wb-change">
    {changed.map(({ label, value, previous }) => <div key={label}>
      <dt>{label}</dt>
      <dd>{before && <><span>{previous}</span> → </>}<strong>{value}</strong></dd>
    </div>)}
  </dl>;
}

export function WeightBalanceHistory({ repository, kind, id }: {
  repository: () => WbRepository; kind: WbShared; id?: string;
}) {
  const [open, setOpen] = useState(id === undefined);
  const [retry, setRetry] = useState(0);
  const [entries, setEntries] = useState<WbChange[] | "error">();
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    async function load() {
      setEntries(undefined);
      try {
        const changes = await repository().history(kind, id);
        if (!cancelled) setEntries(changes);
      } catch {
        if (!cancelled) setEntries("error");
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [open, retry, repository, kind, id]);

  const content = entries === "error" ? <div role="alert" className="wb-message">
      変更履歴を読み込めませんでした。
      <Button onClick={() => setRetry(value => value + 1)}>再読み込み</Button>
    </div> : !entries ? "読み込み中…" : !entries.length ? "まだ変更履歴はありません。"
      : entries.map(({ at, before, after }) => <div className="wb-history" key={`${after.id}-${after.revision}`}>
        {id === undefined && <strong>{wbTarget(after)}</strong>}
        <div className="wb-history-heading">
          <strong>{!before ? "追加" : after.withdrawn ? "削除" : before.withdrawn ? "復元" : "更新"}</strong>
          <time dateTime={at.toISOString()}>{at.toLocaleString("ja-JP")}</time>
        </div>
        {before && !before.withdrawn && !after.withdrawn &&
          <WeightBalanceChange before={before} after={after} />}
      </div>);
  return id === undefined ? <div className="wb-all-history">{content}</div>
    : <Disclosure title="変更履歴（新しい順）" onToggle={event => setOpen(event.currentTarget.open)}>
      {open && content}
    </Disclosure>;
}
