import { create } from "zustand";
import { useLspStore, type ServerView } from "../lib/lsp";
import type { LspMissing } from "../lib/api";
import { PrimaryButton } from "./ui";

const chip = "flex h-7 items-center gap-[7px] rounded-[6px] border px-2.5 text-[13.5px]";

const DECLINED_KEY = "agentcode.lsp.declined";

function loadDeclined(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(DECLINED_KEY) ?? "[]") as unknown;
    return Array.isArray(stored) ? stored.filter((tool): tool is string => typeof tool === "string") : [];
  } catch {
    return [];
  }
}

/** What the user answered about missing tools: declined ones are not asked about again (they can
 *  still be installed in Settings, Toolchain); accepted ones show their install in the top bar. */
interface MissingChoices {
  declined: string[];
  accepted: string[];
  decline: (tool: string) => void;
  accept: (tool: string) => void;
}

export const useMissingChoices = create<MissingChoices>((set, get) => ({
  declined: loadDeclined(),
  accepted: [],
  decline: (tool) => {
    const declined = [...new Set([...get().declined, tool])];
    try {
      localStorage.setItem(DECLINED_KEY, JSON.stringify(declined));
    } catch {
      // Only remembered for this session.
    }
    set({ declined });
  },
  accept: (tool) => set((state) => ({ accepted: [...new Set([...state.accepted, tool])] })),
}));

const LANGUAGE_NAMES: Record<string, string> = {
  c: "C",
  cpp: "C++",
  csharp: "C#",
  go: "Go",
  java: "Java",
  javascript: "JavaScript",
  python: "Python",
  rust: "Rust",
  typescript: "TypeScript",
};

function languageName(language: string): string {
  return LANGUAGE_NAMES[language] ?? language.charAt(0).toUpperCase() + language.slice(1);
}

function toolLabel(tool: string): string {
  return tool === "java" ? "Java 21+" : tool.replace(/-langserver$/, "");
}

/** A server that stopped working; running servers show nothing. */
function CrashedChip({ server }: { server: ServerView }) {
  const restart = useLspStore((state) => state.restart);
  const title = [`${server.name}: autocomplete, live errors and go to definition`, server.message, "Restart starts it again and reopens your files."].filter(Boolean).join("\n");
  return (
    <span className={`${chip} border-signal text-signal`} title={title}>
      <span aria-hidden="true" className="h-[7px] w-[7px] rounded-full bg-signal" />
      <span className="text-soft">{server.name.replace(/-langserver$/, "")}</span>
      <span>stopped working</span>
      <button onClick={() => void restart(server.server)} className="ml-1 font-medium text-ink underline decoration-rule-strong underline-offset-2 hover:text-signal">
        Restart
      </button>
    </span>
  );
}

/** A tool the user chose to install: its download, a failure, or (installed by a terminal or a
 *  web page) a Retry once it is there. */
function InstallChip({ missing }: { missing: LspMissing }) {
  const install = useLspStore((state) => state.install);
  const retry = useLspStore((state) => state.retry);
  const download = useLspStore((state) => state.installing[missing.tool]);
  const name = toolLabel(missing.tool);
  if (download && download.phase !== "done" && download.phase !== "failed") {
    const text = download.phase === "unpacking" ? "unpacking" : download.phase === "installing" ? "installing" : `downloading${download.percent != null ? ` ${download.percent}%` : ""}`;
    return (
      <span className={`${chip} border-rule text-soft`} title={`AGENTCode is installing ${missing.tool}`}>
        <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted" />
        <span className="font-medium text-ink">{name}</span>
        <span className="text-muted">{text}</span>
      </span>
    );
  }
  const failed = download?.phase === "failed";
  return (
    <span className={`${chip} ${failed ? "border-signal" : "border-rule"} text-soft`} title={`Install: ${missing.hint}${failed ? `\nLast try: ${download.message}` : ""}`}>
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${failed ? "bg-signal" : "bg-faint"}`} />
      <span className="font-medium text-ink">{name}</span>
      <span className={failed ? "text-signal" : "text-muted"}>{failed ? "install failed" : "not installed yet"}</span>
      {failed && missing.installable ? (
        <button onClick={() => void install(missing.language)} className="ml-1 font-medium text-ink underline decoration-rule-strong underline-offset-2 hover:text-signal">
          Try again
        </button>
      ) : (
        <button onClick={() => retry(missing.language)} className="ml-1 font-medium text-ink underline decoration-rule-strong underline-offset-2 hover:text-signal" title="Check again after installing">
          Retry
        </button>
      )}
    </span>
  );
}

/** Top bar: only language servers that need something — one that stopped working, or an install
 *  the user started. Servers that work show nothing. */
export function LanguageServers() {
  const servers = useLspStore((state) => state.servers);
  const missing = useLspStore((state) => state.missing);
  const installing = useLspStore((state) => state.installing);
  const accepted = useMissingChoices((state) => state.accepted);
  const crashed = Object.values(servers).filter((server) => server.status === "crashed");
  // One chip per tool, even when several languages need it.
  const started = [...new Map(Object.values(missing).filter((entry) => accepted.includes(entry.tool) || installing[entry.tool]).map((entry) => [entry.tool, entry])).values()];
  if (crashed.length === 0 && started.length === 0) {
    return null;
  }
  return (
    <div className="flex items-center gap-2" aria-label="Language servers">
      {crashed.map((server) => (
        <CrashedChip key={server.server} server={server} />
      ))}
      {started.map((entry) => (
        <InstallChip key={entry.tool} missing={entry} />
      ))}
    </div>
  );
}

/** A missing language server covers the screen until the user installs it or declines. */
export function MissingToolsDialog() {
  const missing = useLspStore((state) => state.missing);
  const installing = useLspStore((state) => state.installing);
  const install = useLspStore((state) => state.install);
  const retry = useLspStore((state) => state.retry);
  const { declined, accepted, decline, accept } = useMissingChoices();

  const byTool = new Map<string, { entry: LspMissing; languages: string[] }>();
  for (const entry of Object.values(missing)) {
    if (declined.includes(entry.tool) || accepted.includes(entry.tool) || installing[entry.tool]) {
      continue;
    }
    const known = byTool.get(entry.tool);
    if (known) {
      known.languages.push(entry.language);
    } else {
      byTool.set(entry.tool, { entry, languages: [entry.language] });
    }
  }
  const asked = [...byTool.values()];
  if (asked.length === 0) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/60 p-6">
      <div role="alertdialog" aria-modal="true" aria-labelledby="missing-tools-title" className="panel flex max-h-[88vh] w-full max-w-[620px] flex-col !bg-raised shadow-[0_20px_60px_rgba(0,0,0,0.3)]">
        <div className="flex flex-col gap-1 border-b border-rule px-6 py-4">
          <span className="label !text-[11px] !text-signal">Warning</span>
          <h2 id="missing-tools-title" className="text-[20px] leading-tight font-semibold text-ink">
            {asked.length === 1 ? "A language server is not installed" : `${asked.length} language servers are not installed`}
          </h2>
        </div>
        <div className="flex min-h-0 flex-col overflow-y-auto">
          {asked.map(({ entry, languages }) => {
            const name = toolLabel(entry.tool);
            const what = [...new Set(languages.map(languageName))].join(", ");
            return (
              <section key={entry.tool} aria-label={name} className="flex flex-col gap-3 border-t border-rule px-6 py-5 first:border-t-0">
                <div className="flex items-baseline gap-2.5">
                  <span className="font-[family-name:var(--font-mono)] text-[16px] font-semibold text-ink">{name}</span>
                  <span className="text-[13px] text-muted">{entry.tool === "java" ? "needed for the Java language server" : `for ${what}`}</span>
                </div>
                <p className="text-[13.5px] leading-[1.7] text-soft">
                  Without it the editor only colors {what} files: no autocomplete, no live errors and no go to definition.
                  {entry.installable ? " AGENTCode can download and install it for you." : " Install it yourself, then check again:"}
                </p>
                {!entry.installable && <code className="rounded-[4px] border border-rule bg-paper/60 px-3 py-2 font-[family-name:var(--font-mono)] text-[12.5px] break-all text-ink select-text">{entry.hint}</code>}
                <div className="flex items-center justify-end gap-4">
                  <button className="label !text-[11.5px] hover:!text-ink" onClick={() => decline(entry.tool)}>
                    Don't install
                  </button>
                  {entry.installable ? (
                    <PrimaryButton
                      className="min-w-40"
                      onClick={() => {
                        accept(entry.tool);
                        void install(entry.language);
                      }}
                    >
                      Install
                    </PrimaryButton>
                  ) : (
                    <PrimaryButton
                      className="min-w-40"
                      onClick={() => {
                        accept(entry.tool);
                        languages.forEach(retry);
                      }}
                    >
                      Check again
                    </PrimaryButton>
                  )}
                </div>
              </section>
            );
          })}
        </div>
        <p className="border-t border-rule px-6 py-3 text-[12.5px] leading-[1.6] text-faint">A server you do not install is not asked about again. You can install it later in Settings, Toolchain.</p>
      </div>
    </div>
  );
}

/** What a tool does with the project's code, in the question before it starts. */
function trustText(tool: string): { title: string; why: string; without: string; run: string; note: string } {
  if (tool === "cmake") {
    return {
      title: "Run this project's CMakeLists.txt?",
      why: "CMake knows the project's real include paths and flags, so the editor finds every header. To get them it runs the project's CMakeLists.txt, which can run any command on your computer.",
      without: "Without it the editor guesses the include paths from the folders.",
      run: "Run CMake",
      note: "Your yes is remembered for this project, also when its CMakeLists.txt changes.",
    };
  }
  return {
    title: `Start ${tool} for this project?`,
    why: `${tool} loads the project to give autocomplete, live errors and go to definition. To do that it runs the project's own build scripts, which can run any command on your computer.`,
    without: "Without it the editor only colors these files.",
    run: `Start ${tool}`,
    note: "Your yes is remembered for this project, also when its build scripts change.",
  };
}

/** Before a tool runs the project's code because a file was opened. */
export function TrustDialog() {
  const tool = useLspStore((state) => state.trustQuestions[0]);
  const answer = useLspStore((state) => state.answerTrust);
  if (!tool) {
    return null;
  }
  const text = trustText(tool);
  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/60 p-6">
      <div role="alertdialog" aria-modal="true" aria-labelledby="trust-title" className="panel flex w-full max-w-[620px] flex-col !bg-raised shadow-[0_20px_60px_rgba(0,0,0,0.3)]">
        <div className="flex flex-col gap-1 border-b border-rule px-6 py-4">
          <span className="label !text-[11px] !text-signal">Warning</span>
          <h2 id="trust-title" className="text-[20px] leading-tight font-semibold text-ink">
            {text.title}
          </h2>
        </div>
        <div className="flex flex-col gap-3 px-6 py-5">
          <p className="text-[13.5px] leading-[1.7] text-soft">{text.why} Allow it only if you know where this project comes from.</p>
          <p className="text-[13.5px] leading-[1.7] text-soft">{text.without}</p>
          <div className="flex items-center justify-end gap-4">
            <button className="label !text-[11.5px] hover:!text-ink" onClick={() => void answer(tool, false)}>
              Don't run it
            </button>
            <PrimaryButton className="min-w-40" onClick={() => void answer(tool, true)}>
              {text.run}
            </PrimaryButton>
          </div>
        </div>
        <p className="border-t border-rule px-6 py-3 text-[12.5px] leading-[1.6] text-faint">{text.note}</p>
      </div>
    </div>
  );
}
