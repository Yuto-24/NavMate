import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "summary",
  "button",
  "input",
  "select",
  "textarea",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.tabIndex >= 0 && !element.matches(":disabled") && element.getAttribute("aria-hidden") !== "true"
      && element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible"
      && !element.matches("details:not([open]) > :not(summary), details:not([open]) > :not(summary) *"),
  );
  return candidates.filter(element => {
    if (!(element instanceof HTMLInputElement) || element.type !== "radio" || !element.name || element.checked) return true;
    const group = candidates.filter((other): other is HTMLInputElement =>
      other instanceof HTMLInputElement && other.type === "radio"
      && other.name === element.name && other.form === element.form);
    return element === (group.find(radio => radio.checked) ?? group[0]);
  });
}

export function useModalFocusTrap<ElementType extends HTMLElement>(
  open: boolean,
  returnFocusRef?: RefObject<HTMLElement | null>,
) {
  const dialogRef = useRef<ElementType | null>(null);

  useEffect(() => {
    if (!open || !dialogRef.current) return;
    const dialog = dialogRef.current;
    const previouslyFocused = returnFocusRef?.current ?? (
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    );
    const initial =
      dialog.querySelector<HTMLElement>("[data-modal-autofocus]") ??
      focusableElements(dialog)[0] ??
      dialog;
    initial.focus();

    const trapTab = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const focusable = focusableElements(dialog);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", trapTab);
    return () => {
      document.removeEventListener("keydown", trapTab);
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [open, returnFocusRef]);

  return dialogRef;
}
