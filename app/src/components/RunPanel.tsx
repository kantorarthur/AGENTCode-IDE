import { useEffect, useRef, useState } from "react";
import type { SkillInfo } from "../lib/api";
import { CHATGPT_PROVIDER, formatUsd } from "../lib/models";
import { modelLabel, skillFitsProject, useStore, type AgentTab, type TabStatus } from "../store";
import { AgentDialog } from "./AgentDialog";
import { SkillDialog } from "./SkillDialog";
import { indexLabel, OutlineButton, PrimaryButton, SectionLabel } from "./ui";

const busyStatuses: TabStatus[] = ["starting", "running", "verifying"];

const statusLabel: Record<TabStatus, string> = {
  idle: "Ready",
  starting: "Starting",
  running: "Working",
  verifying: "Verifying",
  done: "Ready",
  failed: "Failed",
  stopped: "Stopped",
};

function Dot({ status }: { status: TabStatus }) {
  const busy = busyStatuses.includes(status);
  const color = status === "failed" ? "bg-signal-line" : busy ? "bg-signal-line" : status === "stopped" ? "bg-faint" : "bg-ink";
  return <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${color} ${busy ? "animate-pulse" : ""}`} />;
}

export function RunPanel({ width }: { width: number }) {
  const tabs = useStore((state) => state.tabs);
  const activeTabId = useStore((state) => state.activeTabId);
  const active = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const projectRoot = useStore((state) => state.projectRoot);
  return (
    <aside aria-label="Agents" className="flex shrink-0 flex-col gap-4 overflow-y-auto p-4" style={{ width }}>
      <AgentsSection />
      {active ? <ChatSection key={active.id} agent={active} /> : projectRoot && <NoAgent />}
      {active && <DryRunSection />}
    </aside>
  );
}

/** The project's agents: pick one to chat with it, or deploy a new one. */
function AgentsSection() {
  const tabs = useStore((state) => state.tabs);
  const activeTabId = useStore((state) => state.activeTabId);
  const selectTab = useStore((state) => state.selectTab);
  const chatgptModels = useStore((state) => state.chatgptModels);
  const projectRoot = useStore((state) => state.projectRoot);
  const [deploying, setDeploying] = useState(false);

  return (
    <div className="panel flex flex-col">
      <div className="flex items-center gap-3 px-4 pt-4 pb-3">
        <div className="flex-1">
          <SectionLabel>Agents</SectionLabel>
        </div>
        <button
          onClick={() => setDeploying(true)}
          disabled={!projectRoot}
          title={projectRoot ? undefined : "Open a project first"}
          className="label flex h-8 items-center gap-2 rounded-[3px] border border-ink px-3 !text-[11px] !text-ink transition hover:bg-ink hover:!text-paper disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:!text-ink"
        >
          <span aria-hidden="true" className="text-[14px] leading-none">+</span> Deploy agent
        </button>
      </div>
      {tabs.length === 0 ? (
        <p className="border-t border-rule px-4 py-4 text-[13.5px] leading-[1.7] text-muted">
          {projectRoot ? "No agents yet. Deploy one, give it a name and the skills it needs, then chat with it." : "Open a project to deploy agents on it."}
        </p>
      ) : (
        <ul role="listbox" aria-label="Select agent" className="flex flex-col">
          {tabs.map((tab, index) => {
            const selected = tab.id === activeTabId;
            return (
              <li key={tab.id}>
                <button
                  role="option"
                  aria-selected={selected}
                  onClick={() => selectTab(tab.id)}
                  className={`relative flex w-full items-center gap-3 border-t border-rule px-4 py-3 text-left transition ${selected ? "bg-paper" : "hover:bg-paper/60"}`}
                >
                  {selected && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-[2px] bg-signal-line" />}
                  <span className="readout w-6 text-[13px] !text-faint">{indexLabel(index)}</span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="truncate text-[14px] font-medium text-ink">{tab.name}</span>
                    <span className="label flex items-center gap-2 !text-[11px] !text-muted">
                      <Dot status={tab.status} />
                      {statusLabel[tab.status]} · {modelLabel({ chatgptModels }, tab.model)}
                      {tab.skills.length > 0 && ` · ${tab.skills.length} skill${tab.skills.length === 1 ? "" : "s"}`}
                    </span>
                  </span>
                  <span className="readout text-[14px]">{tab.provider === CHATGPT_PROVIDER ? "Plan" : tab.costUsd !== null ? formatUsd(tab.costUsd) : ""}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {deploying && <AgentDialog onClose={() => setDeploying(false)} />}
    </div>
  );
}

function NoAgent() {
  return (
    <div className="panel flex flex-col gap-2 p-4">
      <SectionLabel tone="ink">Chat</SectionLabel>
      <p className="text-[13.5px] leading-[1.7] text-muted">Select an agent above to chat with it. Each agent works in its own copy of the project; you accept its changes when they pass.</p>
    </div>
  );
}

/** The selected agent's conversation, and the message box. */
function ChatSection({ agent }: { agent: AgentTab }) {
  const chatgptModels = useStore((state) => state.chatgptModels);
  const prompt = useStore((state) => state.prompt);
  const setPrompt = useStore((state) => state.setPrompt);
  const sendMessage = useStore((state) => state.sendMessage);
  const stopAgent = useStore((state) => state.stopAgent);
  const newChat = useStore((state) => state.newChat);
  const removeAgent = useStore((state) => state.removeAgent);
  const forecast = useStore((state) => state.forecasts[agent.model]);
  const tokenCount = useStore((state) => state.tokenCount);
  const busy = busyStatuses.includes(agent.status);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [agent.messages.length, agent.activity.length]);

  const onPlan = agent.provider === CHATGPT_PROVIDER;
  const estimate = onPlan
    ? "Runs on your ChatGPT plan"
    : forecast
      ? `Estimated ${formatUsd(forecast.cost_low)} – ${formatUsd(forecast.cost_high)}${tokenCount ? ` · ${tokenCount.tokens.toLocaleString()} prompt tokens` : ""}`
      : "";

  return (
    <div className="panel flex flex-col">
      <div className="flex flex-col gap-2 p-4">
        <div className="flex items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="label !text-[11px] !text-muted">Chat · {modelLabel({ chatgptModels }, agent.model)}</span>
            <h2 className="truncate text-[19px] leading-tight font-semibold tracking-[-0.01em]">{agent.name}</h2>
          </div>
          <span className="label flex items-center gap-2 pt-1 !text-[11px]">
            <Dot status={agent.status} />
            {statusLabel[agent.status]}
          </span>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
          <button
            className="label !text-[11px] hover:!text-ink disabled:opacity-40"
            disabled={busy || agent.messages.length === 0}
            onClick={() => window.confirm(`Start a new chat with ${agent.name}? It forgets this conversation; its changes stay.`) && newChat(agent.id)}
          >
            New chat
          </button>
          <button
            className="label !text-[11px] hover:!text-signal"
            onClick={() => window.confirm(`Remove ${agent.name}? Its chat and the changes you have not accepted are deleted.`) && void removeAgent(agent.id)}
          >
            Remove
          </button>
        </div>
      </div>

      {(agent.messages.length > 0 || busy) && (
      <div aria-label="Conversation" className="flex max-h-[46vh] flex-col gap-3 overflow-y-auto border-t border-rule px-4 py-4">
        {agent.messages.map((message, index) =>
          message.role === "note" ? (
            <div key={index} className="label self-center !text-[10.5px] !text-muted">
              {message.text}
            </div>
          ) : message.role === "user" ? (
            <div key={index} className="ml-8 self-end rounded-[4px] border border-rule bg-paper px-3 py-2 text-[14px] leading-[1.6] whitespace-pre-wrap text-ink">
              {message.text}
            </div>
          ) : (
            <div key={index} className="flex flex-col gap-1">
              <div className={`text-[14px] leading-[1.65] whitespace-pre-wrap ${message.failed ? "text-signal" : "text-soft"}`}>{message.text}</div>
              {message.costUsd != null && <span className="label !text-[10.5px] !text-faint">{formatUsd(message.costUsd)}</span>}
            </div>
          ),
        )}
        {busy && (
          <div className="flex items-center gap-2 text-[13px] text-muted">
            <Dot status={agent.status} />
            <span className="truncate">{agent.status === "verifying" ? "Building and testing the changes…" : (agent.activity.at(-1) ?? "Thinking…")}</span>
          </div>
        )}
        <div ref={end} />
      </div>
      )}

      <div className="flex flex-col gap-3 border-t border-rule p-4">
        <textarea
          id="prompt"
          aria-label={`Message to ${agent.name}`}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              void sendMessage(agent.id);
            }
          }}
          placeholder={agent.messages.length === 0 ? "Describe the change, the files involved and how you will know it is done." : `Reply to ${agent.name}…`}
          rows={4}
          className="resize-y rounded-[4px] border border-rule bg-paper/60 p-3 text-[14px] leading-relaxed text-ink outline-none placeholder:text-faint focus:border-ink"
        />
        {busy && agent.status !== "verifying" ? (
          <OutlineButton onClick={() => void stopAgent(agent.id)}>Stop</OutlineButton>
        ) : (
          <PrimaryButton disabled={!prompt.trim() || busy} onClick={() => void sendMessage(agent.id)}>
            Send · Ctrl+Enter
          </PrimaryButton>
        )}
        {estimate && <span className="label text-center !text-[11px] !text-muted">{estimate}</span>}
      </div>
      <Suggestions />
      <AgentSkills agent={agent} />
    </div>
  );
}

/** The selected agent's skills, switched on and off here. A change made mid-conversation is told
 * to the agent with the next message. */
function AgentSkills({ agent }: { agent: AgentTab }) {
  const catalog = useStore((state) => state.skillCatalog);
  const detection = useStore((state) => state.detection);
  const setAgentSkills = useStore((state) => state.setAgentSkills);
  // A skill open in the editor; "new" adds one.
  const [viewing, setViewing] = useState<SkillInfo | "new" | null>(null);
  const pending = agent.started && (agent.skills.length !== agent.skillsSent.length || agent.skills.some((id) => !agent.skillsSent.includes(id)));

  const toggle = (id: string) => setAgentSkills(agent.id, agent.skills.includes(id) ? agent.skills.filter((skill) => skill !== id) : [...agent.skills, id]);

  return (
    <div className="flex flex-col border-t border-rule">
      <div className="px-4 pt-4 pb-2">
        <SectionLabel tone="ink" right={pending && <span className="label !text-[10.5px] !text-signal">Applies with the next message</span>}>
          {agent.name}'s skills
        </SectionLabel>
      </div>
      <div className="grid grid-cols-2">
        {catalog.map((skill, index) => {
          const enabled = agent.skills.includes(skill.id);
          // A skill for other languages cannot be turned on in this project (it can always be turned off).
          const locked = !enabled && !skillFitsProject(skill, detection);
          return (
            <div key={skill.id} className={`relative border-t border-rule ${index % 2 === 1 ? "border-l" : ""}`}>
              <button
                role="switch"
                aria-checked={enabled}
                disabled={locked}
                title={locked ? "Only for C and C++ projects" : undefined}
                onClick={() => toggle(skill.id)}
                className="flex min-h-24 w-full flex-col items-start gap-2 p-4 pr-10 text-left transition hover:bg-paper/70 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
              >
                <span className="flex items-center gap-2.5">
                  <span aria-hidden="true" className={`relative h-3 w-6 rounded-full border ${enabled ? "border-signal-line bg-signal-line" : "border-rule-strong"}`}>
                    <span className={`absolute top-[1px] h-2 w-2 rounded-full transition-all ${enabled ? "left-[13px] bg-paper" : "left-[1px] bg-rule-strong"}`} />
                  </span>
                  <span className={`label !text-[11px] ${enabled ? "!text-signal" : "!text-muted"}`}>{enabled ? "Engaged" : locked ? "C/C++ only" : "Off"}</span>
                </span>
                <span className="text-[14px] leading-tight font-semibold">{skill.name}</span>
                <span className="text-[12.5px] leading-snug text-muted">{skill.summary}</span>
              </button>
              <button
                aria-label={`Show or edit what ${skill.name} tells the agent`}
                title="Show or edit what the agent reads"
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
        <div className={`border-t border-rule ${catalog.length % 2 === 1 ? "border-l" : ""}`}>
          <button
            onClick={() => setViewing("new")}
            className="flex min-h-24 w-full flex-col items-start justify-center gap-1.5 p-4 text-left text-muted transition hover:bg-paper/70 hover:text-ink"
          >
            <span className="text-[20px] leading-none">+</span>
            <span className="text-[14px] font-semibold">Add skill</span>
            <span className="text-[12.5px] leading-snug">Your own rules for agents</span>
          </button>
        </div>
      </div>
      <div className="border-t border-rule px-4 py-3 text-[12px] leading-[1.7] text-muted">Only {agent.name} reads these; nothing is written into your project.</div>
      {viewing && <SkillDialog skill={viewing === "new" ? undefined : viewing} onClose={() => setViewing(null)} />}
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
            <span className={`readout pt-0.5 text-[13px] ${issue.severity === "warning" ? "" : "!text-faint"}`}>{indexLabel(index)}</span>
            <span className="flex-1 text-[13.5px] leading-[1.6] text-soft">{issue.message}</span>
            {issue.suggestion && (
              <button
                disabled={applied}
                onClick={() => appendToPrompt(issue.suggestion)}
                title={issue.suggestion}
                className="label h-7 shrink-0 rounded-[3px] border border-ink px-2.5 !text-[11px] !text-ink hover:bg-ink hover:!text-paper disabled:border-rule disabled:!text-faint disabled:hover:bg-transparent"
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

function DryRunSection() {
  const dryRun = useStore((state) => state.dryRun);
  const runDryRun = useStore((state) => state.runDryRun);
  const prompt = useStore((state) => state.prompt);

  return (
    <div className="panel flex flex-col gap-3 p-4">
      <SectionLabel tone="ink" right={<span className="label !text-[11px] !text-muted">Plan only</span>}>
        Predicted outcome
      </SectionLabel>
      {dryRun.status === "idle" && <p className="text-[13.5px] leading-[1.7] text-muted">See which files an agent would touch and its plan, without editing anything.</p>}
      {dryRun.status === "running" && <p className="label !text-signal">Planning…</p>}
      {(dryRun.status === "done" || dryRun.status === "failed") && (
        <div className={`max-h-52 overflow-y-auto whitespace-pre-wrap text-[13.5px] leading-[1.7] ${dryRun.status === "failed" ? "text-signal" : "text-soft"}`}>{dryRun.text}</div>
      )}
      <OutlineButton glyph disabled={!prompt.trim() || dryRun.status === "running"} onClick={() => void runDryRun()}>
        {dryRun.status === "idle" ? "Predict" : "Predict again"}
      </OutlineButton>
    </div>
  );
}

