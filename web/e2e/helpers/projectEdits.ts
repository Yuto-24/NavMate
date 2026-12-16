import type { Page } from "@playwright/test";

export async function observeProjectEdits(
  page: Page,
  operation: "updateProject" | "updateAndRecalculate",
  holdFirst = false,
) {
  await page.evaluate(({ operation, holdFirst }) => {
    // Hold only the edit debounce, leaving navigation timing and reload recovery native.
    const delay = operation === "updateProject" ? 300 : 700;
    const browser: Window = window;
    const schedule = browser.setTimeout;
    const cancel = browser.clearTimeout;
    const pending = new Map<number, () => void>();
    let timerId = 0;
    browser.setTimeout = (handler, timeout, ...args) => {
      if (timeout !== delay || typeof handler !== "function") return schedule(handler, timeout, ...args);
      pending.set(--timerId, () => handler(...args));
      return timerId;
    };
    browser.clearTimeout = (id) => {
      if (id === undefined || !pending.delete(id)) cancel(id);
    };
    const original = Worker.prototype.postMessage;
    const observer = {
      count: 0,
      release: undefined as (() => void) | undefined,
      pending,
      runTimers() {
        for (const [id, callback] of [...pending]) {
          if (pending.delete(id)) callback();
        }
      },
      restore() {
        browser.setTimeout = schedule;
        browser.clearTimeout = cancel;
        Worker.prototype.postMessage = original;
      },
    };
    (window as any).projectEdits = observer;
    Worker.prototype.postMessage = function(message: any, ...rest: any[]) {
      if (message.type === "APPLY" && message.argumentList?.[0]?.value === operation) {
        observer.count++;
        if (holdFirst && observer.count === 1) {
          observer.release = () => (original as any).call(this, message, ...rest);
          return;
        }
      }
      (original as any).call(this, message, ...rest);
    };
  }, { operation, holdFirst });
}
