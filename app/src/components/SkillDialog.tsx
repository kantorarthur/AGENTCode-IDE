import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { SkillInfo } from "../lib/api";
import { askFirst } from "../lib/confirm";
import { useStore } from "../store";
import { PrimaryButton } from "./ui";

const inputClass = "h-10 rounded-[4px] border border-rule bg-paper/60 px-3 text-[14px] text-ink outline-none own-focus placeholder:text-faint focus:border-ink";

/** Shows what a skill adds to an agent's instructions, and edits it. Without a skill it adds a new one.
 * Built-in skills can be edited and reset; the user's own can be deleted. */
export function SkillDialog({ skill, onClose }: { skill?: SkillInfo; onClose: () => void }) {
  const builtin = useStore((state) => (skill ? state.builtinSkills.find((candidate) => candidate.id === skill.id) : undefined));
  const edited = useStore((state) => (skill ? skill.id in state.userSkills.overrides : false));
  const saveSkill = useStore((state) => state.saveSkill);
  const resetOrDeleteSkill = useStore((state) => state.resetOrDeleteSkill);
  const deleteSkill = useStore((state) => state.deleteSkill);

  const [name, setName] = useState(skill?.name ?? "");
  const [summary, setSummary] = useState(skill?.summary ?? "");
  const [content, setContent] = useState(skill?.content ?? "");
  const [copied, setCopied] = useState(false);
  const changed = name !== (skill?.name ?? "") || summary !== (skill?.summary ?? "") || content !== (skill?.content ?? "");
  const close = async () => {
    if (!changed || (await askFirst("Close without saving the changes?"))) {
      onClose();
    }
  };

  useEffect(() => {
    const onKeyDown = async (event: KeyboardEvent) => {
      if (event.key === "Escape" && (!changed || (await askFirst("Close without saving the changes?")))) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, changed]);

  const copy = () => {
    void navigator.clipboard.writeText(content).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const save = async () => {
    await saveSkill({ id: skill?.id, name, summary, content });
    if (name.trim() && content.trim()) {
      onClose();
    }
  };

  const deleteEverywhere = async () => {
    if (skill && (await askFirst(`Delete ${skill.name} everywhere? Every agent loses it and it is no longer shown. You can bring it back in Settings, Skills.`))) {
      await deleteSkill(skill.id);
      onClose();
    }
  };

  const remove = async () => {
    const question = builtin
      ? `Go back to the built-in text of ${builtin.name}? Your changes are lost.`
      : `Delete the skill ${skill?.name}? Agents that have it lose it.`;
    if (skill && (await askFirst(question))) {
      await resetOrDeleteSkill(skill.id);
      onClose();
    }
  };

  // Rendered into <body>, so no panel's stacking (the run toolbar, the editor) can cover it.
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-6" onMouseDown={(event) => event.target === event.currentTarget && void close()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="skill-dialog-title"
        className="panel flex max-h-[88vh] w-full max-w-[820px] flex-col !bg-raised shadow-[0_20px_60px_rgba(0,0,0,0.25)]"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="flex items-center gap-4 border-b border-rule px-6 py-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="label !text-[11px] !text-muted">{skill ? (builtin ? (edited ? "Built-in skill · edited" : "Built-in skill") : "Your skill") : "New skill"}</span>
            <h2 id="skill-dialog-title" className="truncate text-[20px] leading-tight font-semibold text-ink">
              {skill ? skill.name : "Add a skill"}
            </h2>
          </div>
          {skill && (
            <button type="button" className="label !text-[11px] hover:!text-ink" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </button>
          )}
          <button type="button" aria-label="Close" className="text-muted hover:text-signal" onClick={close}>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="flex flex-col gap-2">
              <span className="label !text-[11px]">Name</span>
              <input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} placeholder="Embedded C rules" className={inputClass} />
            </label>
            <label className="flex flex-col gap-2">
              <span className="label !text-[11px]">Summary</span>
              <input value={summary} onChange={(event) => setSummary(event.target.value)} maxLength={90} placeholder="One line shown on its card" className={inputClass} />
            </label>
          </div>
          <label className="flex min-h-0 flex-1 flex-col gap-2">
            <span className="label !text-[11px]">Instructions · what the agent reads</span>
            <textarea
              value={content}
              onChange={(event) => setContent(event.target.value)}
              rows={16}
              spellCheck={false}
              placeholder={"# Rules\n- No dynamic allocation after start-up.\n- Every function returns an error code; check it."}
              className="own-focus min-h-64 flex-1 resize-y rounded-[4px] border border-rule bg-paper/60 px-4 py-3 [font-variant-ligatures:none] font-[family-name:var(--font-mono)] text-[13px] leading-[1.65] text-ink outline-none own-focus placeholder:text-faint focus:border-ink"
            />
          </label>
          <p className="text-[13px] leading-[1.7] text-muted">
            An agent with this skill gets this text added to its instructions; other agents do not see it, and nothing is written into your project. Your skills
            and edits are kept on this computer and are there in every project.
            {skill?.only_for.includes("cpp") && " Only for C and C++ projects."}
          </p>
        </div>

        <div className="flex items-center gap-4 border-t border-rule px-6 py-4">
          {skill && builtin && (
            <button type="button" className="label !text-[11.5px] hover:!text-signal" onClick={() => void deleteEverywhere()}>
              Delete skill
            </button>
          )}
          {skill && (!builtin || edited) && (
            <button type="button" className="label !text-[11.5px] hover:!text-signal" onClick={() => void remove()}>
              {builtin ? "Reset to built-in" : "Delete skill"}
            </button>
          )}
          <span className="flex-1" />
          <button type="button" className="label !text-[11.5px] hover:!text-ink" onClick={close}>
            Cancel
          </button>
          <PrimaryButton type="submit" className="min-w-44" disabled={!changed || !name.trim() || !content.trim()}>
            {skill ? "Save" : "Add skill"}
          </PrimaryButton>
        </div>
      </form>
    </div>,
    document.body,
  );
}
