import { useEffect, useState } from "react";
import { api, errorText, type ProfileSummary } from "../lib/api";
import { useStore } from "../store";
import { OutlineButton, PrimaryButton, SectionLabel } from "./ui";

const inputClass =
  "h-10 rounded-[4px] border border-rule bg-paper/60 px-3 text-[14px] text-ink outline-none placeholder:text-faint focus:border-ink";

/** Opens the tool's installer in a terminal window (or its download page), or downloads it. */
function InstallButton({ tool }: { tool: string }) {
  const [state, setState] = useState<"idle" | "busy" | "opened" | "installed">("idle");
  const setAlert = useStore((state) => state.setAlert);
  const loadToolchain = useStore((state) => state.loadToolchain);
  if (state === "busy") {
    return <span className="shrink-0 text-[12px] text-muted">Installing…</span>;
  }
  if (state === "installed") {
    return <span className="shrink-0 text-[12px] text-muted">Installed</span>;
  }
  if (state === "opened") {
    return <span className="shrink-0 text-[12px] text-muted">Opened · Check again when done</span>;
  }
  return (
    <button
      className="label shrink-0 !text-[11px] !text-signal hover:underline"
      title="Runs the install command in a terminal window, where you answer its questions; some tools Agentic IDE downloads itself"
      onClick={() => {
        setState("busy");
        void api
          .installTool(tool)
          .then((outcome) => {
            setState(outcome === "installed" ? "installed" : "opened");
            if (outcome === "installed") {
              void loadToolchain();
            }
          })
          .catch((error: unknown) => {
            setState("idle");
            setAlert(errorText(error));
          });
      }}
    >
      Install…
    </button>
  );
}

/** What the detected languages need on this machine, with install hints for what is missing. */
function ToolchainSection() {
  const projectRoot = useStore((state) => state.projectRoot);
  const toolchain = useStore((state) => state.toolchain);
  const loading = useStore((state) => state.toolchainLoading);
  const loadToolchain = useStore((state) => state.loadToolchain);
  const detection = useStore((state) => state.detection);

  useEffect(() => {
    if (projectRoot && toolchain === null && !loading) {
      void loadToolchain();
    }
  }, [projectRoot, toolchain, loading, loadToolchain]);

  const missing = toolchain?.filter((tool) => !tool.found && !tool.optional).length ?? 0;
  return (
    <section className="flex flex-col gap-3 border-b border-rule px-6 py-5">
      <SectionLabel
        tone="ink"
        right={
          projectRoot && (
            <button className="label !text-[11px] hover:!text-signal" disabled={loading} onClick={() => void loadToolchain()}>
              {loading ? "Checking…" : "Check again"}
            </button>
          )
        }
      >
        Toolchain
      </SectionLabel>
      {!projectRoot ? (
        <p className="text-[13px] leading-[1.7] text-muted">Open a project to see which tools its languages need.</p>
      ) : (
        <>
          <p className="text-[13px] leading-[1.7] text-muted">
            {detection && detection.languages.length > 0
              ? `${detection.languages.map((language) => `${language.version || language.name}${language.from_files_only ? " (no build file)" : ""}`).join(", ")}. `
              : "No language profile matched this project. "}
            {missing > 0 ? `${missing} required tool${missing === 1 ? " is" : "s are"} missing: verification cannot run those steps.` : "Verification runs with the tools below."}
          </p>
          <div className="flex flex-col">
            {(toolchain ?? []).map((tool) => (
              <div key={tool.tool} className="flex items-baseline gap-3 border-t border-rule py-2" title={`Used by ${tool.neededBy.join(", ")}${tool.path ? `\n${tool.path}` : ""}`}>
                <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 self-center rounded-full ${tool.found ? "bg-ink" : tool.optional ? "bg-rule-strong" : "bg-signal-line"}`} />
                <span className="w-28 shrink-0 font-[family-name:var(--font-mono)] text-[13.5px] text-ink">{tool.tool}</span>
                {tool.found ? (
                  <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{tool.version ?? "installed"}</span>
                ) : (
                  <>
                    <span className={`min-w-0 flex-1 text-[13px] leading-relaxed select-text ${tool.optional ? "text-muted" : "text-signal"}`}>
                      {tool.optional ? "Optional · " : ""}
                      {tool.hint}
                    </span>
                    {tool.installable && <InstallButton tool={tool.tool} />}
                  </>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

/** Each language's profile: which compiler, build and run commands and language server it uses. */
function ProfilesSection() {
  const detection = useStore((state) => state.detection);
  const profilesDir = useStore((state) => state.profilesDir);
  const openProfile = useStore((state) => state.openProfile);
  const resetProfile = useStore((state) => state.resetProfile);
  const notice = useStore((state) => state.notice);
  const [profiles, setProfiles] = useState<ProfileSummary[] | null>(null);

  // Read again after a save or reset (each one posts a notice).
  useEffect(() => {
    api
      .profilesList()
      .then((list) => setProfiles(list.profiles))
      .catch(() => setProfiles([]));
  }, [notice]);

  const detected = new Set((detection?.languages ?? []).map((language) => language.id));
  const sorted = [...(profiles ?? [])].sort((first, second) => Number(detected.has(second.id)) - Number(detected.has(first.id)) || first.name.localeCompare(second.name));

  return (
    <section className="flex flex-col gap-3 border-b border-rule px-6 py-5">
      <SectionLabel tone="ink">Language profiles</SectionLabel>
      <p className="text-[13px] leading-[1.7] text-muted">
        Where the IDE looks for each language's compiler, its Build and Run commands, verification steps and language server. Edit opens the profile in the
        editor; saving keeps your copy in <span className="font-[family-name:var(--font-mono)] break-all text-soft select-text">{profilesDir}</span>, used instead of the
        built-in one. See docs/profiles.md.
      </p>
      <div className="flex flex-col">
        {sorted.map((profile) => (
          <div key={profile.id} className="flex items-center gap-3 border-t border-rule py-2">
            <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${detected.has(profile.id) ? "bg-ink" : "bg-rule-strong"}`} />
            <span className="w-44 shrink-0 truncate text-[14px] text-ink">{profile.name}</span>
            <span className="min-w-0 flex-1 truncate text-[13px] text-muted">
              {profile.custom ? "Your copy" : "Built-in"}
              {detected.has(profile.id) ? " · in this project" : ""}
            </span>
            <button className="label shrink-0 !text-[11px] !text-signal hover:underline" onClick={() => void openProfile(profile.id)}>
              Edit
            </button>
            {profile.custom && (
              <button
                className="label shrink-0 !text-[11px] hover:!text-ink"
                title="Delete your copy and use the built-in profile again"
                onClick={() => window.confirm(`Go back to the built-in ${profile.name} profile? Your copy is deleted.`) && void resetProfile(profile.id)}
              >
                Reset
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export function SettingsDialog() {
  const open = useStore((state) => state.settingsOpen);
  const apiKeySet = useStore((state) => state.apiKeySet);
  const settings = useStore((state) => state.settings);
  const setSettingsOpen = useStore((state) => state.setSettingsOpen);
  const saveApiKey = useStore((state) => state.saveApiKey);
  const removeApiKey = useStore((state) => state.removeApiKey);
  const setCliPath = useStore((state) => state.setCliPath);
  const setCodexPath = useStore((state) => state.setCodexPath);
  const chatgpt = useStore((state) => state.chatgpt);
  const chatgptBusy = useStore((state) => state.chatgptBusy);
  const signInChatGPT = useStore((state) => state.signInChatGPT);
  const signOutChatGPT = useStore((state) => state.signOutChatGPT);
  const themePreference = useStore((state) => state.settings.theme);
  const setThemePreference = useStore((state) => state.setThemePreference);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return null;
  }

  const save = async () => {
    try {
      await saveApiKey(key);
      setKey("");
      setError(null);
    } catch (problem) {
      setError(errorText(problem));
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-6" onClick={() => setSettingsOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="panel flex max-h-[90vh] w-[560px] flex-col overflow-y-auto !bg-raised shadow-[0_20px_60px_rgba(0,0,0,0.25)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-rule px-6 py-5">
          <h2 id="settings-title" className="display text-[22px] font-medium tracking-[0.12em]">
            Settings
          </h2>
          <button className="label hover:!text-signal" onClick={() => setSettingsOpen(false)}>
            Close
          </button>
        </div>

        <section className="flex flex-col gap-3 border-b border-rule px-6 py-5">
          <SectionLabel tone="ink">Appearance</SectionLabel>
          <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 overflow-hidden rounded-[4px] border border-rule">
            {(["system", "light", "dark"] as const).map((option, index) => {
              const selected = themePreference === option;
              return (
                <button
                  key={option}
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setThemePreference(option)}
                  className={`label h-10 !text-[11.5px] transition ${index > 0 ? "border-l border-rule" : ""} ${selected ? "bg-ink !text-paper" : "hover:bg-paper/60"}`}
                >
                  {option === "system" ? "System" : option === "light" ? "Paper" : "Graphite"}
                </button>
              );
            })}
          </div>
        </section>

        <ToolchainSection />
        <ProfilesSection />

        <section className="flex flex-col gap-3 border-b border-rule px-6 py-5">
          <SectionLabel right={<span className={`label !text-[11px] ${apiKeySet ? "!text-ink" : "!text-muted"}`}>{apiKeySet ? "Connected" : "Not set"}</span>}>
            <label htmlFor="api-key">Anthropic · API key</label>
          </SectionLabel>
          <p className="text-[13px] leading-[1.7] text-muted">
            Stored in your operating system's credential store, never in a file. Max, Ultra and Team plans include monthly API credits: create the key in
            the Console organization linked to your plan.
          </p>
          <div className="flex gap-2">
            <input
              id="api-key"
              type="password"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder={apiKeySet ? "Paste a new key to replace the saved one" : "sk-ant-..."}
              autoComplete="off"
              className={`${inputClass} flex-1`}
            />
            <OutlineButton disabled={!key.trim()} onClick={() => void save()}>
              Save
            </OutlineButton>
          </div>
          {apiKeySet && (
            <button className="label self-start !text-[11px] !text-signal hover:underline" onClick={() => void removeApiKey()}>
              Remove saved key
            </button>
          )}
          {error && <p className="text-[13px] text-signal">{error}</p>}
          <input aria-label="Claude agent CLI path" value={settings.cliPath} onChange={(event) => setCliPath(event.target.value)} placeholder="claude CLI path (empty: use PATH)" className={inputClass} />
        </section>

        <section className="flex flex-col gap-3 px-6 py-5">
          <SectionLabel right={<span className={`label !text-[11px] ${chatgpt.planUsage ? "!text-ink" : "!text-muted"}`}>{chatgpt.connected ? "Connected" : "Not connected"}</span>}>
            ChatGPT · plan
          </SectionLabel>
          <p className="text-[13px] leading-[1.7] text-muted">
            Run agents on your ChatGPT Go, Plus, Pro or Business plan. Sign-in opens your browser; usage comes from your plan's Codex allowance. Needs the
            Codex CLI: npm install -g @openai/codex.
          </p>
          {chatgpt.connected ? (
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex-1 text-[14px] text-soft">
                {chatgpt.email ?? "Signed in"}
                {!chatgpt.planUsage && <span className="text-signal"> · plan usage not allowed</span>}
              </span>
              {!chatgpt.planUsage && (
                <OutlineButton disabled={chatgptBusy} onClick={() => void signInChatGPT()}>
                  Allow plan usage
                </OutlineButton>
              )}
              <OutlineButton className="!border-signal !text-signal hover:!bg-signal hover:!text-paper" onClick={() => void signOutChatGPT()}>
                Sign out
              </OutlineButton>
            </div>
          ) : (
            <PrimaryButton disabled={chatgptBusy} onClick={() => void signInChatGPT()}>
              {chatgptBusy ? "Waiting for the browser…" : "Sign in with ChatGPT"}
            </PrimaryButton>
          )}
          <input aria-label="Codex CLI path" value={settings.codexPath} onChange={(event) => setCodexPath(event.target.value)} placeholder="codex CLI path (empty: use PATH)" className={inputClass} />
        </section>
      </div>
    </div>
  );
}
