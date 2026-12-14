import { useEffect, useRef, useState } from "react";
import type { SavedProject } from "../types";

export function ProjectExportDialog({ projects, onClose, onExport }: {
  projects: SavedProject[];
  onClose: () => void;
  onExport: (ids: string[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<string[]>([]);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const saved = projects.filter(row => row.kind === "SAVED");
  const ids = saved.filter(row => selected.includes(row.id)).map(row => row.id);
  return <dialog ref={dialog} className="project-export-dialog" aria-labelledby="project-export-title"
    onCancel={onClose}>
    <h2 id="project-export-title">Projectをエクスポート</h2>
    <div>
      {!saved.length && <p>保存済みのProjectがありません。</p>}
      {saved.map(row => <label key={row.id}>
        <input type="checkbox" checked={selected.includes(row.id)}
          onChange={event => setSelected(event.target.checked
            ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
        <span>{row.name}</span>
        <time dateTime={row.updatedAt}>{new Date(row.updatedAt).toLocaleString("ja-JP")}</time>
      </label>)}
    </div>
    {ids.length > 50 && <p role="alert">一度にエクスポートできるのは最大50件までです。選択を減らしてもう一度お試しください。</p>}
    <footer>
      <button type="button" className="secondary-button" onClick={onClose}>キャンセル</button>
      <button type="button" className="primary-button" disabled={!ids.length || ids.length > 50}
        onClick={() => onExport(ids)}>エクスポート{ids.length ? `（${ids.length}件）` : ""}</button>
    </footer>
  </dialog>;
}
