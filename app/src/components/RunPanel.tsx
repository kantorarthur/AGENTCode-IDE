import { useState } from "react";
import type { SkillInfo } from "../lib/api";
import { CHATGPT_PROVIDER, formatTokens, formatUsd } from "../lib/models";
import { allModels, skillFitsProject, useStore } from "../store";
import { SkillDialog } from "./SkillDialog";
import { indexLabel, OutlineButton, PrimaryButton, SectionLabel } from "./ui";

export function RunPanel({ width }: { width: number }) {
  return (
    <aside aria-label="Run setup" className="flex shrink-0 flex-col gap-4 overflow-y-auto p-4" style={{ width }}>
      <div className="panel flex flex-col">
        <PromptSection />
        <Suggestions />
      </div>
      <div className="panel flex flex-col">
        <CostForecast />
        <div className="flex flex-col gap-2.5 border-t border-rule p-4">
          <RunButton />
        </div>
      </div>
      <DryRunSection />
      <SkillsSection />
    </aside>
  );
}

function PromptSection() {
  const prompt = useStore((state) => state.prompt);
  const setPrompt = useStore((state) => state.setPrompt);
  const taskKind = useStore((state) => state.lint?.task_kind);

  return (
    <div className="flex flex-col gap-3 p-4">
      <SectionLabel right={taskKind && <span className="label !text-[10px] !text-muted">Task · {taskKind}</span>}>
        <label htmlFor="prompt">Prompt</label>
      </SectionLabel>
      <textarea
        id="prompt"
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        placeholder="Describe the change, the files involved and how you will know it is done."
        rows={5}
        className="resize-y rounded-[4px] border border-rule bg-paper/60 p-3 text-[13px] leading-relaxed text-ink outline-none placeholder:text-faint focus:border-ink"
      />
    </div>
  );
}

function Suggestions() {
  const lint = useStore((state) => state.lint);
  const prompt = useStore((state) => state.prompt);
  const appendToPrompt = useStore((state) => state.appendToPrompt);
  if (!lint || lint.issues.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col border-t border-rule">
      <div className="px-4 pt-3.5 pb-1">
        <SectionLabel tone="ink">Suggestions</SectionLabel>
      </div>
      {lint.issues.map((issue, index) => {
        const applied = issue.suggestion !== "" && prompt.includes(issue.suggestion);
        return (
          <div key={issue.rule} className="flex items-start gap-3 px-4 py-2.5">
            <span className={`readout pt-0.5 text-[12px] ${issue.severity === "warning" ? "" : "!text-faint"}`}>{indexLabel(index)}</span>
            <span className="flex-1 text-[12.5px] leading-[1.6] text-soft">{issue.message}</span>
            {issue.suggestion && (
              <button
                disabled={applied}
                onClick={() => appendToPrompt(issue.suggestion)}
                title={issue.suggestion}
                className="label h-7 shrink-0 rounded-[3px] border border-ink px-2.5 !text-[10px] !text-ink hover:bg-ink hover:!text-paper disabled:border-rule disabled:!text-faint disabled:hover:bg-transparent"
              >
                {applied ? "Applied" : "Apply"}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Checkbox({ checked }: { checked: boolean }) {
  return (
    <span aria-hidden="true" className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center border ${checked ? "border-ink bg-ink" : "border-rule-strong"}`}>
      {checked && <span className="h-1.5 w-1.5 bg-signal-line" />}
    </span>
  );
}

function CostForecast() {
  const forecasts = useStore((state) => state.forecasts);
  const tokenCount = useStore((state) => state.tokenCount);
  const selectedModels = useStore((state) => state.selectedModels);
  const toggleModel = useStore((state) => state.toggleModel);
  const chatgptModels = useStore((state) => state.chatgptModels);
  const models = allModels({ chatgptModels });

  const highest = Math.max(0.0001, ...Object.values(forecasts).map((forecast) => forecast.cost_high));
  const sample = Object.values(forecasts)[0];

  return (
    <div className="flex flex-col gap-4 p-4">
      <SectionLabel>Live forecast</SectionLabel>

      <div className="grid grid-cols-2 gap-4">
        <div className="flex flex-col gap-0.5">
          <span className="label !text-[10px] !text-muted">Prompt tokens</span>
          <span className="readout text-[22px] leading-tight">{tokenCount ? tokenCount.tokens.toLocaleString() : "—"}</span>
          <span className="label !text-[10px] !text-muted">{tokenCount ? (tokenCount.exact ? "Exact" : "Estimated") : "Write a prompt"}</span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span className="label !text-[10px] !text-muted">Output</span>
          <span className="readout text-[22px] leading-tight">{sample ? `${formatTokens(sample.output_tokens_low)}–${formatTokens(sample.output_tokens_high)}` : "—"}</span>
          <span className="label !text-[10px] !text-muted">{sample?.from_history ? `p50–p90 · ${sample.sample_count} runs` : "Defaults · p50–p90"}</span>
        </div>
      </div>

      <div className="flex flex-col">
        {models.map((model) => {
          const forecast = forecasts[model.id];
          const checked = selectedModels.includes(model.id);
          const onPlan = model.provider === CHATGPT_PROVIDER;
          const left = forecast ? (forecast.cost_low / highest) * 100 : 0;
          const width = forecast ? Math.max(2, ((forecast.cost_high - forecast.cost_low) / highest) * 100) : 0;
          return (
            <label key={model.id} className="flex cursor-pointer items-center gap-3 border-t border-rule py-2.5 first:border-t-0">
              <input type="checkbox" checked={checked} onChange={() => toggleModel(model.id)} className="sr-only" />
              <Checkbox checked={checked} />
              <span className={`display w-24 truncate text-[14px] font-medium tracking-[0.05em] ${checked ? "text-ink" : "text-muted"}`} title={model.label}>
                {model.label}
              </span>
              <span className="relative h-px flex-1 bg-rule">
                {forecast && checked && !onPlan && <span className="absolute -top-[1.5px] h-1 bg-signal-line" style={{ left: `${left}%`, width: `${width}%` }} />}
              </span>
              <span className="readout w-28 text-right text-[14px]">
                {onPlan ? "Plan" : forecast && checked ? `${formatUsd(forecast.cost_low)}–${formatUsd(forecast.cost_high)}` : "—"}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

function RunButton() {
  const prompt = useStore((state) => state.prompt);
  const selectedModels = useStore((state) => state.selectedModels);
  const forecasts = useStore((state) => state.forecasts);
  const runAgents = useStore((state) => state.runAgents);
  const chatgptModels = useStore((state) => state.chatgptModels);
  const planSelected = chatgptModels.some((model) => selectedModels.includes(model.id));

  const low = selectedModels.reduce((total, model) => total + (forecasts[model]?.cost_low ?? 0), 0);
  const high = selectedModels.reduce((total, model) => total + (forecasts[model]?.cost_high ?? 0), 0);
  const count = selectedModels.length;

  return (
    <>
      <PrimaryButton disabled={!prompt.trim() || count === 0} onClick={() => void runAgents()}>
        Engage {count} agent{count === 1 ? "" : "s"}
      </PrimaryButton>
      <span className="label text-center !text-[10px] !text-muted">
        {high > 0
          ? `Estimated ${formatUsd(low)} – ${formatUsd(high)}${planSelected ? " + ChatGPT plan" : ""}`
          : planSelected
            ? "Runs on your ChatGPT plan allowance"
            : "Write a prompt to see the estimate"}
      </span>
    </>
  );
}

function DryRunSection() {
  const dryRun = useStore((state) => state.dryRun);
  const runDryRun = useStore((state) => state.runDryRun);
  const prompt = useStore((state) => state.prompt);

  return (
    <div className="panel flex flex-col gap-3 p-4">
      <SectionLabel tone="ink" right={<span className="label !text-[10px] !text-muted">Plan only</span>}>
        Predicted outcome
      </SectionLabel>
      {dryRun.status === "idle" && <p className="text-[12.5px] leading-[1.7] text-muted">See which files an agent would touch and its plan, without editing anything.</p>}
      {dryRun.status === "running" && <p className="label !text-signal">Planning…</p>}
      {(dryRun.status === "done" || dryRun.status === "failed") && (
        <div className={`max-h-52 overflow-y-auto whitespace-pre-wrap text-[12.5px] leading-[1.7] ${dryRun.status === "failed" ? "text-signal" : "text-soft"}`}>{dryRun.text}</div>
      )}
      <OutlineButton glyph disabled={!prompt.trim() || dryRun.status === "running"} onClick={() => void runDryRun()}>
        {dryRun.status === "idle" ? "Predict" : "Predict again"}
      </OutlineButton>
    </div>
  );
}

function SkillsSection() {
  const catalog = useStore((state) => state.skillCatalog);
  const installed = useStore((state) => state.installedSkills);
  const busy = useStore((state) => state.skillsBusy);
  const toggleSkill = useStore((state) => state.toggleSkill);
  const detection = useStore((state) => state.detection);
  const [viewing, setViewing] = useState<SkillInfo | null>(null);

  return (
    <div className="panel flex flex-col">
      <div className="px-4 pt-4 pb-2">
        <SectionLabel tone="ink">Skills</SectionLabel>
      </div>
      <div className="grid grid-cols-2">
        {catalog.map((skill, index) => {
          const enabled = installed.includes(skill.id);
          // A skill for other languages cannot be turned on in this project (it can always be turned off).
          const fits = skillFitsProject(skill, detection);
          const locked = !enabled && !fits;
          return (
            <div key={skill.id} className={`relative border-t border-rule ${index % 2 === 1 ? "border-l" : ""}`}>
              <button
                role="switch"
                aria-checked={enabled}
                disabled={busy || locked}
                title={locked ? "Only for C and C++ projects" : undefined}
                onClick={() => void toggleSkill(skill.id)}
                className="flex min-h-24 w-full flex-col items-start gap-2 p-4 pr-10 text-left transition hover:bg-paper/70 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
              >
                <span className="flex items-center gap-2.5">
                  <span aria-hidden="true" className={`relative h-3 w-6 rounded-full border ${enabled ? "border-signal-line bg-signal-line" : "border-rule-strong"}`}>
                    <span className={`absolute top-[1px] h-2 w-2 rounded-full transition-all ${enabled ? "left-[13px] bg-paper" : "left-[1px] bg-rule-strong"}`} />
                  </span>
                  <span className={`label !text-[10px] ${enabled ? "!text-signal" : "!text-muted"}`}>{enabled ? "Engaged" : locked ? "C/C++ only" : "Off"}</span>
                </span>
                <span className="display text-[14px] leading-tight font-medium tracking-[0.04em]">{skill.name}</span>
                <span className="text-[11.5px] leading-snug text-muted">{skill.summary}</span>
              </button>
              <button
                aria-label={`Show what ${skill.name} gives the agents`}
                title="Show what the agents read"
                onClick={() => setViewing(skill)}
                className="absolute top-3 right-3 flex h-6 w-6 items-center justify-center rounded-[3px] text-muted transition hover:bg-paper hover:text-ink"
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
      <div className="border-t border-rule px-4 py-3 text-[11px] leading-[1.7] text-muted">
        Writes .claude/skills/&lt;name&gt;/SKILL.md and one line per skill in CLAUDE.md and AGENTS.md.
      </div>
      {viewing && <SkillDialog skill={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
