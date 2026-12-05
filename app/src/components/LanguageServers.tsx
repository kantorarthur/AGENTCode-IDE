import { useState } from "react";
import { useLspStore, type ServerView } from "../lib/lsp";
import type { LspMissing } from "../lib/api";

const chip = "flex h-7 items-center gap-[7px] rounded-[6px] border px-2.5 text-[13.5px]";

function ServerChip({ server }: { server: ServerView }) {
  const restart = useLspStore((state) => state.restart);
  const busy = server.status === "starting" || server.progress !== "";
  const crashed = server.status === "crashed";
  const text = crashed ? "stopped working" : server.status === "starting" ? "starting" : server.progress || "ready";
  const title = [
    `${server.name}: autocomplete, live errors and go to definition`,
    server.message,
    crashed ? "Restart starts it again and reopens your files." : "",
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span className={`${chip} ${crashed ? "border-signal text-signal" : "border-rule text-soft"}`} title={title}>
      <span aria-hidden="true" className={`h-[7px] w-[7px] rounded-full ${crashed ? "bg-signal" : busy ? "animate-pulse bg-muted" : "bg-ok"}`} />
      <span className="text-soft">{server.name.replace(/-langserver$/, "")}</span>
      <span className={crashed ? "" : "text-faint"}>{text}</span>
      {crashed && (
        <button onClick={() => void restart(server.server)} className="ml-1 font-medium text-ink underline decoration-rule-strong underline-offset-2 hover:text-signal">
          Restart
        </button>
      )}
    </span>
  );
}

function MissingChip({ missing }: { missing: LspMissing }) {
  const install = useLspStore((state) => state.install);
  const retry = useLspStore((state) => state.retry);
  const download = useLspStore((state) => state.installing[missing.tool]);
  const [opened, setOpened] = useState(false);
  const name = missing.tool.replace(/-langserver$/, "");
  if (download && download.phase !== "done" && download.phase !== "failed") {
    const text = download.phase === "unpacking" ? "unpacking" : download.phase === "installing" ? "installing" : `downloading${download.percent != null ? ` ${download.percent}%` : ""}`;
    return (
      <span className={`${chip} border-rule text-soft`} title={`Agentic IDE is installing ${missing.tool}`}>
        <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted" />
        <span className="font-medium text-ink">{name}</span>
        <span className="text-muted">{text}</span>
      </span>
    );
  }
  // A failed install the IDE did itself can be tried again; a terminal install needs a Retry.
  const failed = download?.phase === "failed";
  return (
    <span className={`${chip} border-rule text-soft`} title={`Without ${missing.tool} the editor only highlights ${missing.language} files.\nInstall: ${missing.hint}${failed ? `\nLast try: ${download.message}` : ""}`}>
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${failed ? "bg-signal" : "bg-faint"}`} />
      <span className="font-medium text-ink">{missing.tool === "java" ? "Java 21+" : name}</span>
      <span className={failed ? "text-signal" : "text-muted"}>{missing.tool === "java" ? "needed for jdtls" : failed ? "install failed" : "not installed"}</span>
      {missing.installable && (!opened || failed) && (
        <button
          onClick={() => {
            void install(missing.language);
            setOpened(true);
          }}
          className="ml-1 font-medium text-ink underline decoration-rule-strong underline-offset-2 hover:text-signal"
        >
          Install…
        </button>
      )}
      {((opened && !failed) || !missing.installable) && (
        <button onClick={() => retry(missing.language)} className="ml-1 font-medium text-ink underline decoration-rule-strong underline-offset-2 hover:text-signal" title="Check again after installing">
          Retry
        </button>
      )}
    </span>
  );
}

/** One chip per language server: ready, indexing, stopped working (Restart) or not installed. */
export function LanguageServers() {
  const servers = useLspStore((state) => state.servers);
  const missing = useLspStore((state) => state.missing);
  const running = Object.values(servers).filter((server) => server.status !== "stopped");
  const absent = Object.values(missing);
  if (running.length === 0 && absent.length === 0) {
    return null;
  }
  return (
    <div className="flex items-center gap-2" aria-label="Language servers">
      {running.map((server) => (
        <ServerChip key={server.server} server={server} />
      ))}
      {absent.map((entry) => (
        <MissingChip key={entry.language} missing={entry} />
      ))}
    </div>
  );
}
