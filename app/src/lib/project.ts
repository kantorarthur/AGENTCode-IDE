import { open } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";

export async function chooseProject() {
  const selected = await open({ directory: true, multiple: false, title: "Open a project" });
  if (typeof selected === "string") {
    await useStore.getState().openProject(selected);
  }
}
