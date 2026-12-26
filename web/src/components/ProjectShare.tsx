import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PlatformCapabilities } from "../platform";
import type { AutoNavLogApplication } from "../application";
import { importShare, manageShare, readShare, shareUrl, type PublicShare, type ShareLink } from "../projectShare";
import { Button, Dialog, Input, Section, Select } from "./ui";

const failed = "通信失敗。再試行してください";

export function ShareDialog({ account, project, token, clipboard, onClose }: {
  clipboard: PlatformCapabilities["clipboard"];
  account?: string; project: string; token?: string | null; onClose: () => void;
}) {
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [expiry, setExpiry] = useState("default");
  const [date, setDate] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(Boolean(account));
  useEffect(() => {
    if (!account) return;
    let active = true;
    manageShare(account, { action: "list", project }).then(items => {
      if (active) setLinks(items);
    }).catch(() => { if (active) setNotice(failed); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [account, project]);

  async function run(operation: () => Promise<void>) {
    if (busy) return;
    setNotice("");
    setBusy(true);
    try { await operation(); }
    catch (error) { setNotice(error instanceof Error && error.message === "再計算・同期待ち" ? error.message : failed); }
    finally { setBusy(false); }
  }

  return <Dialog open onClose={onClose} busy={busy} labelledBy="share-title">
    <div className="modal-heading"><h2 id="share-title">共有</h2>
      <Button disabled={busy} onClick={onClose}>閉じる</Button></div>
    {!account ? <p>共有URLを発行するには Google アカウントでログインしてください。</p>
      : !token ? <p>計算が未実行、または計画変更後に再計算されていません。最新の計算を反映してから発行してください。</p>
      : <div className="modal-actions">
        <label>有効期限<Select value={expiry} disabled={busy} onChange={event => setExpiry(event.target.value)}>
          <option value="default">6か月</option><option value="date">日付を指定</option><option value="none">期限なし</option>
        </Select></label>
        {expiry === "date" && <label>有効期限（日時）<Input type="datetime-local" value={date}
          disabled={busy} onChange={event => setDate(event.target.value)} /></label>}
        <Button variant="primary" disabled={busy || (expiry === "date" && !(Date.parse(date) > Date.now()))}
          onClick={() => run(async () => {
            const link = await manageShare(account, { action: "issue", project, token,
              expiry: expiry === "date" ? Date.parse(date) : expiry === "none" ? null : "default" });
            setLinks(current => [link, ...current]);
          })}>共有URLを発行</Button>
      </div>}
    {account && links.map(link => <div key={link.key}>
      <Input readOnly aria-label="共有URL" value={shareUrl(link.key)} />
      <div className="modal-actions">
        {link.expires === null ? "期限なし" : new Date(link.expires).toLocaleString("ja-JP")}
        <Button disabled={busy} onClick={() => run(async () => {
          await clipboard.writeText(shareUrl(link.key));
          setNotice("コピーしました");
        })}>コピー</Button>
        <Button variant="danger" disabled={busy} onClick={() => {
          if (window.confirm("共有URLを失効しますか？")) void run(async () => {
            await manageShare(account, { action: "revoke", key: link.key });
            setLinks(current => current.filter(item => item.key !== link.key));
          });
        }}>共有を停止（失効）</Button>
      </div>
    </div>)}
    {notice && <p role="status">{notice}</p>}
  </Dialog>;
}

const columns = ["pa", "toat", "cas", "tas", "tc", "variation", "mc", "wind", "wca", "mh",
  "distance", "gs", "ete", "eto", "ato", "ate", "fuel"] as const;

function subscribe(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

export function ShareBoundary({ application, children }: { application: AutoNavLogApplication; children: ReactNode }) {
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  return hash.startsWith("#share=")
    ? <SharedProject key={hash} application={application} shareKey={hash.slice(7)} />
    : children;
}

function SharedProject({ application, shareKey }: { application: AutoNavLogApplication; shareKey: string }) {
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
    if (location.hash !== "#share=" + shareKey || saving) return;
    pending.current = new AbortController();
    setSaving(true);
    try {
      const result = await importShare(shareKey, application, pending.current.signal);
      setNotice(result.added ? "保存済みに追加しました" : "追加できるProjectがありませんでした");
    } catch (error) {
      if (error instanceof Error && error.message === "この共有URLは利用できません") {
        setValue(undefined);
        setNotice(error.message);
      } else setNotice("共有データを読み込めませんでした");
    } finally { setSaving(false); }
  }
  const inputs = value?.project.inputs, result = value?.calculation;
  return <main>
    <Section title="共有計画" actions={<a href="/">トップへ戻る</a>}>
      {notice && <p role="status">{notice}</p>}
      {inputs && result && <>
        <h3>{inputs.name}</h3>
        <p>{inputs.planned_departure_time_jst} · {inputs.route_nodes.map(node => node.name).join(" → ")}</p>
        <p>{inputs.visual_references.filter(point => point.role === "CHECK_POINT").map(point => point.name).join(" · ")}</p>
        <p>予報モデル：{result.selected_forecast_model ?? inputs.weather_mode} / Run：{result.selected_forecast_run_id}</p>
        <Button variant="primary" disabled={saving} onClick={save}>保存済みに追加</Button>
      </>}
    </Section>
    {result && <Section title="NAV LOG（閲覧用）">
      <div className="table-scroll nav-log-scroll"><table className="nav-log-table">
        <thead><tr><th>FROM</th><th>TO</th>
          {columns.map(field => <th key={field}>{field.toUpperCase()}</th>)}<th>30° CUT</th></tr></thead>
        <tbody>{result.display_rows.map(row => <tr key={row.sequence}>
          <td>{row.from_name}</td><td>{row.to_name}</td>
          {columns.map(field => <td key={field}>{row[field].text}</td>)}<td>{row.thirty_degree_cut_seconds}</td>
        </tr>)}</tbody>
      </table></div>
      {result.summary && <p>{result.summary.distance.text} NM · {result.summary.time.text} min</p>}
    </Section>}
  </main>;
}
