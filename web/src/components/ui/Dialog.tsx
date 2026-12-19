import { useEffect, type ReactNode, type RefObject } from "react";
import { useModalFocusTrap } from "../../useModalFocusTrap";

interface DialogProps {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  describedBy?: string;
  dismissOnBackdrop?: boolean;
  busy?: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}

export function Dialog({
  open, onClose, labelledBy, describedBy, busy, dismissOnBackdrop = true, returnFocusRef, className = "", children,
}: DialogProps) {
  const ref = useModalFocusTrap<HTMLElement>(open, returnFocusRef);
  useEffect(() => {
    if (!open || busy) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [open, busy, onClose]);

  if (!open) return null;
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={event => {
      event.preventDefault();
      if (!busy && dismissOnBackdrop) onClose();
    }}>
      <section ref={ref} className={("modal-panel " + className).trim()} role="dialog"
        aria-modal="true" aria-labelledby={labelledBy} aria-describedby={describedBy}
        tabIndex={-1} onMouseDown={event => event.stopPropagation()}>
        {children}
      </section>
    </div>
  );
}
