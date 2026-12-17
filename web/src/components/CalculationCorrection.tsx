import { useRef } from "react";
import { Button } from "./ui";
import type { ReactNode } from "react";

export function correctionProps(key: string, message?: string, descriptionKey = key) {
  return message ? {
    "data-correction": key,
    "aria-invalid": true,
    "aria-describedby": "correction-" + descriptionKey,
  } : {};
}

export function CorrectionMessage({ field, message }: { field: string; message?: string }) {
  return message ? <small className="calculation-correction" id={"correction-" + field}>{message}</small> : null;
}

function visibleTargets() {
  const controls = document.querySelectorAll<HTMLElement>(".planning-pane-scroll [data-correction]");
  return Array.from(controls)
    .filter(el => el.getClientRects().length && !el.matches(":disabled"))
    .map(el => ({ el, rect: el.getBoundingClientRect() }))
    .sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)
    .map(item => item.el);
}

export function revealCalculationDetails() {
  const details = document.querySelector<HTMLDetailsElement>("#readiness-details");
  if (!details) return;
  details.open = true;
  details.querySelector("summary")?.focus({ preventScroll: true });
  const pane = details.closest<HTMLElement>(".planning-pane-scroll");
  if (pane && !window.matchMedia("(max-width: 700px)").matches) {
    pane.scrollTop += details.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  } else {
    details.scrollIntoView({ block: "start" });
  }
}

function revealField(control: HTMLElement, focus: boolean) {
  // Touch keyboards and native pickers should only open on a direct tap.
  if (focus && !window.matchMedia("(pointer: coarse)").matches) control.focus({ preventScroll: true });
  const pane = control.closest<HTMLElement>(".planning-pane-scroll");
  if (pane && !window.matchMedia("(max-width: 700px)").matches) {
    const frame = pane.getBoundingClientRect();
    if (frame.top < 0 || frame.bottom > window.innerHeight) pane.scrollIntoView({ block: "nearest" });
    pane.scrollTop += control.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 3;
  } else {
    control.scrollIntoView({ block: "center" });
  }
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    control.animate([{ outline: "3px solid var(--red-700)" }, { outline: "3px solid transparent" }], 850);
  }
}

export function showFirstCorrection() {
  const first = visibleTargets()[0];
  if (first) revealField(first, false);
  else revealCalculationDetails();
}

export function CorrectionButton({ children, hasOtherErrors }: { children: ReactNode; hasOtherErrors: boolean }) {
  const last = useRef<string | undefined>(undefined);
  const next = () => {
    const targets = visibleTargets();
    const index = targets.findIndex(el => el.dataset.correction === last.current) + 1;
    const target = targets[index] ?? (hasOtherErrors ? undefined : targets[0]);
    last.current = target?.dataset.correction;
    if (target) revealField(target, true);
    else revealCalculationDetails();
  };
  return <Button variant="plain" className="readiness-toggle"
    aria-description="押すたびに上から次の修正欄へ移動" onClick={next}>{children}</Button>;
}
