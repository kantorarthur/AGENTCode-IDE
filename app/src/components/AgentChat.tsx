import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DiffEditor } from "@monaco-editor/react";
import type { ChangedFile, SkillInfo } from "../lib/api";
import { colorLanguageForPath, languageColor } from "../lib/fileColors";
import { diffLines, previewLines, type LineDiff } from "../lib/lineDiff";
import { CHATGPT_PROVIDER, formatTokens, formatUsd } from "../lib/models";
import { languageForPath } from "../lib/monaco";
import { editorTheme } from "../lib/theme";
import { modelLabel, skillFitsProject, useStore, type AgentTab } from "../store";
import { useUiStore } from "../uiStore";
import { formatDuration, isBusy } from "./agentStatus";
import { Icon } from "./icons";
import { SkillDialog } from "./SkillDialog";
import { VerificationPanel } from "./VerificationPanel";

const EMPTY_MAP: Record<string, string> = {};
const MAX_CARDS = 5;

/** Line diffs of an agent's changed files, computed once per change list. */
function useDiffs(changes: ChangedFile[]): Map<string, LineDiff> {
  return useMemo(() => new Map(changes.filter((change) => !change.too_large).map((change) => [change.path, diffLines(change.original, change.modified)])), [changes]);
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

/** The agent on screen: its worktree and actions, the conversation, and the message box. */
export function AgentChat({ tab }: { tab: AgentTab }) {
  const acceptTab = useStore((state) => state.acceptTab);
  const resetChanges = useStore((state) => state.resetChanges);
  const stopAgent = useStore((state) => state.stopAgent);
  const cancelVerification = useStore((state) => state.cancelVerification);
  const newChat = useStore((state) => state.newChat);
  const removeAgent = useStore((state) => state.removeAgent);
  const diffView = useUiStore((state) => state.diffView);
  const setDiffView = useUiStore((state) => state.setDiffView);
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [accepting, setAccepting] = useState(false);
  const diffs = useDiffs(tab.changes);

  const busy = isBusy(tab);
  const working = tab.status === "starting" || tab.status === "running";
  const canAccept = tab.changes.length > 0 && !busy;
  const added = [...diffs.values()].reduce((total, diff) => total + diff.added, 0);
  const removed = [...diffs.values()].reduce((total, diff) => total + diff.removed, 0);
  const showingDiff = diffView?.tabId === tab.id && tab.changes.length > 0;

  const accept = async (force: boolean) => {
    setAccepting(true);
    try {
      setConflicts(await acceptTab(tab.id, force));
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="@container flex shrink-0 items-center gap-4 border-b border-rule px-[18px] py-2.5 text-[14px] whitespace-nowrap text-muted [&>button]:shrink-0">
        <span className="flex min-w-[90px] items-center gap-[7px] text-soft" title={`The git branch of this agent's worktree: agentic/${tab.id}`}>
          <Icon name="branch" size={15} />
          <span className="truncate font-[family-name:var(--font-mono)] text-[13.5px]">agentic/{tab.id}</span>
        </span>
        <span className="flex-1" />
        {tab.changes.length > 0 && (
          <span className="shrink-0 font-[family-name:var(--font-mono)] text-[13.5px]">
            <span className="hidden @min-[720px]:inline">
              {tab.changes.length} file{tab.changes.length === 1 ? "" : "s"}{" "}
            </span>
            <span className="text-ok">+{added}</span> <span className="text-signal">−{removed}</span>
          </span>
        )}
        <button
          className="text-action"
          disabled={busy || tab.messages.length === 0}
          title="Start a new conversation; the agent's changes stay"
          onClick={() => window.confirm(`Start a new chat with ${tab.name}? It forgets this conversation; its changes stay.`) && newChat(tab.id)}
        >
          New chat
        </button>
        <button
          className="text-action hover:!text-signal"
          title="Remove the agent, its chat and the changes you have not accepted"
          onClick={() => window.confirm(`Remove ${tab.name}? Its chat and the changes you have not accepted are deleted.`) && void removeAgent(tab.id)}
        >
          Remove
        </button>
        <span className="vertical-rule !mx-0" />
        <button
          className="ghost-button"
          disabled={!busy}
          title={tab.status === "verifying" ? "Stop building and testing" : "Stop the agent"}
          onClick={() => void (tab.status === "verifying" ? cancelVerification(tab.id) : stopAgent(tab.id))}
        >
          Stop
        </button>
        <button
          className="ghost-button"
          disabled={busy || accepting || tab.changes.length === 0}
          title="Throws away what the agent changed since you last accepted; the agent and its chat stay"
          onClick={() => window.confirm(`Discard the changes ${tab.name} made since you last accepted?`) && void resetChanges(tab.id)}
        >
          Discard
        </button>
        <button className="ink-button" disabled={!canAccept || accepting} title="Copy the agent's changes into your project" onClick={() => void accept(false)}>
          Accept diff
        </button>
      </div>

      {conflicts.length > 0 && (
        <div className="mx-[18px] mt-3 flex flex-wrap items-center gap-3 rounded-[8px] border border-signal-line px-4 py-3 text-[14px] text-soft">
          <span className="flex-1">
            You changed these files since the agent started: <span className="text-signal">{conflicts.join(", ")}</span>
          </span>
          <button className="ghost-button !border-signal-line !text-signal" onClick={() => void accept(true)}>
            Overwrite
          </button>
          <button className="ghost-button" onClick={() => setConflicts([])}>
            Cancel
          </button>
        </div>
      )}
      {tab.error && <div className="mx-[18px] mt-3 rounded-[8px] border border-signal-line px-4 py-2.5 text-[14px] text-signal">{tab.error}</div>}

      {showingDiff ? (
        <DiffPane tab={tab} diffs={diffs} path={diffView?.path ?? null} onBack={() => setDiffView(null)} onSelect={(path) => setDiffView({ tabId: tab.id, path })} />
      ) : (
        <Transcript tab={tab} diffs={diffs} working={working} />
      )}

      <SuggestionStrip />
      <Composer tab={tab} />
      <ComposerBar tab={tab} />
    </div>
  );
}

/** Text of a message: `code` spans and ``` blocks in the mono font, the rest as written. */
function MessageText({ text }: { text: string }) {
  const parts = text.split(/(```[\s\S]*?```)/g);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith("```") && part.endsWith("```") && part.length >= 6) {
          const body = part.slice(3, -3).replace(/^[\w+-]*\n/, "");
          return (
            <pre key={index} className="my-2 overflow-x-auto rounded-[6px] border border-rule bg-sunk px-3.5 py-2.5 font-[family-name:var(--font-mono)] text-[13.3px] leading-[1.7] text-ink">
              {body}
            </pre>
          );
        }
        return (
          <Fragment key={index}>
            {part.split(/(`[^`\n]+`)/g).map((piece, pieceIndex) =>
              piece.startsWith("`") && piece.endsWith("`") && piece.length > 2 ? (
                <code key={pieceIndex} className="rounded-[4px] border border-rule bg-sunk px-1.5 py-px font-[family-name:var(--font-mono)] text-[13.8px]">
                  {piece.slice(1, -1)}
                </code>
              ) : (
                <Fragment key={pieceIndex}>{piece}</Fragment>
              ),
            )}
          </Fragment>
        );
      })}
    </>
  );
}

/** "Read 4 files, ran 2 commands" from the agent's tool calls; "12 steps" when they are not recognised. */
function summarizeSteps(activity: string[]): string {
  const read = new Set<string>();
  const edited = new Set<string>();
  let commands = 0;
  let searches = 0;
  for (const line of activity) {
    const [tool, ...rest] = line.split(" ");
    const target = rest.join(" ");
    if (tool === "Read") {
      read.add(target);
    } else if (tool === "Edit" || tool === "Write" || tool === "MultiEdit" || tool === "NotebookEdit") {
      edited.add(target);
    } else if (tool === "Bash") {
      ++commands;
    } else if (tool === "Grep" || tool === "Glob" || tool === "LS") {
      ++searches;
    }
  }
  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const parts = [
    read.size > 0 ? `Read ${plural(read.size, "file", "files")}` : "",
    searches > 0 ? `searched ${plural(searches, "time", "times")}` : "",
    edited.size > 0 ? `edited ${plural(edited.size, "file", "files")}` : "",
    commands > 0 ? `ran ${plural(commands, "command", "commands")}` : "",
  ].filter(Boolean);
  if (parts.length === 0) {
    return plural(activity.length, "step", "steps");
  }
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function Steps({ activity }: { activity: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-[9px] self-start text-[14.5px] text-muted hover:text-ink">
        <Icon name="steps" size={16} />
        {summarizeSteps(activity)}
        <Icon name={open ? "caret" : "chevronRight"} size={12} strokeWidth={2} />
      </button>
      {open && (
        <div className="flex flex-col rounded-[6px] border border-rule bg-sunk/60 px-3.5 py-2 font-[family-name:var(--font-mono)] text-[12.8px] leading-[1.9] text-soft">
          {activity.map((line, index) => (
            <div key={index} className="flex gap-3">
              <span className="w-7 shrink-0 text-right text-faint">{String(index + 1).padStart(2, "0")}</span>
              <span className="min-w-0 break-words whitespace-pre-wrap">{line}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Transcript({ tab, diffs, working }: { tab: AgentTab; diffs: Map<string, LineDiff>; working: boolean }) {
  const chatgptModels = useStore((state) => state.chatgptModels);
  const catalog = useStore((state) => state.skillCatalog);
  const dryRun = useStore((state) => state.dryRun);
  const busy = isBusy(tab);
  const now = useNow(busy);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastUser = tab.messages.map((message) => message.role).lastIndexOf("user");
  const skillNames = tab.skillsSent.map((id) => catalog.find((skill) => skill.id === id)?.name ?? id);

  // Stays at the bottom while new lines arrive, unless the user scrolled up to read.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && stick.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [tab.messages.length, tab.activity.length, tab.changes, tab.verification.length, tab.status, dryRun.status]);

  return (
    <div
      ref={scroller}
      onScroll={(event) => {
        const element = event.currentTarget;
        stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
      }}
      aria-label="Conversation"
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-3.5 px-9 pt-5 pb-4">
        {tab.messages.map((message, index) => {
          if (message.role === "note") {
            return (
              <div key={index} className="label self-center !text-[10.5px] !text-faint">
                {message.text}
              </div>
            );
          }
          if (message.role === "agent") {
            return (
              <div key={index} className="flex flex-col gap-1">
                <div className={`text-[15.5px] leading-[1.65] break-words whitespace-pre-wrap ${message.failed ? "text-signal" : "text-ink"}`}>
                  <MessageText text={message.text} />
                </div>
                {message.costUsd != null && <span className="font-[family-name:var(--font-mono)] text-[12px] text-faint">{formatUsd(message.costUsd)}</span>}
              </div>
            );
          }
          const reply = tab.messages.slice(index + 1).find((candidate) => candidate.role !== "note");
          const latest = index === lastUser;
          const duration = reply?.role === "agent" ? `Worked for ${formatDuration(reply.at - message.at)}` : latest && busy ? `Working for ${formatDuration(now - message.at)}` : "";
          const meta = [duration, latest ? modelLabel({ chatgptModels }, tab.model) : "", latest ? skillNames.join(", ") : ""].filter(Boolean).join(" · ");
          return (
            <Fragment key={index}>
              <div className="max-w-[70%] self-end rounded-[8px] border border-rule bg-sunk px-4 py-[9px] text-[15.5px] leading-[1.55] break-words whitespace-pre-wrap">
                <MessageText text={message.text} />
              </div>
              {meta && <div className="border-b border-rule pb-2 text-[14px] text-faint">{meta}</div>}
              {latest && tab.activity.length > 0 && <Steps activity={tab.activity} />}
            </Fragment>
          );
        })}

        {tab.changes.length > 0 && (
          <>
            {tab.changes.slice(0, MAX_CARDS).map((change) => (
              <ChangeCard key={change.path} tab={tab} change={change} diff={diffs.get(change.path) ?? null} />
            ))}
            {tab.changes.length > MAX_CARDS && (
              <button className="self-start text-[14px] text-muted hover:text-ink" onClick={() => useUiStore.getState().setDiffView({ tabId: tab.id, path: tab.changes[MAX_CARDS]!.path })}>
                + {tab.changes.length - MAX_CARDS} more files · open the full diff
              </button>
            )}
          </>
        )}

        <VerificationPanel tab={tab} />

        {dryRun.status !== "idle" && <PredictionCard />}

        {busy && (
          <div className="flex items-center gap-[9px] text-[15px] text-soft">
            <Icon name="sparkle" size={17} className="animate-pulse text-signal" />
            <span className="truncate">
              {tab.status === "verifying" ? "Building and testing the changes…" : working ? (tab.activity.at(-1) ?? "Thinking…") : "Starting…"}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function FileIcon({ path }: { path: string }) {
  const theme = useStore((state) => state.theme);
  const profileLanguages = useStore((state) => state.detection?.monaco ?? EMPTY_MAP);
  const language = languageColor(colorLanguageForPath(path, languageForPath(path, profileLanguages)), theme);
  return <Icon name="file" size={15} style={{ color: language?.color }} className={language ? "" : "text-faint"} />;
}

/** One changed file in the chat: what changed around the edits, and a way to the full diff. */
function ChangeCard({ tab, change, diff }: { tab: AgentTab; change: ChangedFile; diff: LineDiff | null }) {
  const setDiffView = useUiStore((state) => state.setDiffView);
  const rows = useMemo(() => (diff ? previewLines(diff) : []), [diff]);
  return (
    <div className="overflow-hidden rounded-[8px] border border-rule">
      <div className="flex items-center gap-2.5 bg-sunk px-3.5 py-[9px] text-[14px]">
        <FileIcon path={change.path} />
        <span className="min-w-0 truncate font-[family-name:var(--font-mono)] text-[13.5px]">{change.path}</span>
        {diff && (
          <span className="shrink-0 font-[family-name:var(--font-mono)] text-[13.5px]">
            <span className="text-ok">+{diff.added}</span> <span className="text-signal">−{diff.removed}</span>
          </span>
        )}
        {change.status !== "modified" && <span className="label shrink-0 !text-[10.5px] !text-faint">{change.status === "added" ? "New file" : "Deleted"}</span>}
        <span className="flex-1" />
        <button className="shrink-0 text-[13.5px] text-muted hover:text-ink" onClick={() => setDiffView({ tabId: tab.id, path: change.path })}>
          Open diff
        </button>
      </div>
      {change.too_large ? (
        <div className="px-3.5 py-2.5 text-[13.5px] text-muted">Larger than 1 MB; open the full diff to review it.</div>
      ) : (
        <div className="overflow-x-auto py-1.5 font-[family-name:var(--font-mono)] text-[13.3px] leading-[1.75]">
          {rows.map((line, index) =>
            line === null ? (
              <div key={index} className="px-3.5 text-faint">
                ⋯
              </div>
            ) : (
              <div
                key={index}
                className={`px-3.5 whitespace-pre ${
                  line.kind === "add"
                    ? "bg-ok/12 text-ink"
                    : line.kind === "del"
                      ? "bg-signal-line/12 text-muted line-through decoration-signal-line"
                      : "text-muted"
                }`}
              >
                <span className="inline-block w-[34px] text-faint no-underline">{line.number}</span>
                {line.text}
              </div>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** The full diff of the agent's changes, file by file, in place of the conversation. */
function DiffPane({ tab, diffs, path, onBack, onSelect }: { tab: AgentTab; diffs: Map<string, LineDiff>; path: string | null; onBack: () => void; onSelect: (path: string) => void }) {
  const theme = useStore((state) => state.theme);
  const profileLanguages = useStore((state) => state.detection?.monaco ?? EMPTY_MAP);
  const file = tab.changes.find((change) => change.path === path) ?? tab.changes[0]!;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-[18px] py-2.5">
        <button className="flex items-center gap-1.5 text-[14px] text-muted hover:text-ink" onClick={onBack}>
          <Icon name="chevronLeft" size={14} strokeWidth={2} />
          Back to chat
        </button>
        <span className="vertical-rule !mx-0" />
        {tab.changes.map((change) => {
          const diff = diffs.get(change.path);
          const selected = change.path === file.path;
          return (
            <button
              key={change.path}
              onClick={() => onSelect(change.path)}
              className={`flex items-center gap-2 rounded-[6px] px-2 py-1 font-[family-name:var(--font-mono)] text-[13px] ${selected ? "bg-sunk text-ink" : "text-muted hover:text-ink"}`}
            >
              {change.path}
              {diff && (
                <span>
                  <span className="text-ok">+{diff.added}</span> <span className="text-signal">−{diff.removed}</span>
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="min-h-0 flex-1 border-t border-rule">
        {file.too_large ? (
          <div className="p-5 text-[14px] text-muted">{file.path} is larger than 1 MB; open it in your editor to review.</div>
        ) : (
          <DiffEditor
            key={`${tab.id}:${file.path}`}
            original={file.original}
            modified={file.modified}
            language={languageForPath(file.path, profileLanguages)}
            theme={editorTheme(theme)}
            // Avoids Monaco's "TextModel got disposed" error when switching tabs or files.
            keepCurrentOriginalModel
            keepCurrentModifiedModel
            options={{
              readOnly: true,
              renderSideBySide: false,
              fontFamily: "JetBrains Mono Variable",
              fontSize: 13.5,
              lineHeight: 22,
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              renderOverviewRuler: false,
            }}
          />
        )}
      </div>
    </div>
  );
}

/** The plan from "Predict outcome": what the agent would do, without editing anything. */
function PredictionCard() {
  const dryRun = useStore((state) => state.dryRun);
  return (
    <div className="overflow-hidden rounded-[8px] border border-rule">
      <div className="flex items-center gap-2.5 bg-sunk px-3.5 py-[9px]">
        <Icon name="chart" size={15} className="text-soft" />
        <span className="label !text-[11px] !text-soft">Predicted outcome</span>
        <span className="text-[13px] text-faint">plan only · nothing is edited</span>
        <span className="flex-1" />
        <button aria-label="Close the prediction" className="text-faint hover:text-ink" onClick={() => useStore.setState({ dryRun: { tabId: null, status: "idle", text: "" } })}>
          <Icon name="close" size={13} strokeWidth={2.2} />
        </button>
      </div>
      <div className={`max-h-72 overflow-y-auto px-3.5 py-3 text-[14.5px] leading-[1.65] whitespace-pre-wrap ${dryRun.status === "failed" ? "text-signal" : "text-soft"}`}>
        {dryRun.status === "running" ? "Planning…" : <MessageText text={dryRun.text} />}
      </div>
    </div>
  );
}

/** One suggestion at a time for the message being written, with Apply. */
function SuggestionStrip() {
  const lint = useStore((state) => state.lint);
  const prompt = useStore((state) => state.prompt);
  const appendToPrompt = useStore((state) => state.appendToPrompt);
  const [index, setIndex] = useState(0);
  const issues = lint?.issues ?? [];
  useEffect(() => setIndex(0), [lint]);
  if (issues.length === 0) {
    return null;
  }
  const issue = issues[Math.min(index, issues.length - 1)]!;
  const applied = issue.suggestion !== "" && prompt.includes(issue.suggestion);
  return (
    <div className="mx-[18px] mt-2.5 flex shrink-0 items-center gap-2.5 rounded-[8px] border border-rule bg-paper px-3 py-2 text-[14px]">
      <Icon name="bulb" size={15} className={issue.severity === "warning" ? "text-warn" : "text-faint"} />
      <span className="text-muted">Suggestion</span>
      <span className="min-w-0 flex-1 truncate" title={issue.message}>
        {issue.message}
      </span>
      {issue.suggestion && (
        <button
          disabled={applied}
          onClick={() => appendToPrompt(issue.suggestion)}
          title={issue.suggestion}
          className="rounded-[5px] border border-rule px-2.5 py-[3px] text-[12px] font-semibold tracking-[0.05em] text-ink uppercase hover:border-ink disabled:text-faint disabled:hover:border-rule"
        >
          {applied ? "Applied" : "Apply"}
        </button>
      )}
      {issues.length > 1 && (
        <button className="shrink-0 text-faint hover:text-ink" title="Next suggestion" onClick={() => setIndex((index + 1) % issues.length)}>
          {Math.min(index, issues.length - 1) + 1} of {issues.length}
        </button>
      )}
    </div>
  );
}

function SkillChip({ skill, enabled, locked, onToggle, onEdit }: { skill: SkillInfo; enabled: boolean; locked: boolean; onToggle: () => void; onEdit: () => void }) {
  return (
    <span
      className={`flex h-[27px] items-center rounded-full border text-[13px] whitespace-nowrap transition ${
        enabled ? "border-signal-line bg-signal-line/12 text-ink" : "border-rule text-muted hover:border-ink hover:text-ink"
      } ${locked ? "opacity-45" : ""}`}
    >
      <button role="switch" aria-checked={enabled} disabled={locked} title={locked ? "Only for C and C++ projects" : skill.summary} onClick={onToggle} className="flex h-full items-center gap-1.5 pr-1 pl-2.5 disabled:cursor-not-allowed">
        {enabled && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-signal-line" />}
        {skill.name}
      </button>
      <button aria-label={`Show or edit what ${skill.name} tells the agent`} title="Show or edit what the agent reads" onClick={onEdit} className="flex h-full items-center pr-2.5 pl-0.5 text-faint hover:text-ink">
        <Icon name="pencil" size={12} />
      </button>
    </span>
  );
}

/** The message box, with the agent's skills as switches and the estimated cost of the message. */
function Composer({ tab }: { tab: AgentTab }) {
  const prompt = useStore((state) => state.prompt);
  const setPrompt = useStore((state) => state.setPrompt);
  const sendMessage = useStore((state) => state.sendMessage);
  const stopAgent = useStore((state) => state.stopAgent);
  const forecast = useStore((state) => state.forecasts[tab.model]);
  const tokenCount = useStore((state) => state.tokenCount);
  const catalog = useStore((state) => state.skillCatalog);
  const detection = useStore((state) => state.detection);
  const setAgentSkills = useStore((state) => state.setAgentSkills);
  const [editing, setEditing] = useState<SkillInfo | "new" | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const busy = isBusy(tab);
  const working = tab.status === "starting" || tab.status === "running";

  // The box grows with the message, up to a limit.
  useLayoutEffect(() => {
    const element = box.current;
    if (element) {
      element.style.height = "auto";
      element.style.height = `${Math.min(220, Math.max(58, element.scrollHeight))}px`;
    }
  }, [prompt]);

  const toggle = (id: string) => setAgentSkills(tab.id, tab.skills.includes(id) ? tab.skills.filter((skill) => skill !== id) : [...tab.skills, id]);
  const shown = catalog.filter((skill) => tab.skills.includes(skill.id) || skillFitsProject(skill, detection));
  const estimate =
    tab.provider === CHATGPT_PROVIDER
      ? { text: "Plan", title: "Runs on your ChatGPT plan" }
      : forecast
        ? {
            text: `≈ ${formatUsd((forecast.cost_low + forecast.cost_high) / 2)}`,
            title: `Estimated ${formatUsd(forecast.cost_low)} – ${formatUsd(forecast.cost_high)}${tokenCount ? ` · ${tokenCount.tokens.toLocaleString()} prompt tokens` : ""}`,
          }
        : null;

  return (
    <div className="mx-[18px] mt-3 shrink-0 rounded-[10px] border-[1.5px] border-signal-line/80 bg-paper px-3.5 pt-3 pb-2.5 transition focus-within:border-signal-line">
      <textarea
        ref={box}
        id="prompt"
        aria-label={`Message to ${tab.name}`}
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void sendMessage(tab.id);
          }
        }}
        placeholder={
          tab.messages.length === 0
            ? "Describe the change, the files involved and how you will know it is done."
            : busy
              ? `Write your next message to ${tab.name} while it works`
              : `Message ${tab.name} — it keeps the whole conversation`
        }
        rows={2}
        className="block w-full resize-none bg-transparent text-[15.5px] leading-[1.55] text-ink outline-none placeholder:text-faint own-focus"
      />
      <div className="mt-1.5 flex items-center gap-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {shown.map((skill) => (
            <SkillChip
              key={skill.id}
              skill={skill}
              enabled={tab.skills.includes(skill.id)}
              locked={!tab.skills.includes(skill.id) && !skillFitsProject(skill, detection)}
              onToggle={() => toggle(skill.id)}
              onEdit={() => setEditing(skill)}
            />
          ))}
          <button onClick={() => setEditing("new")} className="flex h-[27px] items-center rounded-full border border-dashed border-rule px-2.5 text-[13px] whitespace-nowrap text-muted hover:border-ink hover:text-ink">
            + Add skill
          </button>
        </div>
        {estimate && (
          <span className="shrink-0 font-[family-name:var(--font-mono)] text-[13px] whitespace-nowrap text-faint" title={estimate.title}>
            {estimate.text}
          </span>
        )}
        {working ? (
          <button aria-label={`Stop ${tab.name}`} title="Stop the agent" onClick={() => void stopAgent(tab.id)} className="grid h-8 w-8 shrink-0 place-items-center rounded-[6px] bg-ink text-paper hover:bg-soft">
            <Icon name="stopFilled" size={13} />
          </button>
        ) : (
          <button
            aria-label="Send"
            title="Send (Ctrl+Enter)"
            disabled={!prompt.trim() || busy}
            onClick={() => void sendMessage(tab.id)}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[6px] bg-ink text-paper hover:bg-soft disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Icon name="send" size={16} strokeWidth={2.2} />
          </button>
        )}
      </div>
      {editing && <SkillDialog skill={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function BarItem({ children, title, onClick, disabled = false, boxed = false }: { children: ReactNode; title: string; onClick?: () => void; disabled?: boolean; boxed?: boolean }) {
  const className = `flex items-center gap-[7px] whitespace-nowrap ${boxed ? "rounded-[6px] border border-rule px-2.5 py-[3px] text-ink" : ""}`;
  if (!onClick) {
    return (
      <span className={className} title={title}>
        {children}
      </span>
    );
  }
  return (
    <button className={`${className} hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 ${boxed ? "hover:border-ink" : ""}`} title={title} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

/** Under the message box: the model, verification on finish, prediction, and the prompt size. */
function ComposerBar({ tab }: { tab: AgentTab }) {
  const chatgptModels = useStore((state) => state.chatgptModels);
  const verifyOnFinish = useStore((state) => state.settings.verifyOnFinish);
  const setVerifyOnFinish = useStore((state) => state.setVerifyOnFinish);
  const runDryRun = useStore((state) => state.runDryRun);
  const dryRun = useStore((state) => state.dryRun);
  const prompt = useStore((state) => state.prompt);
  const tokenCount = useStore((state) => state.tokenCount);
  const pending = tab.started && (tab.skills.length !== tab.skillsSent.length || tab.skills.some((id) => !tab.skillsSent.includes(id)));

  return (
    <div className="flex shrink-0 items-center gap-4 px-[22px] pt-[9px] pb-3 text-[14px] text-muted">
      <BarItem title="The agent's model; deploy another agent to use a different one">
        <Icon name="mark" size={15} className="text-signal" />
        <span className="font-medium text-ink">{modelLabel({ chatgptModels }, tab.model)}</span>
        {tab.provider === CHATGPT_PROVIDER ? "ChatGPT plan" : "Anthropic API"}
      </BarItem>
      <BarItem title={verifyOnFinish ? "Builds and tests the changes when the agent answers. Click to turn off." : "Changes are not built and tested on their own. Click to turn on."} onClick={() => setVerifyOnFinish(!verifyOnFinish)}>
        <Icon name={verifyOnFinish ? "check" : "circle"} size={15} className={verifyOnFinish ? "text-ok" : "text-faint"} />
        Verify on finish
      </BarItem>
      <BarItem boxed title="See which files the agent would touch and its plan, without editing anything" disabled={!prompt.trim() || dryRun.status === "running"} onClick={() => void runDryRun()}>
        <Icon name="chart" size={15} />
        {dryRun.status === "running" ? "Predicting…" : "Predict outcome"}
      </BarItem>
      {pending && <span className="truncate text-[13px] text-signal">Skill changes apply with the next message</span>}
      <span className="flex-1" />
      {tokenCount && <span className="shrink-0 font-[family-name:var(--font-mono)] text-[13px]">{formatTokens(tokenCount.tokens)} tok in prompt</span>}
    </div>
  );
}
