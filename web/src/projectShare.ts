import { ApplicationError, type AutoNavLogApplication } from "./application";
import { devSharedMode, localMode } from "./executionMode";
import type { FlightPlanInputs } from "./forms";
import type { CalculationOutcome, Project, WorkingRecovery } from "./types";

export const shareEnabled = localMode && !devSharedMode &&
  (import.meta.env.MODE === "share-trial" || (import.meta.env.DEV && location.hostname === "127.0.0.1")) &&
  import.meta.env.VITE_FIREBASE_PROJECT_ID === "demo-autonavlog-sync" &&
  import.meta.env.VITE_PROJECT_SHARE_EMULATOR === "1";

export type WorkspaceStart = WorkingRecovery | "resume";
export type ShareLink = { key: string; expires: number | null; name: string; issuedAt: number;
  lastViewed: number | null; deadline: number; deleteWithProject: boolean };
export type PublicShare = {
  format: "navmate.share"; version: 1;
  project: { format: "navmate.project"; version: 1; inputs: FlightPlanInputs &
    Pick<Project, "name" | "route_nodes" | "visual_references" | "sections"> };
  calculation: Pick<CalculationOutcome, "display_rows" | "selected_forecast_model" |
    "selected_forecast_run_id" | "summary" | "fuel_plan"> & { descent_minutes?: number | null };
};

const validKey = /^[A-Za-z0-9_-]{43}$/;
const unavailable = "この共有URLは利用できません";
export const shareUrl = (key: string) => new URL("/#share=" + key, location.origin).href;

async function request(body: object, token?: string) {
  const response = await fetch("/project-share", {
    method: "POST", signal: AbortSignal.timeout(15000), cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
    body: JSON.stringify(body),
  });
  if ([401, 403, 404].includes(response.status)) throw new ApplicationError(unavailable, "SHARE_UNAVAILABLE");
  if (!response.ok) throw new ApplicationError(response.status === 409 ? "再計算・同期待ち" : "通信失敗。再試行してください",
    response.status === 429 ? "SHARE_LIMIT" : "SHARE_FAILED");
  return response.json();
}

export async function manageShare(account: string, operation:
  | { action: "issue"; project: string; token: string; expiry: "default" | number | null }
  | { action: "listPage"; cursor: string }
  | { action: "reconcile"; projects: string[] }
  | { action: "revoke"; key: string }
  | { action: "purge"; project?: string }) {
  if (shareEnabled && import.meta.env.MODE === "share-trial") {
    const token = sessionStorage.getItem("share-trial");
    if (!token) throw new ApplicationError(unavailable, "SHARE_UNAVAILABLE");
    return request({ ...operation, account }, token);
  }
  const { getAuth } = await import("firebase/auth");
  const user = getAuth().currentUser;
  if (!user || !account) throw new ApplicationError("共有URLを発行するには Google アカウントでログインしてください。", "SHARE_UNAVAILABLE");
  const token = await user.getIdToken();
  if (!token || user !== getAuth().currentUser) throw new ApplicationError(unavailable, "SHARE_UNAVAILABLE");
  return request({ ...operation, account }, token);
}

export async function listSharePage(account: string, cursor: string): Promise<{ items: ShareLink[]; next: string }> {
  const page = await manageShare(account, { action: "listPage", cursor });
  if (!Array.isArray(page?.items) || typeof page.next !== "string" ||
      (page.next && (!/^[0-9]{16}-[a-f0-9]{32}$/.test(page.next) || (cursor && page.next >= cursor)))) {
    throw new Error();
  }
  return page;
}

export async function readShare(key: string): Promise<PublicShare> {
  if (!validKey.test(key)) throw new Error(unavailable);
  const value = await request({ action: "read", key });
  if (value?.format !== "navmate.share" || value.version !== 1 ||
    value.project?.format !== "navmate.project" || value.project.version !== 1 ||
    !Array.isArray(value.project.inputs?.route_nodes) || !Array.isArray(value.project.inputs?.visual_references) ||
    !Array.isArray(value.calculation?.display_rows) || !value.calculation.display_rows.length) throw new Error(unavailable);
  return value;
}

export async function importShare(key: string, application: AutoNavLogApplication, snapshot: PublicShare, signal?: AbortSignal) {
  if (!application.importProject) throw new Error(unavailable);
  if (!validKey.test(key)) throw new Error(unavailable);
  return application.importProject(JSON.stringify(snapshot.project), { check: async () => {
    await request({ action: "check", key });
    signal?.throwIfAborted();
  } });
}
