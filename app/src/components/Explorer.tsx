import { useEffect, useMemo, useState } from "react";
import type { ProjectFile } from "../lib/api";
import { colorLanguageForPath, isSourceLanguage, languageColor } from "../lib/fileColors";
import { formatTokens } from "../lib/models";
import { languageForPath } from "../lib/monaco";
import { chooseProject } from "../lib/project";
import { useStore } from "../store";
import { SectionLabel } from "./ui";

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

function Chevron({ open }: { open: boolean }) {
  return (
    <svg aria-hidden="true" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`}>
      <path d="M9 5l7 7-7 7" />
    </svg>
  );
}

export function Explorer({ width }: { width: number }) {
  const projectRoot = useStore((state) => state.projectRoot);
  const scan = useStore((state) => state.scan);
  const scanning = useStore((state) => state.scanning);
  const tabs = useStore((state) => state.tabs);
  const activeTabId = useStore((state) => state.activeTabId);
  const openFiles = useStore((state) => state.openFiles);
  const activeFilePath = useStore((state) => state.activeFilePath);
  const openFile = useStore((state) => state.openFile);
  const theme = useStore((state) => state.theme);
  const profileLanguages = useStore((state) => state.detection?.monaco ?? EMPTY_MAP);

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

  const tree = useMemo(() => buildTree(scan?.files ?? []), [scan]);
  const rows = useMemo(() => visibleRows(tree, expanded), [tree, expanded]);

  const changedPaths = tabs.find((tab) => tab.id === activeTabId)?.changes.map((file) => file.path) ?? [];
  const changed = new Set(changedPaths);
  // A closed folder still shows that the active agent changed something inside it.
  const foldersWithChanges = new Set(changedPaths.flatMap(ancestorsOf));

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

  const projectName = projectRoot?.split(/[\\/]/).filter(Boolean).pop() ?? "";

  return (
    <aside aria-label="Files" className="flex shrink-0 flex-col" style={{ width }}>
      <div className="flex flex-col gap-3 px-4 pt-5 pb-3">
        <SectionLabel right={scan && <span className="readout text-[13px]">~{formatTokens(scan.estimated_tokens)} tok</span>}>Explorer</SectionLabel>
        <button
          onClick={() => void chooseProject()}
          title={projectRoot ? `${projectRoot}\nClick to open another folder` : "Open a folder (Ctrl+O)"}
          className={`flex w-full items-center gap-2.5 rounded-[3px] border px-3 py-2 text-left transition ${
            projectRoot ? "border-ink bg-raised text-ink hover:border-signal-line" : "border-ink bg-ink text-paper hover:bg-soft"
          }`}
        >
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" className="shrink-0">
            <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z" />
          </svg>
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{projectRoot ? projectName : "Open project…"}</span>
          {projectRoot && <span className="shrink-0 text-[12px] text-muted">Change</span>}
        </button>
      </div>

      <div role="tree" aria-label="Project files" className="min-h-0 flex-1 overflow-y-auto pb-4">
        {scanning && <div className="label px-5 py-1">Scanning…</div>}
        {!projectRoot && <p className="px-5 py-1 text-[13px] leading-[1.7] text-muted">No folder open. Its files appear here.</p>}
        {rows.map(({ node, depth }) => {
          const indent = 16 + depth * 14;
          const guide = depth > 0 && (
            <span aria-hidden="true" className="absolute inset-y-0 border-l border-rule" style={{ left: indent - 8 }} />
          );

          if (!node.file) {
            const open = expanded.has(node.path);
            const hasChanges = foldersWithChanges.has(node.path);
            return (
              <div key={node.path} className="relative pr-3" style={{ paddingLeft: indent }}>
                {guide}
                <button
                  role="treeitem"
                  aria-expanded={open}
                  onClick={() => toggle(node.path)}
                  className="flex w-full items-center gap-1.5 rounded-[3px] px-1 py-[5px] text-left text-[13.5px] text-muted hover:bg-raised/60 hover:text-ink"
                  title={node.path}
                >
                  <Chevron open={open} />
                  <span className="truncate">{node.name}</span>
                  {hasChanges && !open && <span aria-label="contains changes" className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-signal-line" />}
                </button>
              </div>
            );
          }

          const file = node.file;
          const isChanged = changed.has(node.path);
          const isActive = node.path === activeFilePath;
          const isOpen = openFiles.some((candidate) => candidate.path === node.path);
          const isDirty = openFiles.some((candidate) => candidate.path === node.path && candidate.content !== candidate.savedContent);
          const languageId = colorLanguageForPath(node.path, languageForPath(node.path, profileLanguages));
          const language = languageColor(languageId, theme);
          // Code files are boxes; everything else is a plain row, so the code stands out.
          const boxed = isSourceLanguage(languageId);
          const size = file.counted ? `~${file.tokens} tokens` : `${formatBytes(file.bytes)} · not counted in the token estimate`;
          const title = [node.path, language?.name, size].filter(Boolean).join(" · ");
          return (
            <div key={node.path} className="relative pr-3" style={{ paddingLeft: indent }} title={title}>
              {guide}
              {isChanged && (
                <span aria-hidden="true" className="absolute top-1/2 left-0 flex -translate-y-1/2 items-center">
                  <span className="h-px w-2 bg-signal-line" />
                  <span className="h-1.5 w-1.5 rounded-full bg-signal-line" />
                </span>
              )}
              {/* Every file sits in its own box: black when it is the file in the editor,
                  outlined in ink when open, red when the active agent changed it. */}
              {/* The left edge of the box carries the file's language colour. */}
              <button
                role="treeitem"
                onClick={() => void openFile(node.path)}
                style={boxed && language ? { borderLeftColor: language.color, borderLeftWidth: 3 } : undefined}
                className={`my-[2px] flex w-full items-center justify-between gap-2 rounded-[3px] border px-2.5 py-[4px] text-left text-[13.5px] transition ${
                  boxed
                    ? isActive
                      ? "border-ink bg-ink text-paper"
                      : isChanged
                        ? "border-signal-line bg-raised text-signal hover:bg-paper"
                        : isOpen
                          ? "border-ink bg-raised text-ink"
                          : "border-rule-strong/70 bg-raised/60 text-soft hover:border-ink hover:text-ink"
                    : isActive
                      ? "border-transparent bg-sunk text-ink"
                      : isChanged
                        ? "border-transparent text-signal hover:bg-raised/60"
                        : isOpen
                          ? "border-transparent text-ink hover:bg-raised/60"
                          : "border-transparent text-muted hover:bg-raised/60 hover:text-ink"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {language && <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-[1px]" style={{ backgroundColor: language.color }} />}
                  <span className="truncate">{node.name}</span>
                </span>
                {isDirty && <span aria-label="unsaved" className="h-1.5 w-1.5 shrink-0 rounded-full bg-signal-line" />}
                {isChanged && !isDirty && <span className={`readout shrink-0 text-[12px] ${isActive ? "!text-signal-line" : ""}`}>MOD</span>}
              </button>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
