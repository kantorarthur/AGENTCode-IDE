import { open } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";

const RECENT_KEY = "agentic-ide.recent-projects";
const RECENT_LIMIT = 8;

export async function chooseProject() {
  const selected = await open({ directory: true, multiple: false, title: "Open a project" });
  if (typeof selected === "string") {
    await useStore.getState().openProject(selected);
  }
}

/** Folders opened before, newest first. */
export function recentProjects(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as unknown;
    return Array.isArray(stored) ? stored.filter((path): path is string => typeof path === "string") : [];
  } catch {
    return [];
  }
}

function saveRecent(paths: string[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(paths.slice(0, RECENT_LIMIT)));
  } catch {
    // Without storage there is just no recent list.
  }
}

const samePath = (first: string, second: string) => first.replace(/[\\/]+$/, "").toLowerCase() === second.replace(/[\\/]+$/, "").toLowerCase();

export function rememberProject(path: string) {
  saveRecent([path, ...recentProjects().filter((recent) => !samePath(recent, path))]);
}

export function forgetProject(path: string) {
  saveRecent(recentProjects().filter((recent) => !samePath(recent, path)));
}
