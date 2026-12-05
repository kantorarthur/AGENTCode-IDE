// Bundles Monaco locally instead of loading it from a CDN: the app works offline
// and the content security policy allows only local scripts.

import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import CssWorker from "monaco-editor/esm/vs/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/esm/vs/language/html/html.worker?worker";
import JsonWorker from "monaco-editor/esm/vs/language/json/json.worker?worker";
import TypeScriptWorker from "monaco-editor/esm/vs/language/typescript/ts.worker?worker";
import profileSchema from "../../../core/profiles/profile.schema.json";

// JSON, CSS, HTML, JavaScript and TypeScript have language services that run in their own workers;
// every other language uses the generic editor worker for highlighting.
self.MonacoEnvironment = {
  getWorker: (_workerId: string, label: string) => {
    switch (label) {
      case "json":
        return new JsonWorker();
      case "css":
      case "scss":
      case "less":
        return new CssWorker();
      case "html":
      case "handlebars":
      case "razor":
        return new HtmlWorker();
      case "typescript":
      case "javascript":
        return new TypeScriptWorker();
      default:
        return new EditorWorker();
    }
  },
};

// Matches the app: warm paper, black ink, red for keywords and removed lines.
monaco.editor.defineTheme("agentic-paper", {
  base: "vs",
  inherit: true,
  rules: [
    { token: "", foreground: "151515" },
    { token: "comment", foreground: "6F6A62", fontStyle: "italic" },
    { token: "keyword", foreground: "B3241A" },
    { token: "string", foreground: "2F6B45" },
    { token: "number", foreground: "8A4B12" },
    { token: "type", foreground: "3B3935", fontStyle: "bold" },
    { token: "delimiter", foreground: "625E57" },
  ],
  colors: {
    "editor.background": "#FBFAF7",
    "editor.foreground": "#151515",
    "editor.lineHighlightBackground": "#F1EFEA",
    "editorLineNumber.foreground": "#8A857C",
    "editorLineNumber.activeForeground": "#B3241A",
    "editorGutter.background": "#FBFAF7",
    "editor.selectionBackground": "#C8221A33",
    "diffEditor.insertedTextBackground": "#2F6B4524",
    "diffEditor.removedTextBackground": "#C8221A24",
    "diffEditor.insertedLineBackground": "#2F6B4510",
    "diffEditor.removedLineBackground": "#C8221A10",
    "scrollbarSlider.background": "#BDB9B166",
  },
});

// Dark mode: graphite ground, light ink, the same signal red.
monaco.editor.defineTheme("agentic-graphite", {
  base: "vs-dark",
  inherit: true,
  rules: [
    { token: "", foreground: "F3F0EA" },
    { token: "comment", foreground: "9A958B", fontStyle: "italic" },
    { token: "keyword", foreground: "FF7A6E" },
    { token: "string", foreground: "8FD3A8" },
    { token: "number", foreground: "E0A25E" },
    { token: "type", foreground: "C6C2B9", fontStyle: "bold" },
    { token: "delimiter", foreground: "9D988E" },
  ],
  colors: {
    "editor.background": "#1B1B19",
    "editor.foreground": "#F3F0EA",
    "editor.lineHighlightBackground": "#232321",
    "editorLineNumber.foreground": "#8A857C",
    "editorLineNumber.activeForeground": "#FF7A6E",
    "editorGutter.background": "#1B1B19",
    "editor.selectionBackground": "#FF5A4C40",
    "editorCursor.foreground": "#FF5A4C",
    "diffEditor.insertedTextBackground": "#6CC49230",
    "diffEditor.removedTextBackground": "#FF5A4C30",
    "diffEditor.insertedLineBackground": "#6CC49214",
    "diffEditor.removedLineBackground": "#FF5A4C14",
    "scrollbarSlider.background": "#5C5A5466",
  },
});

loader.config({ monaco });

// Language profiles opened from Settings are checked against their schema as you type, with
// completion for the field names.
monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
  validate: true,
  allowComments: false,
  schemas: [{ uri: "https://agentic-ide.dev/profile.schema.json", fileMatch: ["**/agentic-profiles/*.json"], schema: profileSchema }],
});

// Extensions Monaco can highlight. The language profiles add to this (Detection.monaco), so a new
// profile for a language Monaco knows needs no change here.
const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  "c++": "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  ipp: "cpp",
  inl: "cpp",
  tpp: "cpp",
  ixx: "cpp",
  cppm: "cpp",
  cu: "cpp",
  m: "objective-c",
  mm: "objective-c",
  rs: "rust",
  go: "go",
  py: "python",
  pyi: "python",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  scala: "scala",
  cs: "csharp",
  fs: "fsharp",
  vb: "vb",
  swift: "swift",
  dart: "dart",
  rb: "ruby",
  php: "php",
  pl: "perl",
  lua: "lua",
  r: "r",
  jl: "julia",
  ex: "elixir",
  exs: "elixir",
  clj: "clojure",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  less: "less",
  json: "json",
  jsonc: "json",
  md: "markdown",
  mdx: "mdx",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  ini: "ini",
  cfg: "ini",
  xml: "xml",
  svg: "xml",
  sql: "sql",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  ps1: "powershell",
  bat: "bat",
  cmd: "bat",
  proto: "protobuf",
  graphql: "graphql",
  sol: "solidity",
  sv: "systemverilog",
  svh: "systemverilog",
  v: "systemverilog",
  s: "mips",
  tf: "hcl",
  hcl: "hcl",
};

const LANGUAGE_BY_FILE_NAME: Record<string, string> = {
  dockerfile: "dockerfile",
  "cmakelists.txt": "plaintext",
  ".clang-format": "yaml",
  ".clang-tidy": "yaml",
  "cargo.lock": "ini",
  "go.mod": "go",
};

/** Editor language for a file. profileLanguages (".rs" -> "rust") comes from the detected profiles. */
export function languageForPath(path: string, profileLanguages: Record<string, string> = {}): string {
  const fileName = (path.split(/[\\/]/).pop() ?? path).toLowerCase();
  const byName = LANGUAGE_BY_FILE_NAME[fileName];
  if (byName) {
    return byName;
  }
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) {
    return "plaintext";
  }
  const extension = fileName.slice(dot);
  return profileLanguages[extension] ?? LANGUAGE_BY_EXTENSION[extension.slice(1)] ?? "plaintext";
}
