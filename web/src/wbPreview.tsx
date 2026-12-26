import { useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/noto-sans-jp";
import "./app.css";
import "./wbPreview.css";
import { Button, Input, ModeCheckbox, Section, SegmentedControl, Select } from "./components/ui";
import { nextWbRow, validWbValue, type WbKind, type WbRow } from "./weightBalance";

const kinds = [
  { value: "aircraft", label: "機体" }, { value: "instructor", label: "教官" },
  { value: "baggage", label: "手荷物" }, { value: "profile", label: "個人プロフィール" },
] as const;
const people = [{ value: "A", label: "試用者A" }, { value: "B", label: "試用者B" }] as const;
type User = typeof people[number]["value"];
const titles = { aircraft: "機体（共通）", instructor: "教官（共通）", baggage: "手荷物（共通）", profile: "個人プロフィール（本人のみ）" };
const person = { name: "氏名", weightLb: "体重 (lb)" };
const fields = {
  aircraft: { registration: "登録記号", applicability: "資料適用情報", emptyWeightLb: "Basic Empty Weight (lb)",
    armIn: "Arm (in)", momentLbIn: "Moment (lb·in)" },
  instructor: person, profile: person, baggage: { fixedLb: "固定 (lb)", perPersonLb: "1人当たり (lb)" },
};
const shared: Record<Exclude<WbKind, "profile">, WbRow[]> = {
  aircraft: [
    { id: "TEST-A", revision: 1, value: { registration: "TEST-A", emptyWeightLb: 2000, armIn: 140, momentLbIn: 280000, applicability: "SR22 G6 試用資料 Rev.A" } },
    { id: "TEST-B", revision: 1, value: { registration: "TEST-B", emptyWeightLb: 2100, armIn: 142, momentLbIn: 298200, applicability: "SR22 G6 試用資料 Rev.B" } },
  ],
  instructor: [
    { id: "a", revision: 1, value: { name: "教官A", weightLb: 165 } },
    { id: "b", revision: 1, value: { name: "教官B", weightLb: 130 } },
  ],
  baggage: [{ id: "baggage", revision: 1, value: { fixedLb: 15, perPersonLb: 3 } }],
};
const profiles: Record<User, WbRow<"profile">[]> = {
  A: [{ id: "profile", revision: 1, value: { name: "個人A", weightLb: 154 } }],
  B: [{ id: "profile", revision: 1, value: { name: "個人B", weightLb: 121 } }],
};

const numericField = (key: string) => !["registration", "applicability", "name"].includes(key);

function Editor({ kind, rows, offline }: { kind: WbKind; rows: WbRow[]; offline: boolean }) {
  const multiple = kind === "aircraft" || kind === "instructor";
  const [row, setRow] = useState<WbRow | undefined>(offline ? undefined : rows[0]);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(offline ? "load" : "");
  const [reset, setReset] = useState(0);
  function select(next?: WbRow) {
    if (offline) { setError("load"); setSaved(false); return; }
    setRow(next);
    setConflict(false);
    setError("");
    setSaved(false);
    setReset(reset + 1);
  }
  function save(form: HTMLFormElement) {
    const data = new FormData(form);
    const value = Object.fromEntries(Array.from(data, ([key, input]) => {
      const text = String(input).trim();
      return [key, numericField(key) && text ? Number(text) : text];
    }));
    const id = row?.id ?? (kind === "aircraft" ? String(data.get("registration") ?? "").trim() : crypto.randomUUID());
    setSaved(false);
    if (!validWbValue(kind, id, value)) { setError("invalid"); return; }
    if (offline) { setError("save"); return; }
    const index = rows.findIndex(item => item.id === id);
    const current = rows[index];
    if (current && !row) { setError("duplicate"); return; }
    if (conflict && current) {
      const v = current.value;
      const changed = "weightLb" in v ? { ...v, weightLb: v.weightLb + 1 }
        : "fixedLb" in v ? { ...v, fixedLb: v.fixedLb + 1 } : { ...v, applicability: v.applicability + " (Rev.B)" };
      rows[index] = { id, revision: current.revision + 1, value: changed };
      setConflict(false);
    }
    const next = nextWbRow(kind, { id, revision: row?.revision ?? 0, value }, rows[index]);
    if (!next) { setError("conflict"); return; }
    if (index === -1) rows.push(next);
    else rows[index] = next;
    select(next);
    setSaved(true);
  }
  const blocked = ["load", "save", "conflict"].includes(error);
  return <Section title={titles[kind]} actions={<div className="wb-actions">
    <Button onClick={() => select(rows.find(item => item.id === row?.id) ?? rows[0])}>再取得</Button>
    {multiple && <Button disabled={blocked} onClick={() => select()}>新規登録</Button>}
  </div>}>
    {error && <p role="alert">{{
      invalid: "入力内容に誤りがあります。該当箇所を見直してください。",
      duplicate: "同じ登録記号の機体がすでに登録されています。",
      load: "最新の内容を読み込めませんでした。通信状態を確認して、もう一度「再取得」してください。",
      save: "通信が途切れたため、保存できたか確認できませんでした。「再取得」で最新の内容を確認し、必要に応じて保存し直してください。",
      conflict: "他の利用者または別の端末で内容が更新されたため、保存できませんでした。最新の内容を再取得してください（再取得すると、入力中の変更は破棄されます）。",
    }[error]}</p>}
    {multiple && <label className="wb-field">{kind === "aircraft" ? "対象の機体" : "対象の教官"}
      <Select value={row?.id ?? ""} disabled={blocked} onChange={event => select(rows.find(item => item.id === event.target.value))}>
        {!row && <option value="">新規登録中</option>}
        {rows.map(({ id, value }) => <option key={id} value={id}>{"name" in value ? value.name : id}</option>)}
      </Select>
    </label>}
    <form key={reset} autoComplete="off" onSubmit={event => { event.preventDefault(); save(event.currentTarget); }}
      onInput={() => setSaved(false)}>
      <div className="wb-fields">
        {Object.entries(fields[kind]).map(([key, label]) => {
          const numeric = numericField(key);
          return <label className="wb-field" key={key}>{label}
            <Input type={numeric ? "number" : "text"} step={numeric ? "any" : undefined} required
              name={key} defaultValue={row && Reflect.get(row.value, key)} disabled={blocked}
              readOnly={!!row && key === "registration"} />
          </label>;
        })}
      </div>
      <div className="wb-actions">
        {row && kind !== "profile" && <ModeCheckbox checked={conflict} disabled={blocked}
          onChange={event => setConflict(event.target.checked)}>別利用者の競合を再現</ModeCheckbox>}
        {saved && <span role="status">保存しました。</span>}
        <Button type="submit" variant="primary" disabled={blocked}>保存</Button>
      </div>
    </form>
  </Section>;
}

function Preview() {
  const [user, setUser] = useState<User>("A");
  const [kind, setKind] = useState<WbKind>("aircraft");
  const [offline, setOffline] = useState(false);
  const label = "SR22 G6 共通マスターと個人プロフィールの切替";
  return <>
    <header><h1>SR22 G6 諸元・プロフィール管理（試用）</h1><span>仮データ専用・再読込で初期化</span></header>
    <Section title="試用設定">
      <div className="wb-actions">
        <SegmentedControl label="試用者" name="user" options={people} value={user} onChange={setUser} />
        <ModeCheckbox checked={offline} onChange={event => setOffline(event.target.checked)}>通信失敗を再現</ModeCheckbox>
      </div>
    </Section>
    <div className="wb-wide"><SegmentedControl label={label} name="kind" options={kinds} value={kind} onChange={setKind} /></div>
    <div className="wb-narrow"><Select aria-label={label} value={kind} onChange={event => setKind(event.target.value as WbKind)}>
      {kinds.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </Select></div>
    <Editor key={user + kind} kind={kind} rows={kind === "profile" ? profiles[user] : shared[kind]} offline={offline} />
  </>;
}

createRoot(document.getElementById("wb-preview")!).render(<Preview />);
