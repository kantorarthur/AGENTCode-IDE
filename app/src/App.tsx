import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { watchSystemTheme } from "./lib/theme";
import type { AgentEvent, VerifyPlanEvent, VerifyProgressEvent } from "./lib/api";
import { useStore } from "./store";
import { useRunStore } from "./runStore";
import { startLanguageClient } from "./lib/lsp";
import { chooseProject } from "./lib/project";
import { TopBar } from "./components/TopBar";
import { Explorer } from "./components/Explorer";
import { AgentWorkspace } from "./components/AgentWorkspace";
import { RunPanel } from "./components/RunPanel";
import { SettingsDialog } from "./components/SettingsDialog";
import { Alert } from "./components/Alert";
import { Splitter } from "./components/Splitter";

// The UI only works inside the Tauri window, which provides the bridge to the Rust backend.
const insideApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function App() {
  if (!insideApp) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <div className="flex max-w-lg flex-col gap-4">
          <span className="label !text-signal">● Wrong window</span>
          <h1 className="display text-4xl font-medium">Open Agentic IDE from its own window</h1>
          <p className="text-sm leading-relaxed text-soft">
            This page is the app's interface served for development. It cannot reach the backend from a browser tab. Use the window that `npm run
            tauri dev` opened.
          </p>
        </div>
      </div>
    );
  }
  return <AppShell />;
}

const LAYOUT_KEY = "agentic-ide.layout";
const EXPLORER_WIDTH = 264;
const RUN_PANEL_WIDTH = 384;

function loadLayout(): { explorer: number; runPanel: number } {
  try {
    const stored = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as { explorer?: number; runPanel?: number };
    return { explorer: stored.explorer ?? EXPLORER_WIDTH, runPanel: stored.runPanel ?? RUN_PANEL_WIDTH };
  } catch {
    return { explorer: EXPLORER_WIDTH, runPanel: RUN_PANEL_WIDTH };
  }
}

function AppShell() {
  const [layout, setLayout] = useState(loadLayout);
  const resize = (change: Partial<typeof layout>) =>
    setLayout((current) => {
      const next = { ...current, ...change };
      localStorage.setItem(LAYOUT_KEY, JSON.stringify(next));
      return next;
    });
  const notice = useStore((state) => state.notice);
  const setNotice = useStore((state) => state.setNotice);

  useEffect(() => {
    void useStore.getState().initialize();
    startLanguageClient();
    const listeners = [
      listen<AgentEvent>("agent-event", (event) => useStore.getState().handleAgentEvent(event.payload)),
      listen<VerifyPlanEvent>("verify-plan", (event) => useStore.getState().handleVerifyPlan(event.payload)),
      listen<VerifyProgressEvent>("verify-progress", (event) => useStore.getState().handleVerifyProgress(event.payload)),
      ...["run-started", "run-output", "run-diagnostics", "run-targets", "run-missing-tool", "run-exit"].map((name) =>
        listen<Record<string, unknown>>(name, (event) => useRunStore.getState().handleEvent(name, event.payload)),
      ),
    ];
    // F5 runs, Ctrl+Shift+B builds, Shift+F5 stops: the usual IDE keys.
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        void chooseProject();
        return;
      }
      if (!useStore.getState().projectRoot) {
        return;
      }
      const run = useRunStore.getState();
      if (event.key === "F5" && event.shiftKey) {
        event.preventDefault();
        void run.stop();
      } else if (event.key === "F5") {
        event.preventDefault();
        if (!run.running) {
          void run.start(false);
        }
      } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        if (!run.running) {
          void run.start(true);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    const stopWatchingTheme = watchSystemTheme((theme) => useStore.getState().setSystemTheme(theme));
    return () => {
      for (const listener of listeners) {
        void listener.then((stop) => stop());
      }
      window.removeEventListener("keydown", onKeyDown);
      stopWatchingTheme();
    };
  }, []);

  return (
    <div className="flex h-full flex-col">
      <TopBar />
      {/* The same layout with or without a project; without one the editor area is the start page. */}
      <div className="flex min-h-0 flex-1">
        <Explorer width={layout.explorer} />
        <Splitter label="Resize the explorer" side="left" value={layout.explorer} onChange={(explorer) => resize({ explorer })} minimum={180} maximum={560} defaultValue={EXPLORER_WIDTH} />
        <AgentWorkspace />
        <Splitter label="Resize the run panel" side="right" value={layout.runPanel} onChange={(runPanel) => resize({ runPanel })} minimum={340} maximum={640} defaultValue={RUN_PANEL_WIDTH} />
        <RunPanel width={layout.runPanel} />
      </div>
      {notice && (
        <div role="status" className="panel fixed bottom-5 left-1/2 z-[100] flex max-w-xl -translate-x-1/2 items-start gap-3 !bg-raised px-4 py-3 shadow-[0_8px_30px_rgba(0,0,0,0.18)]">
          <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-signal-line" />
          <span className="flex-1 text-[13px] leading-relaxed text-soft">{notice}</span>
          <button className="text-muted hover:text-ink" onClick={() => setNotice(null)} aria-label="Dismiss">
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
      )}
      <SettingsDialog />
      <Alert />
    </div>
  );
}
