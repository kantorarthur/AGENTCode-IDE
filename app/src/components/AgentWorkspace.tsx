import { Fragment, useRef, useState, type DragEvent, type RefObject } from "react";
import { parseKey, type DropZone, type EditorGroup, type PaneKey } from "../lib/editorGroups";
import { colorLanguageForPath, languageColor } from "../lib/fileColors";
import { languageForPath } from "../lib/monaco";
import { modelLabel, useStore } from "../store";
import { useUiStore } from "../uiStore";
import { AgentChat } from "./AgentChat";
import { AgentStatusIcon, lastTask } from "./agentStatus";
import { FileEditor } from "./FileEditor";
import { Icon } from "./icons";
import { OutputPanel } from "./OutputPanel";
import { Welcome } from "./Welcome";
import { Dropdown, MenuItem, SectionLabel } from "./ui";

const EMPTY_MAP: Record<string, string> = {};
// The type of a dragged tab; text/plain is set too, as some webviews need one.
const PANE_MIME = "application/x-agentic-pane";

const dragged = (event: DragEvent) => event.dataTransfer.types.includes(PANE_MIME);

/** The middle panel: side-by-side groups of tabs (files and agent chats), and the output below. */
export function AgentWorkspace() {
  const layout = useStore((state) => state.layout);
  const resizeGroups = useStore((state) => state.resizeGroups);
  const row = useRef<HTMLDivElement>(null);

  return (
    <section aria-label="Editor" className="pane min-w-0 flex-1">
      <div ref={row} className="flex min-h-0 flex-1">
        {layout.groups.map((group, index) => (
          <Fragment key={group.id}>
            {index > 0 && <GroupBorder onDrag={(share) => resizeGroups(index - 1, share)} index={index - 1} row={row} />}
            <GroupView group={group} grow={layout.sizes[index] ?? 1} focused={layout.groups.length > 1 && group.id === layout.focused} only={layout.groups.length === 1} />
          </Fragment>
        ))}
      </div>
      <OutputPanel />
    </section>
  );
}

/** The border between two groups; dragging it moves the width from one to the other. */
function GroupBorder({ index, row, onDrag }: { index: number; row: RefObject<HTMLDivElement | null>; onDrag: (share: number) => void }) {
  const layout = useStore((state) => state.layout);
  const start = useRef<{ x: number; share: number; width: number; pair: number } | null>(null);
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the editor groups"
      title="Drag to resize · double-click to make them equal"
      className="group relative z-10 w-px shrink-0 cursor-col-resize bg-rule"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, share: layout.sizes[index] ?? 0.5, width: row.current?.clientWidth ?? 1, pair: (layout.sizes[index] ?? 0) + (layout.sizes[index + 1] ?? 0) };
        document.body.style.userSelect = "none";
      }}
      onPointerMove={(event) => {
        if (start.current) {
          onDrag(start.current.share + (event.clientX - start.current.x) / start.current.width);
        }
      }}
      onPointerUp={(event) => {
        event.currentTarget.releasePointerCapture(event.pointerId);
        start.current = null;
        document.body.style.userSelect = "";
      }}
      onDoubleClick={() => onDrag(((layout.sizes[index] ?? 0) + (layout.sizes[index + 1] ?? 0)) / 2)}
    >
      <span aria-hidden="true" className="absolute inset-y-0 -left-[4px] w-[9px]" />
      <span aria-hidden="true" className="absolute inset-y-0 -left-px w-[3px] bg-signal-line opacity-0 transition group-hover:opacity-100 group-active:opacity-100" />
    </div>
  );
}

/** Where a tab dropped at this point of a group goes: its left or right third splits, the middle moves it in. */
function zoneAt(event: DragEvent<HTMLDivElement>): "left" | "right" | "center" {
  const box = event.currentTarget.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width;
  return x < 0.3 ? "left" : x > 0.7 ? "right" : "center";
}

function GroupView({ group, grow, focused, only }: { group: EditorGroup; grow: number; focused: boolean; only: boolean }) {
  const projectRoot = useStore((state) => state.projectRoot);
  const tabs = useStore((state) => state.tabs);
  const openFiles = useStore((state) => state.openFiles);
  const focusGroup = useStore((state) => state.focusGroup);
  const dropPane = useStore((state) => state.dropPane);
  const draggingPane = useUiStore((state) => state.draggingPane);
  const setDraggingPane = useUiStore((state) => state.setDraggingPane);
  const [zone, setZone] = useState<"left" | "right" | "center" | null>(null);

  const item = group.active ? parseKey(group.active) : null;
  const file = item?.kind === "file" ? (openFiles.find((candidate) => candidate.path === item.path) ?? null) : null;
  const agent = item?.kind === "agent" ? (tabs.find((tab) => tab.id === item.id) ?? null) : null;

  const drop = (event: DragEvent, target: DropZone) => {
    event.preventDefault();
    setZone(null);
    setDraggingPane(false);
    const key = event.dataTransfer.getData(PANE_MIME);
    if (key) {
      dropPane(key, group.id, target);
    }
  };

  return (
    <div className="flex min-w-0 flex-col overflow-hidden" style={{ flex: `${grow} 1 0` }} onMouseDownCapture={() => focusGroup(group.id)} onFocusCapture={() => focusGroup(group.id)}>
      {group.keys.length > 0 && <TabStrip group={group} focused={focused} onDrop={(event, index) => drop(event, { index })} />}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {file ? (
          <FileEditor key={file.path} file={file} />
        ) : agent ? (
          <AgentChat key={agent.id} tab={agent} />
        ) : only && projectRoot ? (
          <EmptyState agents={tabs.length} />
        ) : only ? (
          <Welcome />
        ) : (
          <div className="flex flex-1 items-center justify-center text-[14px] text-faint">Drop a tab here</div>
        )}
        {draggingPane && (
          // Above the editor while a tab is dragged, so Monaco does not take the drop as text.
          <div
            className="absolute inset-0 z-30"
            onDragOver={(event) => {
              if (dragged(event)) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setZone(zoneAt(event));
              }
            }}
            onDragLeave={() => setZone(null)}
            onDrop={(event) => drop(event, zoneAt(event))}
          >
            {zone && (
              <div
                aria-hidden="true"
                className={`pointer-events-none absolute inset-y-2 rounded-[8px] border-2 border-signal-line/70 bg-signal-line/10 transition-all ${
                  zone === "left" ? "left-2 w-[calc(50%-12px)]" : zone === "right" ? "right-2 w-[calc(50%-12px)]" : "inset-x-2"
                }`}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

const tabClass = (selected: boolean) =>
  `group relative flex h-[38px] shrink-0 items-center rounded-t-[6px] text-[14.5px] transition ${selected ? "bg-sunk text-ink" : "text-muted hover:text-ink"}`;

function TabStrip({ group, focused, onDrop }: { group: EditorGroup; focused: boolean; onDrop: (event: DragEvent, index: number) => void }) {
  const tabs = useStore((state) => state.tabs);
  const openFiles = useStore((state) => state.openFiles);
  const chatgptModels = useStore((state) => state.chatgptModels);
  const localModels = useStore((state) => state.localModels);
  const opencodeModels = useStore((state) => state.opencodeModels);
  const theme = useStore((state) => state.theme);
  const profileLanguages = useStore((state) => state.detection?.monaco ?? EMPTY_MAP);
  const showPane = useStore((state) => state.showPane);
  const closeFile = useStore((state) => state.closeFile);
  const closeAgentTab = useStore((state) => state.closeAgentTab);
  const dropPane = useStore((state) => state.dropPane);
  const setDraggingPane = useUiStore((state) => state.setDraggingPane);
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const strip = useRef<HTMLDivElement>(null);

  // The position among the tabs under the pointer: before the first tab whose middle is to its right.
  const indexAt = (clientX: number) => {
    const elements = [...(strip.current?.querySelectorAll<HTMLElement>("[data-pane]") ?? [])];
    const index = elements.findIndex((element) => {
      const box = element.getBoundingClientRect();
      return clientX < box.left + box.width / 2;
    });
    return index === -1 ? elements.length : index;
  };

  const close = (key: PaneKey) => {
    const item = parseKey(key);
    if (item.kind === "file") {
      void closeFile(item.path);
    } else {
      closeAgentTab(item.id);
    }
  };

  return (
    <div
      className="flex shrink-0 items-end gap-1 border-b border-rule px-2 pt-1.5"
      onDragOver={(event) => {
        if (dragged(event)) {
          event.preventDefault();
          setInsertAt(indexAt(event.clientX));
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setInsertAt(null);
        }
      }}
      onDrop={(event) => {
        const index = indexAt(event.clientX);
        setInsertAt(null);
        onDrop(event, index);
      }}
    >
      <div ref={strip} role="tablist" aria-label="Open files and agents" className="flex min-w-0 flex-1 items-end gap-1 overflow-x-auto [scrollbar-width:none]">
        {group.keys.map((key, index) => {
          const item = parseKey(key);
          const selected = key === group.active;
          const marker = insertAt === index && <span aria-hidden="true" className="absolute top-1.5 bottom-1.5 -left-[3px] w-[2px] rounded-full bg-signal-line" />;
          const dragProps = {
            draggable: true,
            "data-pane": key,
            onDragStart: (event: DragEvent) => {
              event.dataTransfer.setData(PANE_MIME, key);
              event.dataTransfer.setData("text/plain", item.kind === "file" ? item.path : "");
              event.dataTransfer.effectAllowed = "move";
              // After the drag image is taken; overlays drawn now would end up in it.
              setTimeout(() => setDraggingPane(true), 0);
            },
            onDragEnd: () => {
              setDraggingPane(false);
              setInsertAt(null);
            },
          };
          if (item.kind === "file") {
            const file = openFiles.find((candidate) => candidate.path === item.path);
            const dirty = file ? file.content !== file.savedContent : false;
            const name = item.path.split(/[\\/]/).pop() ?? item.path;
            const language = languageColor(colorLanguageForPath(item.path, languageForPath(item.path, profileLanguages)), theme);
            return (
              <div key={key} className={tabClass(selected)} {...dragProps}>
                {marker}
                {selected && <SelectedLine focused={focused} />}
                <button role="tab" aria-selected={selected} onClick={() => showPane(key, group.id)} className="flex h-full items-center gap-2 pr-1.5 pl-3" title={`${item.path}\nDrag to the side of the editor to split`}>
                  <Icon name="file" size={15} style={{ color: language?.color }} className={language ? "" : "text-faint"} />
                  {name}
                  {dirty && <span aria-label="unsaved" className="h-1.5 w-1.5 rounded-full bg-signal-line" />}
                </button>
                <CloseButton label={`Close ${item.path}`} onClick={() => close(key)} />
              </div>
            );
          }
          const tab = tabs.find((candidate) => candidate.id === item.id);
          if (!tab) {
            return null;
          }
          const task = lastTask(tab);
          return (
            <div key={key} className={tabClass(selected)} {...dragProps}>
              {marker}
              {selected && <SelectedLine focused={focused} />}
              <button
                role="tab"
                aria-selected={selected}
                onClick={() => showPane(key, group.id)}
                className="flex h-full max-w-[340px] items-center gap-2 pr-1.5 pl-3"
                title={`${tab.name} · ${modelLabel({ chatgptModels, localModels, opencodeModels }, tab.model)}${task ? `\n${task}` : ""}\nDrag to the side of the editor to split`}
              >
                <AgentStatusIcon tab={tab} size={14} />
                <span className="truncate">
                  {tab.name}
                  {task && ` · ${task}`}
                </span>
              </button>
              <CloseButton label={`Close the tab of ${tab.name}`} title="Close this tab; the agent stays in the list on the right" onClick={() => close(key)} />
            </div>
          );
        })}
        {insertAt === group.keys.length && <span aria-hidden="true" className="mb-1.5 h-[26px] w-[2px] shrink-0 rounded-full bg-signal-line" />}
      </div>
      <Dropdown
        align="right"
        width={250}
        trigger={({ open, toggle }) => (
          <button aria-label="Tab actions" aria-pressed={open} onClick={toggle} className="icon-button mb-[3px]">
            <Icon name="dots" size={17} />
          </button>
        )}
      >
        {(closeMenu) => (
          <>
            <MenuItem
              disabled={!group.active || group.keys.length < 2}
              onClick={() => {
                closeMenu();
                if (group.active) {
                  dropPane(group.active, group.id, "right");
                }
              }}
            >
              Split right
            </MenuItem>
            <MenuItem
              onClick={() => {
                closeMenu();
                for (const key of [...group.keys]) {
                  close(key);
                }
              }}
            >
              Close all tabs here
            </MenuItem>
          </>
        )}
      </Dropdown>
    </div>
  );
}

/** Red under the shown tab of the focused group; grey in the other groups. */
function SelectedLine({ focused }: { focused: boolean }) {
  const groups = useStore((state) => state.layout.groups.length);
  return <span aria-hidden="true" className={`absolute inset-x-0 -bottom-px h-[2px] ${groups === 1 || focused ? "bg-signal-line" : "bg-rule-strong"}`} />;
}

function CloseButton({ label, title, onClick }: { label: string; title?: string; onClick: () => void }) {
  return (
    <button aria-label={label} title={title} onClick={onClick} className="mr-1.5 grid h-6 w-6 place-items-center rounded-[4px] text-faint hover:text-signal">
      <Icon name="close" size={11} strokeWidth={2.2} />
    </button>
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
          ? "Select an agent on the right to open its chat, or a file on the left to edit it. An agent opened next to a file splits the editor in two; drag a tab to the side of the editor to split it yourself."
          : "Deploy an agent on the right, give it a name and its skills, and chat with it. Each agent works in its own git worktree, and every change is built, tested and measured before you accept it."}
      </p>
    </div>
  );
}

