import type { PlanEntry, StepResult, StepStatus } from "../lib/api";
import { useStore, type AgentTab } from "../store";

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
    <div role="alertdialog" aria-labelledby={`trust-${tab.id}`} className="mx-6 mt-3 mb-4 flex flex-col gap-3 rounded-[4px] border border-signal-line bg-raised px-4 py-3.5">
      <span id={`trust-${tab.id}`} className="label !text-[11px] !text-signal">
        This project's .agentic_ide/config.json runs these commands
      </span>
      <ul className="flex flex-col gap-1">
        {tab.trustRequest.commands.map((command) => (
          <li key={command} className="font-[family-name:var(--font-mono)] text-[13px] break-all text-ink">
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

/** Bottom strip with one cell per verification step, as the language profiles define them. */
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
  // Steps of one language instance sit under one header, in plan order.
  const groups: { name: string; entries: PlanEntry[] }[] = [];
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    if (last && last.name === entry.group) {
      last.entries.push(entry);
    } else {
      groups.push({ name: entry.group, entries: [entry] });
    }
  }

  return (
    <div className="border-t border-rule">
      <div className="flex items-center gap-3 px-6 pt-3">
        <span className="label !text-[11px] !text-muted">
          {verifying ? "Building and testing the agent's changes…" : entries.length > 0 ? "Verification" : "Verification runs when the agent finishes"}
        </span>
        <div className="flex-1" />
        {verifying && (
          <button className="label !text-[11px] !text-signal hover:underline" onClick={() => void cancelVerification(tab.id)}>
            Stop
          </button>
        )}
        {canRerun && (
          <button className="label !text-[11px] !text-signal hover:underline" onClick={() => void verifyTab(tab.id)}>
            Run again
          </button>
        )}
      </div>

      {tab.verifyWarnings.map((warning) => (
        <p key={warning} className="px-6 pt-1.5 text-[12.5px] leading-relaxed text-signal">
          {warning}
        </p>
      ))}

      <TrustPrompt tab={tab} />

      {groups.length > 0 && (
        <div className="flex overflow-x-auto">
          {groups.map((group, groupIndex) => (
            <div key={group.name} className={`flex min-w-0 flex-[1_0_auto] flex-col ${groupIndex > 0 ? "border-l border-rule-strong" : ""}`} style={{ flexGrow: group.entries.length }}>
              <span className="label truncate px-6 pt-3 !text-[10.5px] !text-muted" title={group.name}>
                {group.name}
              </span>
              <div className="flex">
                {group.entries.map((entry, index) => {
                  const result = tab.verification.find((candidate) => candidate.key === entry.key);
                  const alarming = result?.status === "fail" || result?.status === "warn" || result?.status === "missing";
                  return (
                    <div
                      key={entry.key}
                      className={`flex w-0 min-w-[176px] flex-1 flex-col gap-2 px-6 pt-2 pb-5 ${index > 0 ? "border-l border-rule" : ""}`}
                      title={hintOf(result)}
                    >
                      <span className="flex items-center gap-2.5">
                        <span aria-hidden="true" className="flex items-center">
                          <span className="h-px w-3 bg-signal-line" />
                          <span className={`h-1.5 w-1.5 rounded-full ${result ? (alarming ? "bg-signal-line" : "bg-ink") : "bg-rule-strong"}`} />
                        </span>
                        <span className="label truncate !text-[11px]">{entry.name}</span>
                      </span>
                      <span className={`display truncate text-[18px] leading-tight font-medium tracking-[0.04em] ${alarming ? "text-signal" : "text-ink"}`}>
                        {headline(result?.status, result?.summary, verifying)}
                      </span>
                      <span className={`truncate text-[12.5px] ${result?.status === "missing" ? "text-signal" : "text-muted"}`}>{captionOf(entry, result)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
