import { useState } from "react";
import { CHATGPT_PROVIDER, formatUsd } from "../lib/models";
import { modelLabel, useStore, type AgentTab } from "../store";
import { useUiStore } from "../uiStore";
import { agentState, AgentStatusIcon, isBusy, lastActivityAt, lastTask, timeAgo } from "./agentStatus";
import { Icon } from "./icons";
import { folderName } from "./ProjectMenu";

const needsAttention = (tab: AgentTab) => isBusy(tab) || agentState(tab).pill !== null;

function AgentRow({ tab, selected, onSelect }: { tab: AgentTab; selected: boolean; onSelect: () => void }) {
  const chatgptModels = useStore((state) => state.chatgptModels);
  const catalog = useStore((state) => state.skillCatalog);
  const state = agentState(tab);
  const task = lastTask(tab);
  const cost = tab.provider === CHATGPT_PROVIDER ? "Plan" : tab.costUsd !== null ? formatUsd(tab.costUsd) : "";
  const skills = tab.skills.map((id) => catalog.find((skill) => skill.id === id)?.name ?? id);
  return (
    <li>
      <button
        role="option"
        aria-selected={selected}
        onClick={onSelect}
        title={[`${tab.name} · ${modelLabel({ chatgptModels }, tab.model)}`, skills.length > 0 ? `Skills: ${skills.join(", ")}` : "No skills"].join("\n")}
        className={`mx-2 my-px flex w-[calc(100%-16px)] items-start gap-2.5 rounded-[6px] px-2.5 py-[9px] text-left transition ${selected ? "bg-sunk" : "hover:bg-sunk/60"}`}
      >
        <span className="mt-[3px] grid h-4 w-4 shrink-0 place-items-center">
          <AgentStatusIcon tab={tab} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="truncate text-[14.8px] font-semibold text-ink">{tab.name}</span>
          <span className="truncate text-[14px] text-muted">{task || `${modelLabel({ chatgptModels }, tab.model)} · no messages yet`}</span>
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
  const activeFilePath = useStore((state) => state.activeFilePath);
  const closedTabIds = useStore((state) => state.closedTabIds);
  const selectTab = useStore((state) => state.selectTab);
  const projectRoot = useStore((state) => state.projectRoot);
  const setDeployOpen = useUiStore((state) => state.setDeployOpen);
  const [attentionOnly, setAttentionOnly] = useState(false);

  const shown = attentionOnly ? tabs.filter(needsAttention) : tabs;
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
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {tabs.length === 0 ? (
          <p className="px-4 py-2 text-[14px] leading-[1.7] text-muted">
            {projectRoot ? "No agents yet. Deploy one, give it a name and the skills it needs, then chat with it in the middle." : "Open a project to deploy agents on it."}
          </p>
        ) : shown.length === 0 ? (
          <p className="px-4 py-2 text-[14px] leading-[1.7] text-muted">No agent is working or waiting for you.</p>
        ) : (
          <ul role="listbox" aria-label="Select agent" className="flex flex-col">
            {shown.map((tab) => (
              <AgentRow key={tab.id} tab={tab} selected={tab.id === activeTabId && !activeFilePath && !closedTabIds.includes(tab.id)} onSelect={() => selectTab(tab.id)} />
            ))}
          </ul>
        )}
      </div>

      {projectRoot && (
        <div className="flex shrink-0 items-center gap-2 border-t border-rule px-4 py-3 text-[13.5px] text-muted">
          <span className="label truncate !text-[11px] !text-soft">{projectName}</span>
          <span className="flex-1" />
          {tabs.length} agent{tabs.length === 1 ? "" : "s"} ·<span className="readout font-medium">{formatUsd(total)}</span>
        </div>
      )}
    </aside>
  );
}
