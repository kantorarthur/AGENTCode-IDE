import { useState } from "react";
import { chooseProject, forgetProject, recentProjects } from "../lib/project";
import { useStore } from "../store";
import { SectionLabel } from "./ui";
import { useBinding } from "../lib/shortcuts";

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function Action({ label, detail, shortcut, onClick, primary = false }: { label: string; detail: string; shortcut?: string; onClick: () => void; primary?: boolean }) {
  return (
    <button
      onClick={onClick}
      className={`group flex w-full items-center gap-4 rounded-[3px] border px-4 py-3 text-left transition ${
        primary ? "border-ink bg-ink text-paper hover:bg-soft" : "border-rule bg-raised/60 text-ink hover:border-ink"
      }`}
    >
      <span aria-hidden="true" className="flex items-center">
        <span className={`h-px w-4 ${primary ? "bg-signal-line" : "bg-rule-strong group-hover:bg-signal-line"}`} />
        <span className={`h-1.5 w-1.5 rounded-full ${primary ? "bg-signal-line" : "bg-rule-strong group-hover:bg-signal-line"}`} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[14px] font-medium">{label}</span>
        <span className={`text-[13px] ${primary ? "text-paper/70" : "text-muted"}`}>{detail}</span>
      </span>
      {shortcut && <span className={`label !text-[11px] ${primary ? "!text-paper/70" : "!text-muted"}`}>{shortcut}</span>}
    </button>
  );
}

/** The start page, in the editor area while no project is open. */
export function Welcome() {
  const openBinding = useBinding("project.open");
  const apiKeySet = useStore((state) => state.apiKeySet);
  const chatgpt = useStore((state) => state.chatgpt);
  const localModels = useStore((state) => state.localModels);
  const opencodeModels = useStore((state) => state.opencodeModels);
  const setSettingsOpen = useStore((state) => state.setSettingsOpen);
  const openProject = useStore((state) => state.openProject);
  const [recent, setRecent] = useState(recentProjects);

  const providers = [
    { name: "Open source", mode: "Own server", ready: localModels.length > 0 },
    { name: "OpenCode", mode: "Your keys", ready: opencodeModels.length > 0 },
    { name: "Anthropic", mode: "API key", ready: apiKeySet },
    { name: "ChatGPT", mode: "Plan", ready: chatgpt.planUsage },
  ];

  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[980px] flex-col gap-10 px-12 py-14">
        <div className="flex flex-col gap-4">
          <SectionLabel>AGENTCode · start</SectionLabel>
          <h1 className="display text-[clamp(56px,6vw,104px)] leading-[0.94] font-medium tracking-[0.01em]">Welcome.</h1>
          <p className="max-w-[560px] text-[14px] leading-[1.9] text-soft">
            Open a project to edit, build and run it, and deploy agents that work on it in their own copy. Their changes are built and tested before you
            accept them.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-10 lg:grid-cols-2">
          <section className="flex flex-col gap-3">
            <SectionLabel tone="ink">Start</SectionLabel>
            <Action primary label="Open project…" detail="A folder on this computer, any language" shortcut={openBinding} onClick={() => void chooseProject()} />
            <Action label="Connect agents" detail="Open-source models, an Anthropic API key or your ChatGPT plan" onClick={() => setSettingsOpen(true, "agents")} />
            <Action label="Toolchain and language profiles" detail="Compilers, Build and Run commands, language servers" onClick={() => setSettingsOpen(true, "toolchain")} />

            <div className="flex flex-col gap-2 pt-4">
              <SectionLabel tone="ink">Agents</SectionLabel>
              {providers.map((provider) => (
                <div key={provider.name} className="flex items-baseline gap-3 border-t border-rule pt-2">
                  <span className="w-28 text-[14px] font-medium text-ink">{provider.name}</span>
                  <span className="label w-20 !text-[11px] !text-muted">{provider.mode}</span>
                  <span className={`label !text-[11px] ${provider.ready ? "!text-ink" : "!text-signal"}`}>{provider.ready ? "● Ready" : "○ Not connected"}</span>
                </div>
              ))}
            </div>
          </section>

          <section className="flex flex-col gap-3">
            <SectionLabel tone="ink">Recent</SectionLabel>
            {recent.length === 0 ? (
              <p className="text-[13.5px] leading-[1.7] text-muted">Projects you open appear here.</p>
            ) : (
              <ul className="flex flex-col">
                {recent.map((path) => (
                  <li key={path} className="group flex items-center gap-2 border-t border-rule first:border-t-0">
                    <button onClick={() => void openProject(path)} className="flex min-w-0 flex-1 flex-col gap-0.5 py-2.5 text-left" title={path}>
                      <span className="truncate text-[14px] font-medium text-ink group-hover:text-signal">{folderName(path)}</span>
                      <span className="truncate font-[family-name:var(--font-mono)] text-[12.5px] text-muted">{path}</span>
                    </button>
                    <button
                      aria-label={`Remove ${folderName(path)} from the list`}
                      title="Remove from the list (the folder stays)"
                      onClick={() => {
                        forgetProject(path);
                        setRecent(recentProjects());
                      }}
                      className="px-2 text-muted opacity-0 transition group-hover:opacity-100 hover:text-signal focus:opacity-100"
                    >
                      <svg aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                        <path d="M6 6l12 12M18 6L6 18" />
                      </svg>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
