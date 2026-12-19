import { Button } from "./ui";
import { useState, useSyncExternalStore } from "react";
import { AlertTriangle } from "lucide-react";
import type { AccountSyncControl } from "../accountSync";
import type { UnavailableProject } from "../types";

export function ProjectRecoveryList({ sync, unavailableProjects = [] }: {
  sync?: AccountSyncControl; unavailableProjects?: UnavailableProject[];
}) {
  const unreadableCloud = useSyncExternalStore(sync?.subscribe ?? (() => () => {}),
    () => sync?.getState().unreadableCloud);
  return <>
    {unavailableProjects.map(item => <RecoveryItem key={item.id} item={item} sync={sync}
      label={unavailableProjects.some(other => other.id !== item.id && other.name === item.name)
        ? `${item.name}（${item.id}）` : item.name} />)}
    {unreadableCloud?.filter(id => !unavailableProjects.some(item => item.id === id)).map(id =>
      <div className="project-recovery-item" key={id}>
        <AlertTriangle aria-hidden="true" size={18} />
        <span>同期先で読み込めないプロジェクト（{id}）</span>
      </div>)}
  </>;
}

function RecoveryItem({ item, label, sync }: {
  item: UnavailableProject; label: string; sync?: AccountSyncControl;
}) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const retrieve = async () => {
    if (!sync?.retrieve) return;
    setPending(true);
    try { setFailed(!await sync.retrieve(item.id)); }
    catch { setFailed(true); }
    finally { setPending(false); }
  };
  return <div className="project-recovery-item" role="group" aria-label={label}>
    <AlertTriangle aria-hidden="true" size={18} />
    <span role="alert"><strong>「{label}」</strong>をこの端末で読み込めません。端末のデータは保持されています。</span>
    {item.canRetrieve && sync?.retrieve && <Button variant="secondary" disabled={pending}
      onClick={retrieve}>このプロジェクトを再取得</Button>}
    {failed && <span role="status">再取得できませんでした。端末のデータは保持されています。</span>}
  </div>;
}
