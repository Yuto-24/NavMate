import { useCallback, useState, type SetStateAction } from "react";

type NotificationState = { text: string | null; revision: number };

// Every explicit notification, including the same text twice, has a new lifetime.
export function advanceNotification(current: NotificationState, value: SetStateAction<string | null>): NotificationState {
  const text = typeof value === "function" ? value(current.text) : value;
  // Conditional fault resolution must not restart an unrelated notification.
  if (typeof value === "function" && text === current.text) return current;
  return { text, revision: current.revision + 1 };
}

export function updateOperationError(current: Record<string, string>, key: string, message: string | null) {
  if (message === null) {
    if (!(key in current)) return current;
    const next = { ...current };
    delete next[key];
    return next;
  }
  return current[key] === message ? current : { ...current, [key]: message };
}

export function clearMatchingNotification(current: string | null, resolvedError: string | undefined) {
  return current === resolvedError ? null : current;
}

export function useNotificationState() {
  const [state, update] = useState<NotificationState>({ text: null, revision: 0 });
  const set = useCallback((value: SetStateAction<string | null>) =>
    update(current => advanceNotification(current, value)), []);
  return [state.text, set, state.revision] as const;
}
