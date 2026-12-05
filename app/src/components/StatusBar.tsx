import { colorLanguageForPath, languageColor } from "../lib/fileColors";
import { useLspStore } from "../lib/lsp";
import { formatTokens } from "../lib/models";
import { languageForPath } from "../lib/monaco";
import { useStore } from "../store";
import { useRunStore } from "../runStore";
import { agentState, isBusy } from "./agentStatus";
import { Icon } from "./icons";
import { useProblemCounts } from "./Rails";

const EMPTY_MAP: Record<string, string> = {};

/** "Optimizer working · 1 needs input · 1 to accept" */
function agentsLine(tabs: ReturnType<typeof useStore.getState>["tabs"]): string {
  const working = tabs.filter(isBusy);
  const input = tabs.filter((tab) => agentState(tab).kind === "input").length;
  const review = tabs.filter((tab) => agentState(tab).kind === "review").length;
  const failed = tabs.filter((tab) => agentState(tab).kind === "failed").length;
  const parts = [
    working.length === 1 ? `${working[0]!.name} working` : working.length > 1 ? `${working.length} agents working` : "",
    input > 0 ? `${input} needs input` : "",
    review > 0 ? `${review} to accept` : "",
    failed > 0 ? `${failed} failed` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : tabs.length > 0 ? "Agents idle" : "No agents";
}

/** The bottom line of the window: what the agents are doing, language servers, problems, the file. */
export function StatusBar() {
  const projectRoot = useStore((state) => state.projectRoot);
  const tabs = useStore((state) => state.tabs);
  const scan = useStore((state) => state.scan);
  const theme = useStore((state) => state.theme);
  const openFiles = useStore((state) => state.openFiles);
  const activeFilePath = useStore((state) => state.activeFilePath);
  const detection = useStore((state) => state.detection);
  const profileLanguages = useStore((state) => state.detection?.monaco ?? EMPTY_MAP);
  const servers = useLspStore((state) => state.servers);
  const { errors, warnings } = useProblemCounts();
  const activeFile = openFiles.find((file) => file.path === activeFilePath) ?? null;
  const language = activeFile ? languageColor(colorLanguageForPath(activeFile.path, languageForPath(activeFile.path, profileLanguages)), theme) : null;
  const projectLanguage = detection?.languages[0] ? detection.languages[0].version || detection.languages[0].name : "";
  const running = Object.values(servers).filter((server) => server.status !== "stopped");

  return (
    <footer className="flex h-8 shrink-0 items-center gap-5 px-4 text-[13.5px] text-muted">
      <span className="flex min-w-0 items-center gap-2">
        {tabs.some(isBusy) && <span className="spinner !h-[11px] !w-[11px]" />}
        <span className="truncate">{projectRoot ? agentsLine(tabs) : "No project open"}</span>
      </span>
      <span className="flex-1" />
      {running.map((server) => (
        <span key={server.server} className="flex items-center gap-[7px]" title={`${server.name}: ${server.status}`}>
          <span className={`h-[7px] w-[7px] rounded-full ${server.status === "crashed" ? "bg-signal" : server.status === "starting" || server.progress ? "animate-pulse bg-muted" : "bg-ok"}`} />
          {server.name.replace(/-langserver$/, "")}
        </span>
      ))}
      {projectRoot && (
        <button className="flex items-center gap-1.5 hover:text-ink" title="Errors and warnings in the open files · click for the output panel" onClick={() => useRunStore.getState().setOutputOpen(true)}>
          <Icon name="warn" size={14} className="text-signal" />
          {errors}
          <Icon name="triangle" size={14} className="ml-1.5 text-warn" />
          {warnings}
        </button>
      )}
      {scan && <span className="font-[family-name:var(--font-mono)] text-[13px]" title="Estimated tokens of the whole project">~{formatTokens(scan.estimated_tokens)} tok</span>}
      {activeFile && <span className="font-[family-name:var(--font-mono)] text-[13px]">UTF-8 · {activeFile.content.includes("\r\n") ? "CRLF" : "LF"}</span>}
      {(language || projectLanguage) && <span className="font-[family-name:var(--font-mono)] text-[13px]">{language ? language.name : projectLanguage}</span>}
    </footer>
  );
}
