import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../store";

const SHOWN_FOR_MS = 10_000;

/** An error, in the middle of the screen above everything else (dialogs and Settings
 * included), for 10 seconds. A new error starts the 10 seconds again. */
export function Alert() {
  const alert = useStore((state) => state.alert);
  const setAlert = useStore((state) => state.setAlert);

  useEffect(() => {
    if (!alert) {
      return;
    }
    const timer = setTimeout(() => setAlert(null), SHOWN_FOR_MS);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAlert(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [alert, setAlert]);

  if (!alert) {
    return null;
  }
  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[300] flex items-center justify-center p-6">
      <div
        key={alert}
        role="alert"
        className="pointer-events-auto flex w-full max-w-[520px] flex-col overflow-hidden rounded-[4px] border-2 border-signal-line bg-raised shadow-[0_24px_70px_rgba(0,0,0,0.35)]"
      >
        <div className="flex items-start gap-4 px-6 pt-5 pb-4">
          <span aria-hidden="true" className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-signal-line text-[16px] font-bold text-paper">
            !
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="label !text-[11.5px] !text-signal">Error</span>
            <p className="text-[14px] leading-relaxed whitespace-pre-wrap text-ink select-text">{alert}</p>
          </div>
          <button className="text-muted hover:text-signal" onClick={() => setAlert(null)} aria-label="Close the error">
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        {/* Shrinks over the 10 seconds the error stays up. */}
        <span aria-hidden="true" className="h-[3px] origin-left bg-signal-line" style={{ animation: `alert-countdown ${SHOWN_FOR_MS}ms linear forwards` }} />
      </div>
    </div>,
    document.body,
  );
}
