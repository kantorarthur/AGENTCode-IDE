import { useRef } from "react";

interface SplitterProps {
  /** Width of the panel the splitter resizes. */
  value: number;
  onChange: (width: number) => void;
  minimum: number;
  maximum: number;
  /** "left": the panel is left of the splitter, so dragging right makes it wider. */
  side: "left" | "right";
  defaultValue: number;
  label: string;
}

/** A vertical border that resizes the panel next to it. Double-click restores the default width. */
export function Splitter({ value, onChange, minimum, maximum, side, defaultValue, label }: SplitterProps) {
  const start = useRef<{ x: number; width: number } | null>(null);
  const clamp = (width: number) => Math.min(maximum, Math.max(minimum, Math.round(width)));

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      className="group relative z-10 w-px shrink-0 cursor-col-resize bg-rule outline-none"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, width: value };
        document.body.style.userSelect = "none";
      }}
      onPointerMove={(event) => {
        if (!start.current) {
          return;
        }
        const moved = event.clientX - start.current.x;
        onChange(clamp(start.current.width + (side === "left" ? moved : -moved)));
      }}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId);
        start.current = null;
        document.body.style.userSelect = "";
      }}
      onDoubleClick={() => onChange(defaultValue)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 48 : 16;
        const grow = side === "left" ? "ArrowRight" : "ArrowLeft";
        const shrink = side === "left" ? "ArrowLeft" : "ArrowRight";
        if (event.key === grow) {
          onChange(clamp(value + step));
        } else if (event.key === shrink) {
          onChange(clamp(value - step));
        }
      }}
    >
      {/* A wider invisible grip, and a red line while hovering or dragging. */}
      <span aria-hidden="true" className="absolute inset-y-0 -left-[4px] w-[9px]" />
      <span aria-hidden="true" className="absolute inset-y-0 -left-px w-[3px] bg-signal-line opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100 group-active:opacity-100" />
    </div>
  );
}
