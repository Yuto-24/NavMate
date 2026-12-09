import { useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

export function MapResizeHandle() {
  const handle = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ min: 0, max: 0, value: 0 });
  useLayoutEffect(() => {
    const grip = handle.current!;
    const frame = grip.parentElement!;
    const measure = () => {
      if (!grip.offsetHeight) return;
      const style = getComputedStyle(frame);
      const min = Math.round(parseFloat(style.minHeight));
      const max = Math.round(parseFloat(style.maxHeight));
      const value = Math.round(frame.getBoundingClientRect().height);
      setRange(previous => previous.min === min && previous.max === max && previous.value === value
        ? previous : { min, max, value });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(grip);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);
  const { min, max, value } = range;
  function resize(height: number) {
    // Keep the choice for this page, including the transition from startup to planning.
    document.documentElement.style.setProperty("--requested-mobile-map-height",
      `${Math.min(max, Math.max(min, height))}px`);
  }
  const drag = useRef<{ pointerId: number; startY: number; startHeight: number } | null>(
    null,
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    if (event.key === "ArrowDown") next = value + 25;
    if (event.key === "ArrowUp") next = value - 25;
    if (event.key === "PageDown") next = value + 100;
    if (event.key === "PageUp") next = value - 100;
    if (event.key === "Home") next = min;
    if (event.key === "End") next = max;
    if (next === null) return;
    event.preventDefault();
    resize(next);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    resize(current.startHeight + event.clientY - current.startY);
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return (
    <div
      ref={handle}
      className="map-resize-handle"
      role="separator"
      aria-label="地図の高さを調整"
      aria-orientation="horizontal"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-controls="route-map-frame"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        drag.current = {
          pointerId: event.pointerId,
          startY: event.clientY,
          startHeight: value,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={handlePointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
    >
      <span aria-hidden="true" />
    </div>
  );
}
