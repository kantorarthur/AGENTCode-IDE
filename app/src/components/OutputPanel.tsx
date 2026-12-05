import { useEffect, useRef, useState } from "react";
import { api, errorText, type MissingTool, type RunExit } from "../lib/api";
import { DEFAULT_OUTPUT_HEIGHT, useRunStore, type OutputChunk } from "../runStore";
import { Splitter } from "./Splitter";
import { useStore } from "../store";
import { ProblemsView, useProblems } from "./ProblemsView";
import { TerminalView } from "./TerminalView";
import { DebugView } from "./DebugView";
import { useDebugStore } from "../lib/debug";
import { useBinding, useShortcutLabel } from "../lib/shortcuts";

const streamClass: Record<OutputChunk["stream"], string> = {
  stdout: "text-ink",
  build: "text-soft",
  stderr: "text-signal",
  command: "text-muted",
  info: "text-muted italic",
};

function statusText(running: boolean, exit: RunExit | null): { text: string; alarming: boolean } {
  if (running) {
    return { text: "Running…", alarming: false };
  }
  if (!exit) {
    return { text: "", alarming: false };
  }
  const seconds = `${(exit.durationMs / 1000).toFixed(1)} s`;
  switch (exit.phase) {
    case "exited":
      return { text: `Exited with code ${exit.code ?? "?"} · ${seconds}`, alarming: exit.code !== 0 };
    case "built":
      return { text: `Built · ${seconds}`, alarming: false };
    case "build-failed":
      return { text: "Build failed", alarming: true };
    case "stopped":
      return { text: "Stopped", alarming: false };
    default:
      return { text: "Could not run", alarming: true };
  }
}

const toolNames: Record<string, string> = { "c++ compiler": "A C/C++ compiler" };

/** What is missing, how to install it, and a button that opens the installer in a terminal. */
function MissingToolBanner({ missing }: { missing: MissingTool }) {
  const [state, setState] = useState<"idle" | "installing" | "opened" | "installed" | "failed">("idle");
  const [error, setError] = useState("");
  const name = toolNames[missing.tool] ?? missing.tool;
  const install = async () => {
    try {
      setState("installing");
      // debugpy and delve are downloaded by Agentic IDE; the others open their installer.
      const outcome = await api.installTool(missing.tool);
      setState(outcome === "installed" ? "installed" : "opened");
    } catch (problem) {
      setError(errorText(problem));
      setState("failed");
    }
  };
  return (
    <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-signal-line px-5 py-2.5">
      <span className="text-[13.5px] text-signal">{name} is not installed.</span>
      <code className="min-w-0 flex-1 truncate font-[family-name:var(--font-mono)] text-[13px] text-soft select-text" title={missing.hint}>
        {missing.hint}
      </code>
      {missing.installable && (state === "idle" || state === "failed") && (
        <button onClick={() => void install()} className="h-8 rounded-[3px] bg-ink px-3 text-[13px] font-medium text-paper hover:bg-soft" title="Opens a terminal window that runs this command; you answer its questions there">
          Install…
        </button>
      )}
      {state === "installing" && <span className="text-[13px] text-muted">Installing…</span>}
      {state === "opened" && <span className="text-[13px] text-muted">Finish the installer in the new window, then press Run again.</span>}
      {state === "installed" && <span className="text-[13px] text-ok">Installed. Press Run or Debug again.</span>}
      {state === "failed" && <span className="text-[13px] text-signal">{error}</span>}
    </div>
  );
}

/** Compile errors, program output and an input line for the program. */
export function OutputPanel() {
  const runLabel = useShortcutLabel("run.start", "Run");
  const buildBinding = useBinding("run.build");
  const outputOpen = useRunStore((state) => state.outputOpen);
  const height = useRunStore((state) => state.outputHeight);
  const setHeight = useRunStore((state) => state.setOutputHeight);
  const setOutputOpen = useRunStore((state) => state.setOutputOpen);
  const title = useRunStore((state) => state.title);
  const chunks = useRunStore((state) => state.chunks);
  const diagnostics = useRunStore((state) => state.diagnostics);
  const running = useRunStore((state) => state.running);
  const exit = useRunStore((state) => state.exit);
  const sendInput = useRunStore((state) => state.sendInput);
  const closeInput = useRunStore((state) => state.closeInput);
  const clear = useRunStore((state) => state.clear);
  const openDiagnostic = useRunStore((state) => state.openDiagnostic);
  const missingTool = useRunStore((state) => state.missingTool);
  const [input, setInput] = useState("");
  const bottomTab = useRunStore((state) => state.bottomTab);
  const showBottomTab = useRunStore((state) => state.showBottomTab);
  const projectRoot = useStore((state) => state.projectRoot);
  const [restartSignal, setRestartSignal] = useState(0);
  const problemCount = useProblems().length;
  const debugPhase = useDebugStore((state) => state.phase);

  // Follow new output, unless the user scrolled up to read.
  const outputRef = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useEffect(() => {
    const element = outputRef.current;
    if (element && following.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [chunks]);

  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (running) {
      inputRef.current?.focus();
    }
  }, [running]);

  const status = statusText(running, exit);
  const errors = diagnostics.filter((diagnostic) => diagnostic.level === "error").length;
  const warnings = diagnostics.filter((diagnostic) => diagnostic.level === "warning").length;

  const submit = () => {
    void sendInput(`${input}\n`);
    setInput("");
  };

  return (
    <>
      {outputOpen && <Splitter label="Resize the output panel" side="bottom" value={height} onChange={setHeight} minimum={120} maximum={720} defaultValue={DEFAULT_OUTPUT_HEIGHT} />}
      {/* Hidden rather than removed when closed, so the terminal's shell keeps running. */}
      <section aria-label="Output" className={`shrink-0 flex-col bg-raised/40 ${outputOpen ? "flex" : "hidden"}`} style={{ height }}>
        <div className="flex shrink-0 items-center gap-4 border-b border-rule px-4">
          <div role="tablist" aria-label="Bottom panel" className="flex items-stretch gap-1 self-stretch">
            {(["output", "problems", "terminal", "debug"] as const).map((tab) => (
              <button
                key={tab}
                role="tab"
                aria-selected={bottomTab === tab}
                onClick={() => showBottomTab(tab)}
                className={`relative flex items-center gap-1.5 px-2.5 py-2.5 text-[12px] font-semibold tracking-[0.05em] uppercase transition ${bottomTab === tab ? "text-ink" : "text-muted hover:text-ink"}`}
              >
                {tab}
                {tab === "debug" && debugPhase === "paused" && <span aria-label="paused" className="h-1.5 w-1.5 rounded-full bg-warn" />}
                {tab === "problems" && problemCount > 0 && (
                  <span className="rounded-full bg-signal-line/15 px-1.5 font-[family-name:var(--font-mono)] text-[11px] font-medium tracking-normal text-signal">{problemCount}</span>
                )}
                {bottomTab === tab && <span aria-hidden="true" className="absolute inset-x-2 -bottom-px h-[2px] bg-signal-line" />}
              </button>
            ))}
          </div>
          {bottomTab === "output" && (
            <>
              <span className="min-w-0 truncate text-[13.5px] text-ink">{title}</span>
              <span className={`shrink-0 text-[13px] ${status.alarming ? "text-signal" : "text-muted"}`}>{status.text}</span>
              {(errors > 0 || warnings > 0) && (
                <span className="shrink-0 text-[13px] text-muted">
                  {errors > 0 && <span className="text-signal">{errors === 1 ? "1 error" : `${errors} errors`}</span>}
                  {errors > 0 && warnings > 0 && " · "}
                  {warnings > 0 && (warnings === 1 ? "1 warning" : `${warnings} warnings`)}
                </span>
              )}
            </>
          )}
          {bottomTab === "terminal" && projectRoot && <span className="min-w-0 truncate font-[family-name:var(--font-mono)] text-[12.5px] text-faint">{projectRoot}</span>}
          <div className="flex-1" />
          {bottomTab === "output" && (
            <button className="text-action !text-[11px]" onClick={clear}>
              Clear
            </button>
          )}
          {bottomTab === "terminal" && (
            <button className="text-action !text-[11px]" disabled={!projectRoot} title="End this shell and start a new one in the project folder" onClick={() => setRestartSignal((value) => value + 1)}>
              Restart
            </button>
          )}
          <button aria-label="Close the output panel" className="text-muted hover:text-signal" onClick={() => setOutputOpen(false)}>
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        {bottomTab === "problems" && <ProblemsView />}
        {bottomTab === "debug" && <DebugView />}
        <TerminalView visible={outputOpen && bottomTab === "terminal"} restartSignal={restartSignal} />

        {bottomTab === "output" && (
          <>
        {missingTool && <MissingToolBanner key={missingTool.tool} missing={missingTool} />}

        {diagnostics.length > 0 && (
          <ul aria-label="Problems" className="max-h-[40%] shrink-0 overflow-y-auto border-b border-rule py-1">
            {diagnostics.map((diagnostic, index) => (
              <li key={index}>
                <button
                  onClick={() => void openDiagnostic(diagnostic)}
                  className="flex w-full items-baseline gap-3 px-5 py-1 text-left text-[13px] hover:bg-raised"
                  title="Open at this line"
                >
                  <span className={`w-14 shrink-0 ${diagnostic.level === "error" ? "text-signal" : "text-muted"}`}>{diagnostic.level}</span>
                  <span className="shrink-0 text-ink underline decoration-rule-strong underline-offset-2">
                    {diagnostic.file}:{diagnostic.line}
                    {diagnostic.column > 0 ? `:${diagnostic.column}` : ""}
                  </span>
                  <span className="min-w-0 truncate text-soft">{diagnostic.message}</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <pre
          ref={outputRef}
          onScroll={(event) => {
            const element = event.currentTarget;
            following.current = element.scrollTop + element.clientHeight >= element.scrollHeight - 24;
          }}
          className="min-h-0 flex-1 overflow-auto px-5 py-3 font-[family-name:var(--font-mono)] text-[13.5px] leading-[1.6] break-words whitespace-pre-wrap select-text"
        >
          {chunks.length === 0 && !running ? (
            <span className="text-muted">{runLabel} builds and runs the file in the editor or the project chosen next to the button. {buildBinding ? `Build: ${buildBinding}.` : ""}</span>
          ) : (
            chunks.map((chunk, index) => (
              <span key={index} className={streamClass[chunk.stream]}>
                {chunk.text}
              </span>
            ))
          )}
        </pre>

        <form
          className="flex items-center gap-3 border-t border-rule px-5 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <span aria-hidden="true" className="text-[13px] text-muted">
            ›
          </span>
          <input
            ref={inputRef}
            aria-label="Input for the program"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              // Ctrl+D (Ctrl+Z on Windows terminals) ends the input, like in a terminal.
              if (event.ctrlKey && (event.key === "d" || event.key === "z")) {
                event.preventDefault();
                void closeInput();
              }
            }}
            disabled={!running}
            placeholder={running ? "Input for the program · Enter sends a line · Ctrl+D ends input" : "The program is not running"}
            className="min-w-0 flex-1 bg-transparent font-[family-name:var(--font-mono)] text-[13.5px] text-ink outline-none placeholder:text-faint disabled:opacity-60"
          />
          <button type="button" disabled={!running} className="label !text-[11px] hover:!text-ink disabled:opacity-40" onClick={() => void closeInput()}>
            End input
          </button>
        </form>
          </>
        )}
      </section>
    </>
  );
}
