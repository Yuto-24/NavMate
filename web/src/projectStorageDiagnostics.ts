import { ApplicationError } from "./application";

export const projectListReadError = "保存済みプロジェクトの一覧を読み込めません。";

export const invalidProjectRecord = (error: unknown) =>
  error instanceof ApplicationError && error.code === "LOCAL_PROJECT_RECORD_INVALID";

type Stage = "save" | "local-read" | "cloud-fetch" | "cloud-validation" | "receive-write";
const reported = new Set<string>();

// Fixed vocabulary only. Never include exceptions, record contents or identifiers.
export function reportProjectFailure(stage: Stage, error: unknown) {
  const code = error instanceof ApplicationError ? error.code : undefined;
  const kind = invalidProjectRecord(error) || code === "SYNC_DATA_INVALID" ? "record-invalid"
    : code === "LOCAL_STORAGE_FAILED" ? "storage" : code === "PROJECT_REVISION_CONFLICT" ? "conflict"
    : code === "ACCOUNT_CONTEXT_CLOSED" ? "account-closed" : stage === "cloud-fetch" ? "transport"
    : code === "APPLICATION_UNAVAILABLE" || stage === "cloud-validation" ? "processing" : "unavailable";
  const key = stage + "/" + kind;
  if (!reported.has(key)) {
    reported.add(key);
    console.warn("Project storage", key);
  }
}

export async function atProjectStage<T>(stage: Stage, operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) { reportProjectFailure(stage, error); throw error; }
}
