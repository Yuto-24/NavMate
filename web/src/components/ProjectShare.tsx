import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PlatformCapabilities } from "../platform";
import { ApplicationError, type AutoNavLogApplication } from "../application";
import type { WorkingRecovery } from "../types";
import { importShare, manageShare, readShare, listSharePage, shareUrl, type PublicShare, type ShareLink, type WorkspaceStart } from "../projectShare";
import { MapContainer, useMap } from "react-leaflet";
import { planningRoutePaths } from "../planningRouteGeometry";
import { routeEndpointName, routeNodeName } from "../routePointDisplay";
import { AppHeader } from "./Header";
import { ReadOnlyNavLog } from "./NavLogTable";
import { flightPlanFields } from "../forms";
import { FlightPlanSection } from "./ImportPlanPanel";
import { MapResizeHandle } from "./MapResizeHandle";
import { AltitudeInput, CheckPointMarker, RouteLine, RouteMarkers, RouteTimeline, RouteTimelineStop, RouteWorkspaceLayout } from "./RoutePresentation";
import { RouteLabelLayout } from "./RouteLabelLayout";
import { Button, Dialog, Input, Select } from "./ui";

const failed = "通信失敗。再試行してください";
const time = (ms: number) => new Date(ms).toLocaleString("ja-JP");

export function ShareDialog({ account, project, token, clipboard, onClose, mode }: {
  clipboard: PlatformCapabilities["clipboard"];
  mode: "issue" | "list"; account?: string; project?: string; token?: string | null; onClose: () => void;
}) {
  const [links, setLinks] = useState<ShareLink[]>([]);
  const [expiry, setExpiry] = useState("default");
  const [date, setDate] = useState("");
  const [notice, setNotice] = useState("");
  const [ending, setEnding] = useState<ShareLink>();
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState("");
  const [loading, setLoading] = useState(mode === "list");
  const [pageError, setPageError] = useState("");
  const [emptyPage, setEmptyPage] = useState(false);

  function invalidate(error: unknown) {
    if (!(error instanceof ApplicationError) || error.code !== "SHARE_UNAVAILABLE") return false;
    setLinks([]);
    setEnding(undefined);
    setLoading(false);
    setCursor("");
    setNotice("");
    setPageError("共有中のリンクを読み込めませんでした。通信状況を確認して再試行してください");
    return true;
  }

  useEffect(() => {
    if (!account || !loading) return;
    let active = true;
    async function load(owner: string) {
      await Promise.resolve();
      if (!active) return;
      try {
        const page = await listSharePage(owner, cursor);
        if (!active) return;
        setLinks(current => current.concat(page.items));
        setCursor(page.next);
        setEmptyPage(!page.items.length && Boolean(page.next));
        setPageError("");
      } catch (error) {
        if (!active) return;
        if (invalidate(error)) return;
        const target = cursor ? "続きのリンク" : "共有中のリンク";
        setPageError(error instanceof ApplicationError && error.code === "SHARE_LIMIT"
          ? `一時的に利用制限がかかっているため、${target}を読み込めません。しばらく時間を置いてから再試行してください`
          : `${target}を読み込めませんでした。通信状況を確認して再試行してください`);
      } finally {
        if (active) setLoading(false);
      }
    }
    void load(account);
    return () => { active = false; };
  }, [account, cursor, loading]);

  async function run(operation: () => Promise<void>) {
    if (busy) return;
    setNotice("");
    setBusy(true);
    try { await operation(); }
    catch (error) {
      if (mode === "list" && invalidate(error)) return;
      if (mode === "issue" && error instanceof ApplicationError && error.code === "SHARE_LIMIT") {
        setNotice("現在、新規の共有リンク発行が制限されています。");
        return;
      }
      setNotice(error instanceof Error && error.message === "再計算・同期待ち" ? error.message : failed);
    }
    finally { setBusy(false); }
  }

  const list = mode === "list";
  const title = list ? "共有中のリンク" : links.length ? "共有リンクを作成しました" : "共有リンクを作成";
  return <Dialog open onClose={onClose} busy={busy} labelledBy="share-title" className={!list && !ending && !links.length && account && project && token ? "share-create-dialog" : undefined}>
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
      : list ? !loading && !cursor && !pageError && <p>現在共有中のリンクはありません。</p>
      : !project || !token ? <p>計算が未実行、または計画変更後に再計算されていません。最新の計算を反映してから発行してください。</p>
      : <>
        <label className="share-expiry-field">有効期限<Select value={expiry} disabled={busy} onChange={event => setExpiry(event.target.value)}>
          <option value="default">6か月</option><option value="date">日時を指定</option><option value="none">期限なし</option>
        </Select></label>
        {expiry === "date" && <label className="share-expiry-field share-expiry-datetime">終了日時<Input type="datetime-local" value={date}
          disabled={busy} onChange={event => setDate(event.target.value)} /></label>}
        <p className="share-expiry-note">60日間閲覧がない場合も自動で終了します。</p>
        <div className="modal-actions">
          <Button variant="primary" disabled={busy || (expiry === "date" && !(Date.parse(date) > Date.now()))}
            onClick={() => run(async () => {
              const link = await manageShare(account, { action: "issue", project, token,
                expiry: expiry === "date" ? Date.parse(date) : expiry === "none" ? null : "default" });
              setLinks([link]);
            })}>リンクを作成</Button>
        </div>
      </>}
    {account && list && !ending && <>
      {(cursor || pageError) && <div className="modal-actions">
        <Button disabled={loading || busy} onClick={() => setLoading(true)}>
          {loading ? "読み込み中" : pageError ? "再試行" : "さらに読み込む"}
        </Button>
      </div>}
      {loading ? <p role="status">{cursor ? "続きのリンクを読み込んでいます" : "共有中のリンクを読み込んでいます"}</p>
        : pageError ? <p role="status">{pageError}</p>
        : emptyPage && <p role="status">{links.length
          ? "今回の範囲では追加のリンクが見つかりませんでした。さらに読み込むと続きを確認できます"
          : "この範囲では共有中のリンクが見つかりませんでした。さらに読み込むと続きを確認できます"}</p>}
    </>}
    {notice && <p role="status">{notice}</p>}
  </Dialog>;
}

function subscribe(listener: () => void) {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

export function ShareBoundary({ application, children }: { application: AutoNavLogApplication; children: (start?: WorkspaceStart) => ReactNode }) {
  const [start, setStart] = useState<WorkspaceStart>();
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  const shared = hash.startsWith("#share=");
  useLayoutEffect(() => {
    if (!shared) setStart("resume");
  }, [shared]);
  return shared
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
  const inputs = value?.project.inputs;
  return (
    <div className="app-shell">
      <AppHeader homeLink={!!value}>
        <div className="header-project">
          {inputs && <span className="header-button project-menu-button" title={inputs.name}>
            <span>{inputs.name}</span>
          </span>}
        </div>
        <div className="header-actions">
          <span className="header-revision">閲覧専用</span>
          {value ? (
            <Button variant="action" size="large" disabled={saving} onClick={save}
              title="この共有計画を新しいプロジェクトとして取り込みます">
              {saving ? "作成中..." : "コピーして編集"}
            </Button>
          ) : <a href="/">トップへ戻る</a>}
        </div>
      </AppHeader>
      {notice && <div role="status" className="message-bar message-error">{notice}</div>}
      {!value && !notice && <p role="status">共有計画を読み込んでいます...</p>}
      {value && inputs && <>
        <main className="app-workspace">
          <SharedRoute snapshot={value} />
        </main>
        <div className="nav-log-focus-target" aria-label="計算済みNAV LOG">
          <ReadOnlyNavLog outcome={value.calculation} endpointName={routeEndpointName(inputs.route_nodes)} />
        </div>
      </>}
    </div>
  );
}

const fitOptions = { padding: [48, 44] as [number, number], maxZoom: 16, animate: false };

function FitSharedRoute({ bounds }: { bounds: [number, number][] }) {
  const map = useMap();
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      map.invalidateSize({ pan: false });
      map.fitBounds(bounds, fitOptions);
    });
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [map, bounds]);
  return null;
}

const SharedRoute = memo(function SharedRoute({ snapshot }: { snapshot: PublicShare }) {
  const { inputs } = snapshot.project;
  const nodes = [...inputs.route_nodes].sort((a, b) => a.sequence - b.sequence);
  const checkPoints = inputs.visual_references.filter(point => point.role === "CHECK_POINT");
  const coordinates = nodes.map<[number, number]>(node => [node.latitude_deg, node.longitude_deg]);
  const bounds = coordinates.concat(checkPoints.map<[number, number]>(point => [point.latitude_deg, point.longitude_deg]));
  const sections = new Map(inputs.sections.map(section => [section.from_node_id, section]));
  const legs = new Map(snapshot.calculation.display_rows
    .filter(row => row.row_type === "PHYSICAL_LEG_SUMMARY")
    .map(row => [row.section_id, row]));
  return (
    <RouteWorkspaceLayout hasProject map={
        <div id="route-map-frame" className="map-frame">
          {bounds.length > 0 && (
            <MapContainer className="route-map arrange-labels" aria-label="飛行経路地図" bounds={bounds} boundsOptions={fitOptions}
              zoomControl={false} attributionControl={false} scrollWheelZoom={false} keyboard={false}
              dragging={false} doubleClickZoom={false} touchZoom={false} boxZoom={false}>
              <FitSharedRoute bounds={bounds} />
              <RouteLabelLayout compact />
              {coordinates.length >= 2 && <RouteLine positions={planningRoutePaths(coordinates)} />}
              <RouteMarkers nodes={nodes} />
              {checkPoints.map(point => <CheckPointMarker key={point.id} checkPoint={point} />)}
            </MapContainer>
          )}
          <MapResizeHandle />
        </div>
    }>
      <aside className="input-rail" aria-label="経路と飛行計画">
        <FlightPlanSection form={flightPlanFields(inputs)} />
      </aside>
      <RouteTimeline>
        {nodes.map((node, index) => {
          const name = routeNodeName(node);
          const section = sections.get(node.id);
          const row = section && legs.get(section.id);
          const leg = section && row?.from_node_id === section.from_node_id && row.to_node_id === section.to_node_id
            ? row : undefined;
          const distance = leg?.distance.text?.split(" / ")[0];
          const points = section && checkPoints.filter(point => point.linked_section_id === section.id);
          const approach = section?.phase === "VISUAL_ARRIVAL";
          return (
            <RouteTimelineStop key={node.id} node={node} index={index} section={section} displayName={name}
              altitude={section && <div className="timeline-altitude">
                {approach && <div className="timeline-altitude-label">VREP通過高度</div>}
                <div className="altitude-controls"><div className="altitude-input-row">
                  <AltitudeInput className="table-number-input" disabled value={String(section.planned_altitude_ft_msl)}
                    aria-label={approach ? name + "のVREP通過高度" : name + "出発Legの計画高度"} />
                </div></div>
              </div>}
              metrics={leg && <div className="timeline-leg-metrics">
                {leg.tc.text && <span>TC {leg.tc.text}</span>}
                {leg.mc.text && <span>MC {leg.mc.text}</span>}
                {distance && <span>Dist {distance} NM</span>}
              </div>}
              details={points && points.length > 0 && <div className="timeline-cps">
                {points.map(point => <article className="checkpoint-item" key={point.id}>
                  <div><strong>{point.name}</strong></div>
                </article>)}
              </div>}>
              <div className="route-point-content">
                <span className="point-index" aria-hidden="true" />
                <div className="route-name-display"><strong>{name}</strong></div>
              </div>
            </RouteTimelineStop>
          );
        })}
      </RouteTimeline>
    </RouteWorkspaceLayout>
  );
});
