// A small Language Server Protocol client for the editor. The backend (src-tauri/src/lsp.rs) starts
// the servers named in the language profiles (clangd, pyright, rust-analyzer, gopls, jdtls) and
// passes messages; this module keeps the servers' copy of each open file in sync with Monaco and
// turns their answers into Monaco features: autocomplete, signature help, hover, live errors,
// go to definition, references, rename, formatting and the outline.
//
// TypeScript, JavaScript, JSON, CSS and HTML keep Monaco's own language services.

import * as monaco from "monaco-editor";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { api, errorText, type LspMissing } from "./api";
import { languageForPath } from "./monaco";
import { fileKey } from "./editorGroups";
import { useStore, type OpenFile } from "../store";
import { useRunStore } from "../runStore";

/** Languages Monaco already understands on its own, or that no server is needed for. */
const MONACO_SERVED = new Set(["typescript", "javascript", "json", "css", "scss", "less", "html", "handlebars", "razor", "plaintext", "markdown", "mdx"]);

/** Union of the servers' trigger characters; each server's own list filters them. */
const COMPLETION_TRIGGERS = [".", ":", ">", "<", '"', "'", "/", "*", "(", "[", "@", "#", " "];

export type ServerStatus = "starting" | "ready" | "crashed" | "stopped";

export interface ServerView {
  server: string;
  name: string;
  status: ServerStatus;
  /** "indexing 40%" while the server reports progress. */
  progress: string;
  /** Last message: why it crashed, or where the include paths came from. */
  message: string;
}

/** An install the IDE does itself (a language server into its tools folder). */
export interface ToolInstall {
  phase: "downloading" | "unpacking" | "installing" | "done" | "failed";
  percent: number | null;
  message: string;
}

interface LspViewState {
  servers: Record<string, ServerView>;
  /** Editor language -> the server that is not installed. */
  missing: Record<string, LspMissing>;
  /** Tool -> its download, while the IDE installs it. */
  installing: Record<string, ToolInstall>;
  /** Tools that would run the open project's code ("cmake", "rust-analyzer"): the user is asked, one at a time. */
  trustQuestions: string[];
  answerTrust: (tool: string, allow: boolean) => Promise<void>;
  restart: (server: string) => Promise<void>;
  install: (language: string) => Promise<void>;
  retry: (language: string) => void;
}

export const useLspStore = create<LspViewState>(() => ({
  servers: {},
  missing: {},
  installing: {},
  trustQuestions: [],
  answerTrust: async (tool, allow) => {
    const root = projectRoot;
    useLspStore.setState((state) => ({ trustQuestions: state.trustQuestions.filter((asked) => asked !== tool) }));
    if (!root) {
      return;
    }
    if (!allow) {
      trustDeclined.add(`${tool}:${root}`);
      return;
    }
    try {
      await api.lspAllow(root, tool);
      for (const language of waitingForTrust.get(tool) ?? []) {
        unavailable.delete(language);
      }
      waitingForTrust.delete(tool);
      await syncOpenFiles();
    } catch (error) {
      useStore.getState().setAlert(errorText(error));
    }
  },
  restart: (server) => restartServer(server),
  install: async (language) => {
    const missing = useLspStore.getState().missing[language];
    if (!missing) {
      return;
    }
    try {
      const outcome = await api.installTool(missing.tool);
      useLspStore.setState((state) => {
        const installing = { ...state.installing };
        delete installing[missing.tool];
        return { installing };
      });
      if (outcome === "installed") {
        // Installed by the IDE: start the server right away.
        useLspStore.getState().retry(language);
      }
    } catch (error) {
      // The chip keeps the failure (with Install again); the message also goes to the bell.
      useStore.getState().setAlert(errorText(error));
    }
  },
  retry: (language) => {
    useLspStore.setState((state) => {
      const missing = { ...state.missing };
      delete missing[language];
      return { missing };
    });
    unavailable.delete(language);
    void syncOpenFiles();
  },
}));

function updateServer(server: string, change: Partial<ServerView>) {
  useLspStore.setState((state) => {
    const current = state.servers[server] ?? { server, name: server, status: "starting" as ServerStatus, progress: "", message: "" };
    return { servers: { ...state.servers, [server]: { ...current, ...change } } };
  });
}

// ---------------------------------------------------------------------------------------------
// Documents

interface ServerInfo {
  capabilities: Record<string, any>;
  /** Messages to the server go out in order: a change must arrive before the request after it. */
  queue: Promise<void>;
}

interface LspDocument {
  /** Project-relative path, or the absolute path of a file outside the project. */
  key: string;
  /** The URI the server knows the file by. */
  uri: string;
  /** The URI of the Monaco model that shows it. */
  modelUri: string;
  server: string;
  languageId: string;
  version: number;
  /** The text the server has. */
  text: string;
  model: monaco.editor.ITextModel | null;
  subscription: monaco.IDisposable | null;
}

interface ExternalModel {
  uri: string;
  path: string;
  server: string;
  language: string;
}

let projectRoot: string | null = null;
/** "tool:project" the user said no to: not asked again until the app starts again. */
const trustDeclined = new Set<string>();
/** Tool -> the editor languages whose server waits for the user's answer. */
const waitingForTrust = new Map<string, Set<string>>();

/** Asks whether `tool` may run the open project's code, unless the user said no before. */
function askForTrust(tool: string) {
  if (projectRoot && !trustDeclined.has(`${tool}:${projectRoot}`)) {
    useLspStore.setState((state) => ({ trustQuestions: [...state.trustQuestions.filter((asked) => asked !== tool), tool] }));
  }
}
let projectUri: string | null = null;
const servers = new Map<string, ServerInfo>();
const documents = new Map<string, LspDocument>();
const documentsByModel = new Map<string, LspDocument>();
const opening = new Set<string>();
/** Languages without a server (none configured, or not installed) until the project changes. */
const unavailable = new Set<string>();
/** Last diagnostics per file (normalized URI), shown again when its model is created. */
const diagnosticsByUri = new Map<string, any[]>();
/** Models of files outside the project (system headers) that definitions point into. */
const externalModels = new Map<string, ExternalModel>();
/** Server progress tokens -> text. */
const progress = new Map<string, Map<string | number, string>>();

function decodeUri(uri: string): string {
  let text = uri;
  try {
    text = decodeURIComponent(uri);
  } catch {
    // Keep it as it is.
  }
  return text.replace(/^file:\/+/i, "file:///");
}

function isWindowsUri(uri: string): boolean {
  return /^file:\/\/\/[a-zA-Z]:/.test(uri);
}

/** Same file? Servers differ in encoding ("c%3A") and drive letter case. */
function normalizeUri(uri: string): string {
  const decoded = decodeUri(uri);
  return isWindowsUri(decoded) ? decoded.toLowerCase() : decoded;
}

/** "src/main.cpp" for a file inside the project, null for one outside it. */
function relativeFromUri(uri: string): string | null {
  if (!projectUri) {
    return null;
  }
  const decoded = decodeUri(uri);
  const prefix = decodeUri(projectUri).replace(/\/$/, "") + "/";
  const inside = isWindowsUri(decoded) ? decoded.toLowerCase().startsWith(prefix.toLowerCase()) : decoded.startsWith(prefix);
  return inside ? decoded.slice(prefix.length) : null;
}

/** Project files' models are named by their relative path, as the editor component does. */
function modelUriForPath(path: string): monaco.Uri {
  return monaco.Uri.parse(path);
}

function modelUriFor(uri: string): monaco.Uri {
  const relative = relativeFromUri(uri);
  return relative !== null ? modelUriForPath(relative) : monaco.Uri.parse(uri);
}

function servedLanguage(language: string): boolean {
  return !MONACO_SERVED.has(language);
}

function profileLanguages(): Record<string, string> {
  return useStore.getState().detection?.monaco ?? {};
}

function syncKind(server: string): number {
  const sync = servers.get(server)?.capabilities.textDocumentSync;
  return typeof sync === "number" ? sync : (sync?.change ?? 1);
}

function notify(server: string, method: string, params: unknown): Promise<void> {
  const info = servers.get(server);
  if (!info) {
    return Promise.resolve();
  }
  info.queue = info.queue.then(() => api.lspNotify(server, method, params)).catch(() => undefined);
  return info.queue;
}

async function request<T = any>(server: string, method: string, params: unknown): Promise<T | null> {
  const info = servers.get(server);
  if (!info) {
    return null;
  }
  await info.queue;
  try {
    return (await api.lspRequest(server, method, params)) as T;
  } catch (error) {
    console.warn(`${method}: ${errorText(error)}`);
    return null;
  }
}

function sendChange(document: LspDocument, contentChanges: unknown[]) {
  document.version += 1;
  void notify(document.server, "textDocument/didChange", { textDocument: { uri: document.uri, version: document.version }, contentChanges });
}

/** Connects a Monaco model to its document: edits go to the server, diagnostics come back. */
function bindModel(document: LspDocument) {
  const model = monaco.editor.getModel(monaco.Uri.parse(document.modelUri));
  if (!model || model === document.model) {
    return;
  }
  document.subscription?.dispose();
  document.model = model;
  documentsByModel.set(model.uri.toString(), document);

  // A new model (the editor was closed and opened again) may hold text the server has not seen.
  if (model.getValue() !== document.text) {
    document.text = model.getValue();
    sendChange(document, [{ text: document.text }]);
  }
  const changes = model.onDidChangeContent((event) => {
    if (document.model !== model) {
      return;
    }
    document.text = model.getValue();
    if (syncKind(document.server) === 2) {
      // Each range refers to the text before the edit, so the last one in the file goes first.
      const sorted = [...event.changes].sort((first, second) => second.rangeOffset - first.rangeOffset);
      sendChange(
        document,
        sorted.map((change) => ({ range: toLspRange(change.range), rangeLength: change.rangeLength, text: change.text })),
      );
    } else {
      sendChange(document, [{ text: document.text }]);
    }
  });
  const disposed = model.onWillDispose(() => {
    if (document.model === model) {
      document.model = null;
      document.subscription?.dispose();
      document.subscription = null;
    }
    documentsByModel.delete(model.uri.toString());
  });
  document.subscription = { dispose: () => (changes.dispose(), disposed.dispose()) };
  showDiagnostics(document.uri);
}

async function openDocument(file: OpenFile) {
  if (!projectRoot || (file.readOnly && !file.external)) {
    return;
  }
  const existing = documents.get(file.path);
  if (existing) {
    bindModel(existing);
    return;
  }
  const language = file.external ? file.external.language : languageForPath(file.path, profileLanguages());
  if (!servedLanguage(language) || unavailable.has(language) || opening.has(file.path)) {
    return;
  }
  opening.add(file.path);
  const root = projectRoot;
  try {
    let server: string;
    let uri: string;
    let modelUri: string;
    if (file.external) {
      if (!servers.has(file.external.server)) {
        return;
      }
      server = file.external.server;
      uri = file.external.uri;
      modelUri = file.external.modelUri;
    } else {
      const outcome = await api.lspOpen(root, file.path, language);
      if (root !== projectRoot) {
        return;
      }
      if (outcome.kind === "none") {
        unavailable.add(language);
        return;
      }
      if (outcome.kind === "missing") {
        unavailable.add(language);
        useLspStore.setState((state) => ({ missing: { ...state.missing, [language]: outcome } }));
        return;
      }
      if (outcome.kind === "untrusted") {
        unavailable.add(language);
        waitingForTrust.set(outcome.tool, (waitingForTrust.get(outcome.tool) ?? new Set()).add(language));
        askForTrust(outcome.tool);
        return;
      }
      projectUri = outcome.projectUri;
      server = outcome.server;
      uri = outcome.uri;
      modelUri = modelUriForPath(file.path).toString();
      const info = servers.get(server);
      if (!info) {
        servers.set(server, { capabilities: outcome.capabilities ?? {}, queue: Promise.resolve() });
      } else {
        info.capabilities = outcome.capabilities ?? info.capabilities;
      }
      updateServer(server, { name: outcome.name, status: "ready" });
    }

    // The file may have been closed while the server started.
    const current = useStore.getState().openFiles.find((candidate) => candidate.path === file.path);
    if (!current) {
      return;
    }
    const document: LspDocument = { key: file.path, uri, modelUri, server, languageId: language, version: 1, text: current.content, model: null, subscription: null };
    documents.set(file.path, document);
    await notify(server, "textDocument/didOpen", { textDocument: { uri, languageId: language, version: 1, text: current.content } });
    bindModel(document);
  } catch (error) {
    useStore.getState().setAlert(`Language server for ${file.path}: ${errorText(error)}`);
  } finally {
    opening.delete(file.path);
  }
}

function closeDocument(document: LspDocument) {
  document.subscription?.dispose();
  documents.delete(document.key);
  if (document.model) {
    documentsByModel.delete(document.model.uri.toString());
    monaco.editor.setModelMarkers(document.model, "lsp", []);
  }
  diagnosticsByUri.delete(normalizeUri(document.uri));
  void notify(document.server, "textDocument/didClose", { textDocument: { uri: document.uri } });
}

/** Opens a document for every open file (project files first: outside files need their server). */
async function syncOpenFiles() {
  const files = useStore.getState().openFiles;
  const paths = new Set(files.map((file) => file.path));
  for (const document of [...documents.values()]) {
    if (!paths.has(document.key)) {
      closeDocument(document);
    }
  }
  // "not installed" stays only while a file of that language is open.
  const languages = new Set(files.map((file) => (file.external ? file.external.language : languageForPath(file.path, profileLanguages()))));
  const missing = useLspStore.getState().missing;
  if (Object.keys(missing).some((language) => !languages.has(language))) {
    for (const language of Object.keys(missing).filter((candidate) => !languages.has(candidate))) {
      unavailable.delete(language); // Opening such a file again checks again (it may be installed now).
    }
    useLspStore.setState({ missing: Object.fromEntries(Object.entries(missing).filter(([language]) => languages.has(language))) });
  }
  for (const file of files.filter((candidate) => !candidate.external)) {
    await openDocument(file);
  }
  for (const file of files.filter((candidate) => candidate.external)) {
    await openDocument(file);
  }
}

async function restartServer(server: string) {
  for (const document of [...documents.values()].filter((candidate) => candidate.server === server)) {
    document.subscription?.dispose();
    if (document.model) {
      documentsByModel.delete(document.model.uri.toString());
    }
    documents.delete(document.key);
  }
  servers.delete(server);
  progress.delete(server);
  updateServer(server, { status: "starting", progress: "", message: "" });
  await api.lspStop(server).catch(() => undefined);
  await syncOpenFiles();
}

/** After a language server program was updated or removed: its servers start again (from the
 * new copy) or report it missing. */
export async function restartServersOf(program: string) {
  const keys = Object.values(useLspStore.getState().servers)
    .filter((server) => server.name === program)
    .map((server) => server.server);
  for (const key of keys) {
    await restartServer(key);
  }
}

function resetForProject(root: string | null) {
  void api.lspStopAll().catch(() => undefined);
  for (const document of documents.values()) {
    document.subscription?.dispose();
  }
  documents.clear();
  documentsByModel.clear();
  servers.clear();
  unavailable.clear();
  waitingForTrust.clear();
  diagnosticsByUri.clear();
  progress.clear();
  for (const model of monaco.editor.getModels()) {
    monaco.editor.setModelMarkers(model, "lsp", []);
    if (externalModels.has(model.uri.toString())) {
      model.dispose();
    }
  }
  externalModels.clear();
  projectRoot = root;
  projectUri = null;
  useLspStore.setState({ servers: {}, missing: {}, trustQuestions: [] }); // A download keeps going.
}

// ---------------------------------------------------------------------------------------------
// Conversions between LSP (0-based lines and UTF-16 characters) and Monaco (1-based)

interface LspPosition {
  line: number;
  character: number;
}

interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

function toLspPosition(position: monaco.IPosition): LspPosition {
  return { line: position.lineNumber - 1, character: position.column - 1 };
}

function toLspRange(range: monaco.IRange): LspRange {
  return {
    start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
    end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
  };
}

function toRange(range: LspRange): monaco.IRange {
  return {
    startLineNumber: range.start.line + 1,
    startColumn: range.start.character + 1,
    endLineNumber: range.end.line + 1,
    endColumn: range.end.character + 1,
  };
}

function toMarkdown(content: any): monaco.IMarkdownString[] {
  if (content == null) {
    return [];
  }
  if (Array.isArray(content)) {
    return content.flatMap(toMarkdown);
  }
  if (typeof content === "string") {
    return content ? [{ value: content }] : [];
  }
  if (typeof content.language === "string") {
    return [{ value: "```" + content.language + "\n" + content.value + "\n```" }];
  }
  if (content.kind === "plaintext") {
    return [{ value: "```text\n" + content.value + "\n```" }];
  }
  return content.value ? [{ value: content.value }] : [];
}

function toDocumentation(content: any): string | monaco.IMarkdownString | undefined {
  if (content == null) {
    return undefined;
  }
  if (typeof content === "string") {
    return content;
  }
  return content.kind === "markdown" ? { value: content.value } : content.value;
}

function completionKind(kind: number | undefined): monaco.languages.CompletionItemKind {
  const Kind = monaco.languages.CompletionItemKind;
  const byLspKind = [
    Kind.Text, Kind.Method, Kind.Function, Kind.Constructor, Kind.Field, Kind.Variable, Kind.Class, Kind.Interface, Kind.Module, Kind.Property,
    Kind.Unit, Kind.Value, Kind.Enum, Kind.Keyword, Kind.Snippet, Kind.Color, Kind.File, Kind.Reference, Kind.Folder, Kind.EnumMember,
    Kind.Constant, Kind.Struct, Kind.Event, Kind.Operator, Kind.TypeParameter,
  ];
  return byLspKind[(kind ?? 1) - 1] ?? Kind.Text;
}

function toTextEdit(edit: { range: LspRange; newText: string }): monaco.languages.TextEdit {
  return { range: toRange(edit.range), text: edit.newText };
}

function markerSeverity(severity: number | undefined): monaco.MarkerSeverity {
  switch (severity) {
    case 2:
      return monaco.MarkerSeverity.Warning;
    case 3:
      return monaco.MarkerSeverity.Info;
    case 4:
      return monaco.MarkerSeverity.Hint;
    default:
      return monaco.MarkerSeverity.Error;
  }
}

function toMarker(diagnostic: any): monaco.editor.IMarkerData {
  const range = toRange(diagnostic.range);
  const code = diagnostic.code == null ? undefined : diagnostic.codeDescription?.href ? { value: String(diagnostic.code), target: monaco.Uri.parse(diagnostic.codeDescription.href) } : String(diagnostic.code);
  return {
    ...range,
    severity: markerSeverity(diagnostic.severity),
    message: diagnostic.message,
    source: diagnostic.source,
    code,
    tags: diagnostic.tags,
    relatedInformation: (diagnostic.relatedInformation ?? []).map((related: any) => ({
      resource: modelUriFor(related.location.uri),
      message: related.message,
      ...toRange(related.location.range),
    })),
  };
}

function showDiagnostics(uri: string) {
  const diagnostics = diagnosticsByUri.get(normalizeUri(uri));
  const model = monaco.editor.getModel(modelUriFor(uri));
  if (model && diagnostics) {
    monaco.editor.setModelMarkers(model, "lsp", diagnostics.map(toMarker));
  }
}

// ---------------------------------------------------------------------------------------------
// Files that answers point to

async function ensureModel(uri: string, server: string, language: string): Promise<monaco.Uri> {
  const modelUri = modelUriFor(uri);
  if (monaco.editor.getModel(modelUri)) {
    return modelUri;
  }
  const relative = relativeFromUri(uri);
  try {
    if (relative !== null) {
      const open = useStore.getState().openFiles.find((file) => file.path === relative);
      const content = open ? open.content : projectRoot ? (await api.readFile(projectRoot, relative)).content : "";
      if (!monaco.editor.getModel(modelUri)) {
        monaco.editor.createModel(content, languageForPath(relative, profileLanguages()), modelUri);
      }
    } else {
      const path = monaco.Uri.parse(uri).fsPath;
      const content = await api.readExternalFile(path);
      const byName = languageForPath(path, profileLanguages());
      const modelLanguage = byName === "plaintext" ? language : byName; // <vector> has no extension
      if (!monaco.editor.getModel(modelUri)) {
        monaco.editor.createModel(content, modelLanguage, modelUri);
      }
      externalModels.set(modelUri.toString(), { uri, path, server, language: modelLanguage });
    }
  } catch (error) {
    console.warn(errorText(error));
  }
  return modelUri;
}

async function toLocations(result: any, document: LspDocument): Promise<monaco.languages.LocationLink[]> {
  const list: any[] = result == null ? [] : Array.isArray(result) ? result : [result];
  const locations = list
    .map((location) =>
      location.targetUri
        ? { uri: location.targetUri as string, range: (location.targetSelectionRange ?? location.targetRange) as LspRange, origin: location.originSelectionRange as LspRange | undefined }
        : { uri: location.uri as string, range: location.range as LspRange, origin: undefined },
    )
    .filter((location) => location.uri && location.range);
  const models = new Map<string, monaco.Uri>();
  for (const uri of new Set(locations.map((location) => location.uri))) {
    models.set(uri, await ensureModel(uri, document.server, document.languageId));
  }
  return locations.map((location) => ({
    uri: models.get(location.uri)!,
    range: toRange(location.range),
    originSelectionRange: location.origin ? toRange(location.origin) : undefined,
  }));
}

/** Go to definition into another file: open it in a tab and put the cursor there. */
async function openLocation(resource: monaco.Uri, selection: monaco.IRange | monaco.IPosition | undefined) {
  const line = selection ? ("startLineNumber" in selection ? selection.startLineNumber : selection.lineNumber) : 1;
  const column = selection ? ("startColumn" in selection ? selection.startColumn : selection.column) : 1;
  const store = useStore.getState();
  const external = externalModels.get(resource.toString());
  let path: string;
  if (external) {
    path = external.path;
    await store.openExternalFile(path, { uri: external.uri, modelUri: resource.toString(), server: external.server, language: external.language });
  } else {
    path = resource.path.replace(/^\//, "");
    await store.openFile(path);
  }
  useRunStore.getState().revealAt(path, line, column);
}

/** Applies a rename to every file it touches; files that were not open are opened, unsaved. */
async function applyWorkspaceEdit(edit: any): Promise<number> {
  const byUri = new Map<string, { range: LspRange; newText: string }[]>();
  for (const [uri, edits] of Object.entries(edit?.changes ?? {})) {
    byUri.set(uri, [...(byUri.get(uri) ?? []), ...(edits as any[])]);
  }
  for (const change of edit?.documentChanges ?? []) {
    if (change.textDocument && change.edits) {
      byUri.set(change.textDocument.uri, [...(byUri.get(change.textDocument.uri) ?? []), ...change.edits]);
    }
  }
  const store = useStore.getState();
  const active = store.activeFilePath;
  let changed = 0;
  for (const [uri, edits] of byUri) {
    const relative = relativeFromUri(uri);
    if (relative === null) {
      continue; // Never edit files outside the project.
    }
    if (!useStore.getState().openFiles.some((file) => file.path === relative)) {
      await useStore.getState().openFile(relative);
    }
    const file = useStore.getState().openFiles.find((candidate) => candidate.path === relative);
    if (!file || file.readOnly) {
      continue;
    }
    const scratch = monaco.editor.createModel(file.content);
    scratch.applyEdits(edits.map((textEdit) => ({ range: monaco.Range.lift(toRange(textEdit.range)), text: textEdit.newText })));
    useStore.getState().editFile(relative, scratch.getValue());
    scratch.dispose();
    changed += 1;
  }
  if (active) {
    useStore.getState().showPane(fileKey(active));
  }
  return changed;
}

// ---------------------------------------------------------------------------------------------
// Monaco providers

type CompletionItem = monaco.languages.CompletionItem & { lspItem?: any; lspServer?: string };

function documentFor(model: monaco.editor.ITextModel): LspDocument | null {
  const document = documentsByModel.get(model.uri.toString());
  return document && document.model === model ? document : null;
}

/** LSP SymbolKind numbers -> words, for the symbol list sent with inline suggestions. */
const SYMBOL_KINDS: Record<number, string> = { 2: "module", 3: "namespace", 5: "class", 6: "method", 8: "field", 9: "constructor", 10: "enum", 11: "interface", 12: "function", 13: "variable", 14: "constant", 22: "enum member", 23: "struct", 26: "type parameter" };
const symbolCache = new Map<string, { text: string; at: number }>();

/** The file's symbols as short lines ("class OrderBook", "method OrderBook::insert"), for inline
 * suggestions. A list from the last few seconds is reused; empty without a language server or when
 * it takes longer than `timeoutMs`. */
export async function symbolSummary(model: monaco.editor.ITextModel, timeoutMs: number): Promise<string> {
  const document = documentFor(model);
  if (!document || !capability(document, "documentSymbolProvider")) {
    return "";
  }
  const key = model.uri.toString();
  const cached = symbolCache.get(key);
  if (cached && Date.now() - cached.at < 5000) {
    return cached.text;
  }
  const lines: string[] = [];
  const visit = (symbol: any, container: string) => {
    if (lines.length >= 80) {
      return;
    }
    const name = container ? `${container}::${symbol.name}` : symbol.name;
    lines.push(`${SYMBOL_KINDS[symbol.kind] ?? "symbol"} ${name}${symbol.detail ? ` ${symbol.detail}` : ""}`);
    for (const child of symbol.children ?? []) {
      visit(child, name);
    }
  };
  try {
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs));
    const result = await Promise.race([request<any[]>(document.server, "textDocument/documentSymbol", { textDocument: { uri: document.uri } }), timeout]);
    if (!result) {
      return cached?.text ?? "";
    }
    for (const symbol of result) {
      visit(symbol, symbol.containerName ?? "");
    }
  } catch {
    return cached?.text ?? "";
  }
  const text = lines.join("\n");
  symbolCache.set(key, { text, at: Date.now() });
  return text;
}

function capability(document: LspDocument, name: string): any {
  return servers.get(document.server)?.capabilities[name];
}

function textDocumentPosition(document: LspDocument, position: monaco.IPosition) {
  return { textDocument: { uri: document.uri }, position: toLspPosition(position) };
}

function toCompletionItem(item: any, defaultRange: monaco.IRange, defaults: any, server: string): CompletionItem {
  const editRange = defaults?.editRange;
  const textEdit = item.textEdit ?? (editRange ? { ...(editRange.insert ? editRange : { range: editRange }), newText: item.textEditText ?? item.insertText ?? item.label } : undefined);
  const range = textEdit ? (textEdit.insert ? { insert: toRange(textEdit.insert), replace: toRange(textEdit.replace) } : toRange(textEdit.range)) : defaultRange;
  const snippet = (item.insertTextFormat ?? defaults?.insertTextFormat) === 2;
  // clangd starts labels with a space (or • when it would add an #include).
  const label = String(item.label).replace(/^[\s•]+/, "");
  return {
    label: item.labelDetails ? { label, detail: item.labelDetails.detail, description: item.labelDetails.description } : label,
    kind: completionKind(item.kind),
    detail: item.detail,
    documentation: toDocumentation(item.documentation),
    sortText: item.sortText,
    filterText: item.filterText,
    preselect: item.preselect,
    insertText: textEdit?.newText ?? item.insertText ?? label,
    insertTextRules: snippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
    range,
    commitCharacters: item.commitCharacters ?? defaults?.commitCharacters,
    additionalTextEdits: item.additionalTextEdits?.map(toTextEdit),
    tags: item.deprecated || item.tags?.includes(1) ? [monaco.languages.CompletionItemTag.Deprecated] : undefined,
    lspItem: item,
    lspServer: server,
  };
}

function registerProviders(language: string) {
  monaco.languages.registerCompletionItemProvider(language, {
    triggerCharacters: COMPLETION_TRIGGERS,
    provideCompletionItems: async (model, position, context, token) => {
      const document = documentFor(model);
      const provider = document && capability(document, "completionProvider");
      if (!document || !provider) {
        return undefined;
      }
      let lspContext: { triggerKind: number; triggerCharacter?: string };
      if (context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter) {
        if (!(provider.triggerCharacters ?? []).includes(context.triggerCharacter)) {
          return { suggestions: [] };
        }
        lspContext = { triggerKind: 2, triggerCharacter: context.triggerCharacter };
      } else if (context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerForIncompleteCompletions) {
        lspContext = { triggerKind: 3 };
      } else {
        lspContext = { triggerKind: 1 };
      }
      const result = await request(document.server, "textDocument/completion", { ...textDocumentPosition(document, position), context: lspContext });
      if (!result || token.isCancellationRequested) {
        return { suggestions: [] };
      }
      const items: any[] = Array.isArray(result) ? result : (result.items ?? []);
      const word = model.getWordUntilPosition(position);
      const defaultRange = { startLineNumber: position.lineNumber, startColumn: word.startColumn, endLineNumber: position.lineNumber, endColumn: word.endColumn };
      return {
        incomplete: !Array.isArray(result) && Boolean(result.isIncomplete),
        suggestions: items.map((item) => toCompletionItem(item, defaultRange, Array.isArray(result) ? undefined : result.itemDefaults, document.server)),
      };
    },
    resolveCompletionItem: async (item: CompletionItem) => {
      if (!item.lspServer || !servers.get(item.lspServer)?.capabilities.completionProvider?.resolveProvider) {
        return item;
      }
      const resolved = await request(item.lspServer, "completionItem/resolve", item.lspItem);
      if (!resolved) {
        return item;
      }
      return {
        ...item,
        detail: resolved.detail ?? item.detail,
        documentation: toDocumentation(resolved.documentation) ?? item.documentation,
        additionalTextEdits: resolved.additionalTextEdits?.map(toTextEdit) ?? item.additionalTextEdits,
      };
    },
  });

  monaco.languages.registerSignatureHelpProvider(language, {
    signatureHelpTriggerCharacters: ["(", ",", "<"],
    signatureHelpRetriggerCharacters: [")"],
    provideSignatureHelp: async (model, position, _token, context) => {
      const document = documentFor(model);
      if (!document || !capability(document, "signatureHelpProvider")) {
        return null;
      }
      const result = await request(document.server, "textDocument/signatureHelp", {
        ...textDocumentPosition(document, position),
        context: { triggerKind: context.triggerKind, triggerCharacter: context.triggerCharacter, isRetrigger: context.isRetrigger },
      });
      if (!result?.signatures?.length) {
        return null;
      }
      return {
        value: {
          signatures: result.signatures.map((signature: any) => ({
            label: signature.label,
            documentation: toDocumentation(signature.documentation),
            parameters: (signature.parameters ?? []).map((parameter: any) => ({ label: parameter.label, documentation: toDocumentation(parameter.documentation) })),
            activeParameter: signature.activeParameter,
          })),
          activeSignature: result.activeSignature ?? 0,
          activeParameter: result.activeParameter ?? 0,
        },
        dispose: () => undefined,
      };
    },
  });

  monaco.languages.registerHoverProvider(language, {
    provideHover: async (model, position) => {
      const document = documentFor(model);
      if (!document || !capability(document, "hoverProvider")) {
        return null;
      }
      const result = await request(document.server, "textDocument/hover", textDocumentPosition(document, position));
      const contents = toMarkdown(result?.contents);
      if (contents.length === 0) {
        return null;
      }
      return { contents, range: result.range ? toRange(result.range) : undefined };
    },
  });

  monaco.languages.registerDefinitionProvider(language, {
    provideDefinition: async (model, position) => {
      const document = documentFor(model);
      if (!document || !capability(document, "definitionProvider")) {
        return null;
      }
      return toLocations(await request(document.server, "textDocument/definition", textDocumentPosition(document, position)), document);
    },
  });

  monaco.languages.registerDeclarationProvider(language, {
    provideDeclaration: async (model, position) => {
      const document = documentFor(model);
      if (!document || !capability(document, "declarationProvider")) {
        return null;
      }
      return toLocations(await request(document.server, "textDocument/declaration", textDocumentPosition(document, position)), document);
    },
  });

  monaco.languages.registerReferenceProvider(language, {
    provideReferences: async (model, position, context) => {
      const document = documentFor(model);
      if (!document || !capability(document, "referencesProvider")) {
        return null;
      }
      const result = await request(document.server, "textDocument/references", { ...textDocumentPosition(document, position), context: { includeDeclaration: context.includeDeclaration } });
      return toLocations(result, document);
    },
  });

  monaco.languages.registerRenameProvider(language, {
    resolveRenameLocation: async (model, position) => {
      const document = documentFor(model);
      const word = model.getWordAtPosition(position);
      const wordRange = word ? { startLineNumber: position.lineNumber, startColumn: word.startColumn, endLineNumber: position.lineNumber, endColumn: word.endColumn } : null;
      const provider = document && capability(document, "renameProvider");
      if (!document || !provider) {
        return { range: wordRange ?? new monaco.Range(1, 1, 1, 1), text: word?.word ?? "", rejectReason: "No language server for this file" };
      }
      if (typeof provider === "object" && provider.prepareProvider) {
        const result = await request(document.server, "textDocument/prepareRename", textDocumentPosition(document, position));
        if (!result) {
          return { range: wordRange ?? new monaco.Range(1, 1, 1, 1), text: word?.word ?? "", rejectReason: "This symbol cannot be renamed" };
        }
        if (result.start) {
          const range = toRange(result);
          return { range, text: model.getValueInRange(range) };
        }
        if (result.range) {
          const range = toRange(result.range);
          return { range, text: result.placeholder ?? model.getValueInRange(range) };
        }
      }
      return wordRange ? { range: wordRange, text: word!.word } : { range: new monaco.Range(1, 1, 1, 1), text: "", rejectReason: "Put the cursor on a name" };
    },
    provideRenameEdits: async (model, position, newName) => {
      const document = documentFor(model);
      if (!document) {
        return { edits: [], rejectReason: "No language server for this file" };
      }
      const result = await request(document.server, "textDocument/rename", { ...textDocumentPosition(document, position), newName });
      if (!result) {
        return { edits: [], rejectReason: "The language server could not rename this symbol" };
      }
      const changed = await applyWorkspaceEdit(result);
      if (changed > 1) {
        useStore.getState().setNotice(`Renamed in ${changed} files. They are not saved yet: review them and press Ctrl+S in each.`);
      }
      return { edits: [] };
    },
  });

  monaco.languages.registerDocumentFormattingEditProvider(language, {
    provideDocumentFormattingEdits: async (model, options) => {
      const document = documentFor(model);
      if (!document || !capability(document, "documentFormattingProvider")) {
        return [];
      }
      const result = await request<any[]>(document.server, "textDocument/formatting", {
        textDocument: { uri: document.uri },
        options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
      });
      return (result ?? []).map(toTextEdit);
    },
  });

  monaco.languages.registerDocumentSymbolProvider(language, {
    provideDocumentSymbols: async (model) => {
      const document = documentFor(model);
      if (!document || !capability(document, "documentSymbolProvider")) {
        return [];
      }
      const result = await request<any[]>(document.server, "textDocument/documentSymbol", { textDocument: { uri: document.uri } });
      const convert = (symbol: any): monaco.languages.DocumentSymbol => {
        const range = toRange(symbol.location?.range ?? symbol.range);
        return {
          name: symbol.name,
          detail: symbol.detail ?? symbol.containerName ?? "",
          kind: Math.max(0, (symbol.kind ?? 1) - 1) as monaco.languages.SymbolKind,
          tags: [],
          range,
          selectionRange: symbol.selectionRange ? toRange(symbol.selectionRange) : range,
          children: (symbol.children ?? []).map(convert),
        };
      };
      return (result ?? []).map(convert);
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Server events

function handleNotification(server: string, method: string, params: any) {
  switch (method) {
    case "textDocument/publishDiagnostics": {
      diagnosticsByUri.set(normalizeUri(params.uri), params.diagnostics ?? []);
      showDiagnostics(params.uri);
      break;
    }
    case "$/progress": {
      const value = params.value ?? {};
      const tokens = progress.get(server) ?? new Map<string | number, string>();
      progress.set(server, tokens);
      if (value.kind === "end") {
        tokens.delete(params.token);
      } else {
        const previous = tokens.get(params.token) ?? "";
        const title = value.title ?? previous.split(" · ")[0] ?? "";
        const detail = value.percentage != null ? `${value.percentage}%` : (value.message ?? "");
        tokens.set(params.token, [title, detail].filter(Boolean).join(" · "));
      }
      updateServer(server, { progress: [...tokens.values()].pop() ?? "" });
      break;
    }
    case "window/showMessage": {
      if (params.type === 1) {
        updateServer(server, { message: params.message });
      }
      break;
    }
  }
}

function handleStatus(payload: { server: string; name?: string; status: string; message: string }) {
  if (payload.status === "info") {
    updateServer(payload.server, { message: payload.message });
    return;
  }
  const status = payload.status as ServerStatus;
  if (status === "stopped" && servers.has(payload.server)) {
    return;
  }
  updateServer(payload.server, { ...(payload.name ? { name: payload.name } : {}), status, message: payload.message, ...(status === "ready" ? {} : { progress: "" }) });
  if (status === "crashed") {
    // The next restart opens every document again.
    progress.delete(payload.server);
  }
  if (status === "stopped") {
    if (servers.has(payload.server)) {
      return; // A late event from before a restart: the new server is running.
    }
    useLspStore.setState((state) => {
      const next = { ...state.servers };
      delete next[payload.server];
      return { servers: next };
    });
  }
}

/** After a language profile changed: every server starts again with its new command. */
export async function restartLanguageServers() {
  if (!started) {
    return;
  }
  resetForProject(useStore.getState().projectRoot);
  await syncOpenFiles();
}

let started = false;

/** Registers the providers and follows the open files, for the life of the window. */
export function startLanguageClient() {
  if (started) {
    return;
  }
  started = true;
  const languages = monaco.languages.getLanguages().map((language) => language.id).filter(servedLanguage);
  for (const language of languages) {
    registerProviders(language);
  }

  monaco.editor.registerEditorOpener({
    openCodeEditor: (_source, resource, selection) => {
      void openLocation(resource, selection);
      return true;
    },
  });
  monaco.editor.onDidCreateModel((model) => {
    for (const document of documents.values()) {
      if (document.modelUri === model.uri.toString()) {
        bindModel(document);
      }
    }
  });

  resetForProject(useStore.getState().projectRoot);
  void syncOpenFiles();
  useStore.subscribe((state, previous) => {
    if (state.projectRoot !== previous.projectRoot) {
      resetForProject(state.projectRoot);
    }
    if (state.detection !== previous.detection) {
      unavailable.clear();
    }
    if (state.openFiles !== previous.openFiles || state.projectRoot !== previous.projectRoot || state.detection !== previous.detection) {
      void syncOpenFiles();
    }
    for (const file of state.openFiles) {
      // A file changed without an editor on screen (a rename in another file): the server must
      // see the new text too. Files on screen send their edits from the editor.
      const document = documents.get(file.path);
      if (document && !document.model && file.content !== document.text) {
        document.text = file.content;
        sendChange(document, [{ text: file.content }]);
      }
    }
    // Saved files: didSave, and CMakeLists.txt gives clangd new include paths.
    for (const file of state.openFiles) {
      const before = previous.openFiles.find((candidate) => candidate.path === file.path);
      if (before && before.savedContent !== file.savedContent && file.content === file.savedContent) {
        const document = documents.get(file.path);
        if (document) {
          void notify(document.server, "textDocument/didSave", { textDocument: { uri: document.uri } });
        }
        if (/(^|\/)CMakeLists\.txt$/i.test(file.path) && state.projectRoot) {
          void api.lspRefreshCompileCommands(state.projectRoot);
        }
      }
    }
  });

  void listen<{ server: string; method: string; params: any }>("lsp-notification", (event) => handleNotification(event.payload.server, event.payload.method, event.payload.params));
  void listen<{ server: string; name?: string; status: string; message: string }>("lsp-status", (event) => handleStatus(event.payload));
  void listen<{ projectRoot: string; tool: string }>("lsp-trust", (event) => {
    if (event.payload.projectRoot === projectRoot) {
      askForTrust(event.payload.tool);
    }
  });
  void listen<{ tool: string } & ToolInstall>("tool-install", (event) => {
    const { tool, ...progress } = event.payload;
    useLspStore.setState((state) => ({ installing: { ...state.installing, [tool]: progress } }));
    if (progress.phase === "done" && progress.message) {
      useStore.getState().setNotice(progress.message);
    }
  });
}
