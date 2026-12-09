import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SkillInfo } from "../lib/api";
import { modelBillions, providerLabel, smallModel } from "../lib/models";
import { allModels, skillFitsProject, useStore, type AgentTab } from "../store";
import { GitNotice } from "./GitNotice";
import { ScopeChips, ScopeDialog } from "./ScopeDialog";
import { SkillDialog } from "./SkillDialog";
import { PrimaryButton, SectionLabel } from "./ui";

const inputClass = "h-10 rounded-[4px] border border-rule bg-paper/60 px-3 text-[14px] text-ink outline-none own-focus placeholder:text-faint focus:border-ink";

/** Deploys a new agent (name, model, the files it works on, skills), or changes the skills of an existing one. */
export function AgentDialog({ agent, onClose }: { agent?: AgentTab; onClose: () => void }) {
  const tabs = useStore((state) => state.tabs);
  const chatgptModels = useStore((state) => state.chatgptModels);
  const localModels = useStore((state) => state.localModels);
  const opencodeModels = useStore((state) => state.opencodeModels);
  const catalog = useStore((state) => state.skillCatalog);
  const detection = useStore((state) => state.detection);
  const deployAgent = useStore((state) => state.deployAgent);
  const setAgentSkills = useStore((state) => state.setAgentSkills);
  const models = allModels({ chatgptModels, localModels, opencodeModels });

  const [name, setName] = useState(agent?.name ?? `Agent ${tabs.length + 1}`);
  const [model, setModel] = useState(agent?.model ?? models[1]?.id ?? models[0]?.id ?? "");
  const [skills, setSkills] = useState<string[]>(agent?.skills ?? []);
  const [scope, setScope] = useState<string[]>(agent?.scope ?? []);
  const [choosingScope, setChoosingScope] = useState(false);
  // A skill open in the editor; "new" adds one.
  const [viewing, setViewing] = useState<SkillInfo | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.select();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !viewing && !choosingScope) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, viewing, choosingScope]);

  const toggle = (id: string) => setSkills((current) => (current.includes(id) ? current.filter((skill) => skill !== id) : [...current, id]));
  const duplicate = !agent && tabs.some((tab) => tab.name.toLowerCase() === name.trim().toLowerCase());

  const submit = async () => {
    if (agent) {
      setAgentSkills(agent.id, skills);
      onClose();
      return;
    }
    setBusy(true);
    const id = await deployAgent(name, model, skills, scope);
    setBusy(false);
    // Deployed, or Settings opened to add a key: either way this dialog makes way.
    if (id || useStore.getState().settingsOpen) {
      onClose();
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-6" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="agent-dialog-title"
        className="panel flex max-h-[85vh] w-full max-w-[560px] flex-col !bg-raised shadow-[0_20px_60px_rgba(0,0,0,0.25)]"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex items-center gap-4 border-b border-rule px-6 py-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="label !text-[11px] !text-muted">{agent ? "Agent · skills" : "New agent"}</span>
            <h2 id="agent-dialog-title" className="display truncate text-[20px] leading-tight font-medium tracking-[0.04em] text-ink">
              {agent ? agent.name : "Deploy agent"}
            </h2>
          </div>
          <button type="button" aria-label="Close" className="text-muted hover:text-signal" onClick={onClose}>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
          {!agent && <GitNotice />}
          {!agent && (
            <>
              <label className="flex flex-col gap-2">
                <span className="label !text-[11px]">Name</span>
                <input ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} maxLength={40} className={inputClass} placeholder="Optimizer" />
                {duplicate && <span className="text-[12.5px] text-signal">Another agent already has this name.</span>}
              </label>
              <label className="flex flex-col gap-2">
                <span className="label !text-[11px]">Model</span>
                <select value={model} onChange={(event) => setModel(event.target.value)} className={inputClass}>
                  {models.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                      {` · ${providerLabel(option.provider)}`}
                      {smallModel(option) ? " · small" : ""}
                    </option>
                  ))}
                </select>
                {(() => {
                  const chosen = models.find((option) => option.id === model);
                  return chosen && smallModel(chosen) ? (
                    <span className="text-[12.5px] leading-[1.6] text-signal">
                      A small model ({modelBillions(chosen.id)}B): it answers questions well, but as an agent it often gets stuck using its tools. For agent
                      work choose about 20B or more, such as gpt-oss:20b or qwen3-coder:30b.
                    </span>
                  ) : null;
                })()}
              </label>
            </>
          )}

          {!agent && (
            <section className="flex flex-col gap-2">
              <SectionLabel tone="ink">Works on</SectionLabel>
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1 pt-[3px]">
                  <ScopeChips scope={scope} />
                </div>
                <button type="button" onClick={() => setChoosingScope(true)} className="label shrink-0 !text-[11.5px] !text-signal hover:underline">
                  Choose files
                </button>
              </div>
              <p className="text-[13px] leading-[1.7] text-muted">The files and folders it may change. It can still read the rest of the project.</p>
            </section>
          )}

          <section className="flex flex-col gap-2">
            <SectionLabel tone="ink">Skills</SectionLabel>
            <p className="text-[13px] leading-[1.7] text-muted">Only this agent reads them: they are added to its instructions, and nothing is written into your project.</p>
            <div className="flex flex-col">
              {catalog.map((skill) => {
                const fits = skillFitsProject(skill, detection);
                const checked = skills.includes(skill.id);
                const locked = !checked && !fits;
                return (
                  <div key={skill.id} className="flex items-start gap-3 border-t border-rule py-3 first:border-t-0">
                    <input
                      id={`skill-${skill.id}`}
                      type="checkbox"
                      checked={checked}
                      disabled={locked}
                      onChange={() => toggle(skill.id)}
                      className="mt-1 h-3.5 w-3.5 accent-[var(--color-signal-line)]"
                    />
                    <label htmlFor={`skill-${skill.id}`} className={`flex flex-1 flex-col gap-0.5 ${locked ? "opacity-50" : "cursor-pointer"}`} title={locked ? "Only for C and C++ projects" : undefined}>
                      <span className="flex items-center gap-2 text-[14px] font-medium text-ink">
                        {skill.name}
                        {skill.only_for.length > 0 && <span className="label !text-[10.5px] !text-muted">C/C++ only</span>}
                      </span>
                      <span className="text-[13px] text-muted">{skill.summary}</span>
                    </label>
                    <button
                      type="button"
                      aria-label={`Show or edit what ${skill.name} tells the agent`}
                      title="Show or edit what the agent reads"
                      onClick={() => setViewing(skill)}
                      className="flex h-6 w-6 items-center justify-center rounded-[3px] text-muted transition hover:bg-paper hover:text-ink"
                    >
                      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
                        <path d="M6 3h8l4 4v14H6z" />
                        <path d="M14 3v4h4M9 12h6M9 16h6" />
                      </svg>
                    </button>
                  </div>
                );
              })}
            </div>
            <button type="button" onClick={() => setViewing("new")} className="label self-start !text-[11.5px] !text-signal hover:underline">
              + Add skill
            </button>
          </section>
        </div>

        <div className="flex items-center justify-end gap-4 border-t border-rule px-6 py-4">
          <button type="button" className="label !text-[11.5px] hover:!text-ink" onClick={onClose}>
            Cancel
          </button>
          <PrimaryButton type="submit" className="min-w-48" disabled={busy || (!agent && (!name.trim() || duplicate || !model))}>
            {agent ? "Save skills" : "Deploy"}
          </PrimaryButton>
        </div>
      </form>
      {viewing && <SkillDialog skill={viewing === "new" ? undefined : viewing} onClose={() => setViewing(null)} />}
      {choosingScope && <ScopeDialog agentName={name.trim() || "The agent"} initial={scope} onSave={setScope} onClose={() => setChoosingScope(false)} />}
    </div>,
    document.body,
  );
}
