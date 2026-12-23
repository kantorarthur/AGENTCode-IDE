import { useState } from "react";
import type { SkillInfo } from "../lib/api";
import { askFirst } from "../lib/confirm";
import { CHATGPT_PROVIDER, formatUsd, LOCAL_PROVIDER } from "../lib/models";
import { modelLabel, skillFitsProject, useStore, type AgentTab } from "../store";
import { useUiStore } from "../uiStore";
import { agentState, AgentStatusIcon, isBusy, lastActivityAt, lastTask, timeAgo } from "./agentStatus";
import { Icon } from "./icons";
import { folderName } from "./ProjectMenu";
import { sameScope, scopeLabel, foldersOf } from "../lib/scope";
import { GitNotice } from "./GitNotice";
import { ScopeChips, ScopeDialog } from "./ScopeDialog";
import { SkillDialog } from "./SkillDialog";
import { Dropdown, MenuItem, MenuRule } from "./ui";
import { MessageText } from "./AgentChat";
import { AgentContextMenu, AgentDetails } from "./AgentDetails";

const needsAttention = (tab: AgentTab) => isBusy(tab) || agentState(tab).pill !== null;

function AgentRow({ tab, selected, onSelect, onMenu }: { tab: AgentTab; selected: boolean; onSelect: () => void; onMenu: (at: { x: number; y: number }) => void }) {
  const chatgptModels = useStore((state) => state.chatgptModels);
  const localModels = useStore((state) => state.localModels);
  const opencodeModels = useStore((state) => state.opencodeModels);
  const catalog = useStore((state) => state.skillCatalog);
  const state = agentState(tab);
  const task = lastTask(tab);
  const cost = tab.provider === CHATGPT_PROVIDER ? "Plan" : tab.provider === LOCAL_PROVIDER ? "Free" : tab.costUsd !== null ? formatUsd(tab.costUsd) : "";
  const scan = useStore((state) => state.scan);
  const skills = tab.skills.map((id) => catalog.find((skill) => skill.id === id)?.name ?? id);
  const works = scopeLabel(tab.scope, foldersOf(scan?.files.map((file) => file.path) ?? []));
  return (
    <li>
      <button
        role="option"
        aria-selected={selected}
        onClick={onSelect}
        onContextMenu={(event) => {
          event.preventDefault();
          onMenu({ x: event.clientX, y: event.clientY });
        }}
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            onMenu({ x: box.left + 24, y: box.bottom - 4 });
          }
        }}
        title={[`${tab.name} · ${modelLabel({ chatgptModels, localModels, opencodeModels }, tab.model)}`, skills.length > 0 ? `Skills: ${skills.join(", ")}` : "No skills", `Works on: ${works}`].join("\n")}
        className={`mx-2 my-px flex w-[calc(100%-16px)] items-start gap-2.5 rounded-[6px] px-2.5 py-[9px] text-left transition ${selected ? "bg-sunk" : "hover:bg-sunk/60"}`}
      >
        <span className="mt-[3px] grid h-4 w-4 shrink-0 place-items-center">
          <AgentStatusIcon tab={tab} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="truncate text-[14.8px] font-semibold text-ink">{tab.name}</span>
          <span className="truncate text-[14px] text-muted">{task || `${modelLabel({ chatgptModels, localModels, opencodeModels }, tab.model)} · no messages yet`}</span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-[5px]">
          {state.pill ? (
            <span className={`pill pill-${state.pill.tone}`}>{state.pill.text}</span>
          ) : (
            <span className="font-[family-name:var(--font-mono)] text-[13px] text-muted">{cost}</span>
          )}
          <span className="font-[family-name:var(--font-mono)] text-[13px] text-faint">{timeAgo(lastActivityAt(tab))}</span>
        </span>
      </button>
    </li>
  );
}

/** The right panel: the project's agents. Select one to open its chat in the middle. */
export function RunPanel({ width }: { width: number }) {
  const tabs = useStore((state) => state.tabs);
  const activeTabId = useStore((state) => state.activeTabId);
  const selectTab = useStore((state) => state.selectTab);
  const projectRoot = useStore((state) => state.projectRoot);
  const setDeployOpen = useUiStore((state) => state.setDeployOpen);
  const setAgentTree = useUiStore((state) => state.setAgentTree);
  const [attentionOnly, setAttentionOnly] = useState(false);
  // The right-click menu of an agent, and the agent whose details are open.
  const [menu, setMenu] = useState<{ tabId: string; at: { x: number; y: number } } | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const menuTab = menu ? tabs.find((tab) => tab.id === menu.tabId) : undefined;
  const detailsTab = detailsId ? tabs.find((tab) => tab.id === detailsId) : undefined;

  const shown = attentionOnly ? tabs.filter(needsAttention) : tabs;
  const selectedAgent = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const total = tabs.reduce((sum, tab) => sum + (tab.costUsd ?? 0), 0);
  const projectName = projectRoot ? folderName(projectRoot) : "";

  return (
    <aside aria-label="Agents" className="pane shrink-0" style={{ width }}>
      <div className="flex items-center justify-between px-4 pt-3.5 pb-2.5">
        <h2 className="flex min-w-0 items-baseline gap-1.5 text-[15.5px] font-[650]">
          Agents
          {projectName && <span className="truncate font-[family-name:var(--font-mono)] text-[12.5px] font-normal text-faint">· {projectName}</span>}
        </h2>
        <button
          aria-label="Only agents that need attention"
          title={attentionOnly ? "Show every agent" : "Only agents that are working or need you"}
          aria-pressed={attentionOnly}
          disabled={tabs.length === 0}
          onClick={() => setAttentionOnly(!attentionOnly)}
          className="icon-button"
        >
          <Icon name="filter" size={17} />
        </button>
      </div>
      <div className="flex gap-2 px-4 pb-3">
        <button className="pane-button primary" disabled={!projectRoot} title={projectRoot ? undefined : "Open a project first"} onClick={() => setDeployOpen(true)}>
          <Icon name="plus" size={15} />
          Deploy agent
        </button>
        <button className="pane-button" disabled={tabs.length === 0} title="Every agent and its helpers, live" onClick={() => setAgentTree(true)}>
          <Icon name="tree" size={15} />
          Agent tree
        </button>
      </div>
      <GitNotice className="mx-4 mb-3" />

      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {tabs.length === 0 ? (
          <p className="px-4 py-2 text-[14px] leading-[1.7] text-muted">
            {projectRoot ? "No agents yet. Deploy one, give it a name and the skills it needs, then chat with it in the middle." : "Open a project to deploy agents on it."}
          </p>
        ) : shown.length === 0 ? (
          <p className="px-4 py-2 text-[14px] leading-[1.7] text-muted">No agent is working or waiting for you.</p>
        ) : (
          <ul role="listbox" aria-label="Select agent" className="flex flex-col">
            {shown.map((tab) => (
              <AgentRow key={tab.id} tab={tab} selected={tab.id === activeTabId} onSelect={() => selectTab(tab.id)} onMenu={(at) => setMenu({ tabId: tab.id, at })} />
            ))}
          </ul>
        )}
        {selectedAgent && <AgentScope key={`scope-${selectedAgent.id}`} agent={selectedAgent} />}
        {selectedAgent && <AgentSkills key={selectedAgent.id} agent={selectedAgent} />}
        {selectedAgent && <PredictedOutcome agent={selectedAgent} />}
      </div>

      {projectRoot && (
        <div className="flex shrink-0 items-center gap-2 border-t border-rule px-4 py-3 text-[13.5px] text-muted">
          <span className="label truncate !text-[11px] !text-soft">{projectName}</span>
          <span className="flex-1" />
          {tabs.length} agent{tabs.length === 1 ? "" : "s"} ·<span className="readout font-medium">{formatUsd(total)}</span>
        </div>
      )}
      {menu && menuTab && <AgentContextMenu tab={menuTab} at={menu.at} onDetails={() => setDetailsId(menuTab.id)} onClose={() => setMenu(null)} />}
      {detailsTab && <AgentDetails tab={detailsTab} onClose={() => setDetailsId(null)} />}
    </aside>
  );
}

/** The files and folders the selected agent may change, changed here. A change made during a
 * conversation is told to the agent with the next message. */
function AgentScope({ agent }: { agent: AgentTab }) {
  const setAgentScope = useStore((state) => state.setAgentScope);
  const [choosing, setChoosing] = useState(false);
  const pending = agent.started && !sameScope(agent.scopeSent, agent.scope);
  return (
    <section aria-label={`What ${agent.name} works on`} className="mt-3 border-t border-rule px-4 pt-4">
      <div className="mb-2.5 flex items-baseline gap-2">
        <h3 className="min-w-0 truncate text-[15.5px] font-[650]">{agent.name} works on</h3>
        <span className="flex-1" />
        {pending ? (
          <span className="shrink-0 text-[12.5px] text-signal">Applies with the next message</span>
        ) : (
          <button className="shrink-0 text-[12.5px] text-signal hover:underline" onClick={() => setChoosing(true)}>
            Change
          </button>
        )}
      </div>
      <button onClick={() => setChoosing(true)} title="Choose the files and folders it may change" className="w-full rounded-[8px] border border-rule px-3 py-2.5 text-left transition hover:border-rule-strong">
        <ScopeChips scope={agent.scope} />
      </button>
      {choosing && <ScopeDialog agentName={agent.name} initial={agent.scope} onSave={(scope) => setAgentScope(agent.id, scope)} onClose={() => setChoosing(false)} />}
    </section>
  );
}

/** The selected agent's skills as large cards, switched on and off here. A change made during a
 * conversation is told to the agent with the next message. */
function AgentSkills({ agent }: { agent: AgentTab }) {
  const catalog = useStore((state) => state.skillCatalog);
  const detection = useStore((state) => state.detection);
  const setAgentSkills = useStore((state) => state.setAgentSkills);
  const hideSkillForAgent = useStore((state) => state.hideSkillForAgent);
  const showSkillsForAgent = useStore((state) => state.showSkillsForAgent);
  const deleteSkill = useStore((state) => state.deleteSkill);
  const builtinSkills = useStore((state) => state.builtinSkills);
  // A skill open in the editor; "new" adds one.
  const [viewing, setViewing] = useState<SkillInfo | "new" | null>(null);
  const shown = catalog.filter((skill) => !agent.hiddenSkills.includes(skill.id));
  const removed = catalog.filter((skill) => agent.hiddenSkills.includes(skill.id));
  const deleteEverywhere = async (skill: SkillInfo) => {
    const builtin = builtinSkills.some((candidate) => candidate.id === skill.id);
    const question = builtin
      ? `Delete ${skill.name} everywhere? Every agent loses it and it is no longer shown. You can bring it back in Settings, Skills.`
      : `Delete your skill ${skill.name}? Every agent loses it. This cannot be undone.`;
    if (await askFirst(question)) {
      void deleteSkill(skill.id);
    }
  };
  const pending = agent.started && (agent.skills.length !== agent.skillsSent.length || agent.skills.some((id) => !agent.skillsSent.includes(id)));
  const toggle = (id: string) => setAgentSkills(agent.id, agent.skills.includes(id) ? agent.skills.filter((skill) => skill !== id) : [...agent.skills, id]);

  return (
    <section aria-label={`${agent.name}'s skills`} className="mt-3 border-t border-rule px-4 pt-4">
      <div className="mb-3 flex items-baseline gap-2">
        <h3 className="min-w-0 truncate text-[15.5px] font-[650]">{agent.name}'s skills</h3>
        <span className="flex-1" />
        {pending && <span className="shrink-0 text-[12.5px] text-signal">Applies with the next message</span>}
      </div>
      <div className="grid grid-cols-2 gap-2">
        {shown.map((skill) => {
          const enabled = agent.skills.includes(skill.id);
          // A skill for other languages cannot be turned on in this project (it can always be turned off).
          const locked = !enabled && !skillFitsProject(skill, detection);
          return (
            <div
              key={skill.id}
              className={`relative rounded-[8px] border transition ${enabled ? "border-signal-line/70 bg-signal-line/[0.06]" : "border-rule hover:border-rule-strong"} ${locked ? "opacity-50" : ""}`}
            >
              <button
                role="switch"
                aria-checked={enabled}
                aria-label={skill.name}
                disabled={locked}
                title={locked ? "Only for C and C++ projects" : undefined}
                onClick={() => toggle(skill.id)}
                className="flex min-h-[112px] w-full flex-col items-start gap-1.5 p-3.5 pr-10 text-left disabled:cursor-not-allowed"
              >
                <span className="flex items-center gap-2">
                  <span aria-hidden="true" className={`relative h-4 w-[30px] rounded-full border transition ${enabled ? "border-signal-line bg-signal-line" : "border-rule-strong"}`}>
                    <span className={`absolute top-[2px] h-2.5 w-2.5 rounded-full transition-all ${enabled ? "left-[16px] bg-paper" : "left-[2px] bg-rule-strong"}`} />
                  </span>
                  <span className={`text-[11.5px] font-semibold tracking-[0.05em] uppercase ${enabled ? "text-signal" : "text-faint"}`}>{enabled ? "Engaged" : locked ? "C/C++ only" : "Off"}</span>
                </span>
                <span className="mt-0.5 text-[16px] leading-tight font-semibold text-ink">{skill.name}</span>
                <span className="text-[13.5px] leading-snug text-muted">{skill.summary}</span>
              </button>
              <button
                aria-label={`Show or edit what ${skill.name} tells the agent`}
                title="Show or edit what the agent reads"
                onClick={() => setViewing(skill)}
                className="absolute top-2.5 right-2.5 grid h-7 w-7 place-items-center rounded-[5px] text-faint transition hover:bg-sunk hover:text-ink"
              >
                <Icon name="pencil" size={14} />
              </button>
              <div className="absolute top-10 right-2.5">
                <Dropdown
                  align="right"
                  width={250}
                  trigger={({ open, toggle }) => (
                    <button
                      aria-label={`Remove ${skill.name}`}
                      title="Remove this skill"
                      aria-haspopup="menu"
                      aria-expanded={open}
                      onClick={toggle}
                      className={`grid h-7 w-7 place-items-center rounded-[5px] transition hover:bg-sunk hover:text-ink ${open ? "bg-sunk text-ink" : "text-faint"}`}
                    >
                      <Icon name="dots" size={14} />
                    </button>
                  )}
                >
                  {(close) => (
                    <>
                      <MenuItem
                        detail="Other agents keep it"
                        onClick={() => {
                          close();
                          hideSkillForAgent(agent.id, skill.id);
                        }}
                      >
                        Remove from {agent.name}
                      </MenuItem>
                      <MenuRule />
                      <MenuItem
                        danger
                        detail="Every agent, every project"
                        onClick={() => {
                          close();
                          deleteEverywhere(skill);
                        }}
                      >
                        Delete everywhere
                      </MenuItem>
                    </>
                  )}
                </Dropdown>
              </div>
            </div>
          );
        })}
        <button
          onClick={() => setViewing("new")}
          className="flex min-h-[112px] flex-col items-start justify-center gap-1 rounded-[8px] border border-dashed border-rule p-3.5 text-left text-muted transition hover:border-ink hover:text-ink"
        >
          <Icon name="plus" size={20} />
          <span className="text-[16px] font-semibold text-ink">Add skill</span>
          <span className="text-[13.5px] leading-snug">Your own rules for agents</span>
        </button>
      </div>
      <p className="mt-2.5 text-[12.5px] leading-[1.6] text-faint">Only {agent.name} reads these; nothing is written into your project.</p>
      {removed.length > 0 && (
        <div className="mt-1.5 flex items-center gap-2 text-[12.5px] text-muted">
          <span>
            {removed.length} removed from {agent.name}
          </span>
          <Dropdown
            width={260}
            trigger={({ toggle }) => (
              <button onClick={toggle} aria-haspopup="menu" className="text-signal hover:underline">
                Bring back
              </button>
            )}
          >
            {(close) => (
              <>
                {removed.map((skill) => (
                  <MenuItem
                    key={skill.id}
                    onClick={() => {
                      close();
                      showSkillsForAgent(agent.id, skill.id);
                    }}
                  >
                    {skill.name}
                  </MenuItem>
                ))}
                {removed.length > 1 && (
                  <>
                    <MenuRule />
                    <MenuItem
                      onClick={() => {
                        close();
                        showSkillsForAgent(agent.id);
                      }}
                    >
                      All of them
                    </MenuItem>
                  </>
                )}
              </>
            )}
          </Dropdown>
        </div>
      )}
      {viewing && <SkillDialog skill={viewing === "new" ? undefined : viewing} onClose={() => setViewing(null)} />}
    </section>
  );
}

/** A plan for the message being written to the selected agent: which files it would touch, with
 * nothing edited. */
function PredictedOutcome({ agent }: { agent: AgentTab }) {
  const dryRun = useStore((state) => state.dryRun);
  const runDryRun = useStore((state) => state.runDryRun);
  const prompt = useStore((state) => state.prompt);
  return (
    <section aria-label="Predicted outcome" className="mt-4 border-t border-rule px-4 pt-4">
      <div className="mb-2 flex items-baseline gap-2">
        <h3 className="text-[15.5px] font-[650]">Predicted outcome</h3>
        <span className="flex-1" />
        <span className="label !text-[11px] !text-faint">Plan only</span>
      </div>
      {dryRun.status === "idle" && (
        <p className="text-[13.5px] leading-[1.65] text-muted">See which files {agent.name} would touch for the message you are writing, and its plan, without editing anything.</p>
      )}
      {dryRun.status === "running" && <p className="text-[13.5px] text-signal">Planning…</p>}
      {(dryRun.status === "done" || dryRun.status === "failed") && (
        <div className={`max-h-64 overflow-y-auto rounded-[8px] border border-rule bg-paper px-3 py-2.5 text-[13.5px] leading-[1.65] break-words whitespace-pre-wrap ${dryRun.status === "failed" ? "text-signal" : "text-soft"}`}>
          <MessageText text={dryRun.text} />
        </div>
      )}
      <button
        className="pane-button mt-3"
        disabled={!prompt.trim() || dryRun.status === "running"}
        title={prompt.trim() ? undefined : `Write a message to ${agent.name} first`}
        onClick={() => void runDryRun()}
      >
        <Icon name="chart" size={15} />
        {dryRun.status === "idle" ? "Predict" : dryRun.status === "running" ? "Predicting…" : "Predict again"}
      </button>
    </section>
  );
}
