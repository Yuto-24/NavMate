import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PlatformCapabilities } from "../platform";
import type { AutoNavLogApplication } from "../application";
import type { WorkingRecovery } from "../types";
import { importShare, manageShare, readShare, shareUrl, type PublicShare, type ShareLink } from "../projectShare";
import { DisplayCell, NavLogTotals } from "./NavLogTable";
import { Button, Dialog, Input, ModeCheckbox, Section, Select } from "./ui";

const failed = "通信失敗。再試行してください";
const time = (ms: number) => new Date(ms).toLocaleString("ja-JP");

export function ShareDialog({ account, project, token, clipboard, onClose, mode }: {
  clipboard: PlatformCapabilities["clipboard"];
  mode: "issue" | "list"; account?: string; project?: string; token?: string | null; onClose: () => void;
}) {
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [expiry, setExpiry] = useState("default");
  const [date, setDate] = useState("");
  const [linked, setLinked] = useState(true);
  const [notice, setNotice] = useState("");
  const [ending, setEnding] = useState<ShareLink>();
  const [busy, setBusy] = useState(Boolean(account && mode === "list"));
  useEffect(() => {
    if (!account || mode !== "list") return;
    let active = true;
    manageShare(account, { action: "list" }).then(items => {
      if (active) setLinks(items);
    }).catch(() => { if (active) setNotice("共有中のリンクを読み込めませんでした"); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [account, mode]);

  async function run(operation: () => Promise<void>) {
    if (busy) return;
    setNotice("");
    setBusy(true);
    try { await operation(); }
    catch (error) { setNotice(error instanceof Error && error.message === "再計算・同期待ち" ? error.message : failed); }
    finally { setBusy(false); }
  }

  const list = mode === "list";
  const title = list ? "共有中のリンク" : links.length ? "共有リンクを作成しました" : "共有リンクを作成";
  return <Dialog open onClose={onClose} busy={busy} labelledBy="share-title">
    <div className="modal-heading"><h2 id="share-title">{ending ? "共有を終了しますか？" : title}</h2>
      <Button disabled={busy} onClick={onClose}>閉じる</Button></div>
    {!account ? <p>Google アカウントでログインすると、共有リンクの作成と管理ができます。</p>
      : ending ? <>
        <p>「{ending.name}」の共有リンクを無効にします。一度終了すると元に戻せません。</p>
        <div className="modal-actions">
          <Button disabled={busy} onClick={() => setEnding(undefined)}>キャンセル</Button>
          <Button variant="danger" disabled={busy} onClick={() => run(async () => {
            await manageShare(account, { action: "revoke", key: ending.key });
            setLinks(current => current.filter(item => item.key !== ending.key));
            setEnding(undefined);
          })}>共有を終了</Button>
        </div>
      </> : links.length ? links.map(link => <section key={link.key}>
        <h3>{link.name}</h3>
        <Input readOnly aria-label="共有URL" value={shareUrl(link.key)} />
        <p>発行 {time(link.issuedAt)} · {link.lastViewed === null ? "未閲覧" : "最終閲覧 " + time(link.lastViewed)}</p>
        <p>有効期限 {link.expires === null ? "期限なし" : time(link.expires)} · 終了予定 {time(link.deadline)}
          {link.deleteWithProject && " · 計画削除に連動"}</p>
        <div className="modal-actions">
          <a href={shareUrl(link.key)} target="_blank" rel="noopener noreferrer">開く</a>
          <Button disabled={busy} onClick={() => run(async () => {
            await clipboard.writeText(shareUrl(link.key));
            setNotice("コピーしました");
          })}>コピー</Button>
          {list && <Button variant="danger" disabled={busy} onClick={() => {
            setNotice("");
            setEnding(link);
          }}>終了</Button>}
        </div>
      </section>)
      : list ? !busy && !notice && <p>現在共有中のリンクはありません。</p>
      : !project || !token ? <p>計算が未実行、または計画変更後に再計算されていません。最新の計算を反映してから発行してください。</p>
      : <>
        <label>有効期限<Select value={expiry} disabled={busy} onChange={event => setExpiry(event.target.value)}>
          <option value="default">6か月</option><option value="date">日時を指定</option><option value="none">期限なし</option>
        </Select></label>
        {expiry === "date" && <label>終了日時<Input type="datetime-local" value={date}
          disabled={busy} onChange={event => setDate(event.target.value)} /></label>}
        <p><ModeCheckbox checked={linked} disabled={busy} onChange={event => setLinked(event.target.checked)}>
          元の計画を削除したら共有も終了する</ModeCheckbox></p>
        <p>60日間閲覧がない場合も自動で終了します。操縦者名・機体識別は共有に含まれません。</p>
        <div className="modal-actions">
          <Button variant="primary" disabled={busy || (expiry === "date" && !(Date.parse(date) > Date.now()))}
            onClick={() => run(async () => {
              const link = await manageShare(account, { action: "issue", project, token, deleteWithProject: linked,
                expiry: expiry === "date" ? Date.parse(date) : expiry === "none" ? null : "default" });
              setLinks([link]);
            })}>リンクを作成</Button>
        </div>
      </>}
    {notice && <p role="status">{notice}</p>}
  </Dialog>;
}

const columns = ["pa", "toat", "cas", "tas", "tc", "variation", "mc", "wind", "wca", "mh",
  "distance", "gs", "ete", "eto", "ato", "ate", "fuel"] as const;

function subscribe(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

export function ShareBoundary({ application, children }: { application: AutoNavLogApplication; children: (start?: WorkingRecovery) => ReactNode }) {
  const [start, setStart] = useState<WorkingRecovery>();
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  return hash.startsWith("#share=")
    ? <SharedProject key={hash} application={application} shareKey={hash.slice(7)}
        onStart={working => {
          history.replaceState(null, "", location.pathname);
          setStart(working);
        }} />
    : children(start);
}

function SharedProject({ application, shareKey, onStart }: {
  application: AutoNavLogApplication; shareKey: string; onStart: (working: WorkingRecovery) => void;
}) {
  const [value, setValue] = useState<PublicShare>();
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    let active = true;
    readShare(shareKey).then(data => { if (active) setValue(data); })
      .catch(() => { if (active) setNotice("この共有URLは利用できません"); });
    return () => { active = false; pending.current?.abort(); };
  }, [shareKey]);
  async function save() {
    if (!value || location.hash !== "#share=" + shareKey || saving) return;
    pending.current = new AbortController();
    setSaving(true);
    try {
      const signal = pending.current.signal;
      const result = await importShare(shareKey, application, value, signal);
      signal.throwIfAborted();
      if (!result.start) throw new Error();
      onStart(result.start);
    } catch (error) {
      if (error instanceof Error && error.message === "この共有URLは利用できません") {
        setValue(undefined);
        setNotice(error.message);
      } else setNotice("新しい計画を作成できませんでした");
    } finally { setSaving(false); }
  }
  const inputs = value?.project.inputs, result = value?.calculation;
  return <main>
    <Section title="閲覧専用" actions={<a href="/">トップへ戻る</a>}>
      {notice && <p role="status">{notice}</p>}
      {inputs && result && <>
        <h3>{inputs.name}</h3>
        <p>{inputs.planned_departure_time_jst} · {inputs.route_nodes.map(node => node.name).join(" → ")}</p>
        <p>{inputs.visual_references.filter(point => point.role === "CHECK_POINT").map(point => point.name).join(" · ")}</p>
        <p>予報モデル：{result.selected_forecast_model ?? inputs.weather_mode} / Run：{result.selected_forecast_run_id}</p>
        <Button variant="primary" disabled={saving} onClick={save}>{saving ? "作成中..." : "作業を開始"}</Button>
      </>}
    </Section>
    {result && <Section title="NAV LOG（閲覧用）">
      <div className="table-scroll nav-log-scroll"><table className="nav-log-table">
        <thead><tr><th>FROM</th><th>TO</th>
          {columns.map(field => <th key={field}>{field === "variation" ? "VAR" :
            field === "distance" ? "DIST" : field.toUpperCase()}</th>)}<th>30° CUT</th></tr></thead>
        <tbody>{result.display_rows.map(row => <tr key={row.sequence}>
          <td>{row.from_name}</td><td>{row.to_name}</td>
          {columns.map(field => <DisplayCell key={field} cell={row[field]}
            paired={field === "distance" || field === "ete" || field === "fuel"}
            omitIntegralDecimal={field === "distance" || field === "ete"} />)}<td>{row.thirty_degree_cut_seconds}</td>
        </tr>)}</tbody>
      </table></div>
      <NavLogTotals summary={result.summary} />
    </Section>}
  </main>;
}
