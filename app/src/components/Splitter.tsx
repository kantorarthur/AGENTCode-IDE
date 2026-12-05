import { useRef } from "react";

interface SplitterProps {
  /** Width of the panel the splitter resizes. */
  value: number;
  onChange: (width: number) => void;
  minimum: number;
  maximum: number;
  /** Where the resized panel is. "left": dragging right makes it wider. "bottom": dragging up makes it taller. */
  side: "left" | "right" | "bottom";
  defaultValue: number;
  label: string;
  /** No line of its own: it sits in the gap between two panels. */
  quiet?: boolean;
}

/** A border that resizes the panel next to it. Double-click restores the default size. */
export function Splitter({ value, onChange, minimum, maximum, side, defaultValue, label, quiet = false }: SplitterProps) {
  const start = useRef<{ position: number; size: number } | null>(null);
  const horizontal = side === "bottom";
  const clamp = (width: number) => Math.min(maximum, Math.max(minimum, Math.round(width)));

  return (
    <div
      role="separator"
      aria-orientation={horizontal ? "horizontal" : "vertical"}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      className={`group relative z-10 shrink-0 outline-none ${quiet ? "bg-transparent" : "bg-rule"} ${horizontal ? "h-px cursor-row-resize" : "w-px cursor-col-resize"}`}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { position: horizontal ? event.clientY : event.clientX, size: value };
        document.body.style.userSelect = "none";
      }}
      onPointerMove={(event) => {
        if (!start.current) {
          return;
        }
        const moved = (horizontal ? event.clientY : event.clientX) - start.current.position;
        onChange(clamp(start.current.size + (side === "left" ? moved : -moved)));
      }}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId);
        start.current = null;
        document.body.style.userSelect = "";
      }}
      onDoubleClick={() => onChange(defaultValue)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 48 : 16;
        const grow = horizontal ? "ArrowUp" : side === "left" ? "ArrowRight" : "ArrowLeft";
        const shrink = horizontal ? "ArrowDown" : side === "left" ? "ArrowLeft" : "ArrowRight";
        if (event.key === grow) {
          onChange(clamp(value + step));
        } else if (event.key === shrink) {
          onChange(clamp(value - step));
        }
      }}
    >
      {/* A wider invisible grip, and a red line while hovering or dragging. */}
      <span aria-hidden="true" className={horizontal ? "absolute inset-x-0 -top-[4px] h-[9px]" : "absolute inset-y-0 -left-[4px] w-[9px]"} />
      <span
        aria-hidden="true"
        className={`absolute bg-signal-line opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100 group-active:opacity-100 ${horizontal ? "inset-x-0 -top-px h-[3px]" : "inset-y-0 -left-px w-[3px]"}`}
      />
    </div>
  );
}
