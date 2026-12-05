import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { formatUsd } from "../lib/models";
import { chooseProject } from "../lib/project";
import { useStore } from "../store";
import { useUiStore } from "../uiStore";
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

/** The mark: an A of two struts and a cable, with the red node. */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 3 4 21M12 3l8 18M7.5 13.5h9" />
      <circle cx="16.5" cy="13.5" r="1.3" fill="var(--color-signal-line)" stroke="none" />
    </svg>
  );
}

const chip = "flex h-8 shrink-0 items-center gap-2 rounded-[6px] px-2.5 text-[14.5px] whitespace-nowrap text-ink transition hover:bg-raised";

/** The project's git branch; read again when the window gets focus, since it changes outside the app. */
function useBranch(projectRoot: string | null): string | null {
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
    <header data-tauri-drag-region className={`relative flex h-[46px] shrink-0 items-center gap-1.5 pl-3.5 text-soft select-none ${ownTitleBar ? "pr-[146px]" : "pr-1.5"}`}>
      <div data-tauri-drag-region className="mr-2.5 flex shrink-0 items-center gap-2.5 text-ink [&>svg]:pointer-events-none">
        <Logo />
        <span data-tauri-drag-region className="display text-[15px] leading-none font-semibold tracking-[0.22em] whitespace-nowrap">
          Agentic IDE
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
