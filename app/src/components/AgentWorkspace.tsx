import { useState } from "react";
import { DiffEditor } from "@monaco-editor/react";
import { languageForPath } from "../lib/monaco";
import { editorTheme } from "../lib/theme";
import { formatTokens, formatUsd } from "../lib/models";
import { modelLabel, useStore, type AgentTab, type TabStatus } from "../store";
import { FileEditor } from "./FileEditor";
import { OutputPanel } from "./OutputPanel";
import { RunToolbar } from "./RunToolbar";
import { VerificationPanel } from "./VerificationPanel";
import { Welcome } from "./Welcome";
import { indexLabel, OutlineButton, PrimaryButton, SectionLabel } from "./ui";

const EMPTY_MAP: Record<string, string> = {};

const statusText: Record<TabStatus, string> = {
  idle: "Ready",
  starting: "Starting",
  running: "Running",
  verifying: "Verifying",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
};

function StatusDot({ status }: { status: TabStatus }) {
  const busy = status === "starting" || status === "running" || status === "verifying";
  const color = status === "failed" ? "bg-signal-line" : status === "done" || status === "idle" ? "bg-ink" : status === "stopped" ? "bg-faint" : "bg-signal-line";
  return <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${color} ${busy ? "animate-pulse" : ""}`} />;
}

export function AgentWorkspace() {
  const projectRoot = useStore((state) => state.projectRoot);
  const tabs = useStore((state) => state.tabs);
  const activeTabId = useStore((state) => state.activeTabId);
  const selectTab = useStore((state) => state.selectTab);
  const closeAgentTab = useStore((state) => state.closeAgentTab);
  const closedTabIds = useStore((state) => state.closedTabIds);
  const chatgptModels = useStore((state) => state.chatgptModels);
  const openFiles = useStore((state) => state.openFiles);
  const activeFilePath = useStore((state) => state.activeFilePath);
  const openFile = useStore((state) => state.openFile);
  const closeFile = useStore((state) => state.closeFile);
  const activeFile = openFiles.find((file) => file.path === activeFilePath) ?? null;
  const active = activeFile ? null : (tabs.find((tab) => tab.id === activeTabId) ?? null);

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <div className="flex items-stretch border-b border-rule">
        <div role="tablist" aria-label="Open files and agents" className="flex min-w-0 flex-1 flex-wrap">
          {openFiles.map((file) => {
            const selected = file.path === activeFilePath;
            const dirty = file.content !== file.savedContent;
            const name = file.path.split(/[\\/]/).pop() ?? file.path;
            return (
              <div key={file.path} className={`relative flex min-w-32 border-r border-rule ${selected ? "bg-raised" : "hover:bg-raised/60"}`}>
                {selected && <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[2px] bg-ink" />}
                <button role="tab" aria-selected={selected} onClick={() => void openFile(file.path)} className="flex flex-1 items-center py-3.5 pr-2 pl-5 text-left" title={file.path}>
                  <span className="flex items-center gap-2 text-[14px] text-ink">
                    {name}
                    {dirty && <span aria-label="unsaved" className="h-1.5 w-1.5 rounded-full bg-signal-line" />}
                  </span>
                </button>
                <button aria-label={`Close ${file.path}`} onClick={() => closeFile(file.path)} className="px-3 text-muted hover:text-signal">
                  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </div>
            );
          })}
          {tabs.map((tab, index) => {
            if (closedTabIds.includes(tab.id)) {
              return null;
            }
            const selected = !activeFile && tab.id === activeTabId;
            return (
              <div key={tab.id} className={`relative flex min-w-52 border-r border-rule transition ${selected ? "bg-raised" : "hover:bg-raised/60"}`}>
                {selected && <span aria-hidden="true" className="absolute inset-x-0 top-0 h-[2px] bg-signal-line" />}
                <button
                  role="tab"
                  aria-selected={selected}
                  // Here a click only brings the agent forward; the X closes its tab.
                  onClick={() => !selected && selectTab(tab.id)}
                  className="flex flex-1 flex-col items-start gap-1.5 pt-4 pr-2 pb-3.5 pl-5 text-left"
                >
                  <span className="label !text-[11px] !text-muted">
                    Agent_{indexLabel(index)} · {modelLabel({ chatgptModels }, tab.model)}
                  </span>
                  <span className="flex w-full items-baseline justify-between gap-4">
                    <span className="max-w-56 truncate text-[16px] font-semibold">{tab.name}</span>
                    {tab.costUsd !== null && <span className="readout text-[14px]">{formatUsd(tab.costUsd)}</span>}
                  </span>
                  <span className="label flex items-center gap-2 !text-[11px]">
                    <StatusDot status={tab.status} />
                    {statusText[tab.status]}
                    {tab.turns > 0 && ` · ${tab.turns} turns`}
                  </span>
                </button>
                <button
                  aria-label={`Close the tab of ${tab.name}`}
                  title="Close this tab; the agent stays in the list on the right"
                  onClick={() => closeAgentTab(tab.id)}
                  className="self-start px-3 pt-4 text-muted hover:text-signal"
                >
                  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                    <path d="M6 6l12 12M18 6L6 18" />
                  </svg>
                </button>
              </div>
            );
          })}
        </div>
        <RunToolbar />
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {activeFile ? <FileEditor file={activeFile} /> : active && !closedTabIds.includes(active.id) ? <TabView tab={active} /> : projectRoot ? <EmptyState agents={tabs.length} /> : <Welcome />}
      </div>
      <OutputPanel />
    </section>
  );
}

function EmptyState({ agents }: { agents: number }) {
  return (
    <div className="flex flex-1 flex-col justify-center gap-6 px-12">
      <SectionLabel>Standing by</SectionLabel>
      <h2 className="display text-[clamp(40px,5vw,76px)] leading-[0.95] font-medium">
        {agents > 0 ? "No agent" : "No agents"}
        <br />
        {agents > 0 ? "open" : "deployed"}
      </h2>
      <p className="max-w-md text-[14px] leading-[1.8] text-soft">
        {agents > 0
          ? "Select an agent on the right to open its tab and chat with it again. Closing a tab does not stop or remove the agent."
          : "Deploy an agent on the right, give it a name and its skills, and chat with it. Each agent works in its own git worktree, and every change is built, tested and measured before you accept it."}
      </p>
    </div>
  );
}

function TabView({ tab }: { tab: AgentTab }) {
  const projectRoot = useStore((state) => state.projectRoot);
  const selectFile = useStore((state) => state.selectFile);
  const stopAgent = useStore((state) => state.stopAgent);
  const acceptTab = useStore((state) => state.acceptTab);
  const resetChanges = useStore((state) => state.resetChanges);
  const theme = useStore((state) => state.theme);
  const profileLanguages = useStore((state) => state.detection?.monaco ?? EMPTY_MAP);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const file = tab.changes.find((change) => change.path === tab.selectedFile) ?? tab.changes[0];
  const running = tab.status === "starting" || tab.status === "running";
  const canAccept = tab.changes.length > 0 && !running && tab.status !== "verifying";

  const accept = async (force: boolean) => {
    setBusy(true);
    try {
      setConflicts(await acceptTab(tab.id, force));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-6 py-4">
        <div className="flex flex-col gap-1">
          <SectionLabel>
            Worktree <span className="normal-case">agentic/{tab.id}</span>
          </SectionLabel>
          <span className="label !text-[11px] !text-muted">
            {tab.inputTokens > 0 ? `In ${formatTokens(tab.inputTokens)} · out ${formatTokens(tab.outputTokens)} tokens` : statusText[tab.status]}
          </span>
        </div>
        <div className="flex-1" />
        {running && <OutlineButton onClick={() => void stopAgent(tab.id)}>Stop</OutlineButton>}
        <OutlineButton
          disabled={running || busy || tab.changes.length === 0}
          title="Throws away what the agent changed since you last accepted; the agent and its chat stay"
          onClick={() => window.confirm(`Discard the changes ${tab.name} made since you last accepted?`) && void resetChanges(tab.id)}
        >
          Discard changes
        </OutlineButton>
        <PrimaryButton className="!h-10 min-w-56" disabled={!canAccept || busy} onClick={() => void accept(false)}>
          Accept diff
        </PrimaryButton>
      </div>

      {conflicts.length > 0 && (
        <div className="mx-6 mb-3 flex flex-wrap items-center gap-3 rounded-[4px] border border-signal px-4 py-3 text-[14px] text-soft">
          <span className="flex-1">
            You changed these files since the agent started: <span className="text-signal">{conflicts.join(", ")}</span>
          </span>
          <OutlineButton className="!h-9 !border-signal !text-signal hover:!bg-signal hover:!text-paper" onClick={() => void accept(true)}>
            Overwrite
          </OutlineButton>
          <OutlineButton className="!h-9" onClick={() => setConflicts([])}>
            Cancel
          </OutlineButton>
        </div>
      )}

      {tab.error && <div className="mx-6 mb-3 rounded-[4px] border border-signal px-4 py-3 text-[14px] text-signal">{tab.error}</div>}

      {tab.changes.length > 0 && (
        <div className="flex flex-wrap gap-x-5 gap-y-2 px-6 pb-3">
          {tab.changes.map((change) => {
            const selected = change.path === file?.path;
            return (
              <button key={change.path} onClick={() => selectFile(tab.id, change.path)} className="group flex items-baseline gap-2 text-left">
                <span className={`text-[13.5px] ${selected ? "text-ink underline decoration-signal-line underline-offset-4" : "text-soft group-hover:text-ink"}`}>
                  {change.path}
                </span>
                <span className="readout text-[12px]">{change.status === "added" ? "+NEW" : change.status === "deleted" ? "−DEL" : "MOD"}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="mx-6 mb-4 min-h-0 flex-1 overflow-hidden rounded-[6px] border border-rule bg-raised">
        {file ? (
          file.too_large ? (
            <div className="p-5 text-[14px] text-muted">{file.path} is larger than 1 MB; open it in your editor to review.</div>
          ) : (
            <DiffEditor
              key={`${tab.id}:${file.path}`}
              original={file.original}
              modified={file.modified}
              language={languageForPath(file.path, profileLanguages)}
              theme={editorTheme(theme)}
              // Avoids Monaco's "TextModel got disposed" error when switching tabs or files.
              keepCurrentOriginalModel
              keepCurrentModifiedModel
              options={{
                readOnly: true,
                renderSideBySide: false,
                fontFamily: "JetBrains Mono Variable",
                fontSize: 13.5,
                lineHeight: 22,
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                renderOverviewRuler: false,
              }}
            />
          )
        ) : (
          <ActivityLog tab={tab} projectRoot={projectRoot} />
        )}
      </div>

      <VerificationPanel tab={tab} />
    </div>
  );
}

function ActivityLog({ tab, projectRoot }: { tab: AgentTab; projectRoot: string | null }) {
  return (
    <div className="h-full overflow-y-auto px-5 py-4 text-[13.5px] leading-[1.9]">
      {tab.activity.length === 0 && <div className="text-muted">Waiting for the agent in {projectRoot}…</div>}
      {tab.activity.map((line, index) => (
        <div key={index} className="flex gap-4 text-soft">
          <span className="readout w-8 shrink-0 text-right text-[12px] leading-[2.1]">{String(index + 1).padStart(3, "0")}</span>
          <span className="whitespace-pre-wrap">{line}</span>
        </div>
      ))}
      {tab.resultText && (
        <div className="mt-4 border-t border-rule pt-4">
          <SectionLabel tone="ink">Result</SectionLabel>
          <div className="mt-2 whitespace-pre-wrap text-ink">{tab.resultText}</div>
        </div>
      )}
    </div>
  );
}
