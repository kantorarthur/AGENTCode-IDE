import sys
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()
theme = sys.argv[1] if len(sys.argv) > 1 else "dark"
fake = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__backlog = { installed: false, initialized: false };
window.__tasks = [
  { id: "TASK-7", title: "Add stop-loss orders", status: "To Do", priority: "high", assignees: [], labels: [], acceptanceCriteriaCount: 2, acceptanceCriteriaCompleted: 0, ordinal: 1000, createdAt: null,
    description: "Orders that sell when the price falls below a level.", acceptanceCriteria: [{ index: 1, text: "Tests for stop-loss pass", checked: false }, { index: 2, text: "Insert stays O(log n)", checked: false }] },
  { id: "TASK-9", title: "Benchmark insert with 1M orders", status: "In Progress", priority: "medium", assignees: ["@arthur"], labels: [], acceptanceCriteriaCount: 1, acceptanceCriteriaCompleted: 0, ordinal: 2000, createdAt: null, description: "", acceptanceCriteria: [{ index: 1, text: "A number in the README", checked: false }] },
  { id: "TASK-1", title: "Set up CMake", status: "Done", priority: null, assignees: [], labels: [], acceptanceCriteriaCount: 0, acceptanceCriteriaCompleted: 0, ordinal: 0, createdAt: null },
];
window.__updates = []; window.__created = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "backlog_status") return { installed: window.__backlog.installed, initialized: window.__backlog.initialized, statuses: window.__backlog.initialized ? ["To Do", "In Progress", "Done"] : [] };
  if (cmd === "install_tool" && args.tool === "backlog") { await new Promise((r) => setTimeout(r, 300)); window.__backlog.installed = true; return "installed"; }
  if (cmd === "backlog_init") { window.__backlog.initialized = true; window.__initName = args.name; return null; }
  if (cmd === "backlog_tasks") return window.__tasks.map(({ description, acceptanceCriteria, ...rest }) => rest);
  if (cmd === "backlog_task") return window.__tasks.find((task) => task.id === args.id);
  if (cmd === "backlog_create") {
    window.__created.push(args);
    const id = "TASK-" + (10 + window.__created.length);
    window.__tasks.push({ id, title: args.title, status: "To Do", priority: args.priority, assignees: [], labels: [], acceptanceCriteriaCount: args.criteria.filter((c) => c.trim()).length, acceptanceCriteriaCompleted: 0, ordinal: 3000, createdAt: null, description: args.description, acceptanceCriteria: [] });
    return id;
  }
  if (cmd === "backlog_update") { window.__updates.push(args); const task = window.__tasks.find((t) => t.id === args.id); task.status = args.status; if (args.assignee) task.assignees = ["@" + args.assignee]; return null; }
  if (cmd === "pull_plan") return { target: "main", branch: "agentic/" + args.tabId, remote: null, githubCli: false, identity: "A <a@b>" };
  if (cmd === "pull_history") return window.__history || [];
  if (cmd === "reviews_load") return { reviews: [], running: [] };
  if (cmd === "pull_merge") {
    const record = { tabId: args.tabId, agent: args.agent, title: args.title, branch: "agentic/" + args.tabId, target: "main", outcome: "merged", commit: "9f3c2aa", pushed: false, url: null, files: [], at: Date.now() };
    window.__history = [record]; window.__changesByTab[args.tabId] = [];
    return { record, pushError: null };
  }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080}, color_scheme=theme)
    errors = []; page.on("pageerror", lambda e: errors.append(str(e) + " :: " + (e.stack or "")[:600]))
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(fake)
    page.add_init_script("window.__TAURI_EVENT_PLUGIN_INTERNALS__ = window.__TAURI_EVENT_PLUGIN_INTERNALS__ || { unregisterListener() {} };")
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(2000)
    page.locator("header").get_by_role("button", name="Tasks and pull requests").click(); page.wait_for_timeout(700)
    todo = page.get_by_role("region", name="To do")
    check("five columns, To do first", page.evaluate("[...document.querySelectorAll('main[aria-label=\"Tasks and pull requests\"] section > h2')].map(h => h.firstChild.textContent.trim())") == ["To do", "Agent working", "Waiting for review", "Reviewed", "Merged"])
    check("without Backlog.md: what it is and Install", "Tasks come from Backlog.md" in todo.inner_text() and todo.get_by_role("button", name="Install Backlog.md").count() == 1)
    todo.get_by_role("button", name="Install Backlog.md").click(); page.wait_for_timeout(100)
    check("installing shown", "installing backlog.md" in todo.inner_text().lower())
    page.wait_for_timeout(700)
    check("installed: set up offered", todo.get_by_role("button", name="Set up Backlog.md here").count() == 1)
    todo.get_by_role("button", name="Set up Backlog.md here").click(); page.wait_for_timeout(600)
    check("set up with the project's name", page.evaluate("window.__initName") == "ORDER_BOOK")
    text = todo.inner_text()
    check("tasks listed, done ones left out", "Add stop-loss orders" in text and "Benchmark insert with 1M orders" in text and "Set up CMake" not in text)
    check("status, priority and criteria shown", "In Progress" in text and "high" in text and "2 acceptance criteria" in text and "@arthur" in text)
    page.screenshot(path=f"{SHOTS}/tasks_board_{theme}.png")

    # A new task.
    todo.get_by_role("button", name="+ New task").click(); page.wait_for_timeout(200)
    dialog = page.get_by_role("dialog", name="New task")
    dialog.get_by_label("Title").fill("Cancel an order by id")
    dialog.get_by_label("What it is about").fill("Remove a resting order.")
    dialog.get_by_label("How you will know it is done (one per line)").fill("cancel() returns true\n\nThe order is gone from depth()")
    dialog.get_by_label("Priority").select_option("high")
    page.screenshot(path=f"{SHOTS}/tasks_new_{theme}.png")
    dialog.get_by_role("button", name="Add task").click(); page.wait_for_timeout(500)
    created = page.evaluate("window.__created[0]")
    check("created through Backlog.md", created["title"] == "Cancel an order by id" and created["description"] == "Remove a resting order." and created["priority"] == "high" and "cancel() returns true" in created["criteria"])
    check("new task on the board", todo.get_by_role("article", name="Cancel an order by id").count() == 1)

    # Give TASK-7 to a new agent: it is deployed, gets the task as its message, the task moves on.
    todo.get_by_role("article", name="Add stop-loss orders").get_by_role("button", name="Give to agent").click(); page.wait_for_timeout(200)
    menu = page.get_by_role("menu")
    check("existing agents and new ones offered", "Optimizer" in menu.inner_text() and "A NEW AGENT NAMED TASK-7" in menu.inner_text().upper())
    menu.get_by_role("menuitem", name="Sonnet 5.5 API key").click(); page.wait_for_timeout(700)
    starts = page.evaluate("window.__starts")
    prompt = starts[-1]["prompt"]
    check("the task is the agent's message", "Task TASK-7 from the project's backlog: Add stop-loss orders" in prompt and "Orders that sell when the price falls" in prompt and "- Tests for stop-loss pass" in prompt and "Do not edit the files in backlog/" in prompt)
    update = page.evaluate("window.__updates[0]")
    check("task moved to In Progress, given to the agent", update["id"] == "TASK-7" and update["status"] == "In Progress" and update["assignee"] == "TASK-7")
    working = page.get_by_role("region", name="Agent working")
    check("task left To do, agent working on it with its id", todo.get_by_role("article", name="Add stop-loss orders").count() == 0 and "TASK-7" in working.inner_text())
    page.wait_for_timeout(1500)  # the mock agent finishes with changes

    # Its pull request carries the task; merging it finishes the task.
    waiting = page.get_by_role("region", name="Waiting for review")
    card = waiting.get_by_role("button", name="Add stop-loss orders", exact=True)
    check("pull request titled by the task, with its id", card.count() == 1 and "TASK-7" in card.inner_text())
    card.click(); page.wait_for_timeout(400)
    page.get_by_role("main", name="Tasks and pull requests").get_by_role("button", name="Merge into main").click(); page.wait_for_timeout(200)
    page.get_by_role("dialog").get_by_role("button", name="Merge", exact=True).click(); page.wait_for_timeout(800)
    done = page.evaluate("window.__updates.at(-1)")
    check("merging marks the task Done with where it went", done["id"] == "TASK-7" and done["status"] == "Done" and "Merged into main (9f3c2aa)" in done["summary"])
    check("no page errors", not errors)
    for error in errors: print(error)
    b.close()
print(f"{sum(checks)}/{len(checks)} passed")
