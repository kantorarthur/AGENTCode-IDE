import { useEffect, useId, useState } from "react";
import { api } from "../lib/api";
import { formatUsd } from "../lib/models";
import { chooseProject } from "../lib/project";
import { useStore } from "../store";
import { useUiStore } from "../uiStore";
import { isBusy } from "./agentStatus";
import { Icon } from "./icons";
import { useInlineStore } from "../lib/inline";
import { useShortcutLabel } from "../lib/shortcuts";
import { LanguageServers } from "./LanguageServers";
import { folderName, ProjectMenuItems } from "./ProjectMenu";
import { RunToolbar } from "./RunToolbar";
import { BranchMenu } from "./BranchMenu";
import { useWaitingPulls } from "./PullRequests";
import { Dropdown, ProjectBadge } from "./ui";
import { ownTitleBar, WindowControls } from "./WindowControls";

/** The mark: a terminal prompt folded from two red bands, with a cursor. The full-size app icon
 *  is src-tauri/icons/icon.svg. */
export function Logo({ size = 24 }: { size?: number }) {
  // useId has characters that do not work inside url(#…).
  const id = `logo${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="123 110 784 784">
      <defs>
        <linearGradient id={`${id}u`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#8e1a0f" />
          <stop offset="1" stopColor="#d0301c" />
        </linearGradient>
        <linearGradient id={`${id}d`} x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#ff6a45" />
          <stop offset="1" stopColor="#e5321d" />
        </linearGradient>
        <linearGradient id={`${id}c`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#ffa064" />
          <stop offset="1" stopColor="#ff7a3d" />
        </linearGradient>
        <filter id={`${id}s`} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="22" />
        </filter>
        <clipPath id={`${id}k`}>
          <polygon points="170,110 690,470 552.8,565 170,300" />
        </clipPath>
      </defs>
      <polygon points="170,110 690,470 552.8,565 170,300" fill={`url(#${id}u)`} />
      {/* The lower band folds over the upper one: its shadow falls on it. */}
      <g clipPath={`url(#${id}k)`}>
        <polygon points="164,810 684,450 546.8,355 164,620" fill="#2a0603" opacity={0.75} filter={`url(#${id}s)`} />
      </g>
      <polygon points="170,830 690,470 552.8,375 170,640" fill={`url(#${id}d)`} />
      <rect x="560" y="770" width="300" height="124" rx="16" fill={`url(#${id}c)`} />
    </svg>
  );
}

const chip = "flex h-8 shrink-0 items-center gap-2 rounded-[6px] px-2.5 text-[14.5px] whitespace-nowrap text-ink transition hover:bg-raised";

/** The project's git branch; read again when the window gets focus, since it changes outside the app. */
export function useBranch(projectRoot: string | null): string | null {
  const [branch, setBranch] = useState<string | null>(null);
  // Read again after a switch from the branch menu.
  const version = useStore((state) => state.branchVersion);
  useEffect(() => {
    if (!projectRoot) {
      setBranch(null);
      return;
    }
    let current = true;
    const read = () =>
      void api
        .gitBranch(projectRoot)
        .then((name) => current && setBranch(name))
        .catch(() => current && setBranch(null));
    read();
    window.addEventListener("focus", read);
    return () => {
      current = false;
      window.removeEventListener("focus", read);
    };
  }, [projectRoot, version]);
  return branch;
}

/** Opens Tasks and pull requests; the number is how many pull requests wait. */
function PullsButton() {
  const pulls = useUiStore((state) => state.pulls);
  const setPulls = useUiStore((state) => state.setPulls);
  const { count: waiting, problems } = useWaitingPulls();
  const open = pulls !== null;
  return (
    <button
      className={`${chip} ml-1 border ${open ? "border-ink bg-raised" : "border-rule"}`}
      aria-pressed={open}
      title={open ? "Back to the editor" : "Tasks and pull requests: what the agents changed, to review and merge"}
      onClick={() => setPulls(open ? null : { pull: null })}
    >
      <Icon name="pullRequest" size={16} />
      <span className="hidden min-[1600px]:inline">Tasks and pull requests</span>
      {waiting > 0 && (
        <span
          aria-label={problems > 0 ? `${waiting} waiting, ${problems} with problems` : `${waiting} waiting`}
          title={problems > 0 ? `A review found something wrong in ${problems === 1 ? "1 pull request" : `${problems} pull requests`}` : undefined}
          className={`rounded-full px-[7px] font-[family-name:var(--font-mono)] text-[11.5px] leading-[18px] ${problems > 0 ? "bg-signal-line text-white" : "bg-ink text-paper"}`}
        >
          {waiting}
        </span>
      )}
    </button>
  );
}

/** Opens the agent tree; the number is how many agents and helpers are working. */
function TreeButton() {
  const open = useUiStore((state) => state.agentTree);
  const setAgentTree = useUiStore((state) => state.setAgentTree);
  const working = useStore((state) => state.tabs.reduce((sum, tab) => sum + (isBusy(tab) ? 1 : 0) + tab.helpers.filter((helper) => helper.status === "running").length, 0));
  const label = useShortcutLabel("agents.tree", "Agent tree: what every agent and its helpers are doing");
  return (
    <button className={`${chip} border ${open ? "border-ink bg-raised" : "border-rule"}`} aria-pressed={open} title={open ? "Back to the editor" : label} onClick={() => setAgentTree(!open)}>
      <Icon name="tree" size={16} />
      <span className="hidden min-[1600px]:inline">Agent tree</span>
      {working > 0 && (
        <span aria-label={`${working} working`} className="flex items-center gap-1.5 font-[family-name:var(--font-mono)] text-[12.5px]">
          <span className="spinner !h-[11px] !w-[11px] !border-[1.5px]" />
          {working}
        </span>
      )}
    </button>
  );
}

export function TopBar() {
  const openLabel = useShortcutLabel("project.open", "Open a folder");
  const goToFileLabel = useShortcutLabel("file.quickOpen", "Go to file");
  const projectRoot = useStore((state) => state.projectRoot);
  const detection = useStore((state) => state.detection);
  const tabs = useStore((state) => state.tabs);
  const setSettingsOpen = useStore((state) => state.setSettingsOpen);
  const theme = useStore((state) => state.theme);
  const setThemePreference = useStore((state) => state.setThemePreference);
  const setDeployOpen = useUiStore((state) => state.setDeployOpen);
  const setQuickOpen = useUiStore((state) => state.setQuickOpen);
  const branch = useBranch(projectRoot);
  const nextTheme = theme === "dark" ? "light" : "dark";
  const projectName = projectRoot ? folderName(projectRoot) : "";

  const spend = tabs.reduce((total, tab) => total + (tab.costUsd ?? 0), 0);
  const inlineUsd = useInlineStore((state) => state.sessionUsd);

  return (
    // The top bar is the window's title bar: drag it to move the window, double-click to maximize.
    // Only the elements marked data-tauri-drag-region drag; buttons stay buttons.
    // On macOS the system's close, minimize and zoom buttons sit over its left end (tauri.macos.conf.json).
    <header data-tauri-drag-region className={`relative flex h-[46px] shrink-0 items-center gap-1.5 text-soft select-none ${ownTitleBar ? "pr-[146px] pl-3.5" : "pr-1.5 pl-[84px]"}`}>
      <div data-tauri-drag-region className="mr-2.5 flex shrink-0 items-center gap-2.5 text-ink [&>svg]:pointer-events-none">
        <Logo />
        <span data-tauri-drag-region className="display text-[15px] leading-none font-semibold tracking-[0.22em] whitespace-nowrap">
          AGENT<span className="text-signal normal-case">Code</span>
        </span>
      </div>

      {projectRoot ? (
        <Dropdown
          width={340}
          trigger={({ open, toggle }) => (
            <button className={`${chip} ${open ? "bg-raised" : ""}`} onClick={toggle} title={`${projectRoot}\nSwitch project`} aria-haspopup="menu" aria-expanded={open}>
              <ProjectBadge name={projectName} />
              <span className="max-w-56 truncate">{projectName}</span>
              <Icon name="caret" size={11} strokeWidth={2} className="text-faint" />
            </button>
          )}
        >
          {(close) => <ProjectMenuItems close={close} />}
        </Dropdown>
      ) : (
        <button className={chip} onClick={() => void chooseProject()} title={openLabel}>
          <Icon name="folder" size={16} />
          Open project…
        </button>
      )}
      {branch && projectRoot && <BranchMenu projectRoot={projectRoot} branch={branch} />}

      {projectRoot && <PullsButton />}
      {projectRoot && <TreeButton />}

      <div data-tauri-drag-region className="min-w-4 flex-1 self-stretch" />

      {projectRoot && detection && (
        <span
          className="mr-1 hidden items-center gap-2 font-[family-name:var(--font-mono)] text-[13.5px] whitespace-nowrap text-ink min-[2000px]:flex"
          title={detection.languages.map((language) => `${language.name}${language.directory ? ` in ${language.directory}/` : ""}${language.variant ? ` (${language.variant})` : ""}`).join("\n") || "No language profile matched this project"}
        >
          {detection.languages.length === 0
            ? "No profile"
            : detection.languages.map((language, index) => (
                <span key={`${language.id}:${language.directory}`} className="flex items-center gap-2">
                  {index > 0 && <span aria-hidden="true" className="text-faint">/</span>}
                  {language.version || language.name}
                </span>
              ))}
        </span>
      )}
      {projectRoot && <LanguageServers />}
      {projectRoot && (
        <>
          <span className="vertical-rule" />
          <RunToolbar />
        </>
      )}
      <span className="vertical-rule" />
      <span className="label hidden shrink-0 !text-[11px] !text-soft min-[1400px]:inline">Session</span>
      <span className="readout shrink-0 text-[14px] font-medium" title={inlineUsd > 0 ? `Agents ${formatUsd(spend)} · inline suggestions ${formatUsd(inlineUsd)}` : undefined}>
        {formatUsd(spend + inlineUsd)}
      </span>
      {inlineUsd > 0 && <span className="hidden shrink-0 text-[12.5px] text-faint min-[2000px]:inline">· inline {formatUsd(inlineUsd)}</span>}
      <span className="vertical-rule" />
      <button
        aria-label="Deploy agent"
        className={`${chip} disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent`}
        disabled={!projectRoot}
        title={projectRoot ? "Deploy a new agent on this project" : "Open a project first"}
        onClick={() => setDeployOpen(true)}
      >
        <Icon name="plus" size={16} />
        <span className="hidden min-[1700px]:inline">Deploy agent</span>
      </button>
      <button aria-label="Go to file" title={goToFileLabel} disabled={!projectRoot} onClick={() => setQuickOpen(true)} className="icon-button">
        <Icon name="search" size={17} />
      </button>
      <button aria-label={`Switch to ${nextTheme} mode`} title={`Switch to ${nextTheme} mode`} onClick={() => setThemePreference(nextTheme)} className="icon-button">
        <Icon name={theme === "dark" ? "sun" : "moon"} size={17} />
      </button>
      <button aria-label="Settings" title="Settings" onClick={() => setSettingsOpen(true)} className="icon-button">
        <Icon name="gear" />
      </button>
      <WindowControls />
    </header>
  );
}
