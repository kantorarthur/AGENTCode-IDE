/** The files and folders an agent works on. An empty list is the whole project. Entries are
 *  project-relative paths with "/" separators: "src/net" for a folder, "README.md" for a file. */

/** Whether a changed file is inside the agent's files and folders. */
export function inScope(path: string, scope: string[]): boolean {
  return scope.length === 0 || scope.some((entry) => path === entry || path.startsWith(`${entry}/`));
}

/** Sorted, without duplicates and without entries already covered by a chosen folder. */
export function normalizeScope(scope: string[]): string[] {
  const clean = [...new Set(scope.map((entry) => entry.replace(/\\/g, "/").replace(/^\.?\/+|\/+$/g, "")).filter((entry) => entry !== ""))].sort();
  return clean.filter((entry) => !clean.some((other) => other !== entry && entry.startsWith(`${other}/`)));
}

export function sameScope(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((entry) => right.includes(entry));
}

/** "src/net/, README.md" — folders end with a slash. */
export function scopeLabel(scope: string[], folders: Set<string>): string {
  return scope.length === 0 ? "Whole project" : scope.map((entry) => (folders.has(entry) ? `${entry}/` : entry)).join(", ");
}

function scopeList(scope: string[], folders: Set<string>): string {
  return scope.map((entry) => `- ${folders.has(entry) ? `${entry}/ (folder, with everything in it)` : entry}`).join("\n");
}

/** What the agent's instructions say about its files and folders. */
export function scopeInstructions(scope: string[], folders: Set<string>): string {
  if (scope.length === 0) {
    return "";
  }
  return [
    "# Files you work on",
    "",
    "The user limited you to these files and folders of the project:",
    "",
    scopeList(scope, folders),
    "",
    "Create, change, move or delete files only inside them. You may read any other file for context.",
    "If the task needs a change anywhere else, do not make it: say in your answer which file needs which change.",
    "Changes outside these files and folders are undone by the IDE when you finish.",
    "",
  ].join("\n");
}

/** Told to the agent with the next message when its files and folders changed mid-conversation. */
export function scopeChangeMessage(scope: string[], folders: Set<string>): string {
  return scope.length === 0
    ? "The user lifted the limit on your files: you may now change any file in the project."
    : `The user changed the files and folders you work on. From now on change files only inside these:\n\n${scopeList(scope, folders)}`;
}

/** Folders of the project, from its file list ("src/net/a.cpp" -> "src", "src/net"). */
export function foldersOf(files: string[]): Set<string> {
  const folders = new Set<string>();
  for (const path of files) {
    const parts = path.split("/");
    for (let depth = 1; depth < parts.length; ++depth) {
      folders.add(parts.slice(0, depth).join("/"));
    }
  }
  return folders;
}
