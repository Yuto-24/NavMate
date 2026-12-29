import { useEffect, useState } from "react";
import type { WbChange, WbRepository, WbRow, WbShared } from "../weightBalance";
import { Button, Disclosure } from "./ui";

function summary({ value, withdrawn }: WbRow) {
  const text = "registration" in value
    ? [value.registration, `Basic Empty Weight (lb) ${value.emptyWeightLb}`, `Moment ÷ 1000 ${value.momentIndex}`, value.applicability]
    : "name" in value ? [value.name, `${value.weightLb} lb`]
    : [`固定手荷物 (lb) ${value.fixedLb}`, `1人当たり手荷物 (lb) ${value.perPersonLb}`];
  return [...(withdrawn ? ["取り下げ済み"] : []), ...text].join(" · ");
}

export function WeightBalanceChange({ before, after }: Pick<WbChange, "before" | "after">) {
  return <dl className="wb-change">
    {before && <><dt>変更前</dt><dd>{summary(before)}</dd></>}
    <dt>{before ? "変更後" : "新規"}</dt><dd>{summary(after)}</dd>
  </dl>;
}

export function WeightBalanceHistory({ repository, kind, id }: {
  repository: () => WbRepository; kind: WbShared; id: string;
}) {
  const [open, setOpen] = useState(false);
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

  return <Disclosure title="変更履歴（共有）" onToggle={event => setOpen(event.currentTarget.open)}>
    {open && (entries === "error" ? <div role="alert" className="wb-message">
      変更履歴を読み込めませんでした。
      <Button onClick={() => setRetry(value => value + 1)}>再読み込み</Button>
    </div> : !entries ? "読み込み中…" : !entries.length ? "まだ変更履歴はありません。"
      : entries.map(({ at, before, after }) => <div className="wb-history" key={after.revision}>
        <strong>版 {after.revision} · {!before ? "追加" : after.withdrawn ? "取り下げ" : before.withdrawn ? "復元" : "更新"}</strong>
        {" "}<time dateTime={at.toISOString()}>{at.toLocaleString("ja-JP")}</time>
        <WeightBalanceChange before={before} after={after} />
      </div>))}
  </Disclosure>;
}
