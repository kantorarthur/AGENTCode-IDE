import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api, errorText, type BacklogTask, type PullPlan, type PullRecord, type Review, type ReviewNote } from "../lib/api";
import { askFirst } from "../lib/confirm";
import { acceptedNotCommitted, discardChanges, endedWithoutPull, lastError, mergeChanges, openOnGithub, pullSummary, pullTitle, useAccept } from "../lib/pulls";
import { openTasks, useTaskStore, type Assignee } from "../lib/tasks";
import { allModels, useStore, type AgentTab } from "../store";
import { reviewStage, taskOf, useHistory, useReviews, useReviewStore, type Reviewer, type ReviewStage } from "../lib/reviews";
import { formatUsd, providerLabel } from "../lib/models";
import { Dropdown, MenuRule } from "./ui";
import { useUiStore } from "../uiStore";
import { diffLines, type LineDiff } from "../lib/lineDiff";
import { VerificationPanel } from "./VerificationPanel";
import { Icon } from "./icons";
import { agentCardKey, mergedCardKey, taskCardKey, useBoardHidden, useHiddenKeys, type BoardColumn } from "../lib/boardHidden";

// Tasks and pull requests: every agent that changed something has a pull request, its branch
// agentic/<tab id> with what it changed since its last accepted state. The board shows them by
// stage; one opens with its code on the left and what it is about on the right, and goes into the
// project's branch with Merge, Merge and push, or as a pull request on GitHub.

const BUSY = new Set(["starting", "running", "verifying"]);

function useDiffs(tab: AgentTab | undefined): Map<string, LineDiff> {
  return useMemo(() => {
    const diffs = new Map<string, LineDiff>();
    for (const change of tab?.changes ?? []) {
      if (!change.too_large) {
        diffs.set(change.path, diffLines(change.original, change.modified));
      }
    }
    return diffs;
  }, [tab?.changes]);
}

function Totals({ tab, diffs }: { tab: AgentTab; diffs: Map<string, LineDiff> }) {
  let added = 0;
  let removed = 0;
  for (const diff of diffs.values()) {
    added += diff.added;
    removed += diff.removed;
  }
  return (
    <span className="font-[family-name:var(--font-mono)] text-[12.5px] whitespace-nowrap text-faint">
      {tab.changes.length} file{tab.changes.length === 1 ? "" : "s"} · <span className="text-ok">+{added}</span> <span className="text-signal">−{removed}</span>
    </span>
  );
}

/** Build and tests in a few words: ✓ when all passed, ✗ with the first failure. */
function Checks({ tab }: { tab: AgentTab }) {
  if (tab.status === "verifying") {
    return <span className="text-[13px] text-muted">Building and testing…</span>;
  }
  if (tab.verification.length === 0) {
    return <span className="text-[13px] text-faint">Not built or tested</span>;
  }
  const failed = tab.verification.filter((step) => step.status === "fail" || step.status === "missing");
  if (failed.length > 0) {
    const first = failed[0]!;
    return (
      <span className="truncate text-[13px] text-signal" title={failed.map((step) => `${step.name}: ${step.summary}`).join("\n")}>
        ✗ {first.name}
        {first.summary && first.summary !== "—" ? `: ${first.summary}` : ""}
      </span>
    );
  }
  const names = tab.verification.filter((step) => step.status === "pass").map((step) => step.name.toLowerCase());
  return <span className="truncate text-[13px] text-ok">✓ {names.length > 0 ? names.join(", ") : "checked"}</span>;
}

/** The cards a column hid: how many, and whether they are shown (faded) for now. */
interface HiddenCards {
  count: number;
  showing: boolean;
  toggle: () => void;
}

function Column({ title, count, children, hint, action, hidden }: { title: string; count: number; children: ReactNode; hint?: string; action?: ReactNode; hidden?: HiddenCards }) {
  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-col rounded-[9px] border border-rule bg-paper">
      <h2 className="flex shrink-0 items-center gap-2 border-b border-rule px-3.5 py-2.5 text-[14px] font-semibold">
        {title}
        <span className="font-[family-name:var(--font-mono)] text-[12px] font-normal text-faint">{count}</span>
        <span className="flex-1" />
        {hint && <span className="text-[12px] font-normal text-faint">{hint}</span>}
        {hidden && hidden.count > 0 && (
          <button className="text-action !text-[11px]" onClick={hidden.toggle} title={hidden.showing ? "Take the hidden cards off the board again" : "Show the cards you hid in this column"}>
            {hidden.showing ? "Hide again" : `Show ${hidden.count} hidden`}
          </button>
        )}
        {action}
      </h2>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-2.5">{children}</div>
    </section>
  );
}

/** A card that can be taken off the board. Hiding changes nothing else: the backlog task, the agent,
 *  its branch and the merge history stay. Shown faded, with Show, while its column shows hidden cards. */
function Hideable({ cardKey, title, isHidden, children }: { cardKey: string; title: string; isHidden: boolean; children: ReactNode }) {
  const projectRoot = useStore((state) => state.projectRoot);
  const hide = useBoardHidden((state) => state.hide);
  const show = useBoardHidden((state) => state.show);
  if (!projectRoot) {
    return <>{children}</>;
  }
  return (
    <div className={`group relative flex flex-col ${isHidden ? "opacity-55" : ""}`}>
      {children}
      {isHidden ? (
        <button aria-label={`Show ${title} on the board`} title="Put it back on the board" onClick={() => show(projectRoot, [cardKey])} className="label absolute top-2.5 right-2.5 rounded-[4px] bg-raised px-1.5 py-0.5 !text-[11px] hover:!text-ink">
          Show
        </button>
      ) : (
        <button
          aria-label={`Hide ${title}`}
          title="Hide from the board: the task, the agent and its changes stay"
          onClick={() => hide(projectRoot, [cardKey])}
          className="absolute top-2 right-2 grid h-6 w-6 place-items-center rounded-[4px] bg-raised text-faint opacity-0 group-hover:opacity-100 hover:bg-sunk hover:text-ink focus-visible:opacity-100"
        >
          <Icon name="close" size={13} />
        </button>
      )}
    </div>
  );
}

/** Every card of a column is hidden: say so, instead of leaving it looking empty. */
function AllHidden({ count }: { count: number }) {
  return <p className="px-1.5 py-1 text-[13px] leading-relaxed text-faint">{count === 1 ? "The card here is hidden." : `All ${count} cards here are hidden.`}</p>;
}

/** The cards of a column: the shown ones, then the hidden ones while the column shows them. */
function hideableCards<T>(items: T[], hiddenKeys: Set<string>, showing: boolean, keyOf: (item: T) => string, titleOf: (item: T) => string, render: (item: T) => ReactNode): { cards: ReactNode[]; hidden: number } {
  const visible = items.filter((item) => !hiddenKeys.has(keyOf(item)));
  const hidden = items.filter((item) => hiddenKeys.has(keyOf(item)));
  const cards = [...visible, ...(showing ? hidden : [])].map((item) => {
    const key = keyOf(item);
    return (
      <Hideable key={key} cardKey={key} title={titleOf(item)} isHidden={hiddenKeys.has(key)}>
        {render(item)}
      </Hideable>
    );
  });
  return { cards, hidden: hidden.length };
}

/** The Backlog.md task an agent was given, on its cards. */
function TaskChip({ tab }: { tab: AgentTab }) {
  if (!tab.taskId) {
    return null;
  }
  return <span className="self-start rounded-[3px] border border-rule px-1.5 font-[family-name:var(--font-mono)] text-[11px] text-muted">{tab.taskId}</span>;
}

function AgentName({ tab }: { tab: AgentTab }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[13px] text-soft">
      <Icon name="sparkle" size={13} className="shrink-0 text-faint" />
      <span className="truncate">
        {tab.name}
        {tab.model ? <span className="text-faint"> · {tab.model}</span> : null}
      </span>
    </span>
  );
}

function WorkingCard({ tab }: { tab: AgentTab }) {
  const diffs = useDiffs(tab);
  return (
    <article aria-label={pullTitle(tab)} className="flex flex-col gap-1.5 rounded-[7px] border border-rule bg-raised px-3.5 py-3">
      <TaskChip tab={tab} />
      <span className="text-[14.5px] leading-snug font-semibold">{pullTitle(tab)}</span>
      <AgentName tab={tab} />
      <span className="truncate text-[12.5px] text-muted">{tab.status === "verifying" ? "Building and testing…" : (tab.activity.at(-1) ?? "Starting…")}</span>
      <span className="flex items-center gap-2 font-[family-name:var(--font-mono)] text-[11.5px] text-faint">
        <span className="spinner" />
        agentic/{tab.id}
        {tab.changes.length > 0 && (
          <>
            {" · "}
            <Totals tab={tab} diffs={diffs} />
          </>
        )}
      </span>
    </article>
  );
}

/** A task whose run failed (red, with the error) or that ended without changing a file. */
function OutcomeCard({ tab }: { tab: AgentTab }) {
  const setPulls = useUiStore((state) => state.setPulls);
  const selectTab = useStore((state) => state.selectTab);
  const { retry, released, finished } = useTaskStore();
  const error = lastError(tab);
  const answer = pullSummary(tab);
  const openChat = () => {
    setPulls(null);
    selectTab(null);
    selectTab(tab.id);
  };
  const button = "label !text-[11px] hover:!text-ink";
  return (
    <article
      aria-label={pullTitle(tab)}
      className={`flex flex-col gap-1.5 rounded-[7px] border px-3.5 py-3 ${error ? "border-signal-line/55 bg-signal-line/6 shadow-[inset_3px_0_0_var(--color-signal-line)]" : "border-rule bg-raised"}`}
    >
      <TaskChip tab={tab} />
      <span className="text-[14.5px] leading-snug font-semibold">{pullTitle(tab)}</span>
      <AgentName tab={tab} />
      {error ? (
        <>
          <span className="text-[12.5px] font-semibold text-signal">{tab.status === "stopped" || error === "Stopped." ? "Stopped before it finished" : "The agent failed"}</span>
          <p className="line-clamp-4 font-[family-name:var(--font-mono)] text-[12px] leading-snug break-words whitespace-pre-wrap text-signal select-text" title={error}>
            {error}
          </p>
        </>
      ) : (
        <>
          <span className="text-[12.5px] font-semibold text-soft">Finished without changing a file</span>
          {answer && (
            <p className="line-clamp-4 text-[12.5px] leading-snug text-muted select-text" title={answer}>
              {answer}
            </p>
          )}
        </>
      )}
      <span className="mt-0.5 flex flex-wrap items-center gap-x-3.5 gap-y-1">
        {error ? (
          <button className="label !text-[11px] !text-signal hover:underline" onClick={() => void retry(tab.id)}>
            Try again
          </button>
        ) : (
          <button className="label !text-[11px] !text-signal hover:underline" onClick={() => void finished(tab.id)} title="Moves the task to Done in the backlog">
            Mark done
          </button>
        )}
        <button className={button} onClick={openChat}>
          Open chat
        </button>
        <button className={button} onClick={() => void released(tab.id, error ? `The agent ${tab.name} failed in AGENTCode: ${error.split("\n")[0]}` : `The agent ${tab.name} finished without changing a file in AGENTCode.`)} title="The task goes back to To do; the agent stays">
          Back to To do
        </button>
      </span>
    </article>
  );
}

function PullCard({ tab }: { tab: AgentTab }) {
  const setPulls = useUiStore((state) => state.setPulls);
  const stage = useReviewStore((state) => reviewStage(tab.id, state));
  const diffs = useDiffs(tab);
  const tone = stage === "problems" ? "border-signal-line/55 bg-signal-line/6 shadow-[inset_3px_0_0_var(--color-signal-line)]" : stage === "looksRight" ? "border-rule bg-raised shadow-[inset_3px_0_0_var(--color-ok)]" : "border-rule bg-raised";
  return (
    <button
      aria-label={pullTitle(tab)}
      onClick={() => setPulls({ pull: tab.id })}
      className={`flex flex-col gap-1.5 rounded-[7px] border px-3.5 py-3 text-left transition-colors hover:border-rule-strong hover:bg-sunk ${tone}`}
    >
      <TaskChip tab={tab} />
      <span className="text-[14.5px] leading-snug font-semibold">{pullTitle(tab)}</span>
      <AgentName tab={tab} />
      <span className="flex min-w-0 items-center gap-2">
        <Totals tab={tab} diffs={diffs} />
        <span className="text-faint">·</span>
        <Checks tab={tab} />
      </span>
      <ReviewLine tab={tab} />
      {lastError(tab) && (
        <span className="line-clamp-2 text-[12.5px] text-signal" title={lastError(tab) ?? undefined}>
          Last run failed: {lastError(tab)}
        </span>
      )}
      <span className="font-[family-name:var(--font-mono)] text-[11.5px] text-faint">agentic/{tab.id}</span>
    </button>
  );
}

/** The review in a line or two: who, and what they found. */
function ReviewLine({ tab }: { tab: AgentTab }) {
  const stage = useReviewStore((state) => reviewStage(tab.id, state));
  const review = useReviewStore((state) => state.reviews[tab.id]);
  const running = useReviewStore((state) => state.running[tab.id]);
  const failure = useReviewStore((state) => state.failures[tab.id]);
  if (stage === "running") {
    return (
      <span className="flex min-w-0 items-center gap-2 text-[13px] text-warn">
        <span className="spinner" />
        <span className="truncate">
          Reviewing… {running?.reviewer && <span className="text-muted">by {running.reviewer}</span>}
        </span>
      </span>
    );
  }
  if (failure && stage === "none") {
    return <span className="truncate text-[13px] text-signal">The review did not finish: {failure}</span>;
  }
  if (!review || stage === "none") {
    return <span className="text-[13px] text-muted">○ Not reviewed yet</span>;
  }
  if (stage === "outdated") {
    return <span className="text-[13px] text-warn">◐ Changed after {review.reviewer}'s review</span>;
  }
  const problem = review.notes.find((note) => note.kind === "problem" && note.status === "open");
  const questions = review.notes.filter((note) => note.kind === "question" && note.status === "open").length;
  return (
    <span className="flex flex-col gap-0.5">
      {stage === "problems" ? <span className="text-[13.5px] font-semibold text-signal">✗ Something is wrong</span> : <span className="text-[13.5px] font-semibold text-ok">✓ Looks right</span>}
      {problem && <span className="line-clamp-2 text-[12.5px] leading-snug text-signal">“{problem.text}”</span>}
      <span className="text-[12px] text-faint">
        {questions > 0 ? `${questions === 1 ? "1 question" : `${questions} questions`} for you · ` : ""}reviewed by {review.reviewer}
      </span>
    </span>
  );
}

function when(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return `${hours} h ago`;
  }
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

function DoneCard({ record, onMerge }: { record: PullRecord; onMerge?: () => void }) {
  const accepted = record.outcome === "accepted";
  const where = accepted ? "accepted into your files" : record.outcome === "github" ? "pull request on GitHub" : `merged into ${record.target}${record.pushed ? " · pushed" : ""}`;
  return (
    <article aria-label={record.title} className="flex flex-col gap-1.5 rounded-[7px] border border-rule bg-raised px-3.5 py-3">
      <span className="text-[14.5px] leading-snug font-semibold text-soft">{record.title}</span>
      <span className="text-[13px] text-muted">{record.agent}</span>
      <span className="font-[family-name:var(--font-mono)] text-[11.5px] text-faint">{[where, record.commit, when(record.at)].filter(Boolean).join(" · ")}</span>
      {accepted && record.uncommitted && (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-warn">
          Not committed yet
          {onMerge && (
            <button className="label !text-[11px] !text-signal hover:underline" onClick={onMerge}>
              Merge into {record.target || "your branch"}
            </button>
          )}
        </span>
      )}
      {record.url && (
        <button className="self-start text-[12.5px] text-muted underline decoration-rule-strong underline-offset-2 hover:text-ink" onClick={() => void api.openGithubPage(record.url!).catch(() => undefined)}>
          Open on GitHub
        </button>
      )}
    </article>
  );
}

/** Who should do a task: an idle agent of the project, or a new agent with a chosen model. */
function GiveToAgent({ task }: { task: BacklogTask }) {
  const tabs = useStore((state) => state.tabs);
  const chatgptModels = useStore((state) => state.chatgptModels);
  const localModels = useStore((state) => state.localModels);
  const opencodeModels = useStore((state) => state.opencodeModels);
  const models = useMemo(() => allModels({ chatgptModels, localModels, opencodeModels }), [chatgptModels, localModels, opencodeModels]);
  const give = useTaskStore((state) => state.give);
  const idle = tabs.filter((tab) => !BUSY.has(tab.status) && !tab.taskId);
  const pick = (to: Assignee, close: () => void) => {
    close();
    void give(task.id, to);
  };
  return (
    <Dropdown
      width={320}
      trigger={({ open, toggle }) => (
        <button className={`ghost-button ${open ? "!border-ink !text-ink" : ""}`} onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
          Give to agent ▾
        </button>
      )}
    >
      {(close) => (
        <>
          {idle.length > 0 && <p className="label px-4 pt-1 pb-1.5 !text-[10.5px] !text-faint">An agent of this project</p>}
          {idle.map((agent) => (
            <button key={agent.id} role="menuitem" onClick={() => pick({ kind: "agent", tabId: agent.id }, close)} className="mx-1.5 flex items-center justify-between gap-3 rounded-[5px] px-3 py-2 text-left text-[14px] text-ink hover:bg-sunk">
              <span className="truncate">{agent.name}</span>
              <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-faint">{agent.changes.length > 0 ? "has changes" : (models.find((model) => model.id === agent.model)?.label ?? agent.model)}</span>
            </button>
          ))}
          {idle.length > 0 && <MenuRule />}
          <p className="label px-4 pt-1 pb-1.5 !text-[10.5px] !text-faint">A new agent named {task.id}</p>
          {models.map((model) => (
            <button key={`${model.provider}:${model.id}`} role="menuitem" onClick={() => pick({ kind: "new", model: model.id }, close)} className="mx-1.5 flex items-center justify-between gap-3 rounded-[5px] px-3 py-2 text-left text-[14px] text-ink hover:bg-sunk">
              <span>{model.label}</span>
              <span className="shrink-0 text-[12px] text-faint">{model.provider === "anthropic" ? "API key" : providerLabel(model.provider)}</span>
            </button>
          ))}
          <p className="px-4 pt-1.5 pb-1 text-[12px] leading-relaxed text-faint">The task becomes the agent's message, and moves to In Progress in the backlog.</p>
        </>
      )}
    </Dropdown>
  );
}

function TaskCard({ task, firstStatus }: { task: BacklogTask; firstStatus: string }) {
  return (
    <article aria-label={task.title} className="flex flex-col gap-1.5 rounded-[7px] border border-rule bg-raised px-3.5 py-3">
      <span className="flex items-center gap-2">
        <span className="font-[family-name:var(--font-mono)] text-[11.5px] text-faint">{task.id}</span>
        {task.status !== firstStatus && <span className="rounded-[3px] bg-sunk px-1.5 text-[11px] text-muted">{task.status}</span>}
        {task.priority && <span className={`text-[11.5px] ${task.priority === "high" ? "text-signal" : "text-faint"}`}>{task.priority}</span>}
      </span>
      <span className="text-[14.5px] leading-snug font-semibold">{task.title}</span>
      <span className="text-[12.5px] text-muted">
        {task.acceptanceCriteriaCount === 0 ? "No acceptance criteria" : task.acceptanceCriteriaCount === 1 ? "1 acceptance criterion" : `${task.acceptanceCriteriaCount} acceptance criteria`}
        {task.assignees.length > 0 ? ` · ${task.assignees.join(", ")}` : ""}
      </span>
      <div className="mt-0.5">
        <GiveToAgent task={task} />
      </div>
    </article>
  );
}

/** A new task in the backlog: title, what it is about, how to know it is done, priority. */
function NewTask({ onClose }: { onClose: () => void }) {
  const create = useTaskStore((state) => state.create);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [criteria, setCriteria] = useState("");
  const [priority, setPriority] = useState("medium");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = "rounded-[5px] border border-rule-strong bg-transparent px-3 py-2 text-[14px] text-ink outline-none own-focus focus:border-ink";
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-6" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label="New task"
        className="panel flex w-full max-w-[560px] flex-col gap-4 !bg-raised p-5 shadow-[0_20px_60px_rgba(0,0,0,0.25)]"
        onKeyDown={(event) => event.key === "Escape" && !busy && onClose()}
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          try {
            await create(title, description, criteria.split("\n"), priority);
            onClose();
          } catch (problem) {
            setError(errorText(problem));
            setBusy(false);
          }
        }}
      >
        <h2 className="text-[17px] font-semibold">New task</h2>
        <label className="flex flex-col gap-1.5">
          <span className="text-[12.5px] text-muted">Title</span>
          <input autoFocus value={title} onChange={(event) => setTitle(event.target.value)} className={field} placeholder="Add stop-loss orders" />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[12.5px] text-muted">What it is about</span>
          <textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={4} className={`${field} resize-y`} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[12.5px] text-muted">How you will know it is done (one per line)</span>
          <textarea value={criteria} onChange={(event) => setCriteria(event.target.value)} rows={3} className={`${field} resize-y`} placeholder={"The tests pass\nInsert stays O(log n)"} />
        </label>
        <label className="flex items-center gap-3">
          <span className="text-[12.5px] text-muted">Priority</span>
          <select value={priority} onChange={(event) => setPriority(event.target.value)} className="rounded-[5px] border border-rule-strong bg-raised px-2 py-1.5 text-[14px] text-ink">
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
        </label>
        <p className="text-[12.5px] leading-relaxed text-faint">Saved by Backlog.md as a Markdown file in backlog/tasks; commit it with your code.</p>
        {error && (
          <p role="alert" className="text-[13.5px] text-signal">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="ghost-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="ink-button" disabled={busy || !title.trim()}>
            {busy ? "Saving…" : "Add task"}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Backlog.md's tasks not yet given to an agent; or how to get Backlog.md. */
function TodoColumn() {
  const tabs = useStore((state) => state.tabs);
  const status = useTaskStore((state) => state.status);
  const tasks = useTaskStore((state) => state.tasks);
  const error = useTaskStore((state) => state.error);
  const installing = useTaskStore((state) => state.installing);
  const install = useTaskStore((state) => state.install);
  const setUp = useTaskStore((state) => state.setUp);
  const [adding, setAdding] = useState(false);
  const [showingHidden, setShowingHidden] = useState(false);
  const projectRoot = useStore((state) => state.projectRoot);
  const hiddenKeys = useHiddenKeys(projectRoot);
  const taken = new Set(tabs.map((tab) => tab.taskId).filter((id): id is string => !!id));
  const shown = openTasks({ status, tasks }, taken);
  const ready = status?.installed && status.initialized;
  const firstStatus = status?.statuses[0] ?? "To Do";
  const { cards, hidden } = hideableCards(shown, hiddenKeys, showingHidden, (task) => taskCardKey(task.id), (task) => task.title, (task) => <TaskCard task={task} firstStatus={firstStatus} />);
  return (
    <Column
      title="To do"
      count={shown.length - hidden}
      hidden={ready ? { count: hidden, showing: showingHidden, toggle: () => setShowingHidden(!showingHidden) } : undefined}
      action={ready ? <button className="text-action !text-[11px]" onClick={() => setAdding(true)}>+ New task</button> : undefined}
    >
      {error && <p role="alert" className="px-1.5 text-[13px] leading-relaxed text-signal">{error}</p>}
      {status && !status.installed && (
        <div className="flex flex-col items-start gap-2.5 px-1.5 py-1 text-[13px] leading-relaxed text-muted">
          <p>Tasks come from Backlog.md: Markdown files in your project's backlog/ folder, which agents can be given.</p>
          <button className="ghost-button" disabled={installing} onClick={() => void install()}>
            {installing ? "Installing Backlog.md…" : "Install Backlog.md"}
          </button>
          <p className="text-[12px] text-faint">Or install it yourself: npm i -g backlog.md</p>
        </div>
      )}
      {status?.installed && !status.initialized && (
        <div className="flex flex-col items-start gap-2.5 px-1.5 py-1 text-[13px] leading-relaxed text-muted">
          <p>This project has no backlog yet. Setting it up adds a backlog/ folder with Backlog.md's settings; nothing is committed.</p>
          <button className="ghost-button" onClick={() => void setUp()}>
            Set up Backlog.md here
          </button>
        </div>
      )}
      {ready && shown.length === 0 && <p className="px-1.5 py-1 text-[13px] leading-relaxed text-faint">Nothing to do. Add a task, then give it to an agent.</p>}
      {ready && shown.length > 0 && hidden === shown.length && !showingHidden && <AllHidden count={hidden} />}
      {ready && cards}
      {adding && <NewTask onClose={() => setAdding(false)} />}
    </Column>
  );
}

const REVIEWED: ReviewStage[] = ["problems", "looksRight"];

function Board({ history }: { history: PullRecord[] }) {
  const tabs = useStore((state) => state.tabs);
  const projectRoot = useStore((state) => state.projectRoot);
  const reviewState = useReviewStore((state) => state);
  const hiddenKeys = useHiddenKeys(projectRoot);
  const hide = useBoardHidden((state) => state.hide);
  const [showing, setShowing] = useState<Partial<Record<BoardColumn, boolean>>>({});
  // Accepted changes being merged after all.
  const [merging, setMerging] = useState<string | null>(null);
  const mergingTab = tabs.find((tab) => tab.id === merging);
  const hiddenOf = (column: BoardColumn, count: number): HiddenCards => ({ count, showing: !!showing[column], toggle: () => setShowing((current) => ({ ...current, [column]: !current[column] })) });
  const working = tabs.filter((tab) => BUSY.has(tab.status));
  const open = tabs.filter((tab) => !BUSY.has(tab.status) && tab.changes.length > 0);
  const reviewed = open.filter((tab) => REVIEWED.includes(reviewStage(tab.id, reviewState)));
  const waiting = open.filter((tab) => !reviewed.includes(tab));
  // Tasks that ended without a pull request wait for the user too; failed ones first.
  const outcomes = tabs.filter(endedWithoutPull).sort((left, right) => Number(lastError(right) !== null) - Number(lastError(left) !== null));
  // What is wrong comes first.
  reviewed.sort((left, right) => Number(reviewStage(right.id, reviewState) === "problems") - Number(reviewStage(left.id, reviewState) === "problems"));

  const workingCards = hideableCards(working, hiddenKeys, !!showing.working, (tab) => agentCardKey("working", tab), pullTitle, (tab) => <WorkingCard tab={tab} />);
  // Outcome cards and pull requests share the column, so they show and hide together.
  const waitingItems = [...outcomes.map((tab) => ({ tab, outcome: true })), ...waiting.map((tab) => ({ tab, outcome: false }))];
  const waitingCards = hideableCards(waitingItems, hiddenKeys, !!showing.waiting, (item) => agentCardKey("waiting", item.tab), (item) => pullTitle(item.tab), (item) => (item.outcome ? <OutcomeCard tab={item.tab} /> : <PullCard tab={item.tab} />));
  const reviewedCards = hideableCards(reviewed, hiddenKeys, !!showing.reviewed, (tab) => agentCardKey("reviewed", tab), pullTitle, (tab) => <PullCard tab={tab} />);
  const mergedCards = hideableCards(history, hiddenKeys, !!showing.merged, mergedCardKey, (record) => record.title, (record) => {
    const agent = record.uncommitted ? tabs.find((tab) => tab.id === record.tabId && !BUSY.has(tab.status)) : undefined;
    return <DoneCard record={record} onMerge={agent && (() => setMerging(agent.id))} />;
  });
  const mergedShown = history.filter((record) => !hiddenKeys.has(mergedCardKey(record)));
  return (
    <div className="grid min-h-0 flex-1 grid-cols-5 gap-3">
      <TodoColumn />
      <Column title="Agent working" count={working.length - workingCards.hidden} hidden={hiddenOf("working", workingCards.hidden)}>
        {working.length === 0 && <p className="px-1.5 py-1 text-[13px] leading-relaxed text-faint">No agent is working now.</p>}
        {working.length > 0 && workingCards.hidden === working.length && !showing.working && <AllHidden count={working.length} />}
        {workingCards.cards}
      </Column>
      <Column title="Waiting for review" count={waitingItems.length - waitingCards.hidden} hidden={hiddenOf("waiting", waitingCards.hidden)}>
        {waitingItems.length === 0 && <p className="px-1.5 py-1 text-[13px] leading-relaxed text-faint">When an agent finishes and has changed files, its pull request waits here.</p>}
        {waitingItems.length > 0 && waitingCards.hidden === waitingItems.length && !showing.waiting && <AllHidden count={waitingItems.length} />}
        {waitingCards.cards}
      </Column>
      <Column title="Reviewed" count={reviewed.length - reviewedCards.hidden} hidden={hiddenOf("reviewed", reviewedCards.hidden)}>
        {reviewed.length === 0 && <p className="px-1.5 py-1 text-[13px] leading-relaxed text-faint">Ask an agent to review a pull request: what it finds shows here, wrong in red.</p>}
        {reviewed.length > 0 && reviewedCards.hidden === reviewed.length && !showing.reviewed && <AllHidden count={reviewed.length} />}
        {reviewedCards.cards}
      </Column>
      <Column
        title="Done"
        count={history.length - mergedCards.hidden}
        hidden={hiddenOf("merged", mergedCards.hidden)}
        action={
          projectRoot && mergedShown.length > 1 ? (
            <button className="text-action !text-[11px]" title="Hide every card here; the history stays" onClick={() => hide(projectRoot, mergedShown.map(mergedCardKey))}>
              Hide all
            </button>
          ) : undefined
        }
      >
        {history.length === 0 && <p className="px-1.5 py-1 text-[13px] leading-relaxed text-faint">What you accept or merge shows here.</p>}
        {history.length > 0 && mergedCards.hidden === history.length && !showing.merged && <AllHidden count={history.length} />}
        {mergedCards.cards}
      </Column>
      {mergingTab && <MergeDialog tab={mergingTab} onClose={() => setMerging(null)} />}
    </div>
  );
}

interface Row {
  kind: "same" | "add" | "del";
  text: string;
  /** The line in the new file (same, add), or in the old one (del). */
  number: number;
  newNumber: number | null;
}

/** Every change of a file, with three lines around it; null marks the lines left out. */
function rowsOf(diff: LineDiff): (Row | null)[] {
  const rows: Row[] = [];
  let next = 1;
  for (const line of diff.lines) {
    if (line.kind === "del") {
      rows.push({ kind: "del", text: line.text, number: line.number, newNumber: null });
    } else {
      rows.push({ kind: line.kind, text: line.text, number: next, newNumber: next });
      next += 1;
    }
  }
  const keep = new Set<number>();
  rows.forEach((row, index) => {
    if (row.kind !== "same") {
      for (let near = index - 3; near <= index + 3; ++near) {
        keep.add(near);
      }
    }
  });
  const shown: (Row | null)[] = [];
  let previous = -1;
  rows.forEach((row, index) => {
    if (!keep.has(index)) {
      return;
    }
    if (previous !== -1 && index !== previous + 1) {
      shown.push(null);
    }
    shown.push(row);
    previous = index;
  });
  return shown;
}

/** The review's notes on a file, by line: their number on the left, in the note's colour. */
type Marks = Map<number, ReviewNote[]>;

function marksOf(review: Review | undefined, path: string): Marks {
  const marks: Marks = new Map();
  for (const note of review?.notes ?? []) {
    if (note.file === path && note.line && note.kind !== "fine") {
      marks.set(note.line, [...(marks.get(note.line) ?? []), note]);
    }
  }
  return marks;
}

function noteTone(note: ReviewNote): string {
  return note.kind === "problem" ? "bg-signal-line text-white" : "bg-warn text-[#1a1408]";
}

/** One file of the pull request: every change, with three lines around it, and the review's marks. */
function FileDiff({ path, status, diff, tooLarge, review }: { path: string; status: string; diff: LineDiff | undefined; tooLarge: boolean; review: Review | undefined }) {
  const rows = useMemo(() => (diff ? rowsOf(diff) : []), [diff]);
  const marks = useMemo(() => marksOf(review, path), [review, path]);
  return (
    <section aria-label={path} className="border-b border-rule">
      <h3 className="sticky top-0 z-[1] flex items-center gap-2.5 border-b border-rule bg-raised px-4 py-2">
        <span className="font-[family-name:var(--font-mono)] text-[13px] text-soft">{path}</span>
        {diff && (
          <span className="font-[family-name:var(--font-mono)] text-[12px]">
            <span className="text-ok">+{diff.added}</span> <span className="text-signal">−{diff.removed}</span>
          </span>
        )}
        {status !== "modified" && <span className="label !text-[10.5px] !text-faint">{status === "added" ? "New file" : "Deleted"}</span>}
      </h3>
      {tooLarge ? (
        <p className="px-4 py-3 text-[13px] text-muted">Larger than 1 MB: open it in the editor to read it.</p>
      ) : (
        <div className="overflow-x-auto py-1 font-[family-name:var(--font-mono)] text-[13.3px] leading-[1.75]">
          {rows.map((row, index) => {
            if (row === null) {
              return (
                <div key={index} className="px-4 text-faint">
                  ⋯
                </div>
              );
            }
            const notes = row.newNumber !== null ? marks.get(row.newNumber) : undefined;
            const marked = notes?.some((note) => note.kind === "problem") ? "shadow-[inset_3px_0_0_var(--color-signal-line)]" : notes ? "shadow-[inset_3px_0_0_var(--color-warn)]" : "";
            return (
              <div
                key={index}
                data-line={row.newNumber !== null ? `${path}:${row.newNumber}` : undefined}
                className={`flex whitespace-pre ${row.kind === "add" ? "bg-ok/12 text-ink" : row.kind === "del" ? "bg-signal-line/12 text-muted" : "text-muted"} ${marked}`}
              >
                <span className="inline-block w-[52px] shrink-0 pr-3 text-right text-faint select-none">{row.number}</span>
                <span className="inline-block w-5 shrink-0 text-faint select-none">{row.kind === "add" ? "+" : row.kind === "del" ? "−" : ""}</span>
                <span className={row.kind === "del" ? "line-through decoration-signal-line/60" : ""}>{row.text}</span>
                {notes?.map((note) => (
                  <span key={note.id} aria-label={`Note ${note.id}`} className={`ml-3 inline-flex h-[18px] min-w-[18px] items-center justify-center self-center rounded-full px-1 font-[family-name:Inter] text-[11px] font-bold ${noteTone(note)}`}>
                    {note.id}
                  </span>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** Scrolls the code to a note's line and makes it blink once. */
function showLine(note: ReviewNote) {
  if (!note.file || !note.line) {
    return;
  }
  const row = [...document.querySelectorAll<HTMLElement>("[data-line]")].find((element) => element.dataset.line === `${note.file}:${note.line}`);
  if (row) {
    row.scrollIntoView({ block: "center", behavior: "smooth" });
    row.animate([{ backgroundColor: "color-mix(in srgb, var(--color-warn) 35%, transparent)" }, { backgroundColor: "transparent" }], { duration: 1400 });
  }
}

/** Who should review: one of the project's agents, or a new review agent with a chosen model. */
function AskForReview({ tab, label = "Ask for a review" }: { tab: AgentTab; label?: string }) {
  const tabs = useStore((state) => state.tabs);
  const chatgptModels = useStore((state) => state.chatgptModels);
  const localModels = useStore((state) => state.localModels);
  const opencodeModels = useStore((state) => state.opencodeModels);
  const models = useMemo(() => allModels({ chatgptModels, localModels, opencodeModels }), [chatgptModels, localModels, opencodeModels]);
  const request = useReviewStore((state) => state.request);
  const others = tabs.filter((candidate) => candidate.id !== tab.id);
  const pick = (reviewer: Reviewer, close: () => void) => {
    close();
    void request(tab.id, reviewer);
  };
  return (
    <Dropdown
      width={320}
      trigger={({ open, toggle }) => (
        <button className={`ghost-button ${open ? "!border-ink !text-ink" : ""}`} onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
          {label} ▾
        </button>
      )}
    >
      {(close) => (
        <>
          <p className="label px-4 pt-1 pb-1.5 !text-[10.5px] !text-faint">Who reviews</p>
          {others.map((agent) => (
            <button key={agent.id} role="menuitem" onClick={() => pick({ kind: "agent", tabId: agent.id }, close)} className="mx-1.5 flex items-center justify-between gap-3 rounded-[5px] px-3 py-2 text-left text-[14px] text-ink hover:bg-sunk">
              <span className="truncate">{agent.name}</span>
              <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12px] text-faint">{models.find((model) => model.id === agent.model)?.label ?? agent.model}</span>
            </button>
          ))}
          {others.length > 0 && <MenuRule />}
          <p className="label px-4 pt-1 pb-1.5 !text-[10.5px] !text-faint">A new review agent</p>
          {models.map((model) => (
            <button key={`${model.provider}:${model.id}`} role="menuitem" onClick={() => pick({ kind: "new", provider: model.provider, model: model.id }, close)} className="mx-1.5 flex items-center justify-between gap-3 rounded-[5px] px-3 py-2 text-left text-[14px] text-ink hover:bg-sunk">
              <span>{model.label}</span>
              <span className="shrink-0 text-[12px] text-faint">{model.provider === "anthropic" ? "API key" : providerLabel(model.provider)}</span>
            </button>
          ))}
          <p className="px-4 pt-1.5 pb-1 text-[12px] leading-relaxed text-faint">It reads {tab.name}'s branch only and changes nothing.</p>
        </>
      )}
    </Dropdown>
  );
}

function NoteCard({ tab, note }: { tab: AgentTab; note: ReviewNote }) {
  const act = useReviewStore((state) => state.act);
  const [answer, setAnswer] = useState("");
  const busy = BUSY.has(tab.status);
  const done = note.status !== "open";
  const tone = note.kind === "problem" ? "border-signal-line/50 bg-signal-line/6" : note.kind === "question" ? "border-warn/45 bg-warn/5" : "border-rule";
  const heading = note.kind === "problem" ? "Probably wrong" : note.kind === "question" ? "Question for you" : "Looks fine";
  return (
    <article aria-label={`${heading} ${note.id}`} className={`flex flex-col gap-1.5 rounded-[8px] border px-4 py-3 ${tone} ${done ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
        {note.kind !== "fine" && <span className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[11px] font-bold ${noteTone(note)}`}>{note.id}</span>}
        <span className={`font-semibold ${note.kind === "problem" ? "text-signal" : note.kind === "question" ? "text-warn" : "text-ok"}`}>{heading}</span>
        {note.file && (
          <>
            <span>·</span>
            <button className="font-[family-name:var(--font-mono)] text-[12.5px] text-ink underline decoration-rule-strong underline-offset-[3px] hover:decoration-ink" onClick={() => showLine(note)}>
              {note.file}
              {note.line ? `, line ${note.line}` : ""}
            </button>
          </>
        )}
      </div>
      <p className={`text-[14.5px] leading-relaxed whitespace-pre-wrap ${note.kind === "fine" ? "text-muted" : "text-soft"}`}>{note.text}</p>
      {note.status === "sent" && <p className="text-[12.5px] text-muted">Sent to {tab.name}.</p>}
      {note.status === "dismissed" && <p className="text-[12.5px] text-muted">You said it is fine.</p>}
      {note.status === "answered" && <p className="text-[12.5px] text-muted">You answered: {note.answer}</p>}
      {!done && note.kind === "problem" && (
        <div className="mt-1 flex flex-wrap gap-2">
          <button className="ghost-button" disabled={busy} title={busy ? `${tab.name} is working` : undefined} onClick={() => void act(tab.id, note, "fix")}>
            Ask {tab.name} to fix it
          </button>
          <button className="ghost-button" onClick={() => void act(tab.id, note, "dismiss")}>
            It's fine, ignore
          </button>
        </div>
      )}
      {!done && note.kind === "question" && (
        <form
          className="mt-1 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (answer.trim()) {
              void act(tab.id, note, "answer", answer);
            }
          }}
        >
          <input
            aria-label={`Your answer to question ${note.id}`}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            placeholder={`Your answer (goes to ${tab.name})`}
            className="min-w-0 flex-1 rounded-[5px] border border-rule-strong bg-transparent px-3 py-1.5 text-[14px] text-ink outline-none own-focus focus:border-ink"
          />
          <button type="submit" className="ghost-button" disabled={busy || !answer.trim()}>
            Send
          </button>
        </form>
      )}
    </article>
  );
}

function ReviewPanel({ tab }: { tab: AgentTab }) {
  const review = useReviewStore((state) => state.reviews[tab.id]);
  const running = useReviewStore((state) => state.running[tab.id]);
  const failure = useReviewStore((state) => state.failures[tab.id]);
  const stage = useReviewStore((state) => reviewStage(tab.id, state));
  const stop = useReviewStore((state) => state.stop);
  const chatgptModels = useStore((state) => state.chatgptModels);
  const localModels = useStore((state) => state.localModels);
  const opencodeModels = useStore((state) => state.opencodeModels);
  const models = useMemo(() => allModels({ chatgptModels, localModels, opencodeModels }), [chatgptModels, localModels, opencodeModels]);
  const canAsk = !BUSY.has(tab.status) && tab.changes.length > 0;

  if (running) {
    return (
      <section aria-label="Review" className="flex flex-col gap-2">
        <h3 className="label !text-[11px]">Review</h3>
        <p className="flex items-center gap-2.5 text-[14px] text-soft">
          <span className="spinner" />
          {running.reviewer || "An agent"} is reviewing…
          <button className="text-action !text-[11px]" onClick={() => void stop(tab.id)}>
            Stop
          </button>
        </p>
        {running.activity && <p className="truncate font-[family-name:var(--font-mono)] text-[12.5px] text-faint">{running.activity}</p>}
      </section>
    );
  }
  if (!review) {
    return (
      <section aria-label="Review" className="flex flex-col items-start gap-2.5">
        <h3 className="label !text-[11px]">Review</h3>
        <p className="text-[14px] text-muted">Not reviewed yet. Another agent can read these changes and tell you, in plain words, what looks wrong and what it had to assume.</p>
        {failure && <p className="text-[13.5px] text-signal">The last review did not finish: {failure}</p>}
        {canAsk && <AskForReview tab={tab} />}
      </section>
    );
  }
  const problems = review.notes.filter((note) => note.kind === "problem").length;
  const questions = review.notes.filter((note) => note.kind === "question").length;
  const counts = [problems > 0 ? (problems === 1 ? "1 problem" : `${problems} problems`) : "", questions > 0 ? (questions === 1 ? "1 question" : `${questions} questions`) : ""].filter(Boolean).join(", ");
  // Problems first, then questions, then what is fine.
  const order = { problem: 0, question: 1, fine: 2 };
  const notes = [...review.notes].sort((left, right) => order[left.kind] - order[right.kind]);
  return (
    <section aria-label="Review" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="label !text-[11px]">
          Review <span className="font-normal tracking-normal normal-case">by {review.reviewer} · {models.find((model) => model.id === review.model)?.label ?? review.model}{review.costUsd !== null ? ` · ${formatUsd(review.costUsd)}` : ""}</span>
        </h3>
        {stage === "problems" ? (
          <p className="text-[17px] font-semibold text-signal">✗ Something is wrong{counts ? ` — ${counts}` : ""}</p>
        ) : stage === "outdated" ? (
          <p className="text-[17px] font-semibold text-warn">◐ {tab.name} changed the code after this review</p>
        ) : (
          <p className="text-[17px] font-semibold text-ok">✓ Looks right{counts ? ` — ${counts}` : ""}</p>
        )}
        {review.summary && <p className="text-[14px] leading-relaxed text-soft">{review.summary}</p>}
        {canAsk && (
          <div className="mt-1">
            <AskForReview tab={tab} label="Review again" />
          </div>
        )}
      </div>
      {notes.map((note) => (
        <NoteCard key={note.id} tab={tab} note={note} />
      ))}
    </section>
  );
}

type Confirming = { push: boolean } | null;

type Way = "merge" | "push" | "github";

/** Where an agent's changes can go; read again each time it is asked. */
function usePlan(tabId: string, again: unknown): PullPlan | null {
  const projectRoot = useStore((state) => state.projectRoot);
  const [plan, setPlan] = useState<PullPlan | null>(null);
  useEffect(() => {
    if (!projectRoot) {
      return;
    }
    let current = true;
    api
      .pullPlan(projectRoot, tabId)
      .then((answer) => current && setPlan(answer))
      .catch(() => current && setPlan(null));
    return () => {
      current = false;
    };
  }, [projectRoot, tabId, again]);
  return plan;
}

/** Merging from outside the pull request's page: the dialog also asks whether to push. */
export function MergeDialog({ tab, onClose }: { tab: AgentTab; onClose: () => void }) {
  const plan = usePlan(tab.id, null);
  const setNotice = useStore((state) => state.setNotice);
  return plan ? createPortal(<ConfirmMerge tab={tab} plan={plan} onClose={onClose} onDone={(message) => (onClose(), setNotice(message))} />, document.body) : null;
}

/** Before anything runs: the commit message, the exact git commands, and what could go wrong.
 *  Without `push`, the user chooses here where the changes go. */
function ConfirmMerge({ tab, plan, push: asked, onClose, onDone }: { tab: AgentTab; plan: PullPlan; push?: boolean; onClose: () => void; onDone: (message: string) => void }) {
  const history = useReviewStore((state) => state.history);
  const accepted = acceptedNotCommitted(tab.id, history);
  const [title, setTitle] = useState(() => (tab.changes.length === 0 && accepted[0] ? accepted[0].title : pullTitle(tab)).replace(/…$/, ""));
  const [way, setWay] = useState<Way>(asked ? "push" : "merge");
  const github = way === "github";
  const push = way !== "merge";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const target = plan.target ?? "?";
  const failing = tab.verification.some((step) => step.status === "fail" || step.status === "missing");
  const stage = useReviewStore((state) => reviewStage(tab.id, state));
  const openProblems = useReviewStore((state) => state.reviews[tab.id]?.notes.filter((note) => note.kind === "problem" && note.status === "open").length ?? 0);
  const commands = github
    ? [`git commit -m "${title}"   (on ${plan.branch})`, `git push -u origin ${plan.branch}`, plan.githubCli ? `gh pr create --base ${target} --head ${plan.branch}` : "then GitHub's page to open the pull request"]
    : [`git commit -m "${title}"   (on ${plan.branch})`, `git merge --no-ff ${plan.branch}   (into ${target})`, ...(push ? [`git push origin ${target}`] : [])];
  const heading = github ? "Open a pull request on GitHub" : push ? `Merge into ${target} and push` : `Merge into ${target}`;

  const run = async () => {
    setBusy(true);
    setError("");
    try {
      onDone(github ? await openOnGithub(tab.id, title) : await mergeChanges(tab.id, title, push));
    } catch (problem) {
      setError(errorText(problem));
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 p-6" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        className="panel flex w-full max-w-[560px] flex-col gap-4 !bg-raised p-5 shadow-[0_20px_60px_rgba(0,0,0,0.25)]"
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
        onKeyDown={(event) => event.key === "Escape" && !busy && onClose()}
      >
        <h2 className="text-[17px] font-semibold">{heading}</h2>
        {failing && <p className="text-[13.5px] text-signal">The build or the tests failed on this branch.</p>}
        {stage === "problems" && <p className="text-[13.5px] text-signal">The review says something is wrong ({openProblems === 1 ? "1 problem" : `${openProblems} problems`} not resolved).</p>}
        {stage === "none" && <p className="text-[13.5px] text-muted">No agent has reviewed these changes.</p>}
        {!plan.identity && <p className="text-[13.5px] text-signal">git does not know your name and email yet, which the commits carry: set them with git config --global user.name and user.email.</p>}
        <label className="flex flex-col gap-1.5">
          <span className="text-[12.5px] text-muted">Commit message</span>
          <input
            autoFocus
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            className="rounded-[5px] border border-rule-strong bg-transparent px-3 py-2 text-[14px] text-ink outline-none own-focus focus:border-ink"
          />
        </label>
        <div className="flex flex-col gap-1.5">
          <span className="text-[12.5px] text-muted">What will run{plan.identity ? `, as ${plan.identity}` : ""}</span>
          <pre aria-label="Commands" className="rounded-[5px] border border-rule bg-paper px-3 py-2.5 font-[family-name:var(--font-mono)] text-[12.5px] leading-[1.7] whitespace-pre-wrap text-ink">
            {commands.join("\n")}
          </pre>
        </div>
        {accepted.length > 0 && <p className="text-[13.5px] text-muted">What you accepted from {tab.name} and did not commit goes in too: the copies in your files become part of the merge.</p>}
        {asked === undefined && (
          <fieldset className="flex flex-col gap-1.5 text-[13.5px] text-soft">
            <legend className="mb-1.5 text-[12.5px] text-muted">Where it goes</legend>
            {([
              ["merge", `Into ${target}, on this computer only`],
              ["push", `Into ${target}, and push ${target} to origin`],
              ["github", "To GitHub, as a pull request"],
            ] as const).map(([value, label]) => (
              <label key={value} className={`flex items-center gap-2.5 ${value !== "merge" && !plan.remote ? "text-faint" : ""}`}>
                <input type="radio" name="way" checked={way === value} disabled={value !== "merge" && !plan.remote} onChange={() => setWay(value)} />
                {label}
              </label>
            ))}
            {!plan.remote && <span className="text-[13px] text-muted">This project has no remote named origin to push to.</span>}
          </fieldset>
        )}
        {asked && (
          <label className={`flex items-center gap-2.5 text-[13.5px] ${plan.remote ? "text-soft" : "text-faint"}`}>
            <input type="checkbox" checked={github} disabled={!plan.remote} onChange={(event) => setWay(event.target.checked ? "github" : "push")} />
            Open a pull request on GitHub instead of pushing to {target}
          </label>
        )}
        {asked && !plan.remote && <p className="text-[13px] text-muted">This project has no remote named origin: the merge will happen here only.</p>}
        {error && (
          <p role="alert" className="text-[13.5px] leading-relaxed whitespace-pre-wrap text-signal">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="ghost-button" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="ink-button" disabled={busy || !title.trim() || !plan.target}>
            {busy ? "Working…" : github ? "Push and open" : push ? (stage === "problems" ? "Merge and push anyway" : "Merge and push") : stage === "problems" ? "Merge anyway" : "Merge"}
          </button>
        </div>
      </form>
    </div>
  );
}

function Detail({ tab }: { tab: AgentTab }) {
  const setPulls = useUiStore((state) => state.setPulls);
  const setNotice = useStore((state) => state.setNotice);
  const diffs = useDiffs(tab);
  const review = useReviewStore((state) => state.reviews[tab.id]);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const plan = usePlan(tab.id, confirming);
  const { accept, accepting, conflicts, cancel } = useAccept(tab.id);
  const busy = BUSY.has(tab.status);

  const target = plan?.target ?? "main";
  const summary = pullSummary(tab);
  const discard = async () => {
    if (await askFirst(`Throw away what ${tab.name} changed? The agent and its chat stay.`)) {
      await discardChanges(tab.id);
      setPulls({ pull: null });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-rule px-5 py-3">
        <button className="flex items-center gap-1.5 text-[13.5px] text-muted hover:text-ink" onClick={() => setPulls({ pull: null })}>
          <Icon name="chevronLeft" size={14} strokeWidth={2} />
          Tasks and pull requests
        </button>
        <h2 className="min-w-0 truncate text-[18px] font-semibold">{pullTitle(tab)}</h2>
        <span className="flex min-w-0 items-center gap-2 text-[13px] text-muted">
          by <b className="font-semibold text-ink">{tab.name}</b> ·<span className="font-[family-name:var(--font-mono)] text-[12.5px]">agentic/{tab.id} → {target}</span>·<Totals tab={tab} diffs={diffs} />
        </span>
        <span className="flex-1" />
        <button className="ghost-button !text-signal" disabled={busy || tab.changes.length === 0} onClick={() => void discard()}>
          Discard
        </button>
        <button className="ghost-button" disabled={busy || accepting || tab.changes.length === 0} title="Only copy the changes into your files, without a commit" onClick={() => void accept(false)}>
          Accept
        </button>
        <button className="ghost-button" disabled={busy || tab.changes.length === 0 || !plan?.target} title={plan && !plan.target ? "The project is not on a branch" : undefined} onClick={() => setConfirming({ push: false })}>
          Merge into {target}
        </button>
        <button className="ink-button" disabled={busy || tab.changes.length === 0 || !plan?.target} onClick={() => setConfirming({ push: true })}>
          Merge and push
        </button>
      </div>
      {conflicts.length > 0 && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-3 border-b border-signal-line/60 px-5 py-3 text-[14px] text-soft">
          <span className="flex-1">
            You changed these files since the agent started: <span className="text-signal">{conflicts.join(", ")}</span>
          </span>
          <button className="ghost-button !border-signal-line !text-signal" onClick={() => void accept(true)}>
            Overwrite
          </button>
          <button className="ghost-button" onClick={cancel}>
            Cancel
          </button>
        </div>
      )}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.35fr)_minmax(340px,1fr)]">
        <div aria-label="Code" className="min-h-0 overflow-y-auto border-r border-rule">
          {tab.changes.length === 0 && <p className="px-5 py-4 text-[14px] text-muted">{busy ? "The agent is still working." : "Nothing left to decide: these changes were accepted, merged or thrown away."}</p>}
          {tab.changes.map((change) => (
            <FileDiff key={change.path} path={change.path} status={change.status} diff={diffs.get(change.path)} tooLarge={change.too_large} review={review} />
          ))}
        </div>
        <div aria-label="About this pull request" className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4">
          <ReviewPanel tab={tab} />
          <section className="flex flex-col gap-2">
            <h3 className="label !text-[11px]">What {tab.name} was asked</h3>
            <p className="text-[14px] leading-relaxed whitespace-pre-wrap text-soft">{taskOf(tab) || "—"}</p>
          </section>
          {summary && (
            <section className="flex flex-col gap-2">
              <h3 className="label !text-[11px]">What {tab.name} says it did</h3>
              <p className="text-[14px] leading-relaxed whitespace-pre-wrap text-soft">{summary}</p>
            </section>
          )}
          <VerificationPanel tab={tab} />
        </div>
      </div>
      {confirming && plan && (
        <ConfirmMerge
          tab={tab}
          plan={plan}
          push={confirming.push}
          onClose={() => setConfirming(null)}
          onDone={(message) => {
            setConfirming(null);
            setNotice(message);
            setPulls({ pull: null });
          }}
        />
      )}
    </div>
  );
}

/** The Tasks and pull requests screen, in place of the editor and the side panels. */
export function PullRequests() {
  const pulls = useUiStore((state) => state.pulls);
  const setPulls = useUiStore((state) => state.setPulls);
  const projectRoot = useStore((state) => state.projectRoot);
  const tabs = useStore((state) => state.tabs);
  const history = useHistory();
  useReviews();
  const loadTasks = useTaskStore((state) => state.load);
  // Tasks can change outside the IDE too (Backlog.md's own board or command): read them again on focus.
  useEffect(() => {
    void loadTasks();
    const reload = () => void loadTasks();
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [loadTasks, projectRoot]);

  const open = pulls?.pull ? tabs.find((tab) => tab.id === pulls.pull) : undefined;
  return (
    <main aria-label="Tasks and pull requests" className="panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {open ? (
        <Detail key={open.id} tab={open} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 px-5 py-4">
          <div className="flex items-center gap-3">
            <h1 className="text-[21px] font-semibold">Tasks and pull requests</h1>
            <span className="text-[13px] text-muted">tasks from Backlog.md go to agents; each agent works on its own branch, and its changes wait here until you accept or merge them</span>
            <span className="flex-1" />
            <button className="ghost-button" onClick={() => setPulls(null)}>
              Close
            </button>
          </div>
          {projectRoot ? <Board history={history} /> : <p className="text-[14px] text-muted">Open a project first.</p>}
        </div>
      )}
    </main>
  );
}

/** How many pull requests wait, for the button in the title bar. */
export function useWaitingPulls(): { count: number; problems: number } {
  const tabs = useStore((state) => state.tabs);
  const projectRoot = useStore((state) => state.projectRoot);
  const reviewState = useReviewStore((state) => state);
  const hiddenKeys = useHiddenKeys(projectRoot);
  // Cards hidden from the board are not counted either.
  const open = tabs.filter((tab) => !BUSY.has(tab.status) && tab.changes.length > 0 && !hiddenKeys.has(agentCardKey(REVIEWED.includes(reviewStage(tab.id, reviewState)) ? "reviewed" : "waiting", tab)));
  const outcomes = tabs.filter(endedWithoutPull).filter((tab) => !hiddenKeys.has(agentCardKey("waiting", tab)));
  return {
    count: open.length + outcomes.length,
    problems: open.filter((tab) => reviewStage(tab.id, reviewState) === "problems").length + outcomes.filter((tab) => lastError(tab) !== null).length,
  };
}
