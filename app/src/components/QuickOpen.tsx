import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { colorLanguageForPath, languageColor } from "../lib/fileColors";
import { languageForPath } from "../lib/monaco";
import { useStore } from "../store";
import { useUiStore } from "../uiStore";
import { Icon } from "./icons";

const EMPTY_MAP: Record<string, string> = {};
const LIMIT = 60;

/** Lower is better; null when the letters of the query do not appear in order in the path. */
function score(path: string, query: string): number | null {
  const text = path.toLowerCase();
  const name = text.slice(text.lastIndexOf("/") + 1);
  if (name.startsWith(query)) {
    return 0;
  }
  if (name.includes(query)) {
    return 1;
  }
  if (text.includes(query)) {
    return 2;
  }
  let position = 0;
  let gaps = 0;
  for (const character of query) {
    const found = text.indexOf(character, position);
    if (found === -1) {
      return null;
    }
    gaps += found - position;
    position = found + 1;
  }
  return 3 + gaps / 100;
}

/** Ctrl+P: type part of a file's name, Enter opens it. */
export function QuickOpen() {
  const open = useUiStore((state) => state.quickOpen);
  const setOpen = useUiStore((state) => state.setQuickOpen);
  const scan = useStore((state) => state.scan);
  const openFile = useStore((state) => state.openFile);
  const theme = useStore((state) => state.theme);
  const profileLanguages = useStore((state) => state.detection?.monaco ?? EMPTY_MAP);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelected(0);
      setTimeout(() => input.current?.focus(), 0);
    }
  }, [open]);

  const matches = useMemo(() => {
    const files = scan?.files.map((file) => file.path) ?? [];
    const text = query.trim().toLowerCase();
    if (!text) {
      return files.slice(0, LIMIT);
    }
    return files
      .map((path) => ({ path, rank: score(path, text) }))
      .filter((entry): entry is { path: string; rank: number } => entry.rank !== null)
      .sort((left, right) => left.rank - right.rank || left.path.length - right.path.length)
      .slice(0, LIMIT)
      .map((entry) => entry.path);
  }, [scan, query]);

  if (!open) {
    return null;
  }
  const choose = (path: string | undefined) => {
    if (path) {
      setOpen(false);
      void openFile(path);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[120] flex justify-center bg-black/30 pt-[12vh]" onMouseDown={(event) => event.target === event.currentTarget && setOpen(false)}>
      <div role="dialog" aria-label="Go to file" className="flex h-fit max-h-[60vh] w-[640px] flex-col overflow-hidden rounded-[10px] border border-rule bg-raised shadow-[0_20px_60px_rgba(0,0,0,0.3)]">
        <div className="flex items-center gap-2.5 border-b border-rule px-4">
          <Icon name="search" size={17} className="text-faint" />
          <input
            ref={input}
            aria-label="File name"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelected(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                setOpen(false);
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                setSelected((index) => Math.min(index + 1, matches.length - 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setSelected((index) => Math.max(index - 1, 0));
              } else if (event.key === "Enter") {
                choose(matches[selected]);
              }
            }}
            placeholder="Go to file…"
            className="own-focus h-12 flex-1 bg-transparent text-[15px] text-ink outline-none placeholder:text-faint"
          />
          <span className="font-[family-name:var(--font-mono)] text-[12px] text-faint">Esc</span>
        </div>
        <div role="listbox" className="overflow-y-auto py-1.5">
          {matches.length === 0 && <p className="px-4 py-3 text-[14px] text-muted">No file matches.</p>}
          {matches.map((path, index) => {
            const language = languageColor(colorLanguageForPath(path, languageForPath(path, profileLanguages)), theme);
            const slash = path.lastIndexOf("/");
            return (
              <button
                key={path}
                role="option"
                aria-selected={index === selected}
                onMouseEnter={() => setSelected(index)}
                onClick={() => choose(path)}
                className={`mx-1.5 flex w-[calc(100%-12px)] items-center gap-2.5 rounded-[6px] px-3 py-[7px] text-left ${index === selected ? "bg-sunk" : ""}`}
              >
                <Icon name="file" size={15} style={{ color: language?.color }} className={language ? "" : "text-faint"} />
                <span className="text-[14.5px] text-ink">{path.slice(slash + 1)}</span>
                <span className="truncate font-[family-name:var(--font-mono)] text-[12.5px] text-faint">{slash > 0 ? path.slice(0, slash) : ""}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
