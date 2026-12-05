import { useEffect, useState, type ReactNode } from "react";
import { useDebugStore, type StackFrame, type Variable } from "../lib/debug";
import { useRunStore } from "../runStore";
import { useStore } from "../store";
import { useBinding } from "../lib/shortcuts";
import { Icon } from "./icons";

const reasons: Record<string, string> = {
  breakpoint: "Paused on a breakpoint",
  step: "Paused after a step",
  pause: "Paused",
  exception: "Paused on an exception",
  entry: "Paused at the start",
  "function breakpoint": "Paused on a breakpoint",
  goto: "Paused",
};

function Column({ title, children, className = "" }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={`flex min-h-0 min-w-0 flex-col ${className}`}>
      <h3 className="label shrink-0 px-4 pt-2.5 pb-1.5 !text-[11px]">{title}</h3>
      <div className="min-h-0 flex-1 overflow-auto pb-2">{children}</div>
    </section>
  );
}

function FrameRow({ frame, selected }: { frame: StackFrame; selected: boolean }) {
  const selectFrame = useDebugStore((state) => state.selectFrame);
  const where = frame.path ? `${frame.path.split("/").pop()}:${frame.line}` : "no source";
  return (
    <li>
      <button
        onClick={() => void selectFrame(frame.id)}
        aria-current={selected}
        title={frame.path ? `${frame.path}:${frame.line}` : frame.name}
        className={`flex w-full items-baseline gap-3 px-4 py-[3px] text-left text-[13px] hover:bg-raised ${selected ? "bg-sunk" : ""} ${frame.inProject ? "" : "opacity-60"}`}
      >
        <span className="min-w-0 flex-1 truncate font-[family-name:var(--font-mono)] text-ink">{frame.name}</span>
        <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-faint">{where}</span>
      </button>
    </li>
  );
}

/** One variable; its members load when it is opened. */
function VariableRow({ variable, depth, generation, path }: { variable: Variable; depth: number; generation: number; path: string }) {
  const [open, setOpen] = useState(() => openPaths.has(path));
  const expandable = variable.variablesReference > 0;
  return (
    <li>
      <button
        onClick={() => {
          if (!expandable) {
            return;
          }
          const next = !open;
          setOpen(next);
          if (next) {
            openPaths.add(path);
          } else {
            openPaths.delete(path);
          }
        }}
        aria-expanded={expandable ? open : undefined}
        className={`flex w-full items-baseline gap-1.5 py-[2px] pr-4 text-left font-[family-name:var(--font-mono)] text-[12.5px] hover:bg-raised ${expandable ? "" : "cursor-default"}`}
        style={{ paddingLeft: 14 + depth * 14 }}
        title={variable.type ? `${variable.name}: ${variable.type}` : variable.name}
      >
        <span className="inline-flex w-3 shrink-0 justify-center text-faint">{expandable && <Icon name={open ? "caret" : "chevronRight"} size={11} strokeWidth={2} />}</span>
        <span className="shrink-0 text-soft">{variable.name}</span>
        <span className="shrink-0 text-faint">=</span>
        <span className="min-w-0 truncate text-ink select-text">{variable.value}</span>
      </button>
      {open && expandable && <Children reference={variable.variablesReference} depth={depth + 1} generation={generation} path={path} />}
    </li>
  );
}

/** Opened variables stay open from one stop to the next (by name path). */
const openPaths = new Set<string>();

function Children({ reference, depth, generation, path }: { reference: number; depth: number; generation: number; path: string }) {
  const variables = useDebugStore((state) => state.variables);
  const [children, setChildren] = useState<Variable[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setChildren(null);
    variables(reference)
      .then((list) => current && setChildren(list))
      .catch((problem) => current && setError(String(problem)));
    return () => {
      current = false;
    };
  }, [reference, generation, variables]);
  if (error) {
    return <p className="py-0.5 text-[12.5px] text-signal" style={{ paddingLeft: 28 + depth * 14 }}>{error}</p>;
  }
  if (!children) {
    return <p className="py-0.5 text-[12.5px] text-faint" style={{ paddingLeft: 28 + depth * 14 }}>Loading…</p>;
  }
  if (children.length === 0) {
    return <p className="py-0.5 text-[12.5px] text-faint" style={{ paddingLeft: 28 + depth * 14 }}>Empty</p>;
  }
  return (
    <ul>
      {children.map((child, index) => (
        <VariableRow key={`${child.name}-${index}`} variable={child} depth={depth} generation={generation} path={`${path}/${child.name}`} />
      ))}
    </ul>
  );
}

function Variables() {
  const scopes = useDebugStore((state) => state.scopes);
  const generation = useDebugStore((state) => state.generation);
  // Registers and globals are long lists: closed until asked for.
  const shown = scopes.filter((scope) => !/regist/i.test(scope.name));
  if (shown.length === 0) {
    return <p className="px-4 text-[13px] text-faint">No variables here.</p>;
  }
  return (
    <ul>
      {shown.map((scope) => (
        <ScopeRow key={scope.name} name={scope.name} reference={scope.variablesReference} generation={generation} startOpen={!scope.expensive && !/global/i.test(scope.name)} />
      ))}
    </ul>
  );
}

function ScopeRow({ name, reference, generation, startOpen }: { name: string; reference: number; generation: number; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  return (
    <li>
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-1.5 px-3.5 py-[3px] text-left text-[12.5px] font-medium text-muted hover:bg-raised">
        <Icon name={open ? "caret" : "chevronRight"} size={11} strokeWidth={2} />
        {name}
      </button>
      {open && <Children reference={reference} depth={0} generation={generation} path={name} />}
    </li>
  );
}

function Watches() {
  const watches = useDebugStore((state) => state.watches);
  const results = useDebugStore((state) => state.watchResults);
  const phase = useDebugStore((state) => state.phase);
  const { addWatch, removeWatch } = useDebugStore.getState();
  const [text, setText] = useState("");
  return (
    <div className="flex h-full flex-col">
      <ul className="min-h-0 flex-1">
        {watches.map((watch) => {
          const result = results[watch];
          return (
            <li key={watch} className="group flex items-baseline gap-1.5 px-4 py-[2px] font-[family-name:var(--font-mono)] text-[12.5px]">
              <span className="shrink-0 text-soft">{watch}</span>
              <span className="shrink-0 text-faint">=</span>
              <span className={`min-w-0 flex-1 truncate select-text ${result?.failed ? "text-signal" : "text-ink"}`} title={result?.value}>
                {phase !== "paused" ? "…" : (result?.value ?? "…")}
              </span>
              <button aria-label={`Remove the watch ${watch}`} className="shrink-0 text-faint opacity-0 group-hover:opacity-100 hover:text-signal" onClick={() => removeWatch(watch)}>
                <Icon name="close" size={12} />
              </button>
            </li>
          );
        })}
      </ul>
      <form
        className="mx-4 mt-1 flex shrink-0 items-center gap-2 border-t border-rule pt-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          addWatch(text);
          setText("");
        }}
      >
        <input
          aria-label="Expression to watch"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Add an expression to watch"
          className="min-w-0 flex-1 bg-transparent font-[family-name:var(--font-mono)] text-[12.5px] text-ink outline-none placeholder:text-faint"
        />
      </form>
    </div>
  );
}

/** The Debug tab of the bottom panel: where the program stopped, its call stack, variables and watches. */
export function DebugView() {
  const phase = useDebugStore((state) => state.phase);
  const adapter = useDebugStore((state) => state.adapter);
  const frames = useDebugStore((state) => state.frames);
  const selectedFrameId = useDebugStore((state) => state.selectedFrameId);
  const stopReason = useDebugStore((state) => state.stopReason);
  const stopText = useDebugStore((state) => state.stopText);
  const threads = useDebugStore((state) => state.threads);
  const breakpointCount = useDebugStore((state) => Object.values(state.breakpoints).reduce((sum, list) => sum + list.length, 0));
  const clearBreakpoints = useDebugStore((state) => state.clearBreakpoints);
  const startBinding = useBinding("debug.start");
  const breakpointBinding = useBinding("debug.toggleBreakpoint");
  const projectRoot = useStore((state) => state.projectRoot);
  const showBottomTab = useRunStore((state) => state.showBottomTab);

  if (phase === "idle" || phase === "starting") {
    return (
      <div className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-4 text-[13.5px] leading-relaxed text-muted">
        {phase === "starting" ? (
          <p>
            Building, then starting the debugger… The build's messages and the program's output are in{" "}
            <button className="underline decoration-rule-strong underline-offset-2 hover:text-ink" onClick={() => showBottomTab("output")}>
              Output
            </button>
            .
          </p>
        ) : (
          <p>
            {startBinding ? `${startBinding} builds` : "The debug button builds"} the file or project chosen next to Run and starts it in the debugger. Click left of a line number
            {breakpointBinding ? ` (or press ${breakpointBinding})` : ""} to add a breakpoint: the program pauses there, and this tab shows its call stack and variables.
          </p>
        )}
        {projectRoot && breakpointCount > 0 && (
          <p className="flex items-center gap-3">
            <span>{breakpointCount === 1 ? "1 breakpoint" : `${breakpointCount} breakpoints`} in this project.</span>
            <button className="text-action !text-[11px]" onClick={clearBreakpoints}>
              Remove all
            </button>
          </p>
        )}
      </div>
    );
  }

  const status = phase === "running" ? "Running" : (reasons[stopReason] ?? "Paused");
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-baseline gap-3 border-b border-rule px-4 py-1.5 text-[13px]">
        <span className={phase === "paused" ? "text-warn" : "text-ok"}>● {status}</span>
        {phase === "paused" && stopText && <span className="min-w-0 truncate text-soft">{stopText}</span>}
        {threads.length > 1 && <span className="text-faint">{threads.length} threads</span>}
        <span className="flex-1" />
        {adapter && <span className="font-[family-name:var(--font-mono)] text-[12px] text-faint">{adapter}</span>}
      </div>
      {phase === "running" ? (
        <p className="px-5 py-4 text-[13.5px] text-muted">The program is running. It pauses at a breakpoint, or when you press Pause.</p>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(220px,1fr)_minmax(260px,1.4fr)_minmax(200px,1fr)] divide-x divide-rule">
          <Column title="Call stack">
            <ul>
              {frames.map((frame) => (
                <FrameRow key={frame.id} frame={frame} selected={frame.id === selectedFrameId} />
              ))}
            </ul>
          </Column>
          <Column title="Variables">
            <Variables />
          </Column>
          <Column title="Watch">
            <Watches />
          </Column>
        </div>
      )}
    </div>
  );
}
