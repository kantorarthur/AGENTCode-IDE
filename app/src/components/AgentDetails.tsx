import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { askFirst } from "../lib/confirm";
import { CHATGPT_PROVIDER, formatTokens, formatUsd, LOCAL_PROVIDER, OPENCODE_PROVIDER, providerLabel } from "../lib/models";
import { foldersOf, scopeLabel } from "../lib/scope";
import { modelLabel, useStore, type AgentTab } from "../store";
import { agentState, isBusy, lastActivityAt, openAgent, timeAgo } from "./agentStatus";
import { Icon } from "./icons";
import { MenuItem, MenuRule } from "./ui";

/** Asks first, then deletes the agent: its chat, worktree and changes not accepted. */
export async function confirmDeleteAgent(tab: AgentTab, removeAgent: (tabId: string) => Promise<void>): Promise<boolean> {
  const pending = tab.changes.length > 0 ? ` Its ${tab.changes.length} changed file${tab.changes.length === 1 ? "" : "s"} you have not accepted ${tab.changes.length === 1 ? "is" : "are"} lost.` : "";
  if (!(await askFirst(`Delete ${tab.name} from this project? Its chat and its worktree are deleted.${pending} This cannot be undone.`))) {
    return false;
  }
  void removeAgent(tab.id);
  return true;
}

function engineOf(provider: string): string {
  return provider === CHATGPT_PROVIDER ? "Codex on your ChatGPT plan" : provider === LOCAL_PROVIDER ? "Codex on your model server" : provider === OPENCODE_PROVIDER ? "OpenCode" : "Claude agent CLI";
}

function statusOf(tab: AgentTab): string {
  if (isBusy(tab)) {
    return tab.status === "verifying" ? "Checking its changes" : "Working";
  }
  const pill = agentState(tab).pill;
  if (pill) {
    return pill.text;
  }
  return tab.status === "stopped" ? "Stopped" : tab.messages.length === 0 ? "No messages yet" : "Waiting for you";
}

function formatDate(at: number): string {
  return new Date(at).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function Row({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[150px_1fr] items-baseline gap-4 border-t border-rule py-2.5 first:border-t-0">
      <dt className="label !text-[11px]">{label}</dt>
      <dd className={`min-w-0 text-[14px] break-words text-ink select-text ${mono ? "font-[family-name:var(--font-mono)] text-[13px]" : ""}`}>{children}</dd>
    </div>
  );
}

/** Everything about one agent: its model, what it used and cost, what it works on, where its work is. */
export function AgentDetails({ tab, onClose }: { tab: AgentTab; onClose: () => void }) {
  const chatgptModels = useStore((state) => state.chatgptModels);
  const localModels = useStore((state) => state.localModels);
  const opencodeModels = useStore((state) => state.opencodeModels);
  const catalog = useStore((state) => state.skillCatalog);
  const builtinSkills = useStore((state) => state.builtinSkills);
  const scan = useStore((state) => state.scan);
  const removeAgent = useStore((state) => state.removeAgent);
  const folders = useMemo(() => foldersOf(scan?.files.map((file) => file.path) ?? []), [scan]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const asked = tab.messages.filter((message) => message.role === "user").length;
  const answers = tab.messages.filter((message) => message.role === "agent").length;
  const failed = tab.messages.filter((message) => message.role === "agent" && message.failed).length;
  const skills = tab.skills.map((id) => catalog.find((skill) => skill.id === id)?.name ?? builtinSkills.find((skill) => skill.id === id)?.name ?? id);
  const cost = tab.provider === CHATGPT_PROVIDER ? "Included in your ChatGPT plan" : tab.provider === LOCAL_PROVIDER ? "Free (your own server)" : tab.costUsd !== null ? formatUsd(tab.costUsd) : "$0.00";
  const last = lastActivityAt(tab);
  const total = tab.totalInputTokens + tab.totalOutputTokens;

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-6" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="agent-details-title" className="panel flex max-h-[88vh] w-full max-w-[600px] flex-col !bg-raised shadow-[0_20px_60px_rgba(0,0,0,0.25)]">
        <div className="flex items-center gap-4 border-b border-rule px-6 py-4">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="label !text-[11px] !text-muted">Agent details</span>
            <h2 id="agent-details-title" className="truncate text-[20px] leading-tight font-semibold text-ink">
              {tab.name}
            </h2>
          </div>
          <button type="button" aria-label="Close" className="text-muted hover:text-signal" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-2">
          <dl>
            <Row label="Name">{tab.name}</Row>
            <Row label="Model">
              {modelLabel({ chatgptModels, localModels, opencodeModels }, tab.model)} · {providerLabel(tab.provider)}
              {modelLabel({ chatgptModels, localModels, opencodeModels }, tab.model) !== tab.model && <span className="ml-2 font-[family-name:var(--font-mono)] text-[12.5px] text-muted">{tab.model}</span>}
            </Row>
            <Row label="Runs on">{engineOf(tab.provider)}</Row>
            <Row label="Status">{statusOf(tab)}</Row>
            <Row label="Deployed">{tab.createdAt ? formatDate(tab.createdAt) : "Before details were kept"}</Row>
            <Row label="Last activity">{last ? `${timeAgo(last)} · ${formatDate(last)}` : "None yet"}</Row>
          </dl>

          <h3 className="label mt-4 mb-1 !text-[11px] !text-signal">Usage</h3>
          <dl>
            <Row label="Tokens">
              {total === 0 ? (
                "None yet"
              ) : (
                <>
                  <span className="readout font-medium">{formatTokens(total)}</span> in all · {formatTokens(tab.totalInputTokens)} read, {formatTokens(tab.totalOutputTokens)} written
                </>
              )}
            </Row>
            {tab.runs > 0 && (
              <Row label="Last answer">
                {formatTokens(tab.inputTokens)} read, {formatTokens(tab.outputTokens)} written{tab.turns > 0 ? ` · ${tab.turns} step${tab.turns === 1 ? "" : "s"}` : ""}
              </Row>
            )}
            <Row label="Cost">{cost}</Row>
            <Row label="Messages">
              {asked} sent · {answers} answer{answers === 1 ? "" : "s"}
              {failed > 0 ? ` (${failed} failed)` : ""}
            </Row>
          </dl>

          <h3 className="label mt-4 mb-1 !text-[11px] !text-signal">Work</h3>
          <dl>
            <Row label="Works on">{scopeLabel(tab.scope, folders)}</Row>
            <Row label="Skills">{skills.length > 0 ? skills.join(", ") : "None"}</Row>
            <Row label="Waiting to accept">{tab.changes.length === 0 ? "No changes" : `${tab.changes.length} file${tab.changes.length === 1 ? "" : "s"}`}</Row>
            {tab.taskId && <Row label="Task">{tab.taskId}</Row>}
            <Row label="Worktree" mono>
              .agentic_ide/worktrees/{tab.id}
            </Row>
            <Row label="Branch" mono>
              agentic/{tab.id}
            </Row>
            {(tab.provider === "anthropic" ? tab.started : tab.threadId) && (
              <Row label="Conversation" mono>
                {tab.provider === "anthropic" ? tab.sessionId : tab.threadId}
              </Row>
            )}
          </dl>
        </div>

        <div className="flex items-center gap-4 border-t border-rule px-6 py-4">
          <button
            type="button"
            className="label !text-[11.5px] !text-signal hover:underline"
            onClick={async () => {
              if (await confirmDeleteAgent(tab, removeAgent)) {
                onClose();
              }
            }}
          >
            Delete agent from project
          </button>
          <span className="flex-1" />
          <button type="button" className="label !text-[11.5px] hover:!text-ink" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** The menu a right click on an agent opens, at the pointer. */
export function AgentContextMenu({ tab, at, onDetails, onClose }: { tab: AgentTab; at: { x: number; y: number }; onDetails: () => void; onClose: () => void }) {
  const removeAgent = useStore((state) => state.removeAgent);
  const stopAgent = useStore((state) => state.stopAgent);
  const cancelVerification = useStore((state) => state.cancelVerification);
  const sendMessage = useStore((state) => state.sendMessage);
  const asked = tab.messages.filter((message) => message.role === "user").at(-1);
  // Its last run was stopped or did not finish: the same message can be sent again.
  const unanswered = !isBusy(tab) && asked !== undefined && tab.messages.filter((message) => message.role === "agent").at(-1)?.failed === true;
  const pick = (action: () => unknown) => () => {
    onClose();
    void action();
  };
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(at);
  // The latest onClose, so a re-render of the list does not set the menu up again.
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const onClose = () => close.current();
    // Kept inside the window.
    const box = menu.current?.getBoundingClientRect();
    if (box) {
      setPosition({ x: Math.max(8, Math.min(at.x, window.innerWidth - box.width - 8)), y: Math.max(8, Math.min(at.y, window.innerHeight - box.height - 8)) });
    }
    menu.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [at]);

  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label={`${tab.name} actions`}
      className="fixed z-[160] flex w-[240px] flex-col rounded-[8px] border border-rule bg-raised py-1.5 shadow-[0_12px_40px_rgba(0,0,0,0.22)]"
      style={{ left: position.x, top: position.y }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {isBusy(tab) && <MenuItem onClick={pick(() => (tab.status === "verifying" ? cancelVerification(tab.id) : stopAgent(tab.id)))}>{tab.status === "verifying" ? "Stop building and testing" : "Stop"}</MenuItem>}
      {unanswered && (
        <MenuItem detail={asked.text.split("\n")[0]} onClick={pick(() => sendMessage(tab.id, asked.text, asked.fromReview))}>
          Try again
        </MenuItem>
      )}
      {!isBusy(tab) && tab.changes.length > 0 && (
        <MenuItem
          onClick={pick(() => openAgent(tab.id, { path: null }))}
        >
          See its changes
        </MenuItem>
      )}
      <MenuItem onClick={pick(onDetails)}>Show details</MenuItem>
      <MenuRule />
      <MenuItem
        danger
        onClick={pick(() => confirmDeleteAgent(tab, removeAgent))}
      >
        Delete agent from project
      </MenuItem>
    </div>,
    document.body,
  );
}
