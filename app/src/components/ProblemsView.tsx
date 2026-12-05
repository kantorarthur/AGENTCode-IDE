import { useEffect, useMemo, useState } from "react";
import * as monaco from "monaco-editor";
import { useStore } from "../store";
import { useRunStore } from "../runStore";
import { Icon } from "./icons";

export interface Problem {
  severity: "error" | "warning" | "info";
  /** Project-relative path; null for a file outside the project. */
  path: string | null;
  label: string;
  line: number;
  column: number;
  message: string;
  source: string;
}

/** Monaco's markers, read again whenever a language server or a build changes them. */
function useMarkers(): monaco.editor.IMarker[] {
  const [markers, setMarkers] = useState<monaco.editor.IMarker[]>(() => monaco.editor.getModelMarkers({}));
  useEffect(() => {
    const read = () => setMarkers(monaco.editor.getModelMarkers({}));
    read();
    const subscription = monaco.editor.onDidChangeMarkers(read);
    return () => subscription.dispose();
  }, []);
  return markers;
}

const severityOf = (severity: monaco.MarkerSeverity): Problem["severity"] =>
  severity === monaco.MarkerSeverity.Error ? "error" : severity === monaco.MarkerSeverity.Warning ? "warning" : "info";

const order = { error: 0, warning: 1, info: 2 };

/** Errors and warnings from the language servers (open files) and from the last build, errors first. */
export function useProblems(): Problem[] {
  const markers = useMarkers();
  const openFiles = useStore((state) => state.openFiles);
  const diagnostics = useRunStore((state) => state.diagnostics);
  return useMemo(() => {
    // Editor models are named by the project-relative path; outside files by their own URI.
    const byUri = new Map(openFiles.map((file) => [monaco.Uri.parse(file.external ? file.external.modelUri : file.path).toString(), file]));
    const fromEditor: Problem[] = markers
      // Build errors are added below from the build itself, also for files that are not open.
      .filter((marker) => marker.owner !== "run" && marker.severity >= monaco.MarkerSeverity.Info)
      .map((marker) => {
        const file = byUri.get(marker.resource.toString());
        const path = file && !file.external ? file.path : null;
        return {
          severity: severityOf(marker.severity),
          path,
          label: file?.path ?? marker.resource.path.replace(/^\//, ""),
          line: marker.startLineNumber,
          column: marker.startColumn,
          message: marker.message,
          source: marker.source ?? marker.owner,
        };
      });
    const fromBuild: Problem[] = diagnostics.map((diagnostic) => ({
      severity: diagnostic.level === "error" ? "error" : diagnostic.level === "warning" ? "warning" : "info",
      path: diagnostic.file,
      label: diagnostic.file,
      line: Math.max(1, diagnostic.line),
      column: Math.max(1, diagnostic.column),
      message: diagnostic.message,
      source: "build",
    }));
    return [...fromEditor, ...fromBuild].sort((left, right) => order[left.severity] - order[right.severity] || left.label.localeCompare(right.label) || left.line - right.line);
  }, [markers, openFiles, diagnostics]);
}

export function useProblemCounts(): { errors: number; warnings: number } {
  const problems = useProblems();
  return { errors: problems.filter((problem) => problem.severity === "error").length, warnings: problems.filter((problem) => problem.severity === "warning").length };
}

/** The Problems tab of the bottom panel: click one to open the file at that line. */
export function ProblemsView() {
  const problems = useProblems();
  const openFile = useStore((state) => state.openFile);
  const revealAt = useRunStore((state) => state.revealAt);

  const open = async (problem: Problem) => {
    if (problem.path) {
      await openFile(problem.path);
      revealAt(problem.path, problem.line, problem.column);
    }
  };

  if (problems.length === 0) {
    return <p className="px-5 py-3 text-[13.5px] text-muted">No problems. Errors and warnings from the language servers (in open files) and from the last build appear here.</p>;
  }
  return (
    <ul aria-label="Problems" className="min-h-0 flex-1 overflow-y-auto py-1">
      {problems.map((problem, index) => (
        <li key={index}>
          <button
            onClick={() => void open(problem)}
            disabled={!problem.path}
            title={problem.path ? "Open at this line" : "Outside the project"}
            className="flex w-full items-start gap-2.5 px-5 py-1.5 text-left text-[13.5px] hover:bg-sunk disabled:cursor-default"
          >
            <Icon
              name={problem.severity === "error" ? "warn" : problem.severity === "warning" ? "triangle" : "circle"}
              size={15}
              className={`mt-0.5 ${problem.severity === "error" ? "text-signal" : problem.severity === "warning" ? "text-warn" : "text-faint"}`}
            />
            <span className="min-w-0 flex-1 text-soft">{problem.message}</span>
            <span className="shrink-0 font-[family-name:var(--font-mono)] text-[12.5px] text-muted">
              {problem.label}:{problem.line}:{problem.column}
            </span>
            <span className="w-20 shrink-0 truncate text-right text-[12px] text-faint">{problem.source}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
