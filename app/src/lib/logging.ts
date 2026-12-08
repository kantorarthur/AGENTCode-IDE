import { error as logError } from "@tauri-apps/plugin-log";
import { useStore } from "../store";

/** What reaches the log file from the interface: errors shown to the user and errors in the
 *  interface itself. Never the text of files, prompts or answers. */
export function startLogging(): void {
  if (!("__TAURI_INTERNALS__" in window)) {
    return;
  }
  const write = (message: string) => void logError(message).catch(() => undefined);
  useStore.subscribe((state, previous) => {
    if (state.alert && state.alert !== previous.alert) {
      write(`Shown to the user: ${state.alert}`);
    }
  });
  window.addEventListener("error", (event) => write(`Interface error: ${event.message} (${event.filename}:${event.lineno})`));
  window.addEventListener("unhandledrejection", (event) => write(`Interface error: ${event.reason instanceof Error ? event.reason.message : String(event.reason)}`));
}
