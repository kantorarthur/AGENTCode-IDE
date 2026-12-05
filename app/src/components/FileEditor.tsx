import { useEffect, useRef, useState } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import { languageForPath } from "../lib/monaco";
import { matches, useBinding, useShortcuts } from "../lib/shortcuts";
import { editorTheme } from "../lib/theme";
import { useStore, type OpenFile } from "../store";
import { useRunStore } from "../runStore";
import { activeEditor } from "../uiStore";
import { colorLanguageForPath, languageColor } from "../lib/fileColors";
import { Icon } from "./icons";
import { useDebugStore, type Breakpoint } from "../lib/debug";

const EMPTY_MAP: Record<string, string> = {};
const NO_BREAKPOINTS: Breakpoint[] = [];

/** Editor for one project file. Ctrl+S (Cmd+S on macOS) saves; the key can be changed in Settings. */
export function FileEditor({ file }: { file: OpenFile }) {
  const editFile = useStore((state) => state.editFile);
  const saveFile = useStore((state) => state.saveFile);
  const reloadFile = useStore((state) => state.reloadFile);
  const theme = useStore((state) => state.theme);
  const profileLanguages = useStore((state) => state.detection?.monaco ?? EMPTY_MAP);
  const dirty = file.content !== file.savedContent;
  const language = languageColor(colorLanguageForPath(file.path, languageForPath(file.path, profileLanguages)), theme);

  // The save shortcut must always save the file shown now, not the one open when the editor mounted.
  const pathRef = useRef(file.path);
  pathRef.current = file.path;
  const fileRef = useRef(file);
  fileRef.current = file;
  const modelPath = file.external ? file.external.modelUri : file.path;

  const saveBinding = useBinding("file.save");
  useEffect(() => {
    // Caught before the editor sees the key, so it works with the cursor in the code. With the
    // editor split, only the file in the focused group is saved.
    const onKeyDown = (event: KeyboardEvent) => {
      if (!useShortcuts.getState().recording && matches(event, "file.save") && useStore.getState().activeFilePath === pathRef.current) {
        event.preventDefault();
        event.stopPropagation();
        void useStore.getState().saveFile(pathRef.current);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  type Decorations = ReturnType<Parameters<OnMount>[0]["createDecorationsCollection"]>;
  const breakpointDecorations = useRef<Decorations | null>(null);
  const hintDecorations = useRef<Decorations | null>(null);
  const locationDecorations = useRef<Decorations | null>(null);
  const sameModel = (uri: string, path: string) => monacoRef.current?.Uri.parse(path).toString() === uri;
  const [mounted, setMounted] = useState(false);

  // The side rail's outline button works on the editor on screen.
  useEffect(() => () => {
    if (activeEditor.current === editorRef.current) {
      activeEditor.current = null;
    }
  }, []);

  const onMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    activeEditor.current = editor;
    editor.onDidFocusEditorText(() => {
      activeEditor.current = editor;
    });
    monacoRef.current = monaco;
    breakpointDecorations.current = editor.createDecorationsCollection();
    hintDecorations.current = editor.createDecorationsCollection();
    locationDecorations.current = editor.createDecorationsCollection();
    // A click left of the line numbers adds or removes a breakpoint; a faint dot shows where.
    const inGlyphMargin = (target: { type: number }) => target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN;
    editor.onMouseDown((event) => {
      const line = event.target.position?.lineNumber;
      if (inGlyphMargin(event.target) && line && !fileRef.current.readOnly && !fileRef.current.external) {
        useDebugStore.getState().toggleBreakpoint(fileRef.current.path, line);
      }
    });
    editor.onMouseMove((event) => {
      const line = event.target.position?.lineNumber;
      const show = inGlyphMargin(event.target) && line && !fileRef.current.readOnly && !fileRef.current.external;
      hintDecorations.current?.set(show ? [{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: "debug-breakpoint-hint" } }] : []);
    });
    editor.onMouseLeave(() => hintDecorations.current?.clear());
    // Lines added or removed above a breakpoint move it with its code.
    editor.onDidChangeModelContent(() => {
      const collection = breakpointDecorations.current;
      const model = editor.getModel();
      const current = fileRef.current;
      if (!collection || !model || current.readOnly || current.external || !sameModel(model.uri.toString(), current.path)) {
        return;
      }
      const lines = collection.getRanges().map((range) => range.startLineNumber);
      useDebugStore.getState().moveBreakpoints(current.path, lines);
    });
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

  // Breakpoints (red dots, hollow until the debugger places them) and, while paused, the line it stopped on.
  const breakpoints = useDebugStore((state) => state.breakpoints[file.path] ?? NO_BREAKPOINTS);
  const location = useDebugStore((state) => state.location);
  useEffect(() => {
    const monaco = monacoRef.current;
    const model = editorRef.current?.getModel();
    if (!mounted || !monaco || !model || file.external || !sameModel(model.uri.toString(), file.path)) {
      breakpointDecorations.current?.clear();
      return;
    }
    const lineCount = model.getLineCount();
    breakpointDecorations.current?.set(
      breakpoints
        .filter((breakpoint) => breakpoint.line <= lineCount)
        .map((breakpoint) => ({
          range: new monaco.Range(breakpoint.line, 1, breakpoint.line, 1),
          options: {
            glyphMarginClassName: breakpoint.verified === false ? "debug-breakpoint-unverified" : "debug-breakpoint",
            glyphMarginHoverMessage: { value: breakpoint.verified === false ? `Breakpoint not placed${breakpoint.message ? `: ${breakpoint.message}` : " (no code on this line in the program)"}` : "Breakpoint · click to remove" },
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
          },
        })),
    );
  }, [mounted, breakpoints, file.path, file.external, file.content]);
  useEffect(() => {
    const monaco = monacoRef.current;
    const model = editorRef.current?.getModel();
    if (!mounted || !monaco || !model || !location || location.path !== file.path || !sameModel(model.uri.toString(), file.path)) {
      locationDecorations.current?.clear();
      return;
    }
    const line = Math.min(location.line, model.getLineCount());
    locationDecorations.current?.set([
      { range: new monaco.Range(line, 1, line, 1), options: { isWholeLine: true, className: "debug-current-line", glyphMarginClassName: "debug-current-arrow", stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges } },
    ]);
  }, [mounted, location, file.path]);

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
      <div className="@container flex shrink-0 items-center gap-4 border-b border-rule px-[18px] py-2.5 text-[14px] whitespace-nowrap text-muted [&>button]:shrink-0">
        <span className="flex min-w-0 items-center gap-[7px] text-soft">
          <Icon name="file" size={15} style={{ color: language?.color }} className={language ? "" : "text-faint"} />
          <span className="truncate font-[family-name:var(--font-mono)] text-[13.5px]">{file.path}</span>
        </span>
        <span className={`hidden truncate text-[13.5px] @min-[480px]:inline ${dirty || file.readOnly ? "text-signal" : "text-faint"}`}>{file.note ?? (dirty ? (saveBinding ? `Unsaved · ${saveBinding} to save` : "Unsaved") : "Saved")}</span>
        <span className="flex-1" />
        {!file.readOnly && (
          <>
            <button className="ghost-button hidden @min-[360px]:flex" disabled={!dirty} onClick={() => void reloadFile(file.path)}>
              Revert
            </button>
            <button className="ink-button" disabled={!dirty} onClick={() => void saveFile(file.path)}>
              Save
            </button>
          </>
        )}
      </div>

      {file.conflict && (
        <div className="mx-[18px] mt-3 flex flex-wrap items-center gap-3 rounded-[8px] border border-signal-line px-4 py-3 text-[14px] text-soft">
          <span className="flex-1">This file changed on disk since you opened it (another editor or an accepted agent diff).</span>
          <button className="ghost-button !border-signal-line !text-signal" onClick={() => void saveFile(file.path, true)}>
            Overwrite
          </button>
          <button className="ghost-button" onClick={() => void reloadFile(file.path)}>
            Load disk version
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-hidden pt-1">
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
            // The column left of the line numbers, for breakpoints.
            glyphMargin: !file.readOnly && !file.external,
            fontFamily: "JetBrains Mono Variable",
            fontSize: 13.5,
            lineHeight: 22,
            minimap: { enabled: false },
            // While a grey inline suggestion is shown, typing does not open the autocomplete list over it.
            inlineSuggest: { suppressSuggestions: true, showToolbar: "never" },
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
