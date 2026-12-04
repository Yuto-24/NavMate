import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { ProjectRecoveryList } from "../../src/components/ProjectRecoveryList";
import { AccountSyncControl } from "../../src/components/AccountSyncControl";
import type { SyncStatus } from "../../src/accountSync";

// Exercise the production component with an immediately failing post-sync refresh.
export function mount(operation: "resolve" | "import" | "retrieve", guard = false) {
  let state: SyncStatus = { conflicts: operation === "resolve" ? [{ id: "project", name: "Route" }] : [],
    imports: operation === "import" ? [{ id: "project", name: "Route" }] : [], undo: [], generation: 0 };
  const listeners = new Set<() => void>();
  const finish = async () => {
    state = { conflicts: [], imports: [], undo: [], generation: 1 };
    listeners.forEach(listener => listener());
    return "project";
  };
  const issues = operation === "retrieve" ? [
    { id: "safe", name: "試用A", canRetrieve: true },
    { id: "dirty", name: "試用B", canRetrieve: false },
  ] : [];
  let connected = false;
  const sync = { getState: () => state, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    retrieve: async (id: string) => {
      if (!connected || id !== "safe") { connected = true; return false; }
      issues.splice(issues.findIndex(item => item.id === id), 1);
      render();
      return true;
    },
    resolve: finish, importLatest: finish, undo: async () => {} };
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const render = () => root.render(operation === "retrieve"
    ? createElement(ProjectRecoveryList, { sync, unavailableProjects: issues })
    : createElement(AccountSyncControl, { sync, onChange() {},
    onBeforeResolve: guard ? () => window.confirm("Route Draftを破棄しますか？") : undefined,
    onResolved: async () => { throw new Error("Projectの再読み込みに失敗しました"); } }));
  render();
}
