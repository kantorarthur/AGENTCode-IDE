import { APP_VERSION, useUpdates } from "../lib/updates";
import { PrimaryButton } from "./ui";

/** Bottom left: a newer version is out. Install downloads it, installs it and starts it again. */
export function UpdateNotice() {
  const { status, version, notes, downloaded, total, error, dismissed, install, dismiss } = useUpdates();
  const showing = (status === "available" && version !== dismissed) || status === "downloading" || (status === "failed" && version !== null && version !== dismissed);
  if (!showing) {
    return null;
  }
  const percent = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null;
  // The first lines of the release notes; the rest is on GitHub.
  const summary = notes
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .map((line) => line.replace(/^[*\-\s]+/, "").trim())
    .filter(Boolean)
    .slice(0, 3);

  return (
    <div role="status" aria-label="Update available" className="fixed bottom-11 left-[60px] z-[100] flex w-[380px] flex-col gap-2.5 rounded-[8px] border border-rule bg-raised px-4 py-3.5 shadow-[0_8px_30px_rgba(0,0,0,0.22)]">
      <div className="flex items-baseline gap-2">
        <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 translate-y-[-2px] rounded-full bg-signal-line" />
        <span className="flex-1 text-[14.5px] font-semibold text-ink">AGENTCode {version} is available</span>
        <span className="font-[family-name:var(--font-mono)] text-[12px] text-faint">you have {APP_VERSION}</span>
      </div>
      {summary.length > 0 && status !== "downloading" && (
        <ul className="flex flex-col gap-0.5 pl-3.5 text-[13px] leading-snug text-muted">
          {summary.map((line, index) => (
            <li key={index} className="truncate">
              {line}
            </li>
          ))}
        </ul>
      )}
      {status === "downloading" ? (
        <div className="flex flex-col gap-1.5">
          <div className="h-1.5 overflow-hidden rounded-full bg-sunk">
            <div className={`h-full bg-signal-line transition-all ${percent === null ? "w-1/3 animate-pulse" : ""}`} style={percent === null ? undefined : { width: `${percent}%` }} />
          </div>
          <span className="text-[12.5px] text-muted">{percent === null ? "Downloading…" : `Downloading ${percent}%`} · AGENTCode restarts when it is installed</span>
        </div>
      ) : (
        <>
          {status === "failed" && error && <p className="text-[12.5px] leading-snug text-signal">{error}</p>}
          <div className="flex items-center justify-end gap-4">
            <button className="label !text-[11px] hover:!text-ink" onClick={dismiss}>
              Later
            </button>
            <PrimaryButton className="!h-10 min-w-44" onClick={() => void install()}>
              {status === "failed" ? "Try again" : "Install and restart"}
            </PrimaryButton>
          </div>
        </>
      )}
    </div>
  );
}
