// Small building blocks shared by every panel: section labels, buttons, readouts and line charts.

import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** The rising red line used inside primary buttons. */
export function Glyph({ className = "" }: { className?: string }) {
  return (
    <svg aria-hidden="true" width="64" height="18" viewBox="0 0 64 18" fill="none" className={`shrink-0 text-signal-line ${className}`}>
      <path d="M2 15h40l12-11h8" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="2.5" cy="15" r="2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="61" cy="4" r="2" fill="currentColor" />
    </svg>
  );
}

/** "● LABEL" with an optional rule running to the right, as used for every section heading. */
export function SectionLabel({ children, rule = false, tone = "signal", right }: { children: ReactNode; rule?: boolean; tone?: "signal" | "ink"; right?: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5">
      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone === "signal" ? "bg-signal-line" : "bg-ink"}`} />
      <span className={`label ${tone === "signal" ? "!text-signal" : ""}`}>{children}</span>
      {rule && <span aria-hidden="true" className="h-px flex-1 bg-rule" />}
      {right}
    </div>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { glyph?: boolean };

/** Black, cut-corner button with red lettering: the one main action of a panel. */
export function PrimaryButton({ children, glyph = true, className = "", ...props }: ButtonProps) {
  return (
    <button
      {...props}
      className={`chamfer flex h-12 items-center justify-between gap-4 bg-ink px-5 text-[13px] font-semibold tracking-[0.06em] text-paper uppercase transition hover:bg-soft disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
    >
      <span>{children}</span>
      {glyph && <Glyph />}
    </button>
  );
}

/** Thin outlined button for secondary actions. */
export function OutlineButton({ children, glyph = false, className = "", ...props }: ButtonProps) {
  return (
    <button
      {...props}
      className={`flex h-10 items-center justify-center gap-3 rounded-[3px] border border-ink px-4 text-[12.5px] font-semibold tracking-[0.06em] text-ink uppercase transition hover:bg-ink hover:text-paper disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink ${className}`}
    >
      {glyph && <Glyph className="!w-10" />}
      <span>{children}</span>
    </button>
  );
}

/** A label/value pair, value in red display type. */
export function Metric({ label, value, size = "md" }: { label: string; value: ReactNode; size?: "md" | "lg" }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="label !text-[11px] !text-muted">{label}</span>
      <span className={`readout ${size === "lg" ? "text-[22px]" : "text-[17px]"}`}>{value}</span>
    </div>
  );
}

/** A row of a status table: label left, red value right, rule below. */
export function TableRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between border-t border-rule px-4 py-2.5">
      <span className="label !text-[11px]">{label}</span>
      <span className="readout min-w-0 truncate pl-3 text-right text-[15px]">{value}</span>
    </div>
  );
}

/** Grey line chart with dotted joints; the last point is red. */
export function Sparkline({ values, width = 180, height = 44 }: { values: number[]; width?: number; height?: number }) {
  const points = values.length >= 2 ? values : [0, 0];
  const minimum = Math.min(...points);
  const maximum = Math.max(...points);
  const span = maximum - minimum || 1;
  const step = (width - 12) / (points.length - 1);
  const coordinates = points.map((value, index) => [6 + index * step, height - 6 - ((value - minimum) / span) * (height - 12)] as const);
  const last = coordinates[coordinates.length - 1]!;

  return (
    <svg aria-hidden="true" width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="text-rule-strong">
      <polyline points={coordinates.map(([x, y]) => `${x},${y}`).join(" ")} fill="none" stroke="currentColor" strokeWidth="1" />
      {coordinates.slice(0, -1).map(([x, y], index) => (
        <circle key={index} cx={x} cy={y} r="2.2" fill="var(--color-paper)" stroke="currentColor" strokeWidth="1" />
      ))}
      <circle cx={last[0]} cy={last[1]} r="3.5" fill="var(--color-signal-line)" />
    </svg>
  );
}

/** Two-digit index used in front of list items: 01, 02… */
export function indexLabel(index: number): string {
  return String(index + 1).padStart(2, "0");
}

const BADGE_COLORS = ["#ff7a6e", "#e8b65c", "#8fb3e8", "#b8a2e3", "#7fc79a", "#e3a2c4", "#7cc6c2"];

/** "ORDER_BOOK" -> "OB", "implied-vol-estimator" -> "IV", "lspdemo" -> "LS". */
export function projectInitials(name: string): string {
  const words = name.split(/[^A-Za-z0-9]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean);
  const letters = words.length >= 2 ? `${words[0]![0]}${words[1]![0]}` : name.replace(/[^A-Za-z0-9]/g, "").slice(0, 2);
  return (letters || "?").toUpperCase();
}

/** A project's coloured square with its initials; the colour follows from the name. */
export function ProjectBadge({ name, size = 22 }: { name: string; size?: number }) {
  let hash = 0;
  for (const character of name) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  }
  return (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center font-[family-name:var(--font-mono)] font-bold text-[#111]"
      style={{ width: size, height: size, borderRadius: size > 26 ? 6 : 4, fontSize: size > 26 ? 11.5 : 10.5, background: BADGE_COLORS[hash % BADGE_COLORS.length] }}
    >
      {projectInitials(name)}
    </span>
  );
}

/** A button that opens a small menu under it. The menu is drawn on top of the whole window (the
 * panels clip what overflows them) and closes on a click outside, Escape, or when the window resizes. */
export function Dropdown({
  trigger,
  children,
  align = "left",
  width = 300,
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "left" | "right";
  width?: number;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  const toggle = () => {
    const box = anchor.current?.getBoundingClientRect();
    if (box) {
      const left = align === "right" ? box.right - width : box.left;
      setPosition({ top: box.bottom + 6, left: Math.max(8, Math.min(left, window.innerWidth - width - 8)) });
    }
    setOpen((current) => !current);
  };

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!anchor.current?.contains(target) && !menu.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    const close = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  return (
    <div ref={anchor} className="relative">
      {trigger({ open, toggle })}
      {open &&
        position &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            className="fixed z-[160] flex max-h-[60vh] flex-col overflow-y-auto rounded-[8px] border border-rule bg-raised py-1.5 shadow-[0_12px_40px_rgba(0,0,0,0.22)]"
            style={{ top: position.top, left: position.left, width }}
          >
            {children(() => setOpen(false))}
          </div>,
          document.body,
        )}
    </div>
  );
}

export function MenuItem({ children, detail, onClick, disabled = false, danger = false }: { children: ReactNode; detail?: ReactNode; onClick: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <button
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={`mx-1.5 flex flex-col items-start gap-0.5 rounded-[5px] px-3 py-2 text-left text-[14px] transition hover:bg-sunk disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent ${danger ? "text-signal" : "text-ink"}`}
    >
      <span className="flex w-full items-center gap-2.5">{children}</span>
      {detail && <span className="w-full truncate font-[family-name:var(--font-mono)] text-[12px] text-faint">{detail}</span>}
    </button>
  );
}

export function MenuRule() {
  return <div aria-hidden="true" className="my-1.5 h-px bg-rule" />;
}
