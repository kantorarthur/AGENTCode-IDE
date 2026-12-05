import { useEffect, useMemo, useRef, useState } from "react";
import type { ProjectFile } from "../lib/api";
import { colorLanguageForPath, isSourceLanguage, languageColor } from "../lib/fileColors";
import { formatTokens, formatUsd } from "../lib/models";
import { languageForPath } from "../lib/monaco";
import { chooseProject } from "../lib/project";
import { useShortcutLabel } from "../lib/shortcuts";
import { todaySpend, useSpend } from "../lib/spend";
import { useStore, type AgentTab } from "../store";
import { useUiStore } from "../uiStore";
import { agentState } from "./agentStatus";
import { Icon } from "./icons";
import { folderName, ProjectMenuItems } from "./ProjectMenu";
import { Dropdown, ProjectBadge } from "./ui";

interface TreeNode {
  name: string;
  path: string; // "src/net" for folders, "src/net/socket.cpp" for files
  file: ProjectFile | null;
  children: TreeNode[];
}

interface TreeRow {
  node: TreeNode;
  depth: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const byName = (left: TreeNode, right: TreeNode) => left.name.localeCompare(right.name, undefined, { sensitivity: "base", numeric: true });

/** Builds the folder tree; in every folder, subfolders come first, then files, each sorted by name. */
function buildTree(files: ProjectFile[]): TreeNode {
  const root: TreeNode = { name: "", path: "", file: null, children: [] };
  const folders = new Map<string, TreeNode>([["", root]]);
  for (const file of files) {
    const parts = file.path.split("/");
    let parent = root;
    for (let depth = 0; depth < parts.length - 1; ++depth) {
      const path = parts.slice(0, depth + 1).join("/");
      let folder = folders.get(path);
      if (!folder) {
        folder = { name: parts[depth] ?? path, path, file: null, children: [] };
        folders.set(path, folder);
        parent.children.push(folder);
      }
      parent = folder;
    }
    parent.children.push({ name: parts[parts.length - 1] ?? file.path, path: file.path, file, children: [] });
  }
  const sort = (node: TreeNode) => {
    const subfolders = node.children.filter((child) => !child.file).sort(byName);
    const leaves = node.children.filter((child) => child.file).sort(byName);
    node.children = [...subfolders, ...leaves];
    subfolders.forEach(sort);
  };
  sort(root);
  return root;
}

/** Rows to draw: a folder's contents appear only while the folder is open. */
function visibleRows(node: TreeNode, expanded: Set<string>, depth = 0, rows: TreeRow[] = []): TreeRow[] {
  for (const child of node.children) {
    rows.push({ node: child, depth });
    if (!child.file && expanded.has(child.path)) {
      visibleRows(child, expanded, depth + 1, rows);
    }
  }
  return rows;
}

/** "src/net/socket.cpp" -> ["src", "src/net"] */
function ancestorsOf(path: string): string[] {
  const parts = path.split("/");
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
}

const EMPTY_MAP: Record<string, string> = {};

const busy = (tab: AgentTab) => tab.status === "starting" || tab.status === "running" || tab.status === "verifying";

/** "5 agents · 1 working · 1 to accept" */
function agentSummary(tabs: AgentTab[]): string {
  if (tabs.length === 0) {
    return "No agents yet";
  }
  const working = tabs.filter(busy).length;
  const toAccept = tabs.filter((tab) => agentState(tab).kind === "review").length;
  const waiting = tabs.filter((tab) => agentState(tab).kind === "input").length;
  return [
    `${tabs.length} agent${tabs.length === 1 ? "" : "s"}`,
    working > 0 ? `${working} working` : "",
    toAccept > 0 ? `${toAccept} to accept` : "",
    waiting > 0 ? `${waiting} needs input` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The open project and its files, with the buttons to open or switch projects. */
export function Explorer({ width }: { width: number }) {
  const openLabel = useShortcutLabel("project.open", "Open a folder");
  const projectRoot = useStore((state) => state.projectRoot);
  const scan = useStore((state) => state.scan);
  const scanning = useStore((state) => state.scanning);
  const detection = useStore((state) => state.detection);
  const tabs = useStore((state) => state.tabs);
  const activeTabId = useStore((state) => state.activeTabId);
  const openFiles = useStore((state) => state.openFiles);
  const activeFilePath = useStore((state) => state.activeFilePath);
  const openFile = useStore((state) => state.openFile);
  const setSettingsOpen = useStore((state) => state.setSettingsOpen);
  const theme = useStore((state) => state.theme);
  const profileLanguages = useStore((state) => state.detection?.monaco ?? EMPTY_MAP);
  const spendToday = useSpend(todaySpend);
  const fileFilter = useUiStore((state) => state.fileFilter);
  const filterOpen = useUiStore((state) => state.filterOpen);
  const changedOnly = useUiStore((state) => state.changedOnly);
  const setFileFilter = useUiStore((state) => state.setFileFilter);
  const setFilterOpen = useUiStore((state) => state.setFilterOpen);
  const setChangedOnly = useUiStore((state) => state.setChangedOnly);
  const filterInput = useRef<HTMLInputElement>(null);

  // Folders start closed; the set is cleared when another project is opened.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  useEffect(() => setExpanded(new Set()), [projectRoot]);

  // The file shown in the editor is always visible in the tree.
  useEffect(() => {
    if (activeFilePath) {
      setExpanded((current) => {
        const missing = ancestorsOf(activeFilePath).filter((folder) => !current.has(folder));
        return missing.length === 0 ? current : new Set([...current, ...missing]);
      });
    }
  }, [activeFilePath]);

  useEffect(() => {
    if (filterOpen) {
      filterInput.current?.focus();
    }
  }, [filterOpen]);

  const activeAgent = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const changedPaths = activeAgent?.changes.map((file) => file.path) ?? [];
  const changed = new Set(changedPaths);
  const addedPaths = new Set(activeAgent?.changes.filter((file) => file.status === "added").map((file) => file.path) ?? []);
  // A closed folder still shows that the active agent changed something inside it.
  const foldersWithChanges = new Set(changedPaths.flatMap(ancestorsOf));

  // A filter (typed text, or "changed files only") shows the matching files with all their folders open.
  const query = fileFilter.trim().toLowerCase();
  const filtering = query !== "" || changedOnly;
  const shownFiles = useMemo(() => {
    const files = scan?.files ?? [];
    if (!filtering) {
      return files;
    }
    return files.filter((file) => (!query || file.path.toLowerCase().includes(query)) && (!changedOnly || changed.has(file.path)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scan, query, changedOnly, changedPaths.join("\n"), filtering]);
  const tree = useMemo(() => buildTree(shownFiles), [shownFiles]);
  const openFolders = useMemo(() => (filtering ? new Set(shownFiles.flatMap((file) => ancestorsOf(file.path))) : expanded), [filtering, shownFiles, expanded]);
  const rows = useMemo(() => visibleRows(tree, openFolders), [tree, openFolders]);

  const toggle = (path: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });

  const projectName = projectRoot ? folderName(projectRoot) : "";
  const languages = detection?.languages.map((language) => language.version || language.name).join(" · ") ?? "";
  const anyBusy = tabs.some(busy);

  return (
    <aside aria-label="Project" className="pane @container shrink-0" style={{ width }}>
      <div className="flex items-center justify-between px-4 pt-3.5 pb-2.5">
        <h2 className="text-[15.5px] font-[650]">Project</h2>
        <button aria-label="Filter the files" title="Filter the files" aria-pressed={filterOpen} disabled={!projectRoot} onClick={() => setFilterOpen(!filterOpen)} className="icon-button">
          <Icon name="search" size={17} />
        </button>
      </div>
      <div className="flex gap-2 px-4 pb-3">
        <button className="pane-button primary" onClick={() => void chooseProject()} title={openLabel}>
          <Icon name="plus" size={15} />
          Add project
        </button>
        <Dropdown
          width={340}
          trigger={({ open, toggle: toggleMenu }) => (
            <button className={`pane-button ${open ? "!border-ink" : ""}`} onClick={toggleMenu} aria-haspopup="menu" aria-expanded={open}>
              <Icon name="folder" size={15} />
              Change<span className="-ml-1 hidden @min-[340px]:inline"> project</span>
            </button>
          )}
        >
          {(close) => <ProjectMenuItems close={close} />}
        </Dropdown>
      </div>

      {filterOpen && (
        <div className="mx-4 mb-2.5 flex h-9 items-center gap-2 rounded-[6px] border border-rule bg-paper px-2.5 focus-within:border-ink">
          <Icon name="search" size={15} className="text-faint" />
          <input
            ref={filterInput}
            aria-label="Filter the files"
            value={fileFilter}
            onChange={(event) => setFileFilter(event.target.value)}
            onKeyDown={(event) => event.key === "Escape" && setFilterOpen(false)}
            placeholder="Filter files by name or path"
            className="own-focus min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-faint"
          />
          <button aria-label="Close the filter" onClick={() => setFilterOpen(false)} className="text-faint hover:text-ink">
            <Icon name="close" size={13} strokeWidth={2.2} />
          </button>
        </div>
      )}

      {projectRoot ? (
        <div className="mx-2 mb-1 flex items-start gap-3 rounded-[8px] bg-sunk p-2.5 shadow-[inset_2px_0_var(--color-signal-line)]" title={projectRoot}>
          <ProjectBadge name={projectName} size={30} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <span className="truncate text-[15px] font-semibold">{projectName}</span>
              <span className="flex-1" />
              <span className="hidden shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-faint @min-[340px]:inline">{languages}</span>
            </div>
            <div className="truncate font-[family-name:var(--font-mono)] text-[12.3px] text-faint">{projectRoot}</div>
            <div className="mt-[3px] flex items-center gap-[7px] text-[13.3px] text-muted">
              {anyBusy ? <span className="spinner !h-2.5 !w-2.5" /> : <span className={`h-[7px] w-[7px] rounded-full ${tabs.length > 0 ? "bg-ok" : "bg-faint"}`} />}
              <span className="truncate">{agentSummary(tabs)}</span>
              <span className="flex-1" />
              {scan && (
                <span className="readout shrink-0 text-[12px]" title="Estimated tokens of the whole project">
                  ~{formatTokens(scan.estimated_tokens)} tok
                </span>
              )}
            </div>
          </div>
        </div>
      ) : (
        <p className="px-4 py-2 text-[14px] leading-[1.7] text-muted">No folder open. Add a project and its files appear here.</p>
      )}

      {changedOnly && projectRoot && (
        <div className="mx-4 mt-1.5 flex items-center gap-2 text-[13px] text-muted">
          <Icon name="changes" size={14} className="text-signal" />
          <span className="flex-1 truncate">{activeAgent ? `Files ${activeAgent.name} changed` : "Select an agent to see its changes"}</span>
          <button className="text-action !text-[11px]" onClick={() => setChangedOnly(false)}>
            Show all
          </button>
        </div>
      )}

      <div role="tree" aria-label="Project files" className="min-h-0 flex-1 overflow-y-auto pb-3">
        {scanning && <div className="label px-5 py-2">Scanning…</div>}
        {projectRoot && rows.length > 0 && (
          <div className="mt-0.5 mr-2 mb-1 ml-[22px] border-l border-rule py-1">
            {rows.map(({ node, depth }) => {
              const indent = 14 + depth * 18;
              if (!node.file) {
                const open = openFolders.has(node.path);
                const hasChanges = foldersWithChanges.has(node.path);
                return (
                  <button
                    key={node.path}
                    role="treeitem"
                    aria-expanded={open}
                    onClick={() => !filtering && toggle(node.path)}
                    title={node.path}
                    className="mr-0.5 flex h-[29px] w-[calc(100%-2px)] items-center gap-[7px] rounded-[5px] pr-2.5 text-left text-[14.3px] text-soft transition hover:bg-sunk"
                    style={{ paddingLeft: indent }}
                  >
                    <Icon name={open ? "caret" : "chevronRight"} size={11} strokeWidth={2} className="text-faint" />
                    <Icon name="folder" size={15} className="text-faint" />
                    <span className="truncate">{node.name}</span>
                    {hasChanges && !open && <span aria-label="contains changes" className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-signal-line" />}
                  </button>
                );
              }

              const file = node.file;
              const isChanged = changed.has(node.path);
              const isActive = node.path === activeFilePath;
              const isDirty = openFiles.some((candidate) => candidate.path === node.path && candidate.content !== candidate.savedContent);
              const languageId = colorLanguageForPath(node.path, languageForPath(node.path, profileLanguages));
              const language = languageColor(languageId, theme);
              // Code files get their language's colour; config, data and docs stay quiet.
              const source = isSourceLanguage(languageId);
              const size = file.counted ? `~${file.tokens} tokens` : `${formatBytes(file.bytes)} · not counted in the token estimate`;
              const title = [node.path, language?.name, size].filter(Boolean).join(" · ");
              return (
                <button
                  key={node.path}
                  role="treeitem"
                  aria-selected={isActive}
                  onClick={() => void openFile(node.path)}
                  title={title}
                  className={`mr-0.5 flex h-[29px] w-[calc(100%-2px)] items-center gap-[7px] rounded-[5px] pr-2.5 text-left text-[14.3px] transition ${
                    isActive ? "bg-sunk text-ink" : `hover:bg-sunk ${source ? "text-soft" : "text-muted"}`
                  }`}
                  style={{ paddingLeft: indent + 18 }}
                >
                  <Icon name="file" size={14} style={{ color: source && language ? language.color : undefined }} className={source && language ? "" : "text-faint"} />
                  <span className={`truncate ${isChanged ? "text-signal" : ""}`}>{filtering && query ? node.path : node.name}</span>
                  <span className="flex-1" />
                  {isDirty && <span aria-label="unsaved" className="h-1.5 w-1.5 shrink-0 rounded-full bg-signal-line" />}
                  {isChanged && (
                    <span className="shrink-0 font-[family-name:var(--font-mono)] text-[11.5px] font-semibold text-signal" title={addedPaths.has(node.path) ? "Added by the agent" : "Changed by the agent"}>
                      {addedPaths.has(node.path) ? "A" : "M"}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
        {projectRoot && filtering && rows.length === 0 && !scanning && <p className="px-5 py-2 text-[14px] text-muted">{changedOnly && changedPaths.length === 0 ? "The selected agent changed no files." : "No file matches."}</p>}
      </div>

      <div className="flex shrink-0 items-center gap-[9px] border-t border-rule px-4 py-3 text-[14.5px] text-soft">
        <button className="flex items-center gap-[9px] hover:text-ink" onClick={() => setSettingsOpen(true)}>
          <Icon name="gear" size={17} />
          Settings
        </button>
        <span className="flex-1" />
        <span className="label !text-[11px] !text-muted">Today</span>
        <span className="readout text-[13.5px] font-medium" title="What agents cost today, in every project">
          {formatUsd(spendToday)}
        </span>
      </div>
    </aside>
  );
}
