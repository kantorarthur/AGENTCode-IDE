import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { SkillInfo } from "../lib/api";
import { SectionLabel } from "./ui";

/** Shows exactly what a skill gives the agents: its SKILL.md and the line added to CLAUDE.md and AGENTS.md. */
export function SkillDialog({ skill, onClose }: { skill: SkillInfo; onClose: () => void }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const copy = () => {
    void navigator.clipboard.writeText(skill.content).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  // Rendered into <body>, so no panel's stacking (the run toolbar, the editor) can cover it.
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-6" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="skill-dialog-title" className="panel flex max-h-[85vh] w-full max-w-[760px] flex-col !bg-raised shadow-[0_20px_60px_rgba(0,0,0,0.25)]">
        <div className="flex items-center gap-4 border-b border-rule px-6 py-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="label !text-[10px] !text-muted">Skill · what the agents read</span>
            <h2 id="skill-dialog-title" className="display truncate text-[20px] leading-tight font-medium tracking-[0.04em] text-ink">
              {skill.name}
            </h2>
          </div>
          <button className="label !text-[10px] hover:!text-ink" onClick={copy}>
            {copied ? "Copied" : "Copy"}
          </button>
          <button aria-label="Close" className="text-muted hover:text-signal" onClick={onClose}>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
          <section className="flex flex-col gap-2">
            <SectionLabel tone="ink" right={<span className="font-[family-name:var(--font-mono)] text-[11px] text-muted">.claude/skills/{skill.id}/SKILL.md</span>}>
              Skill file
            </SectionLabel>
            <pre className="rounded-[3px] border border-rule bg-raised px-4 py-3 [font-variant-ligatures:none] font-[family-name:var(--font-mono)] text-[12.5px] leading-[1.65] break-words whitespace-pre-wrap text-ink select-text">
              {skill.content}
            </pre>
          </section>
          <section className="flex flex-col gap-2">
            <SectionLabel tone="ink" right={<span className="font-[family-name:var(--font-mono)] text-[11px] text-muted">CLAUDE.md · AGENTS.md</span>}>
              Project memory line
            </SectionLabel>
            <pre className="rounded-[3px] border border-rule bg-raised px-4 py-3 [font-variant-ligatures:none] font-[family-name:var(--font-mono)] text-[12.5px] leading-[1.65] break-words whitespace-pre-wrap text-ink select-text">
              {`- ${skill.memory_line} (.claude/skills/${skill.id}/SKILL.md)`}
            </pre>
          </section>
          <p className="text-[12px] leading-[1.7] text-muted">
            Claude Code loads the skill file when its description matches the task; Codex and other agents read the line in AGENTS.md, which points to the file.
            {skill.only_for.includes("cpp") && " Only for C and C++ projects."}
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
