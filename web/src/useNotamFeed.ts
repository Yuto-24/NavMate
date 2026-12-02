import { useEffect, useRef, useState } from "react";
import { fetchNotamSnapshot, notamRequestMaxWait, type NotamAcquisition } from "./notamFeed";

type FeedState = NotamAcquisition | { kind: "idle" };

export function useNotamFeed(path: string | null, requested: boolean, generation = 0) {
  const [entry, setEntry] = useState<{ path: string; state: FeedState } | null>(null);
  const lastSnapshot = useRef<{ path: string; state: Extract<NotamAcquisition, { snapshot: unknown }> } | null>(null);
  useEffect(() => {
    if (!path || !requested) return;
    let active = true;
    const controller = new AbortController();
    let retry: number | undefined;
    const staleAfter = (failure: "failed" | "limited" | "auth-required") => {
      const latest = lastSnapshot.current;
      if (latest?.path !== path) return { kind: failure } as const;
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
      setEntry({ path, state: staleAfter("failed") });
    }, maxWait);
    const run = async () => {
      if (!active) return;
      const state = await fetchNotamSnapshot(path, controller.signal);
      if (!active) return;
      if ("snapshot" in state) lastSnapshot.current = { path, state };
      setEntry({ path, state: state.kind === "failed" || state.kind === "limited" || state.kind === "auth-required"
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
  }, [generation, path, requested]);
  return requested && path
    ? entry?.path === path ? entry.state : { kind: "loading" } as const
    : { kind: "idle" } as const;
}
