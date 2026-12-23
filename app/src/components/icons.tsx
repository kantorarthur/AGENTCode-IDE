// Line icons of the title bar, the side rails and the panels: 24-unit grid, round joins, no fill.

import type { CSSProperties, ReactNode } from "react";

const paths: Record<string, ReactNode> = {
  folder: <path d="M3 6.5h7l2 2h9V19H3z" />,
  folders: (
    <>
      <path d="M3 8h7l2 2h9v9H3z" />
      <path d="M6 5h6l2 2" />
    </>
  ),
  file: <path d="M7 3h8l4 4v14H7z" />,
  fileLines: (
    <>
      <path d="M7 3h8l4 4v14H7z" />
      <path d="M10 11h6M10 15h6" />
    </>
  ),
  branch: (
    <>
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="8" r="2" />
      <path d="M6 7v10M18 10c0 4-6 3-12 7" />
    </>
  ),
  tree: (
    <>
      <rect x="9" y="3" width="6" height="5" rx="1" />
      <rect x="3" y="16" width="6" height="5" rx="1" />
      <rect x="15" y="16" width="6" height="5" rx="1" />
      <path d="M12 8v4M6 16v-4h12v4" />
    </>
  ),
  fit: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  minus: <path d="M5 12h14" />,
  changes: (
    <>
      <circle cx="6" cy="6" r="2" />
      <circle cx="18" cy="18" r="2" />
      <path d="M6 8v4a6 6 0 0 0 6 6h4" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="m20 20-4.5-4.5" />
    </>
  ),
  caret: <path d="m6 9 6 6 6-6" />,
  chevronRight: <path d="m9 6 6 6-6 6" />,
  chevronLeft: <path d="m15 6-6 6 6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  check: <path d="m5 12 5 5 9-10" />,
  warn: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8v5M12 16v.3" />
    </>
  ),
  triangle: (
    <>
      <path d="M12 4 2.5 20h19z" />
      <path d="M12 10v4M12 17v.3" />
    </>
  ),
  circle: <circle cx="12" cy="12" r="7" />,
  hammer: (
    <>
      <path d="M14 6l4 4-9 9H5v-4z" />
      <path d="m13 7 4 4" />
    </>
  ),
  pencil: <path d="M14 6l4 4-9 9H5v-4z" />,
  play: <path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none" />,
  pullRequest: (
    <>
      <circle cx="6" cy="5.5" r="2" />
      <circle cx="6" cy="18.5" r="2" />
      <circle cx="18" cy="18.5" r="2" />
      <path d="M6 7.5v9M18 16.5V9.5a3 3 0 0 0-3-3h-4M13 4.5l-2 2 2 2" />
    </>
  ),
  bug: (
    <>
      <path d="M8 9.5a4 4 0 0 1 8 0V15a4 4 0 0 1-8 0z" />
      <path d="M9.5 6.5 8 4.5M14.5 6.5 16 4.5M12 10v9M4 12h4M16 12h4M4.5 17.5 8 16M19.5 17.5 16 16M4.5 7.5 8 9.5M19.5 7.5 16 9.5" />
    </>
  ),
  continue: (
    <>
      <path d="M5 5v14" />
      <path d="M9 5v14l10-7z" fill="currentColor" stroke="none" />
    </>
  ),
  pause: <path d="M8 5v14M16 5v14" />,
  stepOver: (
    <>
      <path d="M4 13a8 8 0 0 1 15-3.5" />
      <path d="m20 5-.6 5-5-1" />
      <circle cx="12" cy="18" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  stepInto: (
    <>
      <path d="M12 3v10M7.5 8.5 12 13l4.5-4.5" />
      <circle cx="12" cy="18.5" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  stepOut: (
    <>
      <path d="M12 14V4M7.5 8.5 12 4l4.5 4.5" />
      <circle cx="12" cy="18.5" r="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  restart: (
    <>
      <path d="M5 12a7 7 0 1 0 2.1-5" />
      <path d="M5 4v4h4" />
    </>
  ),
  stop: <rect x="5" y="5" width="14" height="14" rx="1" />,
  stopFilled: <rect x="5" y="5" width="14" height="14" rx="1.5" fill="currentColor" stroke="none" />,
  panelBottom: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="1" />
      <path d="M4 14h16" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  // A cog with eight teeth, unlike the sun of the theme button.
  gear: (
    <>
      <path d="M10.3 3h3.4l.5 2.4 1.6.9 2.3-.8 1.7 2.9-1.8 1.6v1.9l1.8 1.6-1.7 2.9-2.3-.8-1.6.9-.5 2.4h-3.4l-.5-2.4-1.6-.9-2.3.8-1.7-2.9 1.8-1.6v-1.9L4.2 8.4l1.7-2.9 2.3.8 1.6-.9z" />
      <circle cx="12" cy="12" r="2.6" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m7 10 3 2-3 2M12 15h5" />
    </>
  ),
  problems: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v6M12 16.5v.5" />
    </>
  ),
  code: <path d="m8 7-5 5 5 5M16 7l5 5-5 5" />,
  bell: <path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20h4" />,
  diff: (
    <>
      <path d="M8 4v6M5 7h6M5 17h6" />
      <path d="M16 4v16" />
    </>
  ),
  outline: <path d="M5 6h14M8 12h11M11 18h8" />,
  panelRight: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="1.5" />
      <path d="M14 5v14" />
    </>
  ),
  filter: <path d="M4 6h16M7 12h10M10 18h4" />,
  dots: (
    <>
      <circle cx="12" cy="5" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="12" cy="19" r="1" />
    </>
  ),
  steps: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m7 10 3 2-3 2" />
    </>
  ),
  sparkle: <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8" />,
  bulb: <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3z" />,
  chart: <path d="M4 18h16M7 14l3-4 3 2 4-6" />,
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  mark: <path d="M12 3 4 21M12 3l8 18M7.5 13.5h9" />,
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18, className = "", strokeWidth = 1.7, style }: { name: IconName; size?: number; className?: string; strokeWidth?: number; style?: CSSProperties }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
      style={style}
    >
      {paths[name]}
    </svg>
  );
}
