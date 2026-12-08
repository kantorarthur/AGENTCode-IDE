import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { foldersOf, normalizeScope } from "../lib/scope";
import { useStore } from "../store";
import { Icon } from "./icons";
import { PrimaryButton } from "./ui";

interface Node {
  name: string;
  path: string;
  folder: boolean;
  children: Node[];
}

const byName = (left: Node, right: Node) => left.name.localeCompare(right.name, undefined, { sensitivity: "base", numeric: true });

/** The project's folders and files; in every folder, subfolders first, each sorted by name. */
function buildTree(files: string[]): Node {
  const root: Node = { name: "", path: "", folder: true, children: [] };
  const folders = new Map<string, Node>([["", root]]);
  for (const file of files) {
    const parts = file.split("/");
    let parent = root;
    for (let depth = 0; depth < parts.length - 1; ++depth) {
      const path = parts.slice(0, depth + 1).join("/");
      let folder = folders.get(path);
      if (!folder) {
        folder = { name: parts[depth] ?? path, path, folder: true, children: [] };
        folders.set(path, folder);
        parent.children.push(folder);
      }
      parent = folder;
    }
    parent.children.push({ name: parts[parts.length - 1] ?? file, path: file, folder: false, children: [] });
  }
  const sort = (node: Node) => {
    const subfolders = node.children.filter((child) => child.folder).sort(byName);
    node.children = [...subfolders, ...node.children.filter((child) => !child.folder).sort(byName)];
    subfolders.forEach(sort);
  };
  sort(root);
  return root;
}

/** Whether a node or something under it matches the filter. */
function matches(node: Node, text: string): boolean {
  return node.path.toLowerCase().includes(text) || node.children.some((child) => matches(child, text));
}

/** Chooses the files and folders an agent may change. Nothing chosen is the whole project. */
export function ScopeDialog({ agentName, initial, onSave, onClose }: { agentName: string; initial: string[]; onSave: (scope: string[]) => void; onClose: () => void }) {
  const scan = useStore((state) => state.scan);
  const files = useMemo(() => scan?.files.map((file) => file.path) ?? [], [scan]);
  const tree = useMemo(() => buildTree(files), [files]);
  const [chosen, setChosen] = useState<string[]>(normalizeScope(initial));
  const [whole, setWhole] = useState(initial.length === 0);
  const [filter, setFilter] = useState("");
  // Folders of chosen entries start open, so the choice is visible.
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const open = new Set<string>();
    for (const entry of initial) {
      const parts = entry.split("/");
      for (let depth = 1; depth < parts.length; ++depth) {
        open.add(parts.slice(0, depth).join("/"));
      }
    }
    return open;
  });
  const filterRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  const covered = (path: string) => chosen.some((entry) => path === entry || path.startsWith(`${entry}/`));
  const coveredByParent = (path: string) => chosen.some((entry) => path.startsWith(`${entry}/`));
  const partly = (path: string) => chosen.some((entry) => entry.startsWith(`${path}/`));
  const toggle = (path: string) => {
    setWhole(false);
    setChosen((current) => (current.includes(path) ? current.filter((entry) => entry !== path) : normalizeScope([...current.filter((entry) => !entry.startsWith(`${path}/`)), path])));
  };
  const text = filter.trim().toLowerCase();

  const rows: { node: Node; depth: number }[] = [];
  const walk = (node: Node, depth: number) => {
    for (const child of node.children) {
      if (text && !matches(child, text)) {
        continue;
      }
      rows.push({ node: child, depth });
      if (child.folder && (text || expanded.has(child.path))) {
        walk(child, depth + 1);
      }
    }
  };
  walk(tree, 0);

  const save = () => {
    onSave(whole ? [] : normalizeScope(chosen));
    onClose();
  };

  return createPortal(
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/45 p-6" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="scope-dialog-title" className="panel flex h-[min(680px,88vh)] w-full max-w-[600px] flex-col !bg-raised shadow-[0_20px_60px_rgba(0,0,0,0.25)]">
        <div className="flex items-center gap-4 border-b border-rule px-6 py-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="label !text-[11px] !text-muted">Files and folders</span>
            <h2 id="scope-dialog-title" className="truncate text-[20px] leading-tight font-semibold text-ink">
              What {agentName} works on
            </h2>
          </div>
          <button type="button" aria-label="Close" className="text-muted hover:text-signal" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="flex flex-col gap-3 px-6 pt-4">
          <div role="radiogroup" aria-label="Files the agent may change" className="grid grid-cols-2 overflow-hidden rounded-[4px] border border-rule">
            {[
              { value: true, label: "Whole project" },
              { value: false, label: "Only what I choose" },
            ].map((option, index) => (
              <button
                key={option.label}
                type="button"
                role="radio"
                aria-checked={whole === option.value}
                onClick={() => {
                  setWhole(option.value);
                  if (!option.value) {
                    setTimeout(() => filterRef.current?.focus(), 0);
                  }
                }}
                className={`label h-9 !text-[11.5px] transition ${index > 0 ? "border-l border-rule" : ""} ${whole === option.value ? "bg-ink !text-paper" : "hover:bg-paper/60"}`}
              >
                {option.label}
              </button>
            ))}
          </div>
          <p className="text-[13px] leading-[1.65] text-muted">
            {whole
              ? `${agentName} may change any file in the project.`
              : `${agentName} changes only the files and folders checked below; it can still read the rest. Changes it makes anywhere else are undone when it finishes.`}
          </p>
          <input
            ref={filterRef}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            disabled={whole}
            placeholder="Filter files and folders"
            aria-label="Filter files and folders"
            className="own-focus h-9 rounded-[4px] border border-rule bg-paper/60 px-3 text-[14px] text-ink outline-none placeholder:text-faint focus:border-ink disabled:opacity-50"
          />
        </div>

        <ul role="tree" aria-label="Project files" className={`mx-6 mt-3 min-h-0 flex-1 overflow-y-auto rounded-[4px] border border-rule py-1 ${whole ? "pointer-events-none opacity-45" : ""}`}>
          {files.length === 0 && <li className="px-3 py-2 text-[13.5px] text-muted">The project's files are still being read.</li>}
          {files.length > 0 && rows.length === 0 && <li className="px-3 py-2 text-[13.5px] text-muted">Nothing matches the filter.</li>}
          {rows.map(({ node, depth }) => {
            const open = text !== "" || expanded.has(node.path);
            const checked = !whole && covered(node.path);
            const inherited = !whole && coveredByParent(node.path);
            return (
              <li key={node.path} role="treeitem" aria-expanded={node.folder ? open : undefined} aria-selected={checked} className="flex h-8 items-center gap-1.5 pr-3 hover:bg-sunk/60" style={{ paddingLeft: 8 + depth * 18 }}>
                {node.folder ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={open ? `Close ${node.name}` : `Open ${node.name}`}
                    onClick={() =>
                      setExpanded((current) => {
                        const next = new Set(current);
                        if (next.has(node.path)) {
                          next.delete(node.path);
                        } else {
                          next.add(node.path);
                        }
                        return next;
                      })
                    }
                    className="grid h-5 w-5 shrink-0 place-items-center text-faint hover:text-ink"
                  >
                    <Icon name={open ? "caret" : "chevronRight"} size={13} />
                  </button>
                ) : (
                  <span className="w-5 shrink-0" />
                )}
                <input
                  id={`scope-${node.path}`}
                  type="checkbox"
                  checked={checked}
                  disabled={whole || inherited}
                  ref={(element) => {
                    if (element) {
                      element.indeterminate = !checked && node.folder && partly(node.path);
                    }
                  }}
                  onChange={() => toggle(node.path)}
                  className="h-3.5 w-3.5 shrink-0 accent-[var(--color-signal-line)]"
                />
                <label htmlFor={`scope-${node.path}`} className={`flex min-w-0 flex-1 items-center gap-1.5 text-[14px] ${inherited ? "text-muted" : "cursor-pointer text-ink"}`}>
                  <Icon name={node.folder ? "folder" : "file"} size={14} className="shrink-0 text-faint" />
                  <span className="truncate font-[family-name:var(--font-mono)] text-[13px]">{node.name}</span>
                </label>
              </li>
            );
          })}
        </ul>

        <div className="flex items-center gap-4 border-t border-rule px-6 py-4">
          <span className="text-[13px] text-muted">{whole ? "Whole project" : chosen.length === 0 ? "Nothing chosen yet" : `${chosen.length} chosen`}</span>
          <span className="flex-1" />
          <button type="button" className="label !text-[11.5px] hover:!text-ink" onClick={onClose}>
            Cancel
          </button>
          <PrimaryButton type="button" className="min-w-40" disabled={!whole && chosen.length === 0} onClick={save}>
            Save
          </PrimaryButton>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** An agent's files and folders as chips; folders end with a slash. */
export function ScopeChips({ scope }: { scope: string[] }) {
  const scan = useStore((state) => state.scan);
  const folders = useMemo(() => foldersOf(scan?.files.map((file) => file.path) ?? []), [scan]);
  if (scope.length === 0) {
    return <span className="text-[13.5px] text-muted">Whole project</span>;
  }
  return (
    <span className="flex flex-wrap gap-1.5">
      {scope.map((entry) => (
        <span key={entry} title={entry} className="inline-flex max-w-full items-center gap-1 rounded-[4px] border border-rule bg-paper/60 px-1.5 py-[2px] font-[family-name:var(--font-mono)] text-[12.5px] text-ink">
          <Icon name={folders.has(entry) ? "folder" : "file"} size={12} className="shrink-0 text-faint" />
          <span className="truncate">{folders.has(entry) ? `${entry}/` : entry}</span>
        </span>
      ))}
    </span>
  );
}
