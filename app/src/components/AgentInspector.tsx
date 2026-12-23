// Everything about the card selected in the agent tree, next to it: what it did step by step, what
// it answered, the files it changed, and a way to talk to it.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { type TreeNode } from "../lib/agentTree";
import { askFirst } from "../lib/confirm";
import { diffLines } from "../lib/lineDiff";
import { helperTitle } from "../lib/helpers";
import { CHATGPT_PROVIDER, formatTokens, LOCAL_PROVIDER, OPENCODE_PROVIDER } from "../lib/models";
import { discardChanges, useAccept } from "../lib/pulls";
import { useReviewStore } from "../lib/reviews";
import { useStore, type AgentTab } from "../store";
import { useUiStore } from "../uiStore";
import { MessageText } from "./AgentChat";
import { costOf, nodeName, Status, useModelLabel, workTime } from "./AgentCards";
import { formatDuration, isBusy, lastTask, openAgent } from "./agentStatus";
import { Icon } from "./icons";

function Section({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-t border-rule px-4 py-3.5">
      <div className="mb-2 flex items-center">
        <h3 className="label !text-[11px] !text-muted">{title}</h3>
        <span className="flex-1" />
        {right}
      </div>
      {children}
    </section>
  );
}

/** The steps, the newest at the bottom and in view unless you scrolled up to read. */
function Steps({ steps, live }: { steps: string[]; live: boolean }) {
  const list = useRef<HTMLOListElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    if (list.current && stick.current) {
      list.current.scrollTop = list.current.scrollHeight;
    }
  }, [steps]);
  return (
    <ol
      ref={list}
      onScroll={(event) => {
        const element = event.currentTarget;
        stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
      }}
      className="max-h-[260px] overflow-y-auto rounded-[7px] bg-sunk px-3 py-2 font-[family-name:var(--font-mono)] text-[12.5px] leading-[1.75] text-soft select-text"
    >
      {steps.map((step, index) => (
        <li key={index} className={`break-words ${step.startsWith("failed") || step.startsWith("error") ? "text-signal" : live && index === steps.length - 1 ? "text-ink" : ""}`}>
          {step}
        </li>
      ))}
    </ol>
  );
}

function Prose({ text }: { text: string }) {
  return (
    <div className="text-[14px] leading-[1.6] break-words whitespace-pre-wrap text-soft select-text">
      <MessageText text={text} />
    </div>
  );
}

function Figures({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="flex border-t border-rule">
      {items.map(([label, value]) => (
        <div key={label} className="flex min-w-0 flex-1 flex-col gap-0.5 border-r border-rule px-4 py-2.5 last:border-r-0">
          <dt className="text-[12px] text-muted">{label}</dt>
          <dd className="truncate font-[family-name:var(--font-mono)] text-[14px] text-ink tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Changes({ tab, onMerge }: { tab: AgentTab; onMerge: () => void }) {
  const { accept, accepting, conflicts, cancel } = useAccept(tab.id);
  const busy = isBusy(tab);
  const discard = async () => (await askFirst(`Throw away what ${tab.name} changed? The agent and its chat stay.`)) && void discardChanges(tab.id);
  return (
    <Section
      title={`${tab.changes.length} changed file${tab.changes.length === 1 ? "" : "s"}`}
      right={
        <button className="text-[12.5px] text-signal hover:underline" onClick={() => useUiStore.getState().setPulls({ pull: tab.id })}>
          Open the pull request
        </button>
      }
    >
      <ul className="-mx-2">
        {tab.changes.map((change) => {
          const diff = change.too_large ? null : diffLines(change.original, change.modified);
          return (
            <li key={change.path}>
              <button onClick={() => openAgent(tab.id, { path: change.path })} title="See the diff" className="flex w-full items-center gap-2 rounded-[5px] px-2 py-1 text-left font-[family-name:var(--font-mono)] text-[12.8px] text-soft hover:bg-sunk hover:text-ink">
                <span className="min-w-0 flex-1 truncate">{change.path}</span>
                {diff && (
                  <>
                    <span className="text-ok">+{diff.added}</span>
                    <span className="text-signal">−{diff.removed}</span>
                  </>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {conflicts.length > 0 ? (
        <div className="mt-3 flex flex-col gap-2 text-[13.5px] text-soft">
          <span>
            You changed these since the agent started: <span className="text-signal">{conflicts.join(", ")}</span>
          </span>
          <span className="flex gap-2">
            <button className="ghost-button !border-signal-line !text-signal" disabled={accepting} onClick={() => void accept(true)}>
              Overwrite
            </button>
            <button className="ghost-button" onClick={cancel}>
              Cancel
            </button>
          </span>
        </div>
      ) : (
        <div className="mt-3 flex gap-2">
          <button className="ink-button" disabled={busy || accepting} title="Only copy the changes into your files, without a commit" onClick={() => void accept(false)}>
            Accept
          </button>
          <button className="ghost-button" disabled={busy} title="Commit the changes and merge them into the project's branch; it asks first" onClick={onMerge}>
            Merge
          </button>
          <button className="ghost-button !text-signal" disabled={busy} title="Throws away what the agent changed since you last accepted" onClick={() => void discard()}>
            Discard
          </button>
        </div>
      )}
    </Section>
  );
}

/** The next message, written here; while the agent works it waits. */
function Composer({ tab }: { tab: AgentTab }) {
  const sendMessage = useStore((state) => state.sendMessage);
  const [text, setText] = useState("");
  const busy = isBusy(tab);
  const send = () => {
    if (!busy && text.trim()) {
      void sendMessage(tab.id, text);
      setText("");
    }
  };
  return (
    <div className="shrink-0 border-t border-rule p-3">
      <div className="flex items-end gap-2 rounded-[8px] border border-rule bg-paper p-2 pl-3 focus-within:border-signal-line">
        <textarea
          aria-label={`Next message to ${tab.name}`}
          rows={2}
          value={text}
          placeholder={busy ? `${tab.name} is working` : `Message ${tab.name}`}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send();
            }
          }}
          className="own-focus max-h-[140px] min-w-0 flex-1 resize-none bg-transparent text-[14px] leading-[1.5] text-ink outline-none placeholder:text-faint"
        />
        <button aria-label="Send this message" disabled={busy || !text.trim()} onClick={send} className="grid h-[29px] w-[29px] shrink-0 place-items-center rounded-[6px] bg-ink text-paper transition disabled:opacity-30">
          <Icon name="send" size={15} strokeWidth={2} />
        </button>
      </div>
    </div>
  );
}

function AgentBody({ tab, now, onMerge }: { tab: AgentTab; now: number; onMerge: () => void }) {
  const label = useModelLabel();
  const time = workTime(tab, now);
  const tokens = tab.totalInputTokens + tab.totalOutputTokens;
  const answer = tab.messages.filter((message) => message.role === "agent").at(-1);
  const task = lastTask(tab);
  const busy = isBusy(tab);
  return (
    <>
      <Figures
        items={[
          ["Time", time === null ? "–" : formatDuration(time)],
          ["Tokens", tokens === 0 ? "–" : formatTokens(tokens)],
          ["Cost", costOf(tab)],
        ]}
      />
      {task && (
        <Section title="Its task">
          <Prose text={task} />
        </Section>
      )}
      {tab.activity.length > 0 && (
        <Section title={busy ? "What it is doing" : "What it did"}>
          <Steps steps={tab.activity} live={busy} />
        </Section>
      )}
      {!busy && answer && (
        <Section title={answer.failed ? "How it ended" : "Its answer"}>
          <Prose text={answer.text} />
        </Section>
      )}
      {tab.changes.length > 0 && <Changes tab={tab} onMerge={onMerge} />}
      <Section title="Model">
        <span className="text-[14px] text-soft">{label(tab.model)}</span>
      </Section>
    </>
  );
}

function HelperBody({ node, now }: { node: Extract<TreeNode, { kind: "helper" }>; now: number }) {
  const label = useModelLabel();
  const { helper, tab } = node;
  const running = helper.status === "running";
  return (
    <>
      <Figures
        items={[
          ["Time", formatDuration((helper.endedAt ?? now) - helper.startedAt)],
          ["Tokens", helper.tokens === 0 ? "–" : formatTokens(helper.tokens)],
          ["Model", helper.model ? label(helper.model) : "–"],
        ]}
      />
      {helper.steps.length > 0 && (
        <Section title={running ? "What it is doing" : "What it did"}>
          <Steps steps={helper.steps} live={running} />
        </Section>
      )}
      {helper.answer && (
        <Section title={helper.status === "failed" ? "Why it failed" : "What it answered"}>
          <Prose text={helper.answer} />
        </Section>
      )}
      {helper.prompt && (
        <Section title="What it was asked">
          <Prose text={helper.prompt} />
        </Section>
      )}
      {tab.provider !== CHATGPT_PROVIDER && tab.provider !== LOCAL_PROVIDER && (
        <p className="border-t border-rule px-4 py-3 text-[13px] leading-[1.5] text-muted">
          {tab.provider === OPENCODE_PROVIDER ? `OpenCode does not say what a helper cost, so ${tab.name}'s cost leaves it out.` : `Claude does not say what one helper cost. It is part of ${tab.name}'s cost.`}
        </p>
      )}
    </>
  );
}

function ReviewBody({ tab, text }: { tab: AgentTab; text: string }) {
  const review = useReviewStore((state) => state.reviews[tab.id]);
  const running = useReviewStore((state) => state.running[tab.id]);
  const act = useReviewStore((state) => state.act);
  const stop = useReviewStore((state) => state.stop);
  const busy = isBusy(tab);
  if (running) {
    return (
      <Section title="What it is reading">
        <p className="mb-3 font-[family-name:var(--font-mono)] text-[13px] break-words text-soft">{text}</p>
        <button className="ghost-button" onClick={() => void stop(tab.id)}>
          Stop
        </button>
      </Section>
    );
  }
  return (
    <>
      {text && (
        <Section title="In short">
          <Prose text={text} />
        </Section>
      )}
      {review && !review.outdated && review.notes.length > 0 && (
        <Section title="What it found">
          <ul className="flex flex-col gap-3">
            {review.notes.map((note) => (
              <li key={note.id} className="flex gap-2.5">
                <Icon name={note.kind === "problem" ? "close" : note.kind === "question" ? "warn" : "check"} size={14} strokeWidth={2.2} className={`mt-1 ${note.kind === "problem" ? "text-signal" : note.kind === "question" ? "text-warn" : "text-ok"}`} />
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <span className="text-[14px] leading-[1.5] break-words text-soft">{note.text}</span>
                  {note.file && (
                    <span className="truncate font-[family-name:var(--font-mono)] text-[12.5px] text-muted">
                      {note.file}
                      {note.line ? `:${note.line}` : ""}
                    </span>
                  )}
                  {note.kind === "problem" && note.status === "open" && (
                    <span className="flex gap-2">
                      <button className="ghost-button" disabled={busy} onClick={() => void act(tab.id, note, "fix")}>
                        Ask {tab.name} to fix it
                      </button>
                      <button className="ghost-button" onClick={() => void act(tab.id, note, "dismiss")}>
                        It's fine
                      </button>
                    </span>
                  )}
                  {note.status === "sent" && <span className="text-[12.5px] text-muted">Sent to {tab.name}</span>}
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

export function AgentInspector({ node, now, width, onClose, onSelect, onMenu, onMerge }: { node: TreeNode; now: number; width: number; onClose: () => void; onSelect: (key: string) => void; onMenu: (at: { x: number; y: number }) => void; onMerge: () => void }) {
  const { tab } = node;
  const parent = node.kind === "helper" ? tab.helpers.find((helper) => helper.id === node.helper.parent) : undefined;
  return (
    <aside aria-label={`About ${nodeName(node)}`} className="tree-inspector absolute top-3 right-3 bottom-3 flex flex-col overflow-hidden rounded-[10px] border border-rule bg-raised shadow-[0_14px_44px_rgba(0,0,0,0.22)]" style={{ width }}>
      <div className="flex shrink-0 items-start gap-2 px-4 pt-3.5 pb-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {node.kind !== "agent" && (
            <button className="self-start truncate text-[12.5px] text-muted hover:text-ink hover:underline" onClick={() => onSelect(parent ? `${tab.id}/${parent.id}` : tab.id)}>
              {node.kind === "review" ? "Of" : "Started by"} {parent ? helperTitle(parent) : tab.name}
            </button>
          )}
          <h2 className="text-[17px] leading-[1.3] font-semibold break-words text-ink">{nodeName(node)}</h2>
          <Status node={node} />
        </div>
        {node.kind === "agent" && (
          <button
            aria-label={`More actions for ${tab.name}`}
            className="icon-button !h-[30px] !w-[30px]"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              onMenu({ x: box.right - 240, y: box.bottom + 4 });
            }}
          >
            <Icon name="dots" size={16} />
          </button>
        )}
        <button aria-label="Close" className="icon-button !h-[30px] !w-[30px]" onClick={onClose}>
          <Icon name="close" size={15} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {node.kind === "agent" ? <AgentBody tab={tab} now={now} onMerge={onMerge} /> : node.kind === "helper" ? <HelperBody node={node} now={now} /> : <ReviewBody tab={tab} text={node.review.text} />}
        <div className="border-t border-rule px-4 py-3">
          <button className="flex items-center gap-1.5 text-[13.5px] font-medium text-signal hover:underline" onClick={() => (node.kind === "review" ? useUiStore.getState().setPulls({ pull: tab.id }) : openAgent(tab.id))}>
            {node.kind === "review" ? "Open the pull request" : `Open ${tab.name}'s chat`}
            <Icon name="chevronRight" size={12} strokeWidth={2.2} />
          </button>
        </div>
      </div>
      {node.kind === "agent" && <Composer tab={tab} />}
    </aside>
  );
}
