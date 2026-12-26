import { useState, type SetStateAction } from "react";
import type { MapRoutePoint } from "./mapRouteDraft";
import { sameProjectContent } from "./projectLoad";

function initialHistory(points: MapRoutePoint[]) {
  return { drafts: [points], index: 0 };
}

export function useMapDraftHistory() {
  const [{ drafts, index }, setHistory] = useState(() => initialHistory([]));
  const resetMapRouteDraft = (points: MapRoutePoint[] = []) => setHistory(initialHistory(points));
  const setMapRouteDraft = (edit: SetStateAction<MapRoutePoint[]>) => setHistory(history => {
    const current = history.drafts[history.index]!;
    const next = typeof edit === "function" ? edit(current) : edit;
    if (next === current || (next.length === current.length && sameProjectContent(next, current))) return history;
    const drafts = history.drafts.slice(0, history.index + 1);
    drafts.push(next);
    return { drafts, index: history.index + 1 };
  });
  const step = (offset: -1 | 1) => setHistory(history => {
    const index = history.index + offset;
    return history.drafts[index] ? { ...history, index } : history;
  });
  return {
    mapRouteDraft: drafts[index]!,
    resetMapRouteDraft,
    setMapRouteDraft,
    onUndo: index > 0 ? () => step(-1) : undefined,
    onRedo: index < drafts.length - 1 ? () => step(1) : undefined,
  };
}
