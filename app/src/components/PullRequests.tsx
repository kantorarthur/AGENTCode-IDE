import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, errorText, type PullPlan, type PullRecord } from "../lib/api";
import { useStore, type AgentTab } from "../store";
import { useUiStore } from "../uiStore";
import { diffLines, previewLines, type LineDiff } from "../lib/lineDiff";
import { VerificationPanel } from "./VerificationPanel";
import { Icon } from "./icons";

// Tasks and pull requests: every agent that changed something has a pull request, its branch
// agentic/<tab id> with what it changed since its last accepted state. The board shows them by
// stage; one opens with its code on the left and what it is about on the right, and goes into the
// project's branch with Merge, Merge and push, or as a pull request on GitHub.

const BUSY = new Set(["starting", "running", "verifying"]);

/** The pull request's title: the first line of what the agent was asked. */
export function pullTitle(tab: AgentTab): string {
  const asked = tab.messages.find((message) => message.role === "user")?.text ?? tab.prompt;
  const line = asked.split("\n").find((part) => part.trim())?.trim() ?? "";
  if (!line) {
    return `Changes by ${tab.name}`;
  }
  return line.length > 90 ? `${line.slice(0, 89).trimEnd()}…` : line;
}

/** What the agent says it did: the result of the run that just ended, or its last answer in the chat. */
function pullSummary(tab: AgentTab): string {
  return (tab.resultText.trim() || [...tab.messages].reverse().find((message) => message.role === "agent" && !message.failed)?.text || "").trim();
}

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

function Column({ title, count, children, hint }: { title: string; count: number; children: ReactNode; hint?: string }) {
  return (
    <section aria-label={title} className="flex min-h-0 min-w-0 flex-col rounded-[9px] border border-rule bg-paper">
      <h2 className="flex shrink-0 items-center gap-2 border-b border-rule px-3.5 py-2.5 text-[14px] font-semibold">
        {title}
        <span className="font-[family-name:var(--font-mono)] text-[12px] font-normal text-faint">{count}</span>
        <span className="flex-1" />
        {hint && <span className="text-[12px] font-normal text-faint">{hint}</span>}
      </h2>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-2.5">{children}</div>
    </section>
  );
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

function PullCard({ tab }: { tab: AgentTab }) {
  const setPulls = useUiStore((state) => state.setPulls);
  const diffs = useDiffs(tab);
  return (
    <button
      aria-label={pullTitle(tab)}
      onClick={() => setPulls({ pull: tab.id })}
      className="flex flex-col gap-1.5 rounded-[7px] border border-rule bg-raised px-3.5 py-3 text-left transition-colors hover:border-rule-strong hover:bg-sunk"
    >
      <span className="text-[14.5px] leading-snug font-semibold">{pullTitle(tab)}</span>
      <AgentName tab={tab} />
      <span className="flex min-w-0 items-center gap-2">
        <Totals tab={tab} diffs={diffs} />
        <span className="text-faint">·</span>
        <Checks tab={tab} />
      </span>
      <span className="font-[family-name:var(--font-mono)] text-[11.5px] text-faint">agentic/{tab.id}</span>
    </button>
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

function MergedCard({ record }: { record: PullRecord }) {
  const where = record.outcome === "github" ? "pull request on GitHub" : `merged into ${record.target}${record.pushed ? " · pushed" : ""}`;
  return (
    <article aria-label={record.title} className="flex flex-col gap-1.5 rounded-[7px] border border-rule bg-raised px-3.5 py-3 opacity-80">
      <span className="text-[14.5px] leading-snug font-semibold">{record.title}</span>
      <span className="text-[13px] text-soft">{record.agent}</span>
      <span className="font-[family-name:var(--font-mono)] text-[11.5px] text-faint">
        {where} · {record.commit} · {when(record.at)}
      </span>
      {record.url && (
        <button className="self-start text-[12.5px] text-muted underline decoration-rule-strong underline-offset-2 hover:text-ink" onClick={() => void api.openGithubPage(record.url!).catch(() => undefined)}>
          Open on GitHub
        </button>
      )}
    </article>
  );
}

function Board({ history }: { history: PullRecord[] }) {
  const tabs = useStore((state) => state.tabs);
  const working = tabs.filter((tab) => BUSY.has(tab.status));
  const waiting = tabs.filter((tab) => !BUSY.has(tab.status) && tab.changes.length > 0);
  return (
    <div className="grid min-h-0 flex-1 grid-cols-3 gap-3">
      <Column title="Agent working" count={working.length}>
        {working.length === 0 && <p className="px-1.5 py-1 text-[13px] leading-relaxed text-faint">No agent is working now.</p>}
        {working.map((tab) => (
          <WorkingCard key={tab.id} tab={tab} />
        ))}
      </Column>
      <Column title="Waiting for review" count={waiting.length}>
        {waiting.length === 0 && <p className="px-1.5 py-1 text-[13px] leading-relaxed text-faint">When an agent finishes and has changed files, its pull request waits here.</p>}
        {waiting.map((tab) => (
          <PullCard key={tab.id} tab={tab} />
        ))}
      </Column>
      <Column title="Merged" count={history.length}>
        {history.length === 0 && <p className="px-1.5 py-1 text-[13px] leading-relaxed text-faint">Nothing merged yet.</p>}
        {history.map((record) => (
          <MergedCard key={`${record.tabId}-${record.at}`} record={record} />
        ))}
      </Column>
    </div>
  );
}

/** One file of the pull request: every change, with three lines around it. */
function FileDiff({ path, status, diff, tooLarge }: { path: string; status: string; diff: LineDiff | undefined; tooLarge: boolean }) {
  const rows = useMemo(() => (diff ? previewLines(diff, 3, Number.MAX_SAFE_INTEGER) : []), [diff]);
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
          {rows.map((line, index) =>
            line === null ? (
              <div key={index} className="px-4 text-faint">
                ⋯
              </div>
            ) : (
              <div key={index} className={`flex whitespace-pre ${line.kind === "add" ? "bg-ok/12 text-ink" : line.kind === "del" ? "bg-signal-line/12 text-muted" : "text-muted"}`}>
                <span className="inline-block w-[52px] shrink-0 pr-3 text-right text-faint select-none">{line.number}</span>
                <span className="inline-block w-5 shrink-0 text-faint select-none">{line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}</span>
                <span className={line.kind === "del" ? "line-through decoration-signal-line/60" : ""}>{line.text}</span>
              </div>
            ),
          )}
        </div>
      )}
    </section>
  );
}

type Confirming = { push: boolean } | null;

/** Before anything runs: the commit message, the exact git commands, and what could go wrong. */
function ConfirmMerge({ tab, plan, push, onClose, onDone }: { tab: AgentTab; plan: PullPlan; push: boolean; onClose: () => void; onDone: (message: string) => void }) {
  const mergePull = useStore((state) => state.mergePull);
  const openPullOnGithub = useStore((state) => state.openPullOnGithub);
  const [title, setTitle] = useState(() => pullTitle(tab).replace(/…$/, ""));
  const [github, setGithub] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const target = plan.target ?? "?";
  const failing = tab.verification.some((step) => step.status === "fail" || step.status === "missing");
  const commands = github
    ? [`git commit -m "${title}"   (on ${plan.branch})`, `git push -u origin ${plan.branch}`, plan.githubCli ? `gh pr create --base ${target} --head ${plan.branch}` : "then GitHub's page to open the pull request"]
    : [`git commit -m "${title}"   (on ${plan.branch})`, `git merge --no-ff ${plan.branch}   (into ${target})`, ...(push ? [`git push origin ${target}`] : [])];
  const heading = github ? "Open a pull request on GitHub" : push ? `Merge into ${target} and push` : `Merge into ${target}`;

  const run = async () => {
    setBusy(true);
    setError("");
    try {
      if (github) {
        const record = await openPullOnGithub(tab.id, title, pullSummary(tab));
        if (record.url) {
          await api.openGithubPage(record.url).catch(() => undefined);
        }
        onDone(record.url ? `Pushed ${record.branch}; the pull request opened in your browser.` : `Pushed ${record.branch} to origin.`);
      } else {
        const merged = await mergePull(tab.id, title, push);
        onDone(
          merged.pushError
            ? `Merged into ${merged.record.target} (${merged.record.commit}), but not pushed: ${merged.pushError}`
            : `Merged into ${merged.record.target} (${merged.record.commit})${merged.record.pushed ? " and pushed" : ""}.`,
        );
      }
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
        {!plan.identity && <p className="text-[13.5px] text-signal">git does not know your name and email yet, which the commits carry: set them with git config --global user.name and user.email.</p>}
        <label className="flex flex-col gap-1.5">
          <span className="text-[12.5px] text-muted">Commit message</span>
          <input
            autoFocus
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            className="rounded-[5px] border border-rule-strong bg-transparent px-3 py-2 text-[14px] text-ink outline-none focus:border-ink"
          />
        </label>
        <div className="flex flex-col gap-1.5">
          <span className="text-[12.5px] text-muted">What will run{plan.identity ? `, as ${plan.identity}` : ""}</span>
          <pre aria-label="Commands" className="rounded-[5px] border border-rule bg-paper px-3 py-2.5 font-[family-name:var(--font-mono)] text-[12.5px] leading-[1.7] whitespace-pre-wrap text-ink">
            {commands.join("\n")}
          </pre>
        </div>
        {push && (
          <label className={`flex items-center gap-2.5 text-[13.5px] ${plan.remote ? "text-soft" : "text-faint"}`}>
            <input type="checkbox" checked={github} disabled={!plan.remote} onChange={(event) => setGithub(event.target.checked)} />
            Open a pull request on GitHub instead of pushing to {target}
          </label>
        )}
        {push && !plan.remote && <p className="text-[13px] text-muted">This project has no remote named origin: the merge will happen here only.</p>}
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
            {busy ? "Working…" : github ? "Push and open" : push ? "Merge and push" : "Merge"}
          </button>
        </div>
      </form>
    </div>
  );
}

function Detail({ tab, onMerged }: { tab: AgentTab; onMerged: () => void }) {
  const setPulls = useUiStore((state) => state.setPulls);
  const projectRoot = useStore((state) => state.projectRoot);
  const resetChanges = useStore((state) => state.resetChanges);
  const setNotice = useStore((state) => state.setNotice);
  const diffs = useDiffs(tab);
  const [plan, setPlan] = useState<PullPlan | null>(null);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const busy = BUSY.has(tab.status);

  useEffect(() => {
    if (!projectRoot) {
      return;
    }
    let current = true;
    api
      .pullPlan(projectRoot, tab.id)
      .then((answer) => current && setPlan(answer))
      .catch(() => current && setPlan(null));
    return () => {
      current = false;
    };
  }, [projectRoot, tab.id, confirming]);

  const target = plan?.target ?? "main";
  const summary = pullSummary(tab);
  const discard = async () => {
    if (window.confirm(`Throw away what ${tab.name} changed? The agent and its chat stay.`)) {
      await resetChanges(tab.id);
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
        <button className="ghost-button" disabled={busy || tab.changes.length === 0 || !plan?.target} title={plan && !plan.target ? "The project is not on a branch" : undefined} onClick={() => setConfirming({ push: false })}>
          Merge into {target}
        </button>
        <button className="ink-button" disabled={busy || tab.changes.length === 0 || !plan?.target} onClick={() => setConfirming({ push: true })}>
          Merge and push
        </button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1.35fr)_minmax(340px,1fr)]">
        <div aria-label="Code" className="min-h-0 overflow-y-auto border-r border-rule">
          {tab.changes.length === 0 && <p className="px-5 py-4 text-[14px] text-muted">{busy ? "The agent is still working." : "Nothing left to merge: these changes were merged or thrown away."}</p>}
          {tab.changes.map((change) => (
            <FileDiff key={change.path} path={change.path} status={change.status} diff={diffs.get(change.path)} tooLarge={change.too_large} />
          ))}
        </div>
        <div aria-label="About this pull request" className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-4">
          <section className="flex flex-col gap-2">
            <h3 className="label !text-[11px]">Review</h3>
            <p className="text-[14px] text-muted">Not reviewed yet.</p>
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="label !text-[11px]">What {tab.name} was asked</h3>
            <p className="text-[14px] leading-relaxed whitespace-pre-wrap text-soft">{tab.messages.find((message) => message.role === "user")?.text ?? tab.prompt}</p>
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
            onMerged();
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
  const [history, setHistory] = useState<PullRecord[]>([]);

  const loadHistory = useCallback(() => {
    if (!projectRoot) {
      setHistory([]);
      return;
    }
    api
      .pullHistory(projectRoot)
      .then(setHistory)
      .catch(() => setHistory([]));
  }, [projectRoot]);
  useEffect(loadHistory, [loadHistory]);

  const open = pulls?.pull ? tabs.find((tab) => tab.id === pulls.pull) : undefined;
  return (
    <main aria-label="Tasks and pull requests" className="panel flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {open ? (
        <Detail tab={open} onMerged={loadHistory} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 px-5 py-4">
          <div className="flex items-center gap-3">
            <h1 className="text-[21px] font-semibold">Tasks and pull requests</h1>
            <span className="text-[13px] text-muted">each agent works on its own branch; its changes wait here until you merge them</span>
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
export function useWaitingPulls(): number {
  return useStore((state) => state.tabs.filter((tab) => !BUSY.has(tab.status) && tab.changes.length > 0).length);
}
