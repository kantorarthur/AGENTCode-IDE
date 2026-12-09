import { confirm } from "@tauri-apps/plugin-dialog";

// One question at a time: a second click while it is open must not ask (and then act) twice.
let asking = false;

/** Asks a yes/no question in a native dialog and waits for the answer. Use this, never
 * window.confirm: in the app that returns a promise, which an `if` always takes for a yes. */
export async function askFirst(question: string): Promise<boolean> {
  if (asking) {
    return false;
  }
  asking = true;
  try {
    return await confirm(question, { title: "AGENTCode", kind: "warning" });
  } finally {
    asking = false;
  }
}

interface EditedFile {
  path: string;
  content: string;
  savedContent: string;
}

/** True when no file has unsaved changes, or the user agrees to lose them. */
export async function mayLoseUnsaved(files: EditedFile[], question: string): Promise<boolean> {
  const unsaved = files.filter((file) => file.content !== file.savedContent).map((file) => file.path);
  return unsaved.length === 0 || askFirst(`${unsaved.join(", ")} ${unsaved.length === 1 ? "has" : "have"} unsaved changes. ${question}`);
}
