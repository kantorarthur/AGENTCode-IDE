import { create } from "zustand";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { useStore } from "../store";
import { errorText } from "./api";
import { mayLoseUnsaved } from "./confirm";

/** The version of this build, from app/package.json. */
export const APP_VERSION: string = __APP_VERSION__;

/** How often a running app looks for a new version. */
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

type UpdateStatus = "idle" | "checking" | "latest" | "available" | "downloading" | "failed";

interface UpdateState {
  status: UpdateStatus;
  /** The newer version, while one is available or downloading. */
  version: string | null;
  /** Its release notes. */
  notes: string;
  /** Downloaded and total bytes (total 0 when the server does not say). */
  downloaded: number;
  total: number;
  error: string | null;
  /** "Later" hides the notice until the app starts again or a newer version comes out. */
  dismissed: string | null;
  checkedAt: number | null;
  /** Looks for a newer version. Quiet ones (at start, every few hours) do not show failures. */
  checkNow: (quiet?: boolean) => Promise<void>;
  /** Downloads and installs the new version, then starts it. */
  install: () => Promise<void>;
  dismiss: () => void;
}

// The update the last check found; kept out of the store (it is a native resource).
let pending: Update | null = null;

export const useUpdates = create<UpdateState>((set, get) => ({
  status: "idle",
  version: null,
  notes: "",
  downloaded: 0,
  total: 0,
  error: null,
  dismissed: null,
  checkedAt: null,

  checkNow: async (quiet = false) => {
    if (get().status === "checking" || get().status === "downloading") {
      return;
    }
    set({ status: "checking", error: null });
    try {
      const update = await check();
      await pending?.close().catch(() => undefined);
      pending = update;
      set(update ? { status: "available", version: update.version, notes: update.body ?? "", checkedAt: Date.now() } : { status: "latest", version: null, notes: "", checkedAt: Date.now() });
    } catch (error) {
      set({ status: quiet ? "idle" : "failed", error: quiet ? null : `Could not check for updates: ${errorText(error)}`, checkedAt: Date.now() });
    }
  },

  install: async () => {
    // Installing ends with a restart.
    if (!pending || !(await mayLoseUnsaved(useStore.getState().openFiles, "Install the update, which restarts AGENTCode, and lose them?"))) {
      return;
    }
    set({ status: "downloading", downloaded: 0, total: 0, error: null });
    try {
      await pending.downloadAndInstall((event) => {
        if (event.event === "Started") {
          set({ total: event.data.contentLength ?? 0 });
        } else if (event.event === "Progress") {
          set((state) => ({ downloaded: state.downloaded + event.data.chunkLength }));
        }
      });
      // On Windows the installer has already closed the app; elsewhere it starts again here.
      await relaunch();
    } catch (error) {
      set({ status: "failed", error: `The update did not install: ${errorText(error)}` });
    }
  },

  dismiss: () => set({ dismissed: get().version }),
}));

/** In the installed app: a first look a few seconds after start, then every few hours. */
export function startUpdateChecks(): void {
  if (!import.meta.env.PROD || !("__TAURI_INTERNALS__" in window)) {
    return;
  }
  setTimeout(() => void useUpdates.getState().checkNow(true), 5000);
  setInterval(() => void useUpdates.getState().checkNow(true), CHECK_EVERY_MS);
}
