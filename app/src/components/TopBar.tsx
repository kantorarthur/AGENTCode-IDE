import { formatUsd } from "../lib/models";
import { useStore } from "../store";
import { Glyph } from "./ui";
import { LanguageServers } from "./LanguageServers";
import { ownTitleBar, WindowControls } from "./WindowControls";

/** The mark: two triangles of struts and cables, drawn like the agent pipeline diagram. */
export function Logo() {
  return (
    <svg aria-hidden="true" width="44" height="44" viewBox="0 0 44 44" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M22 4L6 40M22 4l16 36M6 40l22-14M38 40L16 26M16 26h12" />
      <circle cx="22" cy="4" r="2" fill="currentColor" />
      <circle cx="6" cy="40" r="2" fill="currentColor" />
      <circle cx="38" cy="40" r="2" fill="currentColor" />
    </svg>
  );
}

export function TopBar() {
  const projectRoot = useStore((state) => state.projectRoot);
  const detection = useStore((state) => state.detection);
  const tabs = useStore((state) => state.tabs);
  const setSettingsOpen = useStore((state) => state.setSettingsOpen);
  const theme = useStore((state) => state.theme);
  const setThemePreference = useStore((state) => state.setThemePreference);
  const nextTheme = theme === "dark" ? "light" : "dark";

  const spend = tabs.reduce((total, tab) => total + (tab.costUsd ?? 0), 0);

  return (
    // The top bar is the window's title bar: drag it to move the window, double-click to maximize.
    // Only the elements marked data-tauri-drag-region drag; buttons stay buttons.
    <header data-tauri-drag-region className={`relative flex flex-wrap items-center gap-x-8 gap-y-3 border-b border-rule py-4 pl-6 select-none ${ownTitleBar ? "pr-[162px]" : "pr-6"}`}>
      <div data-tauri-drag-region className="flex items-center gap-4">
        <span data-tauri-drag-region className="flex [&>svg]:pointer-events-none">
          <Logo />
        </span>
        <div data-tauri-drag-region className="flex flex-col gap-1">
          <span data-tauri-drag-region className="display text-[24px] leading-none font-medium tracking-[0.18em]">
            Agentic IDE
          </span>
          <span data-tauri-drag-region className="label !text-[10px] !tracking-[0.16em]">
            Agents in balance
          </span>
        </div>
      </div>

      <div data-tauri-drag-region className="flex-1 self-stretch" />

      {projectRoot && detection && (
        <span className="label flex items-center gap-2" title={detection.languages.map((language) => `${language.name}${language.directory ? ` in ${language.directory}/` : ""}${language.variant ? ` (${language.variant})` : ""}`).join("\n") || "No language profile matched this project"}>
          {detection.languages.length === 0
            ? "No profile"
            : detection.languages.map((language, index) => (
                <span key={`${language.id}:${language.directory}`} className="flex items-center gap-2">
                  {index > 0 && <span aria-hidden="true" className="text-faint">/</span>}
                  <span className="!text-ink">{language.version || language.name}</span>
                </span>
              ))}
        </span>
      )}
      {projectRoot && <LanguageServers />}
      <span className="label flex items-baseline gap-2">
        Session <span className="readout text-[15px] tracking-normal">{formatUsd(spend)}</span>
      </span>
      <button
        aria-label={`Switch to ${nextTheme} mode`}
        title={`Switch to ${nextTheme} mode`}
        onClick={() => setThemePreference(nextTheme)}
        className="flex h-11 w-11 items-center justify-center rounded-[3px] border border-rule text-ink transition hover:border-ink"
      >
        {theme === "dark" ? (
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
          </svg>
        ) : (
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
            <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
          </svg>
        )}
      </button>
      <button
        className="chamfer flex h-11 items-center gap-5 bg-ink pr-4 pl-5 font-[family-name:var(--font-display)] text-[12px] font-medium tracking-[0.14em] text-paper uppercase [font-stretch:75%] hover:bg-soft"
        onClick={() => setSettingsOpen(true)}
      >
        Settings
        <Glyph className="!w-12" />
      </button>
      <WindowControls />
    </header>
  );
}
