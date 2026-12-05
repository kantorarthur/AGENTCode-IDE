import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** macOS keeps its own title bar (traffic lights); Windows and Linux draw these instead. */
export const ownTitleBar = typeof navigator !== "undefined" && !/Mac/i.test(navigator.platform || navigator.userAgent);

const button = "flex h-full w-[46px] items-center justify-center text-muted transition-colors hover:bg-ink/10 hover:text-ink";

/** Minimize, maximize / restore and close, drawn like the system's, in the app's colours. */
export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    let stop: (() => void) | undefined;
    const update = () => void appWindow.isMaximized().then(setMaximized).catch(() => undefined);
    update();
    appWindow
      .onResized(update)
      .then((unlisten) => (stop = unlisten))
      .catch(() => undefined);
    return () => stop?.();
  }, []);

  if (!ownTitleBar) {
    return null;
  }
  const appWindow = getCurrentWindow();
  return (
    <div className="absolute top-0 right-0 z-10 flex h-[46px]" role="group" aria-label="Window">
      <button aria-label="Minimize" title="Minimize" className={button} onClick={() => void appWindow.minimize()}>
        <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10">
          <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
      <button aria-label={maximized ? "Restore" : "Maximize"} title={maximized ? "Restore" : "Maximize"} className={button} onClick={() => void appWindow.toggleMaximize()}>
        {maximized ? (
          <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
            <path d="M2.5 2.5V.5h7v7h-2" />
            <rect x=".5" y="2.5" width="7" height="7" />
          </svg>
        ) : (
          <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1">
            <rect x=".5" y=".5" width="9" height="9" />
          </svg>
        )}
      </button>
      <button aria-label="Close" title="Close" className={`${button} hover:!bg-[#c42b1c] hover:!text-white`} onClick={() => void appWindow.close()}>
        <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" stroke="currentColor" strokeWidth="1">
          <path d="M0 0l10 10M10 0L0 10" />
        </svg>
      </button>
    </div>
  );
}
