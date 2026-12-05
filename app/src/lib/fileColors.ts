// One colour per editor language, used to mark files in the explorer. Red is left out on purpose:
// in this app red means "changed by an agent" or "needs attention".

import type { Theme } from "./theme";

interface LanguageColor {
  name: string;
  light: string; // on the paper theme
  dark: string; // on the graphite theme
}

const COLORS: Record<string, LanguageColor> = {
  cpp: { name: "C++", light: "#4A4FC4", dark: "#9C9FF7" },
  c: { name: "C", light: "#5D6B8A", dark: "#A6B3CF" },
  "objective-c": { name: "Objective-C", light: "#5D6B8A", dark: "#A6B3CF" },
  rust: { name: "Rust", light: "#B85419", dark: "#F28C50" },
  python: { name: "Python", light: "#9C7C00", dark: "#E2C14F" },
  typescript: { name: "TypeScript", light: "#1F78B4", dark: "#64B5F0" },
  javascript: { name: "JavaScript", light: "#C07A00", dark: "#F5B24A" },
  go: { name: "Go", light: "#00838F", dark: "#4DD0DA" },
  java: { name: "Java", light: "#8B5A2B", dark: "#D19A66" },
  kotlin: { name: "Kotlin", light: "#5E35B1", dark: "#A98BEB" },
  scala: { name: "Scala", light: "#8B5A2B", dark: "#D19A66" },
  csharp: { name: "C#", light: "#2E7D32", dark: "#74C77A" },
  fsharp: { name: "F#", light: "#2E7D32", dark: "#74C77A" },
  swift: { name: "Swift", light: "#C07A00", dark: "#F5B24A" },
  dart: { name: "Dart", light: "#00838F", dark: "#4DD0DA" },
  ruby: { name: "Ruby", light: "#9C2C5A", dark: "#E07DA6" },
  php: { name: "PHP", light: "#5E35B1", dark: "#A98BEB" },
  lua: { name: "Lua", light: "#283593", dark: "#8C9EFF" },
  html: { name: "HTML", light: "#B5487A", dark: "#EE8DB8" },
  css: { name: "CSS", light: "#7B4FB5", dark: "#BB9AF0" },
  scss: { name: "SCSS", light: "#7B4FB5", dark: "#BB9AF0" },
  less: { name: "Less", light: "#7B4FB5", dark: "#BB9AF0" },
  json: { name: "JSON", light: "#6B6B3A", dark: "#B5B57A" },
  yaml: { name: "YAML", light: "#4F7A73", dark: "#8EC2B9" },
  ini: { name: "Config", light: "#4F7A73", dark: "#8EC2B9" },
  xml: { name: "XML", light: "#6B6B3A", dark: "#B5B57A" },
  markdown: { name: "Markdown", light: "#6E6A63", dark: "#A8A39A" },
  mdx: { name: "MDX", light: "#6E6A63", dark: "#A8A39A" },
  shell: { name: "Shell", light: "#4E7D3A", dark: "#94C77F" },
  powershell: { name: "PowerShell", light: "#4E7D3A", dark: "#94C77F" },
  bat: { name: "Batch", light: "#4E7D3A", dark: "#94C77F" },
  sql: { name: "SQL", light: "#00695C", dark: "#5FCFBF" },
  dockerfile: { name: "Dockerfile", light: "#1F78B4", dark: "#64B5F0" },
  systemverilog: { name: "Verilog", light: "#7A6A00", dark: "#D6C65A" },
  mips: { name: "Assembly", light: "#5D6B8A", dark: "#A6B3CF" },
  cmake: { name: "CMake", light: "#5D6B8A", dark: "#A6B3CF" },
  make: { name: "Makefile", light: "#5D6B8A", dark: "#A6B3CF" },
};

/** Build files Monaco has no language for, but that belong to a language's toolchain. */
export function colorLanguageForPath(path: string, editorLanguage: string): string {
  const fileName = (path.split("/").pop() ?? path).toLowerCase();
  if (fileName === "cmakelists.txt" || fileName.endsWith(".cmake")) {
    return "cmake";
  }
  if (fileName === "makefile" || fileName.endsWith(".mk")) {
    return "make";
  }
  return editorLanguage;
}

/** Languages whose files are the project's code: the explorer draws them as boxes; config, data
 * and docs (JSON, YAML, Markdown, CMake, scripts…) stay plain rows so the code stands out. */
const SOURCE_LANGUAGES = new Set([
  "cpp", "c", "objective-c", "rust", "python", "typescript", "javascript", "go", "java", "kotlin", "scala", "csharp", "fsharp",
  "swift", "dart", "ruby", "php", "lua", "html", "css", "scss", "less", "systemverilog", "mips",
]);

export function isSourceLanguage(language: string): boolean {
  return SOURCE_LANGUAGES.has(language);
}

/** Colour and display name for an editor language, or null for plain text and unknown files. */
export function languageColor(language: string, theme: Theme): { name: string; color: string } | null {
  const entry = COLORS[language];
  if (!entry) {
    return null;
  }
  return { name: entry.name, color: theme === "dark" ? entry.dark : entry.light };
}
