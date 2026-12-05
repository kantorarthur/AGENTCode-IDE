import { colorLanguageForPath, languageColor } from "../lib/fileColors";
import { languageForPath } from "../lib/monaco";
import { modelLabel, useStore } from "../store";
import { AgentChat } from "./AgentChat";
import { AgentStatusIcon, lastTask } from "./agentStatus";
import { FileEditor } from "./FileEditor";
import { Icon } from "./icons";
import { OutputPanel } from "./OutputPanel";
import { Welcome } from "./Welcome";
import { Dropdown, MenuItem, SectionLabel } from "./ui";

const EMPTY_MAP: Record<string, string> = {};

const tabClass = (selected: boolean) =>
  `group relative flex h-[38px] shrink-0 items-center rounded-t-[6px] text-[14.5px] transition ${selected ? "bg-sunk text-ink" : "text-muted hover:text-ink"}`;

function SelectedLine() {
  return <span aria-hidden="true" className="absolute inset-x-0 -bottom-px h-[2px] bg-signal-line" />;
}

function CloseButton({ label, title, onClick }: { label: string; title?: string; onClick: () => void }) {
  return (
    <button aria-label={label} title={title} onClick={onClick} className="mr-1.5 grid h-6 w-6 place-items-center rounded-[4px] text-faint hover:text-signal">
      <Icon name="close" size={11} strokeWidth={2.2} />
    </button>
  );
}

/** The middle panel: open files and agents as tabs, the file editor or the agent's chat, and the output. */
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
  const theme = useStore((state) => state.theme);
  const profileLanguages = useStore((state) => state.detection?.monaco ?? EMPTY_MAP);
  const activeFile = openFiles.find((file) => file.path === activeFilePath) ?? null;
  const active = activeFile ? null : (tabs.find((tab) => tab.id === activeTabId) ?? null);
  const shownTabs = tabs.filter((tab) => !closedTabIds.includes(tab.id));

  const closeAllFiles = () => {
    for (const file of useStore.getState().openFiles) {
      closeFile(file.path);
    }
  };
  const closeAllAgents = () => {
    for (const tab of useStore.getState().tabs) {
      closeAgentTab(tab.id);
    }
  };

  return (
    <section aria-label="Editor" className="pane min-w-0 flex-1">
      {(openFiles.length > 0 || shownTabs.length > 0) && (
        <div className="flex shrink-0 items-end gap-1 border-b border-rule px-2 pt-1.5">
          <div role="tablist" aria-label="Open files and agents" className="flex min-w-0 flex-1 items-end gap-1 overflow-x-auto [scrollbar-width:none]">
            {openFiles.map((file) => {
              const selected = file.path === activeFilePath;
              const dirty = file.content !== file.savedContent;
              const name = file.path.split(/[\\/]/).pop() ?? file.path;
              const language = languageColor(colorLanguageForPath(file.path, languageForPath(file.path, profileLanguages)), theme);
              return (
                <div key={file.path} className={tabClass(selected)}>
                  {selected && <SelectedLine />}
                  <button role="tab" aria-selected={selected} onClick={() => void openFile(file.path)} className="flex h-full items-center gap-2 pr-1.5 pl-3" title={file.path}>
                    <Icon name="file" size={15} style={{ color: language?.color }} className={language ? "" : "text-faint"} />
                    {name}
                    {dirty && <span aria-label="unsaved" className="h-1.5 w-1.5 rounded-full bg-signal-line" />}
                  </button>
                  <CloseButton label={`Close ${file.path}`} onClick={() => closeFile(file.path)} />
                </div>
              );
            })}
            {shownTabs.map((tab) => {
              const selected = !activeFile && tab.id === activeTabId;
              const task = lastTask(tab);
              return (
                <div key={tab.id} className={tabClass(selected)}>
                  {selected && <SelectedLine />}
                  <button
                    role="tab"
                    aria-selected={selected}
                    // Here a click only brings the agent forward; the X closes its tab.
                    onClick={() => !selected && selectTab(tab.id)}
                    className="flex h-full max-w-[340px] items-center gap-2 pr-1.5 pl-3"
                    title={`${tab.name} · ${modelLabel({ chatgptModels }, tab.model)}${task ? `\n${task}` : ""}`}
                  >
                    <AgentStatusIcon tab={tab} size={14} />
                    <span className="truncate">
                      {tab.name}
                      {task && ` · ${task}`}
                    </span>
                  </button>
                  <CloseButton label={`Close the tab of ${tab.name}`} title="Close this tab; the agent stays in the list on the right" onClick={() => closeAgentTab(tab.id)} />
                </div>
              );
            })}
          </div>
          <Dropdown
            align="right"
            width={240}
            trigger={({ open, toggle }) => (
              <button aria-label="Tab actions" aria-pressed={open} onClick={toggle} className="icon-button mb-[3px]">
                <Icon name="dots" size={17} />
              </button>
            )}
          >
            {(close) => (
              <>
                <MenuItem
                  disabled={openFiles.length === 0}
                  onClick={() => {
                    close();
                    closeAllFiles();
                  }}
                >
                  Close all files
                </MenuItem>
                <MenuItem
                  disabled={shownTabs.length === 0}
                  onClick={() => {
                    close();
                    closeAllAgents();
                  }}
                >
                  Close all agent tabs
                </MenuItem>
              </>
            )}
          </Dropdown>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        {activeFile ? (
          <FileEditor file={activeFile} />
        ) : active && !closedTabIds.includes(active.id) ? (
          <AgentChat key={active.id} tab={active} />
        ) : projectRoot ? (
          <EmptyState agents={tabs.length} />
        ) : (
          <Welcome />
        )}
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
          ? "Select an agent on the right to open its tab and chat with it again, or a file on the left to edit it. Closing a tab does not stop or remove the agent."
          : "Deploy an agent on the right, give it a name and its skills, and chat with it. Each agent works in its own git worktree, and every change is built, tested and measured before you accept it."}
      </p>
    </div>
  );
}
