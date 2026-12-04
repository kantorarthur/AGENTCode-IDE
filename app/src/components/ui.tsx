// Small building blocks shared by every panel: section labels, buttons, readouts and line charts.

import type { ButtonHTMLAttributes, ReactNode } from "react";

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
      className={`chamfer flex h-12 items-center justify-between gap-4 bg-ink px-5 font-[family-name:var(--font-display)] text-[13px] font-medium tracking-[0.12em] text-signal-line uppercase [font-stretch:75%] transition hover:bg-soft disabled:cursor-not-allowed disabled:opacity-40 ${className}`}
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
      className={`flex h-10 items-center justify-center gap-3 rounded-[3px] border border-ink px-4 font-[family-name:var(--font-display)] text-[12px] font-medium tracking-[0.12em] text-ink uppercase [font-stretch:75%] transition hover:bg-ink hover:text-paper disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-ink ${className}`}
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
      <span className="label !text-[10px] !text-muted">{label}</span>
      <span className={`readout ${size === "lg" ? "text-[22px]" : "text-[17px]"}`}>{value}</span>
    </div>
  );
}

/** A row of a status table: label left, red value right, rule below. */
export function TableRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between border-t border-rule px-4 py-2.5">
      <span className="label !text-[10px]">{label}</span>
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
