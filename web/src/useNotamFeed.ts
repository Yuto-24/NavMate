import { useEffect, useMemo, useRef, useState } from "react";
import { fetchNotamSnapshot, notamRequestMaxWait, type NotamAcquisition } from "./notamFeed";

const basePath = (path: string) => path.split("?")[0];

type FeedState = NotamAcquisition | { kind: "idle" };

export function useNotamFeed(path: string | null, requested: boolean, generation = 0) {
  const request = useMemo(() => ({ path, requested, generation }), [path, requested, generation]);
  const [entry, setEntry] = useState<{ request: typeof request; state: FeedState } | null>(null);
  const lastSnapshot = useRef<{ path: string; state: Extract<NotamAcquisition, { snapshot: unknown }> } | null>(null);
  useEffect(() => {
    const { path, requested } = request;
    if (!path || !requested) return;
    let active = true;
    const controller = new AbortController();
    let retry: number | undefined;
    const staleAfter = (failure: "failed" | "limited" | "auth-required") => {
      const latest = lastSnapshot.current;
      if (!latest || basePath(latest.path) !== basePath(path)) return { kind: failure } as const;
      const older = latest.state;
      return { ...older, snapshot: { ...older.snapshot, refreshing: false, refreshFailure: failure,
        expiresAtUtc: new Date(Math.min(Date.now(), Date.parse(older.snapshot.expiresAtUtc))).toISOString() } };
    };
    const maxWait = notamRequestMaxWait(path);
    const timeout = window.setTimeout(() => {
      if (!active) return;
      active = false;
      controller.abort();
      window.clearTimeout(retry);
      setEntry({ request, state: staleAfter("failed") });
    }, maxWait);
    const run = async () => {
      if (!active) return;
      const state = await fetchNotamSnapshot(path, controller.signal);
      if (!active) return;
      if ("snapshot" in state) lastSnapshot.current = { path, state };
      setEntry({ request, state: state.kind === "failed" || state.kind === "limited" || state.kind === "auth-required"
        ? staleAfter(state.kind) : state });
      if (state.kind === "loading" || ("snapshot" in state && state.snapshot.refreshing)) {
        retry = window.setTimeout(() => void run(), 3000);
      } else window.clearTimeout(timeout);
    };
    // A replayed mount effect is cleaned up before this microtask can send a request.
    queueMicrotask(() => void run());
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timeout);
      window.clearTimeout(retry);
    };
  }, [request]);
  return useMemo<FeedState>(() => {
    if (!requested || !path) return { kind: "idle" };
    if (entry?.request === request && entry.state.kind !== "loading") return entry.state;
    const latest = lastSnapshot.current;
    if (latest && basePath(latest.path) === basePath(path)) {
      return { ...latest.state, snapshot: { ...latest.state.snapshot, refreshing: true, refreshFailure: undefined } };
    }
    return { kind: "loading" };
  }, [entry, path, requested, request]);
}
