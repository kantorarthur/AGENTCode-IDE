import { useEffect } from "react";
import { useStore } from "../store";
import { useRunStore } from "../runStore";
import { Icon } from "./icons";
import { useShortcutLabel } from "../lib/shortcuts";

/** What to run, and the Build, Run, Stop and output-panel buttons, in the title bar. */
export function RunToolbar() {
  const buildLabel = useShortcutLabel("run.build", "Build");
  const runLabel = useShortcutLabel("run.start", "Build and run");
  const stopLabel = useShortcutLabel("run.stop", "Stop");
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
    <div className="flex shrink-0 items-center gap-1.5">
      <label className="relative flex h-8 items-center rounded-[6px] text-ink transition hover:bg-raised" title="What Build and Run use">
        <Icon name="filter" size={16} className="pointer-events-none absolute left-2.5 text-soft" />
        <select
          aria-label="What to run"
          value={active?.key ?? ""}
          onChange={(event) => choose(event.target.value)}
          disabled={all.length === 0}
          className="h-8 max-w-44 cursor-pointer min-[1500px]:max-w-60 appearance-none truncate bg-transparent pr-7 pl-[34px] text-[14.5px] text-ink outline-none disabled:cursor-default disabled:text-faint"
        >
          {all.length === 0 && <option value="">Nothing to run</option>}
          {all.map((option) => (
            <option key={option.key} value={option.key}>
              {option.label}
            </option>
          ))}
        </select>
        <Icon name="caret" size={11} className="pointer-events-none absolute right-2.5 text-faint" strokeWidth={2} />
      </label>
      <button aria-label="Build" title={buildLabel} disabled={running || !active} onClick={() => void start(true)} className="icon-button">
        <Icon name="hammer" />
      </button>
      <button aria-label="Run" title={runLabel} disabled={running || !active} onClick={() => void start(false)} className="icon-button !text-ok">
        <Icon name="play" />
      </button>
      <button aria-label="Stop" title={stopLabel} disabled={!running} onClick={() => void stop()} className={`icon-button ${running ? "!text-signal" : ""}`}>
        <Icon name={running ? "stopFilled" : "stop"} />
      </button>
      <button
        aria-label={outputOpen ? "Hide the output panel" : "Show the output panel"}
        aria-pressed={outputOpen}
        title="Output panel"
        onClick={() => setOutputOpen(!outputOpen)}
        className="icon-button"
      >
        <Icon name="panelBottom" />
      </button>
    </div>
  );
}
