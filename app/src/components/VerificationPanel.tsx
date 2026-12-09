import type { PlanEntry, StepResult, StepStatus } from "../lib/api";
import { useStore, type AgentTab } from "../store";
import { Icon } from "./icons";

function headline(status: StepStatus | undefined, summary: string | undefined, verifying: boolean): string {
  if (!status) {
    return verifying ? "Running" : "—";
  }
  if (status === "pass") {
    return summary && summary !== "pass" ? summary : "Pass";
  }
  if (status === "skipped") {
    return "Skipped";
  }
  if (status === "missing") {
    return "Missing";
  }
  return summary ?? status;
}

/** The second line of a cell: what the step is, or why it did not run. */
function captionOf(entry: PlanEntry, result: StepResult | undefined): string {
  if (result?.status === "skipped" || result?.status === "missing") {
    return result.summary;
  }
  return entry.caption || (entry.optional ? "optional" : "");
}

function hintOf(result: StepResult | undefined): string | undefined {
  const detail = result?.detail as { hint?: string; message?: string; log_tail?: string } | null | undefined;
  return detail?.hint ?? detail?.message ?? result?.summary;
}

function TrustPrompt({ tab }: { tab: AgentTab }) {
  const trustAndVerify = useStore((state) => state.trustAndVerify);
  const verifyTab = useStore((state) => state.verifyTab);
  if (!tab.trustRequest) {
    return null;
  }
  return (
    <div role="alertdialog" aria-labelledby={`trust-${tab.id}`} className="flex flex-col gap-3 border-t border-rule bg-raised px-3.5 py-3.5">
      <span id={`trust-${tab.id}`} className="label !text-[11px] !text-signal">
        This project's .agentic_ide/config.json runs these commands
      </span>
      <ul className="flex flex-col gap-1">
        {tab.trustRequest.commands.map((command, index) => (
          <li key={index} className="font-[family-name:var(--font-mono)] text-[13px] break-all text-ink">
            $ {command}
          </li>
        ))}
      </ul>
      <p className="text-[13px] leading-relaxed text-muted">
        Anyone who can change the repository can change this file. Trust it only if you know where these commands come from. You are asked again when they
        change.
      </p>
      <div className="flex flex-wrap gap-4">
        <button className="label !text-[11px] !text-signal hover:underline" onClick={() => void trustAndVerify(tab.id)}>
          Trust and run
        </button>
        <button className="label !text-[11px] hover:!text-ink hover:underline" onClick={() => void verifyTab(tab.id, true)}>
          Run without them
        </button>
      </div>
    </div>
  );
}

/** A card in the agent's chat with one cell per verification step, as the language profiles define them. */
export function VerificationPanel({ tab }: { tab: AgentTab }) {
  const verifyTab = useStore((state) => state.verifyTab);
  const cancelVerification = useStore((state) => state.cancelVerification);
  const verifying = tab.status === "verifying";
  const canRerun = (tab.status === "done" || tab.status === "failed") && tab.changes.length > 0;

  // The plan arrives first; results from an older version of the app may have no plan.
  const entries: PlanEntry[] =
    tab.verifyPlan.length > 0
      ? tab.verifyPlan
      : tab.verification.map((step) => ({ key: step.key, group: step.group, name: step.name, caption: "", optional: false }));
  const groups = new Set(entries.map((entry) => entry.group));
  if (entries.length === 0 && !verifying && !tab.trustRequest && tab.verifyWarnings.length === 0) {
    return null;
  }

  return (
    <div className="overflow-hidden rounded-[8px] border border-rule">
      <div className="flex items-center gap-3 bg-sunk px-3.5 py-[9px]">
        <span className="label !text-[11px] !text-soft">Verification</span>
        <span className="flex-1" />
        <span className="text-[13px] text-faint">{verifying ? "Building and testing the agent's changes…" : "runs in the agent's worktree"}</span>
        {verifying && (
          <button className="text-action !text-[11px] !text-signal" onClick={() => void cancelVerification(tab.id)}>
            Stop
          </button>
        )}
        {canRerun && (
          <button className="text-action !text-[11px] !text-signal" onClick={() => void verifyTab(tab.id)}>
            Run again
          </button>
        )}
      </div>

      {tab.verifyWarnings.map((warning) => (
        <p key={warning} className="border-t border-rule px-3.5 py-2 text-[13px] leading-relaxed text-signal">
          {warning}
        </p>
      ))}

      <TrustPrompt tab={tab} />

      {entries.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] border-t border-rule">
          {entries.map((entry) => {
            const result = tab.verification.find((candidate) => candidate.key === entry.key);
            const alarming = result?.status === "fail" || result?.status === "warn" || result?.status === "missing";
            const passed = result?.status === "pass";
            return (
              <div key={entry.key} className="-mr-px -mb-px flex min-w-0 flex-col gap-[3px] border-r border-b border-rule px-3.5 py-[11px]" title={hintOf(result)}>
                <span className="flex min-w-0 items-center gap-[7px] text-[14.5px] font-semibold">
                  {result ? (
                    <Icon name={passed ? "check" : result.status === "skipped" ? "circle" : alarming ? "close" : "check"} size={15} className={passed ? "text-ok" : alarming ? "text-signal" : "text-faint"} />
                  ) : verifying ? (
                    <span className="spinner" />
                  ) : (
                    <Icon name="circle" size={14} className="text-faint" />
                  )}
                  <span className="truncate">{groups.size > 1 ? `${entry.group} · ${entry.name}` : entry.name}</span>
                </span>
                <span className={`truncate font-[family-name:var(--font-mono)] text-[13px] ${alarming ? "text-signal" : "text-muted"}`}>
                  {result ? [headline(result.status, result.summary, verifying), captionOf(entry, result)].filter((part) => part && part !== "—").join(" · ") : verifying ? "running…" : captionOf(entry, result) || "waiting"}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
