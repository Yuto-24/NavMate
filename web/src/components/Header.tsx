import { Button, IconButton, Input, SegmentedControl } from "./ui";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { LegacyAccountControl } from "./LegacyAccountControl";
import { AccountControl } from "./AccountControl";
import type { AuthProvider } from "../auth";
import type { PlatformCapabilities } from "../platform";
import { localMode, devSharedMode } from "../executionMode";
import { AlertCircle, ArrowDown, ArrowUp, Calculator, ChevronDown, FileDown, FileUp, Info, MoreHorizontal, Plus, Save, Share2, Trash2 } from "lucide-react";
import { projectListReadError } from "../projectStorageDiagnostics";
import { validFlightDate } from "../forms";
import type { SavedProject } from "../types";

const noSubscribe = () => () => {};

const projectListMessages = {
  loading: { label: "同期中…", message: "保存済みプロジェクトを同期中…" },
  waiting: { label: "同期待ち", message: "保存済みプロジェクトを同期できませんでした。自動で再試行します。" },
  unavailable: { label: "読込エラー", message: projectListReadError },
};

const projectOrders = [
  { value: "date", label: "計画日" },
  { value: "name", label: "名称" },
  { value: "updated", label: "最終更新日時" },
] as const;
type ProjectOrder = typeof projectOrders[number]["value"];

const updatedFormat = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function plannedDate(project: SavedProject) {
  return project.flightDate && validFlightDate(project.flightDate) ? project.flightDate : null;
}

function projectLabel(project: SavedProject) {
  return project.kind === "LATEST" ? "自動保存" : project.name;
}

function orderValue(project: SavedProject, order: ProjectOrder) {
  if (order === "name") return projectLabel(project)?.trim() || null;
  if (order === "date") return plannedDate(project);
  const time = Date.parse(project.updatedAt);
  if (!Number.isFinite(time)) return null;
  const utcSecond = new Date(time).toISOString().slice(0, 19);
  const fraction = project.updatedAt.match(/\.(\d+)/)?.[1] ?? "";
  return utcSecond + fraction.padEnd(6, "0");
}

function orderedProjectGroups(projects: SavedProject[], order: ProjectOrder, ascending: boolean) {
  const rows = projects.map(project => {
    const from = project.departureAirportId?.trim().toUpperCase();
    const to = project.destinationAirportId?.trim().toUpperCase();
    const group = from && to ? [from, to].sort().join(" ↔ ") : null;
    const route = from || to ? `${from || "未設定"} → ${to || "未設定"}` : "未設定";
    return { project, group, route, value: orderValue(project, order) };
  });
  rows.sort((a, b) => {
    if (order === "name" && a.group !== b.group) {
      if (a.group === null || b.group === null) return a.group === null ? 1 : -1;
      return a.group < b.group ? -1 : 1;
    }
    if (a.value === null || b.value === null) return Number(a.value === null) - Number(b.value === null);
    return (ascending ? 1 : -1) * a.value.localeCompare(b.value, "ja");
  });
  if (order !== "name") return [[null, rows] as const];

  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const pair = row.group ?? "空港未設定";
    const members = groups.get(pair);
    if (members) members.push(row);
    else groups.set(pair, [row]);
  }
  return [...groups];
}

function SavedProjectGroup({ pair, count, expanded, onToggle, children }: {
  pair: string | null;
  count: number;
  expanded: boolean;
  onToggle: (pair: string) => void;
  children: ReactNode;
}) {
  const id = useId();
  if (pair === null) return <>{children}</>;
  return <li className="saved-project-group">
    <h3>
      <Button variant="plain" className="saved-project-toggle" aria-expanded={expanded} aria-controls={id}
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          onToggle(pair);
        }}>
        <ChevronDown size={16} aria-hidden="true" />
        <span className="saved-project-pair">{pair}</span>
        <span className="saved-project-count">{count}件</span>
      </Button>
    </h3>
    <ul id={id} hidden={!expanded}>{children}</ul>
  </li>;
}

interface HeaderProps {
  savedProjectsStatus?: keyof typeof projectListMessages;
  operationMessages?: string[];
  syncMessages?: string[];
  auth?: AuthProvider;
  networkAvailability: PlatformCapabilities["networkAvailability"];
  onBeforeAccountChange?: () => boolean;
  appVersion: string;
  projectName: string;
  revision: number | null;
  savedProjects: SavedProject[];
  currentProjectId?: string;
  busy: boolean;
  informationUnread: boolean;
  knownIssuesUnread: boolean;
  onProjectImport?: (file: File) => void;
  onProjectShare?: (mode: "issue" | "list") => void;
  onProjectExport?: () => void;
  onInformation: () => void;
  onRecalculate?: () => void;
  resetsWind?: boolean;
  canCalculate?: boolean;
  onProjectNameChange: (value: string) => void;
  onLoad: (id: string) => Promise<boolean | undefined>;
  onDelete: (id: string) => Promise<boolean | undefined>;
  onSave: (name: string) => void;
  onNew: () => void;
}

export function StartupLayout({ children, savedProjectsStatus }: { children: ReactNode; savedProjectsStatus?: keyof typeof projectListMessages }) {
  return <div className="app-shell">
    <Header loading savedProjectsStatus={savedProjectsStatus} />
    {children}
  </div>;
}

export function AppHeader({ children, onNew, busy, onKeyDown, homeLink }: {
  children: ReactNode;
  onNew?: () => void;
  busy?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  homeLink?: boolean;
}) {
  const brand = <>
    <img src={`${import.meta.env.BASE_URL}navmate-192.png`} width="32" height="32" alt={!onNew ? "NavMate" : ""} />
    <span className="brand-name" aria-hidden="true">NavMate</span>
  </>;

  return (
    <header className="app-header" onKeyDown={onKeyDown}>
      {homeLink ? <a className="brand-block" href="/" aria-label="トップへ戻る" style={{ color: "inherit", textDecoration: "none" }}>{brand}</a> :
        !onNew ? <div className="brand-block">{brand}</div> :
        <button className="brand-block" type="button" aria-label="NavMate" onClick={onNew} disabled={busy}>
          {brand}
        </button>}
      {children}
    </header>
  );
}

export function Header(props: HeaderProps | { loading: true; savedProjectsStatus?: keyof typeof projectListMessages }) {
  const loading = "loading" in props;
  const {
    auth, onBeforeAccountChange, networkAvailability, operationMessages = [], syncMessages = [],
    appVersion,
    projectName = "",
    revision = null,
    savedProjects = [],
    currentProjectId,
    busy = loading,
    informationUnread,
    knownIssuesUnread,
    onInformation, onRecalculate, resetsWind, canCalculate, onProjectImport, onProjectExport, onProjectShare,
    onProjectNameChange,
    onLoad,
    onDelete,
    onSave,
    onNew,
  }: Partial<HeaderProps> = loading ? {} : props;
  const { savedProjectsStatus } = props;
  const status = savedProjectsStatus && projectListMessages[savedProjectsStatus];
  const menuLabel = revision === null && !savedProjects.length && status ? status.label : projectName || "プロジェクト";
  const normalizedProjectName = projectName.trim();
  const personal = useSyncExternalStore(auth?.subscribe ?? noSubscribe, () => !!auth?.getState().account);

  const [panel, setPanel] = useState<"project" | "more" | null>(null);
  const [order, setOrder] = useState<ProjectOrder>("updated");
  const [ascending, setAscending] = useState(false);
  const [collapsedPairs, setCollapsedPairs] = useState<Set<string>>(() => new Set());
  const togglePair = (pair: string) => setCollapsedPairs(current => {
    const next = new Set(current);
    if (next.has(pair)) next.delete(pair);
    else next.add(pair);
    return next;
  });
  const Direction = ascending ? ArrowUp : ArrowDown;
  const displayedGroups = useMemo(() => orderedProjectGroups(savedProjects, order, ascending), [savedProjects, order, ascending]);
  const pointerInPanel = useRef(false);
  const projectControl = useRef<HTMLDivElement>(null);
  const moreControl = useRef<HTMLDivElement>(null);
  const projectButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const closePanel = () => {
    (panel === "project" ? projectButton : moreButton).current?.focus();
    setPanel(null);
  };
  const deleteProject = async (id: string, button: HTMLButtonElement) => {
    if (busy) return;
    button.focus({ preventScroll: true });
    const row = button.closest("li")!;
    const neighbor = row.nextElementSibling ?? row.previousElementSibling;
    const group = row.closest(".saved-project-group");
    const next = neighbor?.querySelector<HTMLButtonElement>("[data-project-open]")
      ?? (group?.nextElementSibling ?? group?.previousElementSibling)?.querySelector<HTMLButtonElement>(".saved-project-toggle");
    if (!await onDelete?.(id)) return;
    const lostFocus = !button.isConnected && document.activeElement === document.body;
    if (document.activeElement === button || (lostFocus && projectButton.current?.ariaExpanded === "true")) {
      const target = next?.isConnected ? next : projectButton.current;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };
  useEffect(() => {
    if (!panel) return;
    let pendingPointer: number | undefined;
    let releaseTimer: number | undefined;
    const dismiss = (event: PointerEvent) => {
      const control = panel === "project" ? projectControl : moreControl;
      window.clearTimeout(releaseTimer);
      pendingPointer = panel === "project" ? event.pointerId : undefined;
      pointerInPanel.current = event.target instanceof Node && !!control.current?.contains(event.target);
      if (!pointerInPanel.current) setPanel(null);
    };
    const clearPointer = () => {
      window.clearTimeout(releaseTimer);
      pendingPointer = undefined;
      pointerInPanel.current = false;
    };
    const releasePointer = (event: PointerEvent) => {
      if (event.pointerId !== pendingPointer) return clearPointer();
      releaseTimer = window.setTimeout(clearPointer, 1000);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("pointerup", releasePointer);
    document.addEventListener("click", clearPointer, true);
    document.addEventListener("pointercancel", clearPointer);
    document.addEventListener("keydown", clearPointer, true);
    return () => {
      clearPointer();
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("pointerup", releasePointer);
      document.removeEventListener("click", clearPointer, true);
      document.removeEventListener("pointercancel", clearPointer);
      document.removeEventListener("keydown", clearPointer, true);
    };
  }, [panel]);
  const informationLabel = knownIssuesUnread ? "お知らせ（既知の不具合に更新があります）" : informationUnread ? "お知らせ（未読の更新があります）" : "お知らせ";
  const projectFile = useRef<HTMLInputElement>(null);
  const startNewWork = () => {
    setPanel(null);
    onNew?.();
  };
  return (
    <AppHeader busy={busy} onNew={loading ? undefined : startNewWork} onKeyDown={event => {
      if (event.key === "Escape" && panel) { event.preventDefault(); closePanel(); }
    }}>
      {loading && status && <span className="visually-hidden" role="status">{status.message}</span>}
      <div className="header-project" inert={loading} aria-hidden={loading || undefined} ref={projectControl} onBlur={event => {
        // Safari may blur an input to no focus target before an internal button's click.
        if (!event.currentTarget.contains(event.relatedTarget) && !(event.relatedTarget === null && pointerInPanel.current)) setPanel(current => current === "project" ? null : current);
      }}>
        <button ref={projectButton} type="button" className="header-button project-menu-button"
          aria-label="プロジェクトメニュー" aria-describedby={status ? "saved-projects-status" : undefined} aria-expanded={panel === "project"} aria-controls="header-project-panel"
          title={menuLabel} onClick={() => setPanel(panel === "project" ? null : "project")}>
          <span>{menuLabel}</span><ChevronDown aria-hidden="true" size={16} />
        </button>
        <div id="header-project-panel" className="header-panel project-panel" hidden={panel !== "project"}>
          <p className="header-project-full-name">{projectName || "プロジェクト"}</p>
          <label className="header-project-label" htmlFor="project-name">プロジェクト</label>
          <Input density="header" id="project-name" className="header-project-name" type="text" value={projectName}
            maxLength={60} disabled={revision === null || busy}
            aria-invalid={revision !== null && normalizedProjectName.length === 0}
            onChange={(event) => onProjectNameChange?.(event.target.value)} />
          {revision !== null && <span className="header-revision">rev.{revision}</span>}
          <div className="saved-project-control">
            {status && <span className="saved-projects-status" id="saved-projects-status" role="status">{status.message}</span>}
            {savedProjects.length > 0 ? <>
              <div className="saved-project-heading">
                <SegmentedControl label="並び替え項目" name="project-order" options={projectOrders}
                  value={order} onChange={setOrder} />
                <Button className="project-direction" onClick={() => setAscending(value => !value)}
                  aria-label={ascending ? "並び順：昇順（押すと降順に切り替え）" : "並び順：降順（押すと昇順に切り替え）"}>
                  <Direction size={16} aria-hidden="true" />{ascending ? "昇順" : "降順"}
                </Button>
              </div>
              <ul className="saved-project-list" aria-label="保存済みプロジェクト一覧">
                {displayedGroups.map(([pair, rows]) => (
                  <SavedProjectGroup key={pair} pair={pair} count={rows.length}
                    expanded={pair === null || !collapsedPairs.has(pair)} onToggle={togglePair}>
                    {rows.map(({ project, route }) => {
                      const name = projectLabel(project)?.trim() || "名称未設定";
                      const date = plannedDate(project) ?? "—";
                      const time = Date.parse(project.updatedAt);
                      const updated = Number.isFinite(time) ? updatedFormat.format(time) : "—";
                      return <li key={project.id}>
                        <Button variant="plain" data-project-open={project.id}
                          aria-current={currentProjectId === project.id || undefined} aria-disabled={busy}
                          aria-label={`${name}を開く（${route}、計画日：${date}、最終更新日時：${updated}）`}
                          onClick={async event => {
                            if (busy) return;
                            const button = event.currentTarget;
                            button.focus({ preventScroll: true });
                            if (await onLoad?.(project.id) && button.matches(":focus")) closePanel();
                          }}>
                          <span className="saved-project-route">{route}</span>
                          <span className="saved-project-name">{name}</span>
                          <span className="saved-project-dates">
                            <span>計画日 {date}</span><span>更新 {updated}</span>
                          </span>
                        </Button>
                        <IconButton size="header" data-project-delete={project.id} aria-label={`${name}（${route}・${date}・${updated}）を削除`}
                          aria-disabled={busy} onClick={event => deleteProject(project.id, event.currentTarget)}>
                          <Trash2 aria-hidden="true" size={18} />
                        </IconButton>
                      </li>;
                    })}
                  </SavedProjectGroup>
                ))}
              </ul>
            </> : !status && <span>保存済みのプロジェクトはまだありません。</span>}
          </div>
        </div>
      </div>
      <div className="header-actions" inert={loading} aria-hidden={loading || undefined}>
        <button className="header-button header-button-primary header-save-button" aria-label="保存" title="保存" type="button"
          onClick={() => onSave?.(normalizedProjectName)} disabled={revision === null || busy || normalizedProjectName.length === 0}>
          <Save aria-hidden="true" size={18} /><span className="header-action-label">保存</span>
        </button>
        <button className="header-button header-new-button" aria-label="新規" title="新規" type="button" onClick={startNewWork} disabled={busy}>
          <Plus aria-hidden="true" size={18} /><span className="header-action-label">新規</span>
        </button>
        {localMode ? <AccountControl syncMessages={syncMessages} auth={auth} busy={busy} onBeforeChange={onBeforeAccountChange} networkAvailability={networkAvailability ?? (() => "unknown")} /> : <LegacyAccountControl busy={busy} />}
        {onProjectImport && <Input ref={projectFile} type="file" hidden accept=".json,application/json"
          aria-label="Projectをインポート" disabled={busy} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) onProjectImport(file);
          }} />}
        <div className="header-more" ref={moreControl} onBlur={event => {
          // Safari may blur an input to no focus target before an internal button's click.
          if (!event.currentTarget.contains(event.relatedTarget) && !(event.relatedTarget === null && pointerInPanel.current)) setPanel(current => current === "more" ? null : current);
        }}>
          <button ref={moreButton} className={`header-button header-more-button${knownIssuesUnread ? " information-warning" : ""}`}
            type="button" aria-label={knownIssuesUnread ? "その他（既知の不具合に更新があります）" : informationUnread ? "その他（未読の更新があります）" : "その他"}
            aria-describedby={operationMessages.length ? "operation-messages" : undefined}
            title="その他" aria-expanded={panel === "more"} aria-controls="header-more-panel"
            onClick={() => setPanel(panel === "more" ? null : "more")}>
            <span className="information-icon-wrap">{operationMessages.length ? <AlertCircle aria-hidden="true" size={20} /> : <MoreHorizontal aria-hidden="true" size={20} />}{informationUnread && <span className="information-unread-dot" />}</span>
          </button>
          <div id="header-more-panel" className="header-panel more-panel" hidden={panel !== "more"}>
            {onRecalculate && <div className="mobile-recalculate">
              <button className="more-item" type="button" disabled={busy || !canCalculate}
                aria-describedby={resetsWind ? "menu-wind-reset" : undefined}
                onClick={() => { closePanel(); onRecalculate(); }}>
                <Calculator aria-hidden="true" size={18} />NAV LOGを再計算
              </button>
              {resetsWind && <small id="menu-wind-reset">再計算すると手入力の風は自動に戻ります</small>}
            </div>}
            {onProjectShare && <>
              {revision !== null && <button className="more-item exchange-item" type="button" disabled={busy}
                onClick={() => { closePanel(); onProjectShare("issue"); }}>
                <Share2 aria-hidden="true" size={18} /><span>共有リンクを作成</span>
              </button>}
              <button className="more-item exchange-item" type="button" disabled={busy}
                onClick={() => { closePanel(); onProjectShare("list"); }}>
                <Share2 aria-hidden="true" size={18} /><span>共有中のリンク</span>
              </button>
            </>}
            {onProjectExport && <button className="more-item exchange-item" type="button" disabled={busy}
              onClick={() => { closePanel(); onProjectExport(); }}>
              <FileDown aria-hidden="true" size={18} /><span>Projectをエクスポート</span>
            </button>}
            {onProjectImport && <button className="more-item exchange-item" type="button" disabled={busy}
              onClick={() => { closePanel(); projectFile.current?.click(); }}>
              <FileUp aria-hidden="true" size={18} /><span>Projectをインポート</span>
            </button>}
            {(onProjectImport || onProjectExport) && <hr />}
            <button className={`more-item${knownIssuesUnread ? " information-warning" : ""}`}
              type="button" aria-label={informationLabel} onClick={() => { closePanel(); onInformation?.(); }}>
              <Info aria-hidden="true" size={18} /><span>お知らせ</span>
            </button>
            <div id="operation-messages">{operationMessages.map(message => <p key={message}>{message}</p>)}</div>
            <div className="more-footer">
              <p className="brand-subtitle">NAV2 地上準備 / v{appVersion}</p>
              <div className="storage-state" aria-label={devSharedMode ? (personal ? "Googleアカウントでログイン中の個人プロジェクト保存領域" : "端末内に保存し、開発用の共通スペースへ同期する方式") : localMode ? "保存先はこの端末のブラウザです" : "保存先はサーバーです"}>
                <span>{devSharedMode ? (personal ? "端末・個人保存" : "端末・共有保存") : localMode ? "端末内に保存" : "サーバー保存"}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </AppHeader>
  );
}
