// The project's tasks, from Backlog.md (backend: backlog.rs, which only runs Backlog.md's own
// `backlog` command). A task given to an agent becomes its prompt and moves to the second status
// ("In Progress"); when the agent's changes are accepted or merged it moves to the last one ("Done").

import { create } from "zustand";
import { api, errorText, type BacklogStatus, type BacklogTask, type PullRecord } from "./api";
import { useStore } from "../store";

/** Who does a task: one of the project's agents, or a new agent with a chosen model. */
export type Assignee = { kind: "agent"; tabId: string } | { kind: "new"; model: string };

interface TaskState {
  status: BacklogStatus | null;
  tasks: BacklogTask[];
  error: string;
  installing: boolean;
  load: () => Promise<void>;
  /** Reads the backlog's status names if nothing has yet: a decision can come before the board is opened. */
  know: () => Promise<void>;
  install: () => Promise<void>;
  setUp: () => Promise<void>;
  create: (title: string, description: string, criteria: string[], priority: string | null) => Promise<string>;
  give: (taskId: string, to: Assignee) => Promise<void>;
  /** The agent's pull request was merged: its task is done. */
  merged: (tabId: string, record: PullRecord) => Promise<void>;
  /** The agent's changes were copied into the project's files: its task is done. */
  accepted: (tabId: string, files: string[]) => Promise<void>;
  /** The agent's changes were thrown away, or the user took the task back: it waits again. */
  released: (tabId: string, note?: string) => Promise<void>;
  /** Sends the agent its task again, after a run that failed. */
  retry: (tabId: string) => Promise<void>;
  /** The agent finished without changing a file and the user says that is the task done. */
  finished: (tabId: string) => Promise<void>;
}

function statuses(state: TaskState): { todo: string; working: string; done: string } {
  const list = state.status?.statuses ?? [];
  return { todo: list[0] ?? "To Do", working: list[1] ?? "In Progress", done: list[list.length - 1] ?? "Done" };
}

/** What the agent is told: the task as it is written in the backlog. */
export function taskPrompt(task: BacklogTask): string {
  const parts = [`Task ${task.id} from the project's backlog: ${task.title}`];
  if (task.description?.trim()) {
    parts.push(task.description.trim());
  }
  const criteria = task.acceptanceCriteria ?? [];
  if (criteria.length > 0) {
    parts.push(`Acceptance criteria:\n${criteria.map((criterion) => `- ${criterion.text}`).join("\n")}`);
  }
  parts.push(`When you finish, say which of the criteria are met. Do not edit the files in backlog/: the IDE keeps the task up to date.`);
  return parts.join("\n\n");
}

/** The first line of a task's prompt without what only the agent needs: the task's title. */
export function withoutTaskId(line: string): string {
  return line.replace(/^Task \S+ from the project's backlog: /, "");
}

export const useTaskStore = create<TaskState>((set, get) => ({
  status: null,
  tasks: [],
  error: "",
  installing: false,

  load: async () => {
    const root = useStore.getState().projectRoot;
    if (!root) {
      set({ status: null, tasks: [] });
      return;
    }
    try {
      const status = await api.backlogStatus(root);
      const tasks = status.installed && status.initialized ? await api.backlogTasks(root) : [];
      if (useStore.getState().projectRoot === root) {
        set({ status, tasks, error: "" });
      }
    } catch (error) {
      set({ error: errorText(error) });
    }
  },

  know: async () => {
    if (!get().status) {
      await get().load();
    }
  },

  install: async () => {
    set({ installing: true, error: "" });
    try {
      await api.installTool("backlog");
    } catch (error) {
      set({ error: errorText(error) });
    }
    set({ installing: false });
    await get().load();
  },

  setUp: async () => {
    const root = useStore.getState().projectRoot;
    if (!root) {
      return;
    }
    try {
      const name = root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "project";
      await api.backlogInit(root, name);
      await get().load();
    } catch (error) {
      set({ error: errorText(error) });
    }
  },

  create: async (title, description, criteria, priority) => {
    const root = useStore.getState().projectRoot;
    if (!root) {
      throw new Error("Open a project first");
    }
    const id = await api.backlogCreate(root, title, description, criteria, priority);
    await get().load();
    return id;
  },

  give: async (taskId, to) => {
    const main = useStore.getState();
    const root = main.projectRoot;
    if (!root) {
      return;
    }
    set({ error: "" });
    try {
      const task = await api.backlogTask(root, taskId);
      let tabId: string | null = to.kind === "agent" ? to.tabId : null;
      if (to.kind === "new") {
        tabId = await main.deployAgent(task.id, to.model, []);
      }
      const agent = useStore.getState().tabs.find((tab) => tab.id === tabId);
      if (!tabId || !agent) {
        return;
      }
      useStore.getState().setAgentTask(tabId, task.id);
      await api.backlogUpdate(root, task.id, statuses(get()).working, { assignee: agent.name, notes: `Given to the agent ${agent.name} (${agent.model}) in AGENTCode.` });
      await useStore.getState().sendMessage(tabId, taskPrompt(task));
      await get().load();
    } catch (error) {
      set({ error: errorText(error) });
    }
  },

  merged: async (tabId, record) => {
    const main = useStore.getState();
    const taskId = main.tabs.find((tab) => tab.id === tabId)?.taskId;
    if (!main.projectRoot || !taskId) {
      return;
    }
    main.setAgentTask(tabId, null);
    await get().know();
    const done = record.outcome === "merged";
    const summary = done ? `Merged into ${record.target} (${record.commit})${record.pushed ? " and pushed" : ""} from AGENTCode.` : undefined;
    const notes = done ? undefined : `Pull request opened on GitHub${record.url ? `: ${record.url}` : ""}.`;
    try {
      await api.backlogUpdate(main.projectRoot, taskId, done ? statuses(get()).done : statuses(get()).working, { summary, notes });
    } catch (error) {
      set({ error: errorText(error) });
    }
    await get().load();
  },

  accepted: async (tabId, files) => {
    const main = useStore.getState();
    const tab = main.tabs.find((candidate) => candidate.id === tabId);
    if (!main.projectRoot || !tab?.taskId) {
      return;
    }
    const taskId = tab.taskId;
    main.setAgentTask(tabId, null);
    await get().know();
    const shown = files.length > 5 ? `${files.slice(0, 5).join(", ")} and ${files.length - 5} more` : files.join(", ");
    try {
      await api.backlogUpdate(main.projectRoot, taskId, statuses(get()).done, { summary: `Accepted into the project's files from the agent ${tab.name} in AGENTCode: ${shown}.` });
    } catch (error) {
      set({ error: errorText(error) });
    }
    await get().load();
  },

  released: async (tabId, note = "The agent's changes were thrown away in AGENTCode.") => {
    const main = useStore.getState();
    const taskId = main.tabs.find((tab) => tab.id === tabId)?.taskId;
    if (!main.projectRoot || !taskId) {
      return;
    }
    main.setAgentTask(tabId, null);
    await get().know();
    try {
      await api.backlogUpdate(main.projectRoot, taskId, statuses(get()).todo, { notes: note });
    } catch (error) {
      set({ error: errorText(error) });
    }
    await get().load();
  },

  retry: async (tabId) => {
    const main = useStore.getState();
    const taskId = main.tabs.find((tab) => tab.id === tabId)?.taskId;
    if (!main.projectRoot || !taskId) {
      return;
    }
    set({ error: "" });
    try {
      const task = await api.backlogTask(main.projectRoot, taskId);
      await useStore.getState().sendMessage(tabId, taskPrompt(task));
    } catch (error) {
      set({ error: errorText(error) });
    }
  },

  finished: async (tabId) => {
    const main = useStore.getState();
    const tab = main.tabs.find((candidate) => candidate.id === tabId);
    if (!main.projectRoot || !tab?.taskId) {
      return;
    }
    const taskId = tab.taskId;
    main.setAgentTask(tabId, null);
    await get().know();
    try {
      await api.backlogUpdate(main.projectRoot, taskId, statuses(get()).done, { summary: `Done by the agent ${tab.name} in AGENTCode, without changing a file.` });
    } catch (error) {
      set({ error: errorText(error) });
    }
    await get().load();
  },
}));

/** Tasks still to do: not finished, and not with one of the project's agents. */
export function openTasks(state: Pick<TaskState, "status" | "tasks">, takenIds: Set<string>): BacklogTask[] {
  const done = state.status?.statuses.at(-1) ?? "Done";
  return state.tasks.filter((task) => task.status !== done && !takenIds.has(task.id));
}
