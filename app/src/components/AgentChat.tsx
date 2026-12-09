import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DiffEditor } from "@monaco-editor/react";
import type { ChangedFile } from "../lib/api";
import { askFirst } from "../lib/confirm";
import { colorLanguageForPath, languageColor } from "../lib/fileColors";
import { diffLines, previewLines, type LineDiff } from "../lib/lineDiff";
import { CHATGPT_PROVIDER, contextTooShort, formatTokens, formatUsd, LOCAL_PROVIDER, OPENCODE_PROVIDER, OPENCODE_SERVICES, providerLabel, smallModel, stuckReason } from "../lib/models";
import { languageForPath } from "../lib/monaco";
import { matches, useBinding, useShortcutLabel } from "../lib/shortcuts";
import { editorTheme } from "../lib/theme";
import { modelLabel, useStore, type AgentTab } from "../store";
import { useUiStore } from "../uiStore";
import { formatDuration, isBusy } from "./agentStatus";
import { Icon } from "./icons";
import { Dropdown, MenuItem } from "./ui";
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
  // The selected agent's message box is the one the suggestions and the cost estimate are for.
  const selected = useStore((state) => state.activeTabId === tab.id);

  const busy = isBusy(tab);
  const working = tab.status === "starting" || tab.status === "running";
  const canAccept = tab.changes.length > 0 && !busy;
  const added = [...diffs.values()].reduce((total, diff) => total + diff.added, 0);
  const removed = [...diffs.values()].reduce((total, diff) => total + diff.removed, 0);
  const showingDiff = diffView?.tabId === tab.id && tab.changes.length > 0;

  const startNewChat = async () => (await askFirst(`Start a new chat with ${tab.name}? It forgets this conversation; its changes stay.`)) && newChat(tab.id);
  const remove = async () => (await askFirst(`Remove ${tab.name}? Its chat and the changes you have not accepted are deleted.`)) && void removeAgent(tab.id);
  const stop = () => void (tab.status === "verifying" ? cancelVerification(tab.id) : stopAgent(tab.id));
  const discard = async () => (await askFirst(`Discard the changes ${tab.name} made since you last accepted?`)) && void resetChanges(tab.id);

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
        <span className="flex min-w-0 items-center gap-[7px] text-soft @min-[400px]:min-w-[90px]" title={`The git branch of this agent's worktree: agentic/${tab.id}`}>
          <Icon name="branch" size={15} />
          <span className="hidden truncate font-[family-name:var(--font-mono)] text-[13.5px] @min-[400px]:inline">agentic/{tab.id}</span>
        </span>
        <span className="flex-1" />
        {tab.changes.length > 0 && (
          <span className="hidden shrink-0 font-[family-name:var(--font-mono)] text-[13.5px] @min-[400px]:inline">
            <span className="hidden @min-[720px]:inline">
              {tab.changes.length} file{tab.changes.length === 1 ? "" : "s"}{" "}
            </span>
            <span className="text-ok">+{added}</span> <span className="text-signal">−{removed}</span>
          </span>
        )}
        <button className="text-action hidden @min-[600px]:block" disabled={busy || tab.messages.length === 0} title="Start a new conversation; the agent's changes stay" onClick={() => void startNewChat()}>
          New chat
        </button>
        <button className="text-action hidden hover:!text-signal @min-[600px]:block" title="Remove the agent, its chat and the changes you have not accepted" onClick={() => void remove()}>
          Remove
        </button>
        <span className="vertical-rule !mx-0 hidden @min-[600px]:block" />
        <button className="ghost-button hidden @min-[460px]:flex" disabled={!busy} title={tab.status === "verifying" ? "Stop building and testing" : "Stop the agent"} onClick={stop}>
          Stop
        </button>
        <button
          className="ghost-button hidden @min-[460px]:flex"
          disabled={busy || accepting || tab.changes.length === 0}
          title="Throws away what the agent changed since you last accepted; the agent and its chat stay"
          onClick={() => void discard()}
        >
          Discard
        </button>
        {/* In a narrow group the actions that do not fit are in this menu. */}
        <div className="@min-[600px]:hidden">
          <Dropdown
            align="right"
            width={220}
            trigger={({ open, toggle }) => (
              <button aria-label={`More actions for ${tab.name}`} aria-pressed={open} onClick={toggle} className="icon-button !h-[30px]">
                <Icon name="dots" size={16} />
              </button>
            )}
          >
            {(close) => (
              <>
                <MenuItem disabled={busy || tab.messages.length === 0} onClick={() => (close(), void startNewChat())}>
                  New chat
                </MenuItem>
                <MenuItem danger onClick={() => (close(), void remove())}>
                  Remove agent
                </MenuItem>
                <MenuItem disabled={!busy} onClick={() => (close(), stop())}>
                  Stop
                </MenuItem>
                <MenuItem disabled={busy || accepting || tab.changes.length === 0} onClick={() => (close(), void discard())}>
                  Discard changes
                </MenuItem>
              </>
            )}
          </Dropdown>
        </div>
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

      {selected && <SuggestionStrip />}
      <Composer tab={tab} selected={selected} />
      <ComposerBar tab={tab} />
    </div>
  );
}

/** Text of a message: `code` spans and ``` blocks in the mono font, the rest as written. */
export function MessageText({ text }: { text: string }) {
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
  let failed = 0;
  for (const line of activity) {
    const [tool, ...rest] = line.split(" ");
    const target = rest.join(" ");
    if (line.startsWith("failed")) {
      ++failed;
    } else if (tool === "$") {
      // Codex: "$ command" and "edit a, b".
      ++commands;
    } else if (tool === "edit") {
      target.split(", ").forEach((path) => edited.add(path));
    } else if (tool === "Read") {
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
    failed > 0 ? `${failed} failed` : "",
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
  const localModels = useStore((state) => state.localModels);
  const opencodeModels = useStore((state) => state.opencodeModels);
  const catalog = useStore((state) => state.skillCatalog);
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
  }, [tab.messages.length, tab.activity.length, tab.changes, tab.verification.length, tab.status]);

  const lastReply = tab.messages.map((message) => message.role).lastIndexOf("agent");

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
                {index === lastReply && message.failed && tab.provider === LOCAL_PROVIDER && !busy && contextTooShort(message.text) && <ShortContext tab={tab} />}
              </div>
            );
          }
          const reply = tab.messages.slice(index + 1).find((candidate) => candidate.role !== "note");
          const latest = index === lastUser;
          const duration = reply?.role === "agent" ? `Worked for ${formatDuration(reply.at - message.at)}` : latest && busy ? `Working for ${formatDuration(now - message.at)}` : "";
          const meta = [duration, latest ? modelLabel({ chatgptModels, localModels, opencodeModels }, tab.model) : "", latest ? skillNames.join(", ") : ""].filter(Boolean).join(" · ");
          return (
            <Fragment key={index}>
              <div className="max-w-[70%] self-end rounded-[8px] border border-rule bg-sunk px-4 py-[9px] text-[15.5px] leading-[1.55] break-words whitespace-pre-wrap">
                <MessageText text={message.text} />
              </div>
              {meta && <div className="border-b border-rule pb-2 text-[14px] text-faint">{meta}</div>}
              {latest && tab.activity.length > 0 && <Steps activity={tab.activity} />}
              {latest && busy && <Stuck tab={tab} />}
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

/** The message box and the estimated cost of the message. With the editor split, each agent's
 * box keeps its own text; the selected agent's text is the store's prompt. */
function Composer({ tab, selected }: { tab: AgentTab; selected: boolean }) {
  const sendBinding = useBinding("chat.send");
  const sendLabel = useShortcutLabel("chat.send", "Send");
  const prompt = useStore((state) => (selected ? state.prompt : (state.drafts[tab.id] ?? "")));
  const setPrompt = useStore((state) => state.setPrompt);
  const sendMessage = useStore((state) => state.sendMessage);
  const stopAgent = useStore((state) => state.stopAgent);
  const forecast = useStore((state) => state.forecasts[tab.model]);
  const tokenCount = useStore((state) => state.tokenCount);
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

  const estimate = !selected
    ? null
    : tab.provider === CHATGPT_PROVIDER
      ? { text: "Plan", title: "Runs on your ChatGPT plan" }
      : tab.provider === LOCAL_PROVIDER
        ? { text: "Free", title: "Runs on your open-source model server: nothing is billed" }
        : forecast
          ? {
              text: `≈ ${formatUsd((forecast.cost_low + forecast.cost_high) / 2)}`,
              title: [
                `Estimated ${formatUsd(forecast.cost_low)} – ${formatUsd(forecast.cost_high)}`,
                tokenCount ? `${tokenCount.tokens.toLocaleString()} prompt tokens` : "",
                forecast.from_history
                  ? `from what your last ${forecast.sample_count} similar runs cost`
                  : "a first estimate: it learns from your own runs after five of this kind",
              ]
                .filter(Boolean)
                .join(" · "),
            }
          : tab.provider === OPENCODE_PROVIDER
            ? { text: "Per token", title: `Billed by ${OPENCODE_SERVICES[tab.model.split("/")[0] ?? ""] ?? "the provider"} per token, with your key; each answer shows what it cost` }
            : null;

  return (
    <div className="mx-[18px] mt-3 shrink-0 rounded-[10px] border-[1.5px] border-signal-line/80 bg-paper px-3.5 pt-3 pb-2.5 transition focus-within:border-signal-line">
      <textarea
        ref={box}
        id="prompt"
        aria-label={`Message to ${tab.name}`}
        value={prompt}
        onChange={(event) => {
          const text = event.target.value;
          if (selected) {
            setPrompt(text);
          } else {
            useStore.setState((state) => ({ drafts: { ...state.drafts, [tab.id]: text } }));
          }
        }}
        onKeyDown={(event) => {
          if (matches(event.nativeEvent, "chat.send")) {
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
        <span className="min-w-0 flex-1 truncate text-[13px] text-faint">{sendBinding ? `${sendBinding} to send` : "Send with the arrow"} · skills on the right</span>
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
            title={sendLabel}
            disabled={!prompt.trim() || busy}
            onClick={() => void sendMessage(tab.id)}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[6px] bg-ink text-paper hover:bg-soft disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Icon name="send" size={16} strokeWidth={2.2} />
          </button>
        )}
      </div>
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
  const localModels = useStore((state) => state.localModels);
  const opencodeModels = useStore((state) => state.opencodeModels);
  const verifyOnFinish = useStore((state) => state.settings.verifyOnFinish);
  const setVerifyOnFinish = useStore((state) => state.setVerifyOnFinish);
  const tokenCount = useStore((state) => state.tokenCount);
  const selected = useStore((state) => state.activeTabId === tab.id);
  const pending = tab.started && (tab.skills.length !== tab.skillsSent.length || tab.skills.some((id) => !tab.skillsSent.includes(id)));

  return (
    <div className="flex shrink-0 items-center gap-4 px-[22px] pt-[9px] pb-3 text-[14px] text-muted">
      <BarItem title="The agent's model; deploy another agent to use a different one">
        <Icon name="mark" size={15} className="text-signal" />
        <span className="font-medium text-ink">{modelLabel({ chatgptModels, localModels, opencodeModels }, tab.model)}</span>
        {providerLabel(tab.provider)}
      </BarItem>
      <BarItem title={verifyOnFinish ? "Builds and tests the changes when the agent answers. Click to turn off." : "Changes are not built and tested on their own. Click to turn on."} onClick={() => setVerifyOnFinish(!verifyOnFinish)}>
        <Icon name={verifyOnFinish ? "check" : "circle"} size={15} className={verifyOnFinish ? "text-ok" : "text-faint"} />
        Verify on finish
      </BarItem>
      {pending && <span className="truncate text-[13px] text-signal">Skill changes apply with the next message</span>}
      <span className="flex-1" />
      {selected && tokenCount && <span className="shrink-0 font-[family-name:var(--font-mono)] text-[13px]">{formatTokens(tokenCount.tokens)} tok in prompt</span>}
    </div>
  );
}

/** An open-source agent's model server ran its model with too short a context: says so in plain
 *  words and offers to fix it in one click (Ollama), then sends the message again. */
function ShortContext({ tab }: { tab: AgentTab }) {
  const lengthen = useStore((state) => state.lengthenAgentContext);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const fix = async () => {
    setWorking(true);
    setProblem(null);
    try {
      await lengthen(tab.id);
    } catch (error) {
      setProblem(typeof error === "string" ? error : error instanceof Error ? error.message : String(error));
    } finally {
      setWorking(false);
    }
  };

  return (
    <div aria-label="Context too short" className="mt-2 flex flex-col gap-2.5 rounded-[8px] border border-rule bg-sunk px-4 py-3.5">
      <div className="text-[15px] font-semibold text-ink">The model has too little room for an agent</div>
      <p className="text-[14px] leading-[1.65] text-soft">
        Your model server runs {tab.model} with a short context: Ollama starts every model with 4,096 tokens. An agent needs more, because its
        instructions and tools alone take about 7,000 tokens before it reads any of your files.
      </p>
      <p className="text-[14px] leading-[1.65] text-soft">
        AGENTCode can add a copy of the model to Ollama that runs with a 32k context, move this agent to it and send your message again. The
        copy shares the model's files, so nothing is downloaded; it uses more memory while it runs.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button className="pane-button primary" disabled={working} onClick={() => void fix()}>
          {working ? "Setting up…" : "Use a 32k context and retry"}
        </button>
        <span className="text-[13px] text-faint">In LM Studio: set Context Length to 32768 in the model's load settings, load it again, then retry.</span>
      </div>
      {problem && <p className="text-[13.5px] text-signal">{problem}</p>}
    </div>
  );
}

/** While an agent works: its commands keep failing, so it is probably stuck. Says so, suggests a
 *  larger model when a small open-source one is the likely cause, and offers to stop it. */
function Stuck({ tab }: { tab: AgentTab }) {
  const stop = useStore((state) => state.stopAgent);
  const reason = stuckReason(tab.activity);
  if (!reason) {
    return null;
  }
  const small = smallModel({ id: tab.model, provider: tab.provider });
  return (
    <div aria-label="Agent may be stuck" className="flex flex-col gap-2 rounded-[8px] border border-signal/40 bg-sunk px-4 py-3">
      <div className="text-[14.5px] font-semibold text-ink">The agent seems stuck: {reason}</div>
      <p className="text-[13.5px] leading-[1.65] text-soft">
        {small
          ? `${tab.model} is a small model: it writes code well enough, but often gets stuck using an agent's tools and tries again and again. A larger model, such as gpt-oss:20b or qwen3-coder:30b, does this work much better.`
          : "It keeps trying commands that fail. Open the steps to see why, then stop it and tell it what to do differently, or let it keep going."}
      </p>
      <button className="pane-button self-start" onClick={() => void stop(tab.id)}>
        Stop the agent
      </button>
    </div>
  );
}
