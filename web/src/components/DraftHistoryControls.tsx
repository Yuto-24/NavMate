import { Redo2, Undo2 } from "lucide-react";
import { useEffect } from "react";
import { IconButton } from "./ui";
import type { MapRouteBuilderProps } from "./MapRouteBuilder";

export function DraftHistoryControls({ busy, onUndo, onRedo }: MapRouteBuilderProps) {
  useEffect(() => {
    if (busy || (!onUndo && !onRedo)) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey === event.metaKey) return;
      const key = event.key.toLowerCase();
      const action = key === "z" ? (event.shiftKey ? onRedo : onUndo)
        : key === "y" && event.ctrlKey && !event.shiftKey ? onRedo : undefined;
      if (!action || document.querySelector('[aria-modal="true"]:not(.map-frame)')) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable ||
          target.closest('input, textarea, select, [role="textbox"]'))) return;
      event.preventDefault();
      action();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [busy, onUndo, onRedo]);

  return <div className="map-draft-history">
    <IconButton size="map" aria-label="経路の編集を1つ戻す" title="経路の編集を1つ戻す (Ctrl+Z / Cmd+Z)" disabled={busy || !onUndo} onClick={onUndo}>
      <Undo2 aria-hidden="true" size={20} />
    </IconButton>
    <IconButton size="map" aria-label="経路の編集をやり直す" title="経路の編集をやり直す (Ctrl+Y / Ctrl+Shift+Z / Cmd+Shift+Z)" disabled={busy || !onRedo} onClick={onRedo}>
      <Redo2 aria-hidden="true" size={20} />
    </IconButton>
  </div>;
}
