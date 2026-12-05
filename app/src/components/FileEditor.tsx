import { useEffect, useRef, useState } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import { languageForPath } from "../lib/monaco";
import { editorTheme } from "../lib/theme";
import { useStore, type OpenFile } from "../store";
import { useRunStore } from "../runStore";
import { OutlineButton, PrimaryButton, SectionLabel } from "./ui";

const EMPTY_MAP: Record<string, string> = {};

/** Editor for one project file. Ctrl+S (Cmd+S on macOS) saves. */
export function FileEditor({ file }: { file: OpenFile }) {
  const editFile = useStore((state) => state.editFile);
  const saveFile = useStore((state) => state.saveFile);
  const reloadFile = useStore((state) => state.reloadFile);
  const theme = useStore((state) => state.theme);
  const profileLanguages = useStore((state) => state.detection?.monaco ?? EMPTY_MAP);
  const dirty = file.content !== file.savedContent;

  // The save shortcut must always save the file shown now, not the one open when the editor mounted.
  const pathRef = useRef(file.path);
  pathRef.current = file.path;
  const fileRef = useRef(file);
  fileRef.current = file;
  const modelPath = file.external ? file.external.modelUri : file.path;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void useStore.getState().saveFile(pathRef.current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  const [mounted, setMounted] = useState(false);

  const onMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void useStore.getState().saveFile(pathRef.current));
    editor.focus();
    setMounted(true);
  };

  // A click on a compile error in the Output panel puts the cursor on that line.
  const reveal = useRunStore((state) => state.reveal);
  useEffect(() => {
    const editor = editorRef.current;
    if (!mounted || !editor || !reveal || reveal.path !== file.path) {
      return;
    }
    editor.revealLineInCenter(reveal.line);
    editor.setPosition({ lineNumber: reveal.line, column: reveal.column });
    editor.focus();
    useRunStore.getState().revealed();
  }, [mounted, reveal, file.path]);

  // Compile errors and warnings of this file are underlined in the editor.
  const diagnostics = useRunStore((state) => state.diagnostics);
  useEffect(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const model = editor?.getModel();
    if (!mounted || !monaco || !model) {
      return;
    }
    const markers = diagnostics
      .filter((diagnostic) => diagnostic.file === file.path && diagnostic.line > 0)
      .map((diagnostic) => {
        const line = Math.min(diagnostic.line, model.getLineCount());
        const column = Math.max(1, diagnostic.column);
        return {
          severity: diagnostic.level === "error" ? monaco.MarkerSeverity.Error : diagnostic.level === "warning" ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Info,
          message: diagnostic.message,
          startLineNumber: line,
          startColumn: column,
          endLineNumber: line,
          endColumn: Math.max(column + 1, model.getLineMaxColumn(line)),
        };
      });
    monaco.editor.setModelMarkers(model, "run", markers);
  }, [mounted, diagnostics, file.path]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 px-6 py-4">
        <div className="flex flex-col gap-1">
          <SectionLabel tone={dirty ? "signal" : "ink"}>
            <span className="normal-case">{file.path}</span>
          </SectionLabel>
          <span className={`label !text-[11px] ${dirty || file.readOnly ? "!text-signal" : "!text-muted"}`}>
            {file.note ?? (dirty ? "Unsaved changes · Ctrl+S to save" : "Saved")}
          </span>
        </div>
        <div className="flex-1" />
        {!file.readOnly && (
          <>
            <OutlineButton disabled={!dirty} onClick={() => void reloadFile(file.path)}>
              Revert
            </OutlineButton>
            <PrimaryButton className="!h-10 min-w-48" disabled={!dirty} onClick={() => void saveFile(file.path)}>
              Save
            </PrimaryButton>
          </>
        )}
      </div>

      {file.conflict && (
        <div className="mx-6 mb-3 flex flex-wrap items-center gap-3 rounded-[4px] border border-signal px-4 py-3 text-[14px] text-soft">
          <span className="flex-1">This file changed on disk since you opened it (another editor or an accepted agent diff).</span>
          <OutlineButton className="!h-9 !border-signal !text-signal hover:!bg-signal hover:!text-paper" onClick={() => void saveFile(file.path, true)}>
            Overwrite
          </OutlineButton>
          <OutlineButton className="!h-9" onClick={() => void reloadFile(file.path)}>
            Load disk version
          </OutlineButton>
        </div>
      )}

      <div className="mx-6 mb-6 min-h-0 flex-1 overflow-hidden rounded-[6px] border border-rule bg-raised">
        <Editor
          path={modelPath}
          value={file.content}
          language={file.external ? file.external.language : file.readOnly ? "plaintext" : languageForPath(file.path, profileLanguages)}
          theme={editorTheme(theme)}
          onChange={(value) => {
            // Switching to a read-only file replaces its model's text, and the editor reports that
            // to the change handler of the file shown before: only the file on screen may change.
            const current = fileRef.current;
            const model = editorRef.current?.getModel();
            const shown = monacoRef.current && model ? model.uri.toString() === monacoRef.current.Uri.parse(current.external ? current.external.modelUri : current.path).toString() : false;
            if (!current.readOnly && shown) {
              editFile(current.path, value ?? "");
            }
          }}
          onMount={onMount}
          options={{
            readOnly: file.readOnly,
            fontFamily: "JetBrains Mono Variable",
            fontSize: 13.5,
            lineHeight: 22,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            renderLineHighlight: "line",
            tabSize: 4,
            automaticLayout: true,
            // Hover, autocomplete and signature help may extend past the editor's rounded frame
            // (which clips its content): for the first lines they open above it, as in VS Code.
            fixedOverflowWidgets: true,
          }}
        />
      </div>
    </div>
  );
}
