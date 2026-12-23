// The cards of the agent tree. Everything an agent needs from you is on its card: commands to
// trust, changes to accept, a failure to look at, or its next task.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { diffLines } from "../lib/lineDiff";
import { helperTitle, type Helper } from "../lib/helpers";
import { CHATGPT_PROVIDER, formatTokens, formatUsd, LOCAL_PROVIDER } from "../lib/models";
import { endedWithoutPull, lastError, pullSummary, useAccept } from "../lib/pulls";
import { useTaskStore } from "../lib/tasks";
import { isRunning, under, type TreeNode, type TreeReview } from "../lib/agentTree";
import { modelLabel, useStore, type AgentTab } from "../store";
import { useUiStore } from "../uiStore";
import { agentState, formatDuration, isBusy, lastAskedAt, lastTask, openAgent } from "./agentStatus";
import { Icon } from "./icons";
import { ProjectBadge, projectInitials } from "./ui";

const figures = "font-[family-name:var(--font-mono)] text-[12.5px] tabular-nums";

export function useModelLabel(): (id: string) => string {
  const chatgptModels = useStore((state) => state.chatgptModels);
  const localModels = useStore((state) => state.localModels);
  const opencodeModels = useStore((state) => state.opencodeModels);
  return (id) => modelLabel({ chatgptModels, localModels, opencodeModels }, id);
}

/** A number that runs up to its new value instead of jumping. */
export function Ticker({ value, format }: { value: number; format: (value: number) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = performance.now();
    const before = from.current;
    if (before === value || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      from.current = value;
      setShown(value);
      return;
    }
    let frame = requestAnimationFrame(function step(time) {
      const part = Math.min(1, (time - start) / 500);
      from.current = before + (value - before) * (1 - (1 - part) ** 3);
      setShown(from.current);
      if (part < 1) {
        frame = requestAnimationFrame(step);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [value]);
  return <>{format(shown)}</>;
}

const wholeTokens = (value: number) => formatTokens(Math.round(value));

export function costOf(tab: AgentTab): ReactNode {
  return tab.provider === CHATGPT_PROVIDER ? "Plan" : tab.provider === LOCAL_PROVIDER ? "Free" : tab.costUsd === null ? "–" : <Ticker value={tab.costUsd} format={formatUsd} />;
}

/** How long its work took, or has taken so far; null before its first message. */
export function workTime(tab: AgentTab, now: number): number | null {
  const start = lastAskedAt(tab);
  const end = isBusy(tab) ? now : tab.messages.at(-1)?.at;
  return start === null || end === undefined ? null : Math.max(0, end - start);
}

export type Tone = "live" | "ok" | "warn" | "fail" | "quiet";

/** The word on a card, and the colour of its line. */
export function toneOf(node: TreeNode): { word: string; tone: Tone } {
  if (node.kind === "agent") {
    const { tab } = node;
    const state = agentState(tab);
    switch (state.kind) {
      case "busy":
        return { word: tab.status === "verifying" ? "Checking" : "Working", tone: "live" };
      case "input":
        return { word: "Needs you", tone: "warn" };
      case "failed":
        return { word: state.pill?.text ?? "Failed", tone: "fail" };
      case "review":
        return { word: "To accept", tone: "ok" };
      case "stopped":
        return { word: "Stopped", tone: endedWithoutPull(tab) ? "warn" : "quiet" };
      case "idle":
        // A task that changed no file waits for a decision, as on the board.
        return endedWithoutPull(tab) ? { word: "No changes", tone: "warn" } : { word: node.accepted.length > 0 ? "Accepted" : tab.messages.length === 0 ? "New" : "Idle", tone: "quiet" };
    }
  }
  if (node.kind === "helper") {
    const words = { running: ["Working", "live"], done: ["Done", "ok"], failed: ["Failed", "fail"], stopped: ["Stopped", "quiet"] } as const;
    const [word, tone] = words[node.helper.status];
    return { word, tone };
  }
  const words = { running: ["Reading", "live"], fine: ["Looks right", "ok"], problems: [`${node.review.problems} to fix`, "warn"], sent: ["Sent back", "quiet"], failed: ["Failed", "fail"] } as const;
  const [word, tone] = words[node.review.state];
  return { word, tone };
}

export function nodeName(node: TreeNode): string {
  return node.kind === "agent" ? node.tab.name : node.kind === "helper" ? helperTitle(node.helper) : reviewName(node.review);
}

function reviewName(review: TreeReview): string {
  return review.reviewer === "" || review.reviewer === "Review agent" ? "Review" : `Review by ${review.reviewer}`;
}

const TONE_TEXT: Record<Tone, string> = { live: "text-signal", ok: "text-ok", warn: "text-warn", fail: "text-signal", quiet: "text-faint" };

export function Status({ node }: { node: TreeNode }) {
  const { word, tone } = toneOf(node);
  return (
    <span className={`flex shrink-0 items-center gap-1.5 text-[12.5px] font-semibold ${TONE_TEXT[tone]}`}>
      {tone === "live" ? <span className="tree-pulse" /> : <Icon name={tone === "ok" ? "check" : tone === "warn" ? "warn" : tone === "fail" ? "close" : "circle"} size={tone === "quiet" ? 10 : 13} strokeWidth={2.2} />}
      {word}
    </span>
  );
}

/** What it does now. A new step slides in over the last one. */
function Step({ text }: { text: string }) {
  return (
    <span key={text} className={`tree-step block truncate ${figures} text-muted`} title={text}>
      {text}
    </span>
  );
}

/** Buttons and boxes on a card do their own thing: they do not also select the card. */
function Controls({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={className} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      {children}
    </div>
  );
}

function CardButton({ main = false, ...props }: { main?: boolean; disabled?: boolean; title?: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      {...props}
      className={`h-[29px] rounded-[6px] px-3 text-[13px] font-semibold whitespace-nowrap transition disabled:cursor-not-allowed disabled:opacity-40 ${main ? "bg-ink text-paper hover:bg-soft" : "border border-rule text-soft hover:border-ink hover:text-ink"}`}
    />
  );
}

/** One line to send the agent its next message without leaving the tree. */
function QuickMessage({ tab }: { tab: AgentTab }) {
  const sendMessage = useStore((state) => state.sendMessage);
  const [text, setText] = useState("");
  const send = () => {
    if (text.trim()) {
      void sendMessage(tab.id, text);
      setText("");
    }
  };
  return (
    <div className="flex h-[33px] items-center gap-1 rounded-[7px] border border-rule bg-paper pr-1 pl-2.5 transition focus-within:border-signal-line">
      <input
        aria-label={`Message ${tab.name}`}
        value={text}
        placeholder={tab.messages.length === 0 ? "Give it a task" : "Next message"}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            send();
          }
        }}
        className="own-focus min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-faint"
      />
      <button type="button" aria-label={`Send to ${tab.name}`} disabled={!text.trim()} onClick={send} className="grid h-[25px] w-[25px] place-items-center rounded-[5px] bg-ink text-paper transition disabled:bg-transparent disabled:text-faint">
        <Icon name="send" size={13} strokeWidth={2} />
      </button>
    </div>
  );
}

function TrustDecision({ tab }: { tab: AgentTab }) {
  const trustAndVerify = useStore((state) => state.trustAndVerify);
  const verifyTab = useStore((state) => state.verifyTab);
  const commands = tab.trustRequest?.commands ?? [];
  return (
    <>
      <span className="text-[13px] leading-[1.45] text-soft">To check its work, this project's config wants to run:</span>
      <ul className={`max-h-[92px] overflow-y-auto rounded-[6px] bg-sunk px-2.5 py-1.5 ${figures} text-ink`}>
        {commands.map((command, index) => (
          <li key={index} className="break-all">
            $ {command}
          </li>
        ))}
      </ul>
      <span className="text-[12.5px] leading-[1.45] text-muted">Trust these only if you know where they come from.</span>
      <div className="flex gap-2">
        <CardButton main onClick={() => void trustAndVerify(tab.id)}>
          Trust and run
        </CardButton>
        <CardButton onClick={() => void verifyTab(tab.id, true)}>Run without them</CardButton>
      </div>
    </>
  );
}

/** The task goes back to To do on the board; the agent stays. */
function BackToTodo({ tab, note }: { tab: AgentTab; note: string }) {
  const released = useTaskStore((state) => state.released);
  return tab.taskId ? (
    <CardButton title={`${tab.taskId} waits again in Tasks and pull requests; the agent stays`} onClick={() => void released(tab.id, note)}>
      Back to To do
    </CardButton>
  ) : null;
}

/** A task the agent finished without changing a file. */
function OutcomeDecision({ tab }: { tab: AgentTab }) {
  const finished = useTaskStore((state) => state.finished);
  return (
    <>
      <span className="line-clamp-3 text-[13px] leading-[1.45] break-words text-muted">{pullSummary(tab) || "It finished without changing a file."}</span>
      <div className="flex gap-2">
        <CardButton main title="Moves the task to Done in the backlog" onClick={() => void finished(tab.id)}>
          Mark done
        </CardButton>
        <BackToTodo tab={tab} note={`The agent ${tab.name} finished without changing a file in AGENTCode.`} />
      </div>
    </>
  );
}

function FailureDecision({ tab }: { tab: AgentTab }) {
  const sendMessage = useStore((state) => state.sendMessage);
  const verifyTab = useStore((state) => state.verifyTab);
  const failing = tab.verification.filter((step) => step.status === "fail" || step.status === "missing");
  const missing = failing.length > 0 && failing.every((step) => step.status === "missing");
  const asked = tab.messages.filter((message) => message.role === "user").at(-1);
  const reason = failing.length > 0 ? failing.map((step) => `${step.name}: ${step.summary}`).join("\n") : (tab.error ?? tab.messages.filter((message) => message.role === "agent").at(-1)?.text ?? "");
  return (
    <>
      <span className="line-clamp-3 text-[13px] leading-[1.45] break-words whitespace-pre-line text-signal">{reason || "It did not finish."}</span>
      <div className="flex gap-2">
        {failing.length === 0 ? (
          <CardButton main disabled={!asked} title="Sends its last message again" onClick={() => asked && void sendMessage(tab.id, asked.text, asked.fromReview)}>
            Try again
          </CardButton>
        ) : missing ? (
          <CardButton main title="Build and test its changes again" onClick={() => void verifyTab(tab.id)}>
            Check again
          </CardButton>
        ) : (
          <CardButton main title="Tells the agent what failed" onClick={() => void sendMessage(tab.id, `The checks of your changes failed:\n\n${failing.map((step) => `- ${step.name}: ${step.summary}`).join("\n")}\n\nPlease fix it.`)}>
            Ask it to fix this
          </CardButton>
        )}
        <CardButton onClick={() => openAgent(tab.id)}>See why</CardButton>
        {tab.changes.length === 0 && <BackToTodo tab={tab} note={`The agent ${tab.name} failed in AGENTCode: ${(lastError(tab) ?? "").split("\n")[0]}`} />}
      </div>
    </>
  );
}

/** Lines an agent added and removed, over all its files. */
export function useLineCounts(tab: AgentTab): { added: number; removed: number } {
  return useMemo(() => {
    const diffs = tab.changes.filter((change) => !change.too_large).map((change) => diffLines(change.original, change.modified));
    return { added: diffs.reduce((sum, diff) => sum + diff.added, 0), removed: diffs.reduce((sum, diff) => sum + diff.removed, 0) };
  }, [tab.changes]);
}

function ChangesDecision({ tab, onMerge }: { tab: AgentTab; onMerge: () => void }) {
  const { accept, accepting, conflicts, cancel } = useAccept(tab.id);
  const { added, removed } = useLineCounts(tab);
  if (conflicts.length > 0) {
    return (
      <>
        <span className="line-clamp-3 text-[13px] leading-[1.45] break-words text-soft">
          You changed these since the agent started: <span className="text-signal">{conflicts.join(", ")}</span>
        </span>
        <div className="flex gap-2">
          <CardButton disabled={accepting} onClick={() => void accept(true)}>
            Overwrite
          </CardButton>
          <CardButton onClick={cancel}>Cancel</CardButton>
        </div>
      </>
    );
  }
  return (
    <>
      <button type="button" title="See the diff" onClick={() => openAgent(tab.id, { path: null })} className={`flex items-center gap-2 text-left ${figures} text-muted hover:text-ink`}>
        <span className="min-w-0 truncate">{tab.changes.length === 1 ? tab.changes[0]!.path : `${tab.changes.length} files`}</span>
        <span className="shrink-0 text-ok">+{added}</span>
        <span className="shrink-0 text-signal">−{removed}</span>
      </button>
      <div className="flex gap-2">
        <CardButton main disabled={accepting} title="Only copy the changes into your files, without a commit" onClick={() => void accept(false)}>
          Accept
        </CardButton>
        <CardButton title="Commit the changes and merge them into the project's branch; it asks first" onClick={onMerge}>
          Merge
        </CardButton>
        <CardButton onClick={() => openAgent(tab.id, { path: null })}>See diff</CardButton>
      </div>
    </>
  );
}

/** Changes accepted into the project's files that are not in git yet. */
function AcceptedNote({ files, target, onMerge }: { files: number; target: string; onMerge: () => void }) {
  return (
    <div className="flex items-center gap-2 text-[13px] leading-[1.4] text-warn">
      <span className="min-w-0 flex-1">
        {files === 1 ? "1 accepted file is" : `${files} accepted files are`} not committed yet
      </span>
      <CardButton title="Commit them and merge into the project's branch; it asks first" onClick={onMerge}>
        Merge{target ? ` into ${target}` : ""}
      </CardButton>
    </div>
  );
}

export function AgentCard({ node, now, onMerge }: { node: Extract<TreeNode, { kind: "agent" }>; now: number; onMerge: () => void }) {
  const label = useModelLabel();
  const stopAgent = useStore((state) => state.stopAgent);
  const cancelVerification = useStore((state) => state.cancelVerification);
  const { tab } = node;
  const busy = isBusy(tab);
  const kind = agentState(tab).kind;
  const time = workTime(tab, now);
  const tokens = tab.totalInputTokens + tab.totalOutputTokens;
  const task = lastTask(tab);
  return (
    <div className="flex flex-col gap-2.5 p-3.5">
      <div className="flex items-center gap-2.5">
        <span className="relative grid h-[32px] w-[32px] shrink-0 place-items-center rounded-full bg-sunk font-[family-name:var(--font-mono)] text-[11.5px] font-bold text-soft">
          {projectInitials(tab.name)}
          {busy && <span className="spinner absolute inset-0 !h-full !w-full !border-transparent !border-t-signal-line" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[15px] leading-[20px] font-semibold text-ink">{tab.name}</span>
          <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] leading-[17px] text-muted">
            {tab.taskId && (
              <span title="Its task in Tasks and pull requests" className="shrink-0 rounded-[3px] border border-rule px-1 font-[family-name:var(--font-mono)] text-[11px] leading-[14px]">
                {tab.taskId}
              </span>
            )}
            <span className="truncate">{label(tab.model)}</span>
          </span>
        </span>
        <Status node={node} />
      </div>
      {task && <span className="line-clamp-2 text-[13.5px] leading-[1.45] break-words text-soft">{task}</span>}
      {busy && (
        <Controls className="flex items-center gap-2 rounded-[7px] bg-sunk py-1 pr-1 pl-2.5">
          <span className="min-w-0 flex-1 overflow-hidden">
            <Step text={tab.status === "verifying" ? "Building and testing its changes" : (tab.activity.at(-1) ?? "Starting")} />
          </span>
          <button
            type="button"
            aria-label={`Stop ${tab.name}`}
            title={tab.status === "verifying" ? "Stop building and testing" : under(node).some(isRunning) ? "Stop it and its helpers" : "Stop the agent"}
            onClick={() => void (tab.status === "verifying" ? cancelVerification(tab.id) : stopAgent(tab.id))}
            className="grid h-[24px] w-[24px] shrink-0 place-items-center rounded-[5px] text-muted transition hover:bg-rule hover:text-signal"
          >
            <Icon name="stopFilled" size={13} />
          </button>
        </Controls>
      )}
      {!busy && (
        <Controls className="flex flex-col gap-2">
          {node.accepted.length > 0 && kind !== "review" && <AcceptedNote files={new Set(node.accepted.flatMap((record) => record.files)).size} target={node.accepted[0]!.target} onMerge={onMerge} />}
          {kind === "input" ? (
            <TrustDecision tab={tab} />
          ) : kind === "failed" || (kind === "stopped" && tab.taskId) ? (
            <FailureDecision tab={tab} />
          ) : kind === "review" ? (
            <ChangesDecision tab={tab} onMerge={onMerge} />
          ) : endedWithoutPull(tab) ? (
            <OutcomeDecision tab={tab} />
          ) : (
            <QuickMessage tab={tab} />
          )}
        </Controls>
      )}
      {(time !== null || tokens > 0) && (
        <div className={`flex items-center gap-3 border-t border-rule pt-2 ${figures} text-faint`}>
          {time !== null && <span title="How long its last message took">{formatDuration(time)}</span>}
          {tokens > 0 && (
            <span title="Tokens it read and wrote">
              <Ticker value={tokens} format={wholeTokens} />
            </span>
          )}
          <span className="flex-1" />
          <span className="font-medium text-soft">{costOf(tab)}</span>
        </div>
      )}
    </div>
  );
}

export function HelperCard({ node, helper, now }: { node: TreeNode; helper: Helper; now: number }) {
  const label = useModelLabel();
  const running = helper.status === "running";
  const said = helper.answer.split("\n").find((line) => line.trim()) ?? "";
  const kind = [helper.name !== helperTitle(helper) ? helper.name : "", helper.model && label(helper.model)].filter(Boolean).join(" · ");
  return (
    <div className="flex flex-col gap-1.5 px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <span className="line-clamp-2 min-w-0 flex-1 text-[13.5px] leading-[1.4] font-medium break-words text-ink">{helperTitle(helper)}</span>
        <Status node={node} />
      </div>
      {running ? <Step text={helper.steps.at(-1) ?? "Starting"} /> : said && <span className={`line-clamp-2 text-[13px] leading-[1.45] break-words ${helper.status === "failed" ? "text-signal" : "text-muted"}`}>{said}</span>}
      <div className={`flex items-center gap-3 ${figures} text-faint`}>
        <span className="min-w-0 truncate font-[family-name:var(--font-sans)]">{kind}</span>
        <span className="flex-1" />
        {helper.tokens > 0 && (
          <span title="Tokens it read and wrote">
            <Ticker value={helper.tokens} format={wholeTokens} />
          </span>
        )}
        <span className="shrink-0 whitespace-nowrap">{formatDuration((helper.endedAt ?? now) - helper.startedAt)}</span>
      </div>
    </div>
  );
}

export function ReviewCard({ node, review }: { node: TreeNode; review: TreeReview }) {
  return (
    <div className="flex flex-col gap-1.5 px-3 py-2.5">
      <div className="flex items-start gap-2.5">
        <span className="min-w-0 flex-1 truncate text-[13.5px] leading-[1.4] font-medium text-ink">{reviewName(review)}</span>
        <Status node={node} />
      </div>
      {review.state === "running" ? <Step text={review.text || "Starting"} /> : review.text && <span className={`line-clamp-2 text-[13px] leading-[1.45] break-words ${review.state === "failed" ? "text-signal" : "text-muted"}`}>{review.text}</span>}
    </div>
  );
}

/** The top of the tree: the project, and the way to add an agent to it. */
export function ProjectCard({ name, branch, agents, helpers }: { name: string; branch: string | null; agents: number; helpers: number }) {
  const setDeployOpen = useUiStore((state) => state.setDeployOpen);
  return (
    <div className="flex items-center gap-3 p-3.5">
      <ProjectBadge name={name} size={34} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-baseline gap-2">
          <span className="truncate text-[15.5px] leading-[21px] font-semibold text-ink">{name}</span>
          {branch && <span className={`truncate ${figures} text-faint`}>{branch}</span>}
        </span>
        <span className="text-[13px] leading-[18px] text-muted">
          {agents} agent{agents === 1 ? "" : "s"}
          {helpers > 0 ? ` · ${helpers} helper${helpers === 1 ? "" : "s"}` : ""}
        </span>
      </span>
      <Controls>
        <button type="button" onClick={() => setDeployOpen(true)} className="flex h-[31px] items-center gap-1.5 rounded-[6px] bg-ink pr-3 pl-2.5 text-[13.5px] font-semibold whitespace-nowrap text-paper transition hover:bg-soft">
          <Icon name="plus" size={14} strokeWidth={2.2} />
          Deploy agent
        </button>
      </Controls>
    </div>
  );
}
