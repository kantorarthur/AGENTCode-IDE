import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { watchSystemTheme } from "./lib/theme";
import type { AgentEvent, VerifyPlanEvent, VerifyProgressEvent } from "./lib/api";
import { useStore } from "./store";
import { useRunStore } from "./runStore";
import { startLanguageClient } from "./lib/lsp";
import { startInlineSuggestions } from "./lib/inline";
import { startDebugger, useDebugStore } from "./lib/debug";
import { useReviewStore } from "./lib/reviews";
import { mayLoseUnsaved } from "./lib/confirm";
import { chooseProject } from "./lib/project";
import { activeEditor, defaultWidths, RAIL_MAXIMUM, RAIL_WIDTH, useUiStore } from "./uiStore";
import { matches, useShortcuts } from "./lib/shortcuts";
import { TopBar } from "./components/TopBar";
import { LeftRail, RightRail } from "./components/Rails";
import { StatusBar } from "./components/StatusBar";
import { QuickOpen } from "./components/QuickOpen";
import { AgentDialog } from "./components/AgentDialog";
import { SkillDialog } from "./components/SkillDialog";
import { MissingToolsDialog, TrustDialog } from "./components/LanguageServers";
import { UpdateNotice } from "./components/UpdateNotice";
import { Explorer } from "./components/Explorer";
import { AgentTree } from "./components/AgentTree";
import { AgentWorkspace } from "./components/AgentWorkspace";
import { PullRequests } from "./components/PullRequests";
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
          <h1 className="display text-4xl font-medium">Open AGENTCode from its own window</h1>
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

function AppShell() {
  const layout = useUiStore((state) => state.layout);
  const pulls = useUiStore((state) => state.pulls);
  const agentTree = useUiStore((state) => state.agentTree);
  const setLayout = useUiStore((state) => state.setLayout);
  const deployOpen = useUiStore((state) => state.deployOpen);
  const setDeployOpen = useUiStore((state) => state.setDeployOpen);
  const newSkillOpen = useUiStore((state) => state.newSkillOpen);
  const setNewSkillOpen = useUiStore((state) => state.setNewSkillOpen);
  const notice = useStore((state) => state.notice);
  const setNotice = useStore((state) => state.setNotice);

  useEffect(() => {
    void useStore.getState().initialize();
    startLanguageClient();
    startInlineSuggestions();
    startDebugger();
    const listeners = [
      listen<AgentEvent>("agent-event", (event) => useStore.getState().handleAgentEvent(event.payload)),
      listen<VerifyPlanEvent>("verify-plan", (event) => useStore.getState().handleVerifyPlan(event.payload)),
      listen<VerifyProgressEvent>("verify-progress", (event) => useStore.getState().handleVerifyProgress(event.payload)),
      ...["run-started", "run-output", "run-diagnostics", "run-targets", "run-missing-tool", "run-exit"].map((name) =>
        listen<Record<string, unknown>>(name, (event) => useRunStore.getState().handleEvent(name, event.payload)),
      ),
      ...["debug-event", "debug-status"].map((name) => listen<Record<string, unknown>>(name, (event) => useDebugStore.getState().handleEvent(name, event.payload))),
      listen<{ tabId: string; kind: string; payload: unknown }>("review-event", (event) => useReviewStore.getState().handleEvent(event.payload)),
      // The close button, Alt+F4 and the taskbar: files that are not saved are asked about first.
      getCurrentWindow().onCloseRequested(async (event) => {
        if (!(await mayLoseUnsaved(useStore.getState().openFiles, "Close AGENTCode and lose them?"))) {
          event.preventDefault();
        }
      }),
    ];
    // Notices and errors stay listed under the bell after they leave the screen.
    const stopLogging = useStore.subscribe((state, previous) => {
      if (state.notice && state.notice !== previous.notice) {
        useUiStore.getState().logNotice({ text: state.notice, kind: "notice", at: Date.now() });
      }
      if (state.alert && state.alert !== previous.alert) {
        useUiStore.getState().logNotice({ text: state.alert, kind: "error", at: Date.now() });
      }
    });
    // Run, Build, Stop, Debug, Go to file, Open project: keys from Settings > Keyboard shortcuts. Caught
    // before the editor sees them (capture phase), so they also work while typing code.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || useShortcuts.getState().recording) {
        return;
      }
      const take = () => {
        event.preventDefault();
        event.stopPropagation();
      };
      if (matches(event, "project.open")) {
        take();
        void chooseProject();
        return;
      }
      if (!useStore.getState().projectRoot) {
        return;
      }
      const run = useRunStore.getState();
      const debug = useDebugStore.getState();
      if (matches(event, "file.quickOpen")) {
        take();
        useUiStore.getState().setQuickOpen(true);
      } else if (matches(event, "agents.tree")) {
        take();
        const ui = useUiStore.getState();
        ui.setAgentTree(!ui.agentTree);
      } else if (matches(event, "run.stop")) {
        take();
        void run.stop();
      } else if (matches(event, "run.start")) {
        take();
        if (!run.running) {
          void run.start(false);
        }
      } else if (matches(event, "run.build")) {
        take();
        if (!run.running) {
          void run.start(true);
        }
      } else if (matches(event, "debug.start")) {
        take();
        void debug.startOrContinue();
      } else if (matches(event, "debug.toggleBreakpoint")) {
        // On the cursor's line of the file being edited.
        const path = useStore.getState().activeFilePath;
        const line = activeEditor.current?.getPosition()?.lineNumber;
        if (path && line) {
          take();
          debug.toggleBreakpoint(path, line);
        }
      } else if (matches(event, "debug.stepOver")) {
        take();
        void debug.step("next");
      } else if (matches(event, "debug.stepInto")) {
        take();
        void debug.step("stepIn");
      } else if (matches(event, "debug.stepOut")) {
        take();
        void debug.step("stepOut");
      } else if (matches(event, "debug.pause")) {
        take();
        void debug.pause();
      } else if (matches(event, "debug.restart")) {
        take();
        void debug.restart();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    const stopWatchingTheme = watchSystemTheme((theme) => useStore.getState().setSystemTheme(theme));
    return () => {
      for (const listener of listeners) {
        void listener.then((stop) => stop());
      }
      window.removeEventListener("keydown", onKeyDown, true);
      stopWatchingTheme();
      stopLogging();
    };
  }, []);

  return (
    <div className="flex h-full flex-col">
      <TopBar />
      {/* Rails on both edges, and between them three floating panels: project, editor and chat, agents. */}
      <div className="flex min-h-0 flex-1">
        <LeftRail width={layout.leftRail} />
        {/* Dragging the edge of a rail widens it: the icons stay where they are and the panels move toward the middle. */}
        <PaneSplitter label="Resize the left bar" side="left" value={layout.leftRail} onChange={(leftRail) => setLayout({ leftRail })} minimum={RAIL_WIDTH} maximum={RAIL_MAXIMUM} defaultValue={RAIL_WIDTH} />
        {pulls ? (
          <PullRequests />
        ) : agentTree ? (
          <AgentTree />
        ) : (
          <>
            {layout.projectOpen && (
              <>
                <div className="flex min-h-0">
                  <Explorer width={layout.projectPanel} />
                </div>
                <PaneSplitter label="Resize the project panel" side="left" value={layout.projectPanel} onChange={(projectPanel) => setLayout({ projectPanel })} minimum={260} maximum={640} defaultValue={defaultWidths().projectPanel} />
              </>
            )}
            <AgentWorkspace />
            {layout.agentsOpen && (
              <>
                <PaneSplitter label="Resize the agents panel" side="right" value={layout.agentsPanel} onChange={(agentsPanel) => setLayout({ agentsPanel })} minimum={320} maximum={700} defaultValue={defaultWidths().agentsPanel} />
                <RunPanel width={layout.agentsPanel} />
              </>
            )}
          </>
        )}
        <PaneSplitter label="Resize the right bar" side="right" value={layout.rightRail} onChange={(rightRail) => setLayout({ rightRail })} minimum={RAIL_WIDTH} maximum={RAIL_MAXIMUM} defaultValue={RAIL_WIDTH} />
        <RightRail width={layout.rightRail} />
      </div>
      <StatusBar />
      {notice && (
        <div role="status" className="fixed right-[60px] bottom-11 z-[100] flex max-w-md items-start gap-3 rounded-[8px] border border-rule bg-raised px-4 py-3 shadow-[0_8px_30px_rgba(0,0,0,0.22)]">
          <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-signal-line" />
          <span className="flex-1 text-[14px] leading-relaxed text-soft">{notice}</span>
          <button className="text-muted hover:text-ink" onClick={() => setNotice(null)} aria-label="Dismiss">
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
      )}
      <SettingsDialog />
      <QuickOpen />
      {deployOpen && <AgentDialog onClose={() => setDeployOpen(false)} />}
      {newSkillOpen && <SkillDialog onClose={() => setNewSkillOpen(false)} />}
      <UpdateNotice />
      <MissingToolsDialog />
      <TrustDialog />
      <Alert />
    </div>
  );
}

/** The 6 px gap between two panels; dragging it resizes the panel on its side. */
function PaneSplitter(props: Parameters<typeof Splitter>[0]) {
  return (
    <div className="flex w-1.5 shrink-0 justify-center">
      <Splitter {...props} quiet />
    </div>
  );
}
