import { useEffect } from "react";
import { useStore } from "../store";
import { useRunStore } from "../runStore";

/** What to run, and the Build, Run and Stop buttons. Sits at the right end of the tab strip. */
export function RunToolbar() {
  const detection = useStore((state) => state.detection);
  const activeFilePath = useStore((state) => state.activeFilePath);
  const projectRoot = useStore((state) => state.projectRoot);
  const running = useRunStore((state) => state.running);
  const targets = useRunStore((state) => state.targets);
  const choice = useRunStore((state) => state.choice);
  const outputOpen = useRunStore((state) => state.outputOpen);
  const { options, activeOption, choose, start, stop, loadTargets, setOutputOpen } = useRunStore.getState();

  // CMake targets known from an earlier build show up in the selector right away.
  useEffect(() => {
    void loadTargets();
  }, [projectRoot, detection, loadTargets]);

  // Recomputed whenever what they depend on changes (the subscriptions above).
  void targets;
  void choice;
  void activeFilePath;
  const all = options();
  const active = activeOption();

  return (
    <div className="ml-auto flex shrink-0 items-center gap-2 px-4 py-2">
      <select
        aria-label="What to run"
        value={active?.key ?? ""}
        onChange={(event) => choose(event.target.value)}
        disabled={all.length === 0}
        className="h-9 max-w-64 rounded-[3px] border border-rule bg-raised px-2 text-[12.5px] text-ink outline-none focus:border-ink disabled:opacity-50"
      >
        {all.length === 0 && <option value="">Nothing to run</option>}
        {all.map((option) => (
          <option key={option.key} value={option.key}>
            {option.label}
          </option>
        ))}
      </select>
      <button
        title="Build (Ctrl+Shift+B)"
        disabled={running || !active}
        onClick={() => void start(true)}
        className="h-9 rounded-[3px] border border-ink px-3 text-[12px] font-medium text-ink transition hover:bg-ink hover:text-paper disabled:border-rule disabled:text-faint disabled:hover:bg-transparent"
      >
        Build
      </button>
      {running ? (
        <button title="Stop (Shift+F5)" onClick={() => void stop()} className="flex h-9 items-center gap-2 rounded-[3px] bg-signal px-3 text-[12px] font-medium text-paper hover:opacity-90">
          <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10">
            <rect width="10" height="10" fill="currentColor" />
          </svg>
          Stop
        </button>
      ) : (
        <button
          title="Build and run (F5)"
          disabled={!active}
          onClick={() => void start(false)}
          className="flex h-9 items-center gap-2 rounded-[3px] bg-ink px-3 text-[12px] font-medium text-paper hover:bg-soft disabled:bg-rule disabled:text-faint"
        >
          <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10">
            <path d="M1 0.5l8 4.5-8 4.5z" fill="currentColor" />
          </svg>
          Run
        </button>
      )}
      <button
        aria-label={outputOpen ? "Hide the output panel" : "Show the output panel"}
        aria-pressed={outputOpen}
        title="Output panel"
        onClick={() => setOutputOpen(!outputOpen)}
        className={`flex h-9 w-9 items-center justify-center rounded-[3px] border transition ${outputOpen ? "border-ink text-ink" : "border-rule text-muted hover:border-ink hover:text-ink"}`}
      >
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="3" y="4" width="18" height="16" rx="1.5" />
          <path d="M3 14h18" />
        </svg>
      </button>
    </div>
  );
}
