import { Fragment, useEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { api, errorText, type ProfileSummary, type ToolStatus, type ToolUpdate } from "../lib/api";
import { askFirst } from "../lib/confirm";
import { restartServersOf, useLspStore } from "../lib/lsp";
import { useInlineStore } from "../lib/inline";
import { formatUsd, LOCAL_SERVERS } from "../lib/models";
import { APP_VERSION, useUpdates } from "../lib/updates";
import {
  bindingFromEvent,
  bindingProblem,
  commandById,
  displayBinding,
  SHORTCUT_GROUPS,
  SHORTCUTS,
  useBinding,
  useShortcuts,
  type ShortcutCommand,
} from "../lib/shortcuts";
import type { SkillInfo } from "../lib/api";
import { useStore, type SettingsTab } from "../store";
import { SkillDialog } from "./SkillDialog";
import { OutlineButton, PrimaryButton, SectionLabel } from "./ui";

const inputClass =
  "h-10 rounded-[4px] border border-rule bg-paper/60 px-3 text-[14px] text-ink outline-none own-focus placeholder:text-faint focus:border-ink";

/** "downloading 40%", "unpacking", "installing" while AGENTCode installs a tool itself. */
function progressText(tool: string): string | null {
  const progress = useLspStore.getState().installing[tool];
  if (!progress || progress.phase === "done" || progress.phase === "failed") {
    return null;
  }
  if (progress.phase === "downloading") {
    return progress.percent != null ? `Downloading ${progress.percent}%` : "Downloading…";
  }
  return progress.phase === "unpacking" ? "Unpacking…" : "Installing…";
}

/** Documents waiting for a missing language server try again once it is installed. */
function retryLanguagesOf(tool: string) {
  const { missing, retry } = useLspStore.getState();
  for (const [language, entry] of Object.entries(missing)) {
    if (entry.tool === tool) {
      retry(language);
    }
  }
}

/** Opens the tool's installer in a terminal window (or its download page), or installs it itself. */
function InstallButton({ tool }: { tool: string }) {
  const [state, setState] = useState<"idle" | "busy" | "opened" | "installed">("idle");
  const setAlert = useStore((state) => state.setAlert);
  const loadToolchain = useStore((state) => state.loadToolchain);
  // Redraws with each progress event.
  useLspStore((state) => state.installing[tool]);
  if (state === "busy") {
    return <span className="shrink-0 text-[12px] text-muted">{progressText(tool) ?? "Installing…"}</span>;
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
      title="Language servers: AGENTCode installs them in its own folder. Other tools: the install command runs in a terminal window, where you answer its questions"
      onClick={() => {
        setState("busy");
        void api
          .installTool(tool)
          .then((outcome) => {
            setState(outcome === "installed" ? "installed" : "opened");
            if (outcome === "installed") {
              void loadToolchain();
              retryLanguagesOf(tool);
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

/** Update and Remove for a language server AGENTCode installed. */
function ManagedActions({ tool, update, onChanged }: { tool: ToolStatus; update: ToolUpdate | undefined; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const setAlert = useStore((state) => state.setAlert);
  const setNotice = useStore((state) => state.setNotice);
  useLspStore((state) => state.installing[tool.tool]);
  const name = tool.tool.replace(/-langserver$/, "");
  if (busy) {
    return <span className="shrink-0 text-[12px] text-muted">{progressText(tool.tool) ?? "Working…"}</span>;
  }
  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await action();
      await restartServersOf(tool.tool);
      setNotice(done);
    } catch (error) {
      setAlert(errorText(error));
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  return (
    <>
      {update && (
        <button
          className="label shrink-0 !text-[11px] !text-signal hover:underline"
          title={`Installs ${name} ${update.latest} in place of ${update.installed}; the running server restarts`}
          onClick={() => void run(() => api.installTool(tool.tool, update.latest), `${name} ${update.latest} is installed.`)}
        >
          Update to {update.latest}
        </button>
      )}
      <button
        className="label shrink-0 !text-[11px] hover:!text-ink"
        title="Deletes the copy AGENTCode installed"
        onClick={async () =>
          (await askFirst(`Remove ${name} ${tool.managedVersion} that AGENTCode installed? Its editor features stop until you install it again.`)) &&
          void run(() => api.removeTool(tool.tool), `${name} was removed.`)
        }
      >
        Remove
      </button>
    </>
  );
}

/** What the detected languages need on this machine, with install hints for what is missing. */
function ToolchainSection() {
  const projectRoot = useStore((state) => state.projectRoot);
  const toolchain = useStore((state) => state.toolchain);
  const loading = useStore((state) => state.toolchainLoading);
  const loadToolchain = useStore((state) => state.loadToolchain);
  const detection = useStore((state) => state.detection);

  const [updates, setUpdates] = useState<ToolUpdate[]>([]);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (projectRoot && toolchain === null && !loading) {
      void loadToolchain();
    }
  }, [projectRoot, toolchain, loading, loadToolchain]);

  const managedCount = toolchain?.filter((tool) => tool.managedVersion).length ?? 0;
  const checkUpdates = (force: boolean) => {
    setChecking(true);
    void api
      .toolUpdates(force)
      .then(setUpdates)
      .catch(() => setUpdates([]))
      .finally(() => setChecking(false));
  };
  // At most once a day the backend asks the sources; otherwise it answers from its cache.
  useEffect(() => {
    if (managedCount > 0) {
      checkUpdates(false);
    }
  }, [managedCount]);

  const missing = toolchain?.filter((tool) => !tool.found && !tool.optional).length ?? 0;
  return (
    <section className="flex flex-col gap-3 px-6 py-5">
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
            {managedCount > 0 && (
              <p className="pb-2 text-[13px] leading-[1.7] text-muted">
                Language servers installed by AGENTCode are checked for updates once a day, never installed without you.{" "}
                <button className="text-action text-[13px]" disabled={checking} onClick={() => checkUpdates(true)}>
                  {checking ? "Checking…" : "Check now"}
                </button>
              </p>
            )}
            {(toolchain ?? []).map((tool) => (
              <div key={tool.tool} className="flex items-baseline gap-3 border-t border-rule py-2" title={`Used by ${tool.neededBy.join(", ")}${tool.path ? `\n${tool.path}` : ""}`}>
                <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 self-center rounded-full ${tool.found ? "bg-ink" : tool.optional ? "bg-rule-strong" : "bg-signal-line"}`} />
                <span className="w-44 shrink-0 truncate font-[family-name:var(--font-mono)] text-[13.5px] text-ink" title={tool.tool}>
                  {tool.tool}
                </span>
                {tool.found ? (
                  <>
                    <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{tool.version ?? "installed"}</span>
                    {tool.managedVersion && (
                      <ManagedActions
                        tool={tool}
                        update={updates.find((update) => update.tool === tool.tool)}
                        onChanged={() => {
                          void loadToolchain();
                          checkUpdates(false);
                        }}
                      />
                    )}
                  </>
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
    <section className="flex flex-col gap-3 px-6 py-5">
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
                onClick={async () => (await askFirst(`Go back to the built-in ${profile.name} profile? Your copy is deleted.`)) && void resetProfile(profile.id)}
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

/** Every skill, to edit or delete; deleted built-in skills can be brought back. */
function SkillsSection() {
  const catalog = useStore((state) => state.skillCatalog);
  const builtinSkills = useStore((state) => state.builtinSkills);
  const userSkills = useStore((state) => state.userSkills);
  const tabs = useStore((state) => state.tabs);
  const deleteSkill = useStore((state) => state.deleteSkill);
  const restoreSkill = useStore((state) => state.restoreSkill);
  // A skill open in the editor; "new" adds one.
  const [viewing, setViewing] = useState<SkillInfo | "new" | null>(null);
  const isBuiltin = (id: string) => builtinSkills.some((skill) => skill.id === id);
  const deleted = builtinSkills.filter((skill) => (userSkills.hidden ?? []).includes(skill.id));

  const remove = async (skill: SkillInfo) => {
    const question = isBuiltin(skill.id)
      ? `Delete ${skill.name} everywhere? Every agent loses it and it is no longer shown. You can bring it back here.`
      : `Delete your skill ${skill.name}? Every agent loses it. This cannot be undone.`;
    if (await askFirst(question)) {
      void deleteSkill(skill.id);
    }
  };

  return (
    <section className="flex flex-col gap-3 px-6 py-5">
      <SectionLabel tone="ink" right={<button className="label ml-auto !text-[11px] !text-signal hover:underline" onClick={() => setViewing("new")}>+ Add skill</button>}>
        Skills
      </SectionLabel>
      <p className="text-[13px] leading-[1.7] text-muted">
        Rules added to an agent's instructions when it has the skill turned on. A deleted skill disappears from every agent, in every project. To take a skill
        off one agent only, use its menu on that agent's skills.
      </p>
      <div className="flex flex-col">
        {catalog.length === 0 && <p className="border-t border-rule py-2 text-[13.5px] text-muted">No skills. Add one, or bring back a built-in one below.</p>}
        {catalog.map((skill) => {
          const builtin = isBuiltin(skill.id);
          const using = tabs.filter((tab) => tab.skills.includes(skill.id)).length;
          return (
            <div key={skill.id} className="flex items-center gap-3 border-t border-rule py-2">
              <span className="flex w-52 shrink-0 flex-col">
                <span className="truncate text-[14px] text-ink">{skill.name}</span>
                <span className="truncate text-[12.5px] text-muted">
                  {builtin ? (userSkills.overrides[skill.id] ? "Built-in · edited" : "Built-in") : "Yours"}
                  {skill.only_for.length > 0 ? " · C/C++ only" : ""}
                  {using > 0 ? ` · ${using} agent${using === 1 ? "" : "s"} here` : ""}
                </span>
              </span>
              <span className="min-w-0 flex-1 truncate text-[13px] text-muted" title={skill.summary}>
                {skill.summary}
              </span>
              <button className="label shrink-0 !text-[11px] !text-signal hover:underline" onClick={() => setViewing(skill)}>
                Edit
              </button>
              <button className="label shrink-0 !text-[11px] hover:!text-signal" aria-label={`Delete ${skill.name}`} onClick={() => remove(skill)}>
                Delete
              </button>
            </div>
          );
        })}
      </div>
      {deleted.length > 0 && (
        <>
          <SectionLabel tone="ink">Deleted built-in skills</SectionLabel>
          <div className="flex flex-col">
            {deleted.map((skill) => (
              <div key={skill.id} className="flex items-center gap-3 border-t border-rule py-2">
                <span className="w-52 shrink-0 truncate text-[14px] text-muted">{skill.name}</span>
                <span className="min-w-0 flex-1 truncate text-[13px] text-faint">{skill.summary}</span>
                <button className="label shrink-0 !text-[11px] !text-signal hover:underline" onClick={() => void restoreSkill(skill.id)}>
                  Bring back
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      {viewing && <SkillDialog skill={viewing === "new" ? undefined : viewing} onClose={() => setViewing(null)} />}
    </section>
  );
}

const REPOSITORY = "https://github.com/kantorarthur/AGENTCode-IDE";

/** The version, updates, the log file for bug reports, and where the project lives. */
function AboutSection() {
  const { status, version, error, checkedAt, checkNow, install } = useUpdates();
  const [logFolder, setLogFolder] = useState<string | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const open = (url: string) => void api.openGithubPage(url).catch((reason: unknown) => setLogError(errorText(reason)));

  const updateText =
    status === "checking"
      ? "Checking…"
      : status === "latest"
        ? "You have the latest version."
        : status === "available"
          ? `AGENTCode ${version} is available.`
          : status === "downloading"
            ? `Downloading ${version}…`
            : status === "failed"
              ? (error ?? "The last check failed.")
              : "AGENTCode looks for a new version when it starts and every few hours.";

  return (
    <section className="flex flex-col gap-3 px-6 py-5">
      <SectionLabel tone="ink">AGENTCode</SectionLabel>
      <div className="flex items-baseline gap-3">
        <span className="font-[family-name:var(--font-mono)] text-[22px] font-medium text-ink">{APP_VERSION}</span>
        <span className="text-[13px] text-muted">MIT License · © 2026 Arthur Kantor</span>
      </div>

      <SectionLabel tone="ink">Updates</SectionLabel>
      <div className="flex items-center gap-4">
        <p className={`flex-1 text-[13.5px] leading-[1.6] ${status === "failed" ? "text-signal" : "text-soft"}`}>
          {updateText}
          {checkedAt && status !== "checking" && <span className="text-faint"> Checked {new Date(checkedAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}.</span>}
        </p>
        {status === "available" ? (
          <PrimaryButton className="min-w-44" onClick={() => void install()}>
            Install and restart
          </PrimaryButton>
        ) : (
          <OutlineButton disabled={status === "checking" || status === "downloading"} onClick={() => void checkNow()}>
            Check for updates
          </OutlineButton>
        )}
      </div>

      <SectionLabel tone="ink">Log file</SectionLabel>
      <div className="flex items-center gap-4">
        <p className="flex-1 text-[13.5px] leading-[1.6] text-soft">
          AGENTCode.log records what the app did and what failed, never your keys or the text of your files. Attach it when you report a bug.
          {logFolder && <span className="mt-1 block font-[family-name:var(--font-mono)] text-[12.5px] break-all text-muted select-text">{logFolder}</span>}
          {logError && <span className="mt-1 block text-signal">{logError}</span>}
        </p>
        <OutlineButton
          onClick={() =>
            void api
              .openLogFolder()
              .then((folder) => {
                setLogFolder(folder);
                setLogError(null);
              })
              .catch((reason: unknown) => setLogError(errorText(reason)))
          }
        >
          Open log folder
        </OutlineButton>
      </div>

      <SectionLabel tone="ink">Project</SectionLabel>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {[
          { label: "Source code", url: REPOSITORY },
          { label: "Report a bug", url: `${REPOSITORY}/issues/new` },
          { label: "Release notes", url: `${REPOSITORY}/releases` },
          { label: "Report a security problem", url: `${REPOSITORY}/security/advisories/new` },
        ].map((link) => (
          <button key={link.label} className="label !text-[11.5px] !text-signal hover:underline" onClick={() => open(link.url)}>
            {link.label}
          </button>
        ))}
      </div>
    </section>
  );
}

/** Theme: the same three choices as before, now on their own tab. */
function AppearanceSection() {
  const themePreference = useStore((state) => state.settings.theme);
  const setThemePreference = useStore((state) => state.setThemePreference);
  return (
    <section className="flex flex-col gap-3 px-6 py-5">
      <SectionLabel tone="ink">Theme</SectionLabel>
      <p className="text-[13px] leading-[1.7] text-muted">System follows your operating system's light or dark mode.</p>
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
  );
}

/** Anthropic API key and ChatGPT plan: what the agents run on. */
function AgentsSection() {
  const apiKeySet = useStore((state) => state.apiKeySet);
  const settings = useStore((state) => state.settings);
  const saveApiKey = useStore((state) => state.saveApiKey);
  const removeApiKey = useStore((state) => state.removeApiKey);
  const setCliPath = useStore((state) => state.setCliPath);
  const setCodexPath = useStore((state) => state.setCodexPath);
  const chatgpt = useStore((state) => state.chatgpt);
  const chatgptBusy = useStore((state) => state.chatgptBusy);
  const signInChatGPT = useStore((state) => state.signInChatGPT);
  const signOutChatGPT = useStore((state) => state.signOutChatGPT);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);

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
    <>
      <OpenSourceSection />
      <OpenCodeSection />

      <section className="flex flex-col gap-3 border-b border-rule px-6 py-5">
        <SectionLabel right={<span className={`label !text-[11px] ${apiKeySet ? "!text-ink" : "!text-muted"}`}>{apiKeySet ? "Connected" : "Not set"}</span>}>
          <label htmlFor="api-key">Anthropic · API key</label>
        </SectionLabel>
        <p className="text-[13px] leading-[1.7] text-muted">
          For Claude agents. Stored in your operating system's credential store, never in a file. Max, Ultra and Team plans include monthly API credits:
          create the key in the Console organization linked to your plan.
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
    </>
  );
}

/** Open-source models on a server the user runs: Ollama, LM Studio or any server with OpenAI's Responses API. */
function OpenSourceSection() {
  const server = useStore((state) => state.settings.localServer);
  const models = useStore((state) => state.localModels);
  const busy = useStore((state) => state.localBusy);
  const error = useStore((state) => state.localError);
  const connect = useStore((state) => state.connectLocalServer);
  const [address, setAddress] = useState(server || LOCAL_SERVERS[0]!.url);
  const connected = server !== "" && models.length > 0;

  return (
    <section className="flex flex-col gap-3 border-b border-rule px-6 py-5">
      <SectionLabel right={<span className={`label !text-[11px] ${connected ? "!text-ink" : "!text-muted"}`}>{connected ? `${models.length} model${models.length === 1 ? "" : "s"}` : server ? "Not reachable" : "Not set"}</span>}>
        <label htmlFor="local-server">Open-source models · your own server</label>
      </SectionLabel>
      <p className="text-[13px] leading-[1.7] text-muted">
        Run agents on open-source models such as Qwen, DeepSeek, gpt-oss or Llama, on your computer or a server you run: free, no account and no key, and
        your code stays with you. Start Ollama or LM Studio's server, download a model (for example: ollama pull qwen3-coder), then connect. The agents
        run through the Codex CLI (npm install -g @openai/codex), in the same sandbox as ChatGPT agents.
      </p>
      <p className="text-[13px] leading-[1.7] text-muted">
        Agents need a context of at least 32k tokens. Ollama starts models with 4k: raise Context length in Ollama's settings, or let AGENTCode
        fix it for a model the first time an agent runs out of room. In LM Studio, set Context Length when you load the model.
      </p>
      <div className="flex flex-wrap gap-2">
        {LOCAL_SERVERS.map((preset) => (
          <OutlineButton key={preset.name} className={address === preset.url ? "!border-ink" : ""} onClick={() => setAddress(preset.url)}>
            {preset.name}
          </OutlineButton>
        ))}
      </div>
      <div className="flex gap-2">
        <input
          id="local-server"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && void connect(address)}
          placeholder="http://localhost:11434/v1"
          spellCheck={false}
          className={`${inputClass} flex-1`}
        />
        <OutlineButton disabled={busy || !address.trim()} onClick={() => void connect(address)}>
          {busy ? "Connecting…" : server && server === address.trim().replace(/\/+$/, "") ? "Refresh" : "Connect"}
        </OutlineButton>
      </div>
      {connected && <p className="text-[13px] leading-[1.7] text-soft">{models.map((model) => model.label).join(" · ")}</p>}
      {server && (
        <button
          className="label self-start !text-[11px] !text-signal hover:underline"
          onClick={() => {
            setAddress(LOCAL_SERVERS[0]!.url);
            void connect("");
          }}
        >
          Forget this server
        </button>
      )}
      {error && <p className="text-[13px] text-signal">{error}</p>}
    </section>
  );
}

/** Ghost text from Claude Haiku while typing: on or off, and how much it may spend a day. */
function InlineSection() {
  const apiKeySet = useStore((state) => state.apiKeySet);
  const enabled = useInlineStore((state) => state.enabled);
  const setEnabled = useInlineStore((state) => state.setEnabled);
  const dailyLimitUsd = useInlineStore((state) => state.dailyLimitUsd);
  const setDailyLimit = useInlineStore((state) => state.setDailyLimit);
  const todayUsd = useInlineStore((state) => state.todayUsd);
  const sessionUsd = useInlineStore((state) => state.sessionUsd);
  const suggestions = useInlineStore((state) => state.suggestions);
  const lastMs = useInlineStore((state) => state.lastMs);
  const error = useInlineStore((state) => state.error);
  const [limitText, setLimitText] = useState(dailyLimitUsd.toFixed(2));
  const acceptKey = useBinding("editor.action.inlineSuggest.commit");
  const askKey = useBinding("editor.action.inlineSuggest.trigger");

  return (
    <section className="flex flex-col gap-3 border-t border-rule px-6 py-5">
      <SectionLabel right={<span className={`label !text-[11px] ${enabled ? "!text-ink" : "!text-muted"}`}>{enabled ? "On" : "Off"}</span>}>Inline suggestions</SectionLabel>
      <p className="text-[13px] leading-[1.7] text-muted">
        After a short pause in typing, Claude Haiku proposes the code that follows the cursor, in grey{acceptKey ? `; ${acceptKey} accepts it` : ""}
        {askKey ? `, ${askKey} asks for one anywhere` : ""}. It uses your Anthropic API key and costs about $0.0003 a suggestion. Files ignored by git
        and secrets such as .env or keys are never sent.
      </p>
      <div role="radiogroup" aria-label="Inline suggestions" className="grid grid-cols-2 overflow-hidden rounded-[4px] border border-rule">
        {[false, true].map((option) => (
          <button
            key={String(option)}
            role="radio"
            aria-checked={enabled === option}
            disabled={option && !apiKeySet}
            title={option && !apiKeySet ? "Add your Anthropic API key above first" : undefined}
            onClick={() => setEnabled(option)}
            className={`label h-10 !text-[11.5px] transition disabled:cursor-not-allowed disabled:opacity-40 ${option ? "border-l border-rule" : ""} ${enabled === option ? "bg-ink !text-paper" : "hover:bg-paper/60"}`}
          >
            {option ? "On" : "Off"}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <label htmlFor="inline-limit" className="text-[13.5px] text-soft">
          Daily limit
        </label>
        <span className="flex h-10 items-center rounded-[4px] border border-rule bg-paper/60 pl-3 text-[14px] text-muted focus-within:border-ink">
          $
          <input
            id="inline-limit"
            inputMode="decimal"
            value={limitText}
            onChange={(event) => setLimitText(event.target.value)}
            onBlur={() => {
              const usd = Number.parseFloat(limitText.replace(",", "."));
              setDailyLimit(Number.isFinite(usd) ? usd : dailyLimitUsd);
              setLimitText((Number.isFinite(usd) && usd >= 0 ? usd : dailyLimitUsd).toFixed(2));
            }}
            onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
            className="own-focus h-full w-20 bg-transparent px-1.5 text-ink outline-none"
          />
        </span>
        <span className="text-[13px] text-muted">
          Today {formatUsd(todayUsd)} of {formatUsd(dailyLimitUsd)}
          {todayUsd >= dailyLimitUsd ? " · stopped until tomorrow" : ""}
        </span>
      </div>
      {suggestions > 0 && (
        <p className="text-[13px] text-muted">
          This session: {suggestions} suggestion{suggestions === 1 ? "" : "s"}, {formatUsd(sessionUsd)}
          {lastMs != null ? ` · the last one took ${(lastMs / 1000).toFixed(1)} s` : ""}
        </p>
      )}
      {!apiKeySet && <p className="text-[13px] text-muted">Needs the Anthropic API key above; a ChatGPT plan cannot be used for this.</p>}
      {error && <p className="text-[13px] text-signal">{error}</p>}
    </section>
  );
}

/** A binding drawn as keys: Ctrl + Shift + B. */
function Keys({ binding }: { binding: string }) {
  const parts = displayBinding(binding).split("+");
  return (
    <span className="flex items-center gap-1">
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 && <span className="text-[11px] text-faint">+</span>}
          <kbd className="rounded-[4px] border border-rule border-b-rule-strong bg-paper px-1.5 py-px font-[family-name:var(--font-mono)] text-[12.5px] text-ink">{part}</kbd>
        </Fragment>
      ))}
    </span>
  );
}

const SCOPE_NOTE: Record<ShortcutCommand["scope"], string> = {
  app: "Anywhere in the app",
  editor: "In the code editor",
  chat: "In an agent's message box",
};

/** One command: its keys, and a button that waits for new ones. */
function ShortcutRow({ command, recording, onRecord, onStop, onAssigned }: { command: ShortcutCommand; recording: boolean; onRecord: () => void; onStop: () => void; onAssigned: (message: string) => void }) {
  const binding = useShortcuts((state) => state.overrides[command.id] ?? command.defaultBinding);
  const changed = useShortcuts((state) => command.id in state.overrides);
  const assign = useShortcuts((state) => state.assign);
  const reset = useShortcuts((state) => state.reset);
  const [held, setHeld] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!recording) {
      setHeld("");
      setProblem(null);
    }
  }, [recording]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!recording) {
      return;
    }
    // Nothing else may act on these keys: not the app's shortcuts, not the dialog.
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      onStop();
      return;
    }
    const pressed = bindingFromEvent(event.nativeEvent);
    if (!pressed) {
      // Only modifiers so far: show them while the user looks for the key.
      setHeld([event.ctrlKey || event.metaKey ? "Ctrl" : "", event.shiftKey ? "Shift" : "", event.altKey ? "Alt" : ""].filter(Boolean).join("+"));
      return;
    }
    const why = bindingProblem(pressed);
    if (why) {
      setProblem(why);
      setHeld("");
      return;
    }
    const taken = assign(command.id, pressed);
    const other = taken ? commandById(taken) : undefined;
    onAssigned(other ? `${displayBinding(pressed)} now runs “${command.label}”. “${other.label}” has no shortcut until you give it one.` : `${displayBinding(pressed)} now runs “${command.label}”.`);
    onStop();
  };

  return (
    <div className="group flex flex-col border-t border-rule py-2">
      <div className="flex min-h-9 items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[14px] text-ink">{command.label}</span>
          <span className="text-[12px] text-faint">{SCOPE_NOTE[command.scope]}</span>
        </div>
        {changed && !recording && (
          <button className="text-action shrink-0 text-[12.5px]" title={command.defaultBinding ? `Back to ${displayBinding(command.defaultBinding)}` : "Back to no shortcut"} onClick={() => reset(command.id)}>
            Reset
          </button>
        )}
        {binding && !recording && (
          <button className="text-action shrink-0 text-[12.5px] opacity-0 group-hover:opacity-100 focus-visible:opacity-100" title="Leave this command without a shortcut" onClick={() => assign(command.id, "")}>
            Remove
          </button>
        )}
        <button
          aria-label={recording ? `Press the new keys for ${command.label}` : `Change the shortcut of ${command.label}`}
          title={recording ? "Press the new keys · Esc cancels" : "Click, then press the new keys"}
          onClick={() => (recording ? onStop() : onRecord())}
          onKeyDown={onKeyDown}
          onBlur={() => recording && onStop()}
          className={`flex h-9 w-[200px] shrink-0 items-center justify-center rounded-[6px] border px-2 transition ${recording ? "border-signal-line bg-paper" : "border-rule hover:border-rule-strong hover:bg-paper/60"}`}
        >
          {recording ? (
            <span className="text-[12.5px] text-signal">{held ? `${displayBinding(held)}+…` : "Press the new keys…"}</span>
          ) : binding ? (
            <Keys binding={binding} />
          ) : (
            <span className="text-[12.5px] text-faint">No shortcut</span>
          )}
        </button>
      </div>
      {recording && problem && <p className="pt-1.5 text-right text-[12.5px] text-signal">{problem}</p>}
    </div>
  );
}

/** Every keyboard shortcut, grouped, each one changeable. */
function ShortcutsSection() {
  const overrides = useShortcuts((state) => state.overrides);
  const resetAll = useShortcuts((state) => state.resetAll);
  const setRecording = useShortcuts((state) => state.setRecording);
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  // No command runs while a row waits for keys, and none stays blocked once Settings closes.
  useEffect(() => {
    setRecording(recordingId !== null);
  }, [recordingId, setRecording]);
  useEffect(() => () => setRecording(false), [setRecording]);

  const text = query.trim().toLowerCase();
  const visible = SHORTCUTS.filter((command) => {
    if (!text) {
      return true;
    }
    const binding = overrides[command.id] ?? command.defaultBinding;
    return command.label.toLowerCase().includes(text) || displayBinding(binding).toLowerCase().includes(text);
  });
  const changedCount = Object.keys(overrides).length;

  return (
    <section className="flex flex-col gap-3 px-6 py-5">
      <SectionLabel
        tone="ink"
        right={
          changedCount > 0 && (
            <button className="label ml-auto !text-[11px] hover:!text-signal" onClick={async () => (await askFirst("Put every shortcut back to its default?")) && (resetAll(), setMessage("All shortcuts are back to their defaults."))}>
              Reset all ({changedCount})
            </button>
          )
        }
      >
        Keyboard shortcuts
      </SectionLabel>
      <p className="text-[13px] leading-[1.7] text-muted">
        Click a shortcut and press the new keys; Esc cancels. A key can run only one command here: giving it to a new command takes it from the old one.
        Run, Save and the other app shortcuts work everywhere, also with the cursor in the code.
      </p>
      <input aria-label="Search the shortcuts" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search a command or a key, for example F12" className={inputClass} />
      {message && (
        <p role="status" className="text-[13px] text-soft">
          {message}
        </p>
      )}
      {visible.length === 0 && <p className="text-[13px] text-muted">No command matches.</p>}
      {SHORTCUT_GROUPS.map((group) => {
        const commands = visible.filter((command) => command.group === group);
        if (commands.length === 0) {
          return null;
        }
        return (
          <div key={group} className="flex flex-col pt-2">
            <span className="pb-1.5 text-[12.5px] font-semibold text-soft">{group}</span>
            {commands.map((command) => (
              <ShortcutRow
                key={command.id}
                command={command}
                recording={recordingId === command.id}
                onRecord={() => {
                  setMessage(null);
                  setRecordingId(command.id);
                }}
                onStop={() => setRecordingId(null)}
                onAssigned={setMessage}
              />
            ))}
          </div>
        );
      })}
    </section>
  );
}

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "agents", label: "Agents & keys" },
  { id: "skills", label: "Skills" },
  { id: "appearance", label: "Appearance" },
  { id: "shortcuts", label: "Shortcuts" },
  { id: "toolchain", label: "Toolchain" },
  { id: "languages", label: "Languages" },
  { id: "about", label: "About" },
];

const TAB_CONTENT: Record<SettingsTab, () => ReactNode> = {
  agents: () => (
    <>
      <AgentsSection />
      <InlineSection />
    </>
  ),
  skills: () => <SkillsSection />,
  appearance: () => <AppearanceSection />,
  shortcuts: () => <ShortcutsSection />,
  toolchain: () => <ToolchainSection />,
  languages: () => <ProfilesSection />,
  about: () => <AboutSection />,
};

export function SettingsDialog() {
  const open = useStore((state) => state.settingsOpen);
  const tab = useStore((state) => state.settingsTab);
  const setSettingsOpen = useStore((state) => state.setSettingsOpen);

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-6" onClick={() => setSettingsOpen(false)}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="panel flex h-[min(760px,90vh)] w-[min(860px,100%)] flex-col overflow-hidden !bg-raised shadow-[0_20px_60px_rgba(0,0,0,0.25)]"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 pt-5 pb-4">
          <h2 id="settings-title" className="display text-[22px] font-medium tracking-[0.12em]">
            Settings
          </h2>
          <button className="label hover:!text-signal" onClick={() => setSettingsOpen(false)}>
            Close
          </button>
        </div>

        {/* One button per group of settings, in the style of the theme switch. */}
        <div className="border-b border-rule px-6 pb-4">
          <div role="tablist" aria-label="Settings" className="grid grid-cols-7 overflow-hidden rounded-[4px] border border-rule">
            {TABS.map((option, index) => {
              const selected = tab === option.id;
              return (
                <button
                  key={option.id}
                  role="tab"
                  id={`settings-tab-${option.id}`}
                  aria-selected={selected}
                  aria-controls="settings-panel"
                  onClick={() => setSettingsOpen(true, option.id)}
                  className={`label h-10 truncate px-2 !text-[11.5px] transition ${index > 0 ? "border-l border-rule" : ""} ${selected ? "bg-ink !text-paper" : "hover:bg-paper/60"}`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${tab}`} className="min-h-0 flex-1 overflow-y-auto">
          {TAB_CONTENT[tab]()}
        </div>
      </div>
    </div>
  );
}

/** OpenCode, the open-source agent: open-source models hosted by OpenRouter or DeepSeek, and
 *  Gemini and Mistral, with the user's own keys. */
function OpenCodeSection() {
  const status = useStore((state) => state.opencode);
  const models = useStore((state) => state.opencodeModels);
  const busy = useStore((state) => state.opencodeBusy);
  const error = useStore((state) => state.opencodeError);
  const install = useStore((state) => state.installOpenCode);
  const setKey = useStore((state) => state.setOpenCodeKey);
  const removeKey = useStore((state) => state.removeOpenCodeKey);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const installed = !!status?.path;

  return (
    <section className="flex flex-col gap-3 border-b border-rule px-6 py-5">
      <SectionLabel
        right={
          <span className={`label !text-[11px] ${models.length > 0 ? "!text-ink" : "!text-muted"}`}>
            {!status ? "" : !installed ? "Not installed" : models.length > 0 ? `${models.length} models` : busy ? "Loading…" : "No key yet"}
          </span>
        }
      >
        Open-source models in the cloud · OpenCode
      </SectionLabel>
      <p className="text-[13px] leading-[1.7] text-muted">
        No graphics card needed: OpenCode, the open-source agent, runs open-source models hosted by OpenRouter (DeepSeek, Qwen, Kimi, GLM, gpt-oss and
        more) or DeepSeek's own service, and also Gemini and Mistral, with your own key. You pay the provider per token, usually far less than closed
        models; the cost of every answer shows in the chat.
      </p>
      {status && !installed && (
        <div className="flex flex-wrap items-center gap-3">
          {status.installable ? (
            <PrimaryButton disabled={busy} onClick={() => void install()}>
              {busy ? "Installing…" : "Install OpenCode"}
            </PrimaryButton>
          ) : (
            <span className="text-[13px] text-soft">Install it with: npm install -g opencode-ai</span>
          )}
          <span className="text-[12.5px] text-faint">About 80 MB, checked against npm's hash. Your own copy on PATH is used when there is one.</span>
        </div>
      )}
      {installed &&
        status!.services.map((service) => (
          <div key={service.id} className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <label htmlFor={`opencode-${service.id}`} className="w-28 shrink-0 text-[14px] text-ink">
                {service.name}
              </label>
              <input
                id={`opencode-${service.id}`}
                type="password"
                value={keys[service.id] ?? ""}
                onChange={(event) => setKeys({ ...keys, [service.id]: event.target.value })}
                placeholder={service.connected ? "Key saved · paste a new one to replace it" : `${service.name} API key`}
                autoComplete="off"
                className={`${inputClass} flex-1`}
              />
              <OutlineButton
                disabled={!(keys[service.id] ?? "").trim()}
                onClick={() => {
                  void setKey(service.id, keys[service.id] ?? "");
                  setKeys({ ...keys, [service.id]: "" });
                }}
              >
                Save
              </OutlineButton>
              {service.connected && (
                <button aria-label={`Remove the ${service.name} key`} className="label !text-[11px] !text-signal hover:underline" onClick={() => void removeKey(service.id)}>
                  Remove
                </button>
              )}
            </div>
          </div>
        ))}
      {installed && (
        <p className="text-[12.5px] leading-[1.6] text-faint">
          Keys stay in your operating system's credential store. OpenCode has no sandbox like Codex's: its agents may not read or change anything
          outside their worktree and may not push, but the commands they run have your rights.
        </p>
      )}
      {error && <p className="text-[13px] text-signal">{error}</p>}
    </section>
  );
}
