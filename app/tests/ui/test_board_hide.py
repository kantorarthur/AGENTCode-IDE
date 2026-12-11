import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()

# Two backlog tasks, three merged pull requests, and an agent whose model server is down.
fake = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__tasks = [
  { id: "TASK-3", title: "Run the tests", status: "To Do", priority: "medium", assignees: [], labels: [], acceptanceCriteriaCount: 0, acceptanceCriteriaCompleted: 0, ordinal: 1000, createdAt: null },
  { id: "TASK-4", title: "Add stop-loss orders", status: "To Do", priority: "high", assignees: [], labels: [], acceptanceCriteriaCount: 0, acceptanceCriteriaCompleted: 0, ordinal: 1500, createdAt: null },
];
window.__updates = [];
const merged = (title, at) => ({ tabId: "old-" + at, agent: "Agent 1", title, branch: "agentic/old-" + at, target: "main", outcome: "merged", commit: "abc" + at, pushed: true, url: null, files: ["a.cpp"], at });
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "backlog_status") return { installed: true, initialized: true, statuses: ["To Do", "In Progress", "Done"] };
  if (cmd === "backlog_tasks") return window.__tasks;
  if (cmd === "backlog_task") return { ...window.__tasks.find((task) => task.id === args.id), description: "", acceptanceCriteria: [] };
  if (cmd === "backlog_update") { window.__updates.push(args); const task = window.__tasks.find((t) => t.id === args.id); task.status = args.status; return null; }
  if (cmd === "pull_history") return [merged("write quicksort", 3000), merged("hey", 2000), merged("ceva", 1000)];
  if (cmd === "reviews_load") return { reviews: [], running: [] };
  if (cmd === "start_agent") throw "Cannot reach the model server at http://localhost:11434/v1. Start Ollama or LM Studio, then try again.";
  return original(cmd, args);
};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = window.__TAURI_EVENT_PLUGIN_INTERNALS__ || { unregisterListener() {} };
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(fake)

    def open_board():
        page.goto("http://localhost:4173/"); page.wait_for_timeout(1200)
        page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
        page.locator("header button[title^='Tasks and pull requests'], header button[title='Back to the editor']").click(); page.wait_for_timeout(700)

    open_board()
    board_button = page.locator("header button[title='Back to the editor']")
    todo = page.get_by_role("region", name="To do")
    waiting = page.get_by_role("region", name="Waiting for review")
    merged = page.get_by_role("region", name="Merged")

    # To do: hide a task. It leaves the board only, not the backlog.
    todo.get_by_role("article", name="Run the tests").hover()
    todo.get_by_role("button", name="Hide Run the tests").click(); page.wait_for_timeout(200)
    check("hidden task leaves the column", todo.get_by_role("article", name="Run the tests").count() == 0 and todo.get_by_role("article", name="Add stop-loss orders").count() == 1)
    check("the count leaves it out", todo.locator("h2 span").first.inner_text() == "1")
    check("the backlog is not touched", page.evaluate("window.__updates.length") == 0)
    show = todo.get_by_role("button", name="Show 1 hidden")
    check("the column says one is hidden", show.count() == 1)
    show.click(); page.wait_for_timeout(200)
    faded = todo.get_by_role("article", name="Run the tests")
    check("shown faded, with Show", faded.count() == 1 and todo.get_by_role("button", name="Show Run the tests on the board").count() == 1 and todo.get_by_role("button", name="Hide again").count() == 1)
    page.screenshot(path=f"{SHOTS}/board_hidden_shown.png")
    todo.get_by_role("button", name="Show Run the tests on the board").click(); page.wait_for_timeout(200)
    check("Show puts it back", todo.get_by_role("article", name="Run the tests").count() == 1 and todo.get_by_role("button", name="Hide Run the tests").count() == 1 and todo.get_by_role("button", name="Hide again").count() == 0)

    # Merged: one card, then all of them.
    merged.get_by_role("article", name="hey").hover()
    merged.get_by_role("button", name="Hide hey").click(); page.wait_for_timeout(200)
    check("a merged card can be hidden", merged.get_by_role("article").count() == 2 and merged.get_by_role("button", name="Show 1 hidden").count() == 1)
    merged.get_by_role("button", name="Hide all").click(); page.wait_for_timeout(200)
    check("Hide all empties the column", merged.get_by_role("article").count() == 0 and "All 3 cards here are hidden." in merged.inner_text() and merged.get_by_role("button", name="Show 3 hidden").count() == 1)

    # A failed task: hiding it takes it out of the top bar's count too.
    todo.get_by_role("article", name="Add stop-loss orders").get_by_role("button", name="Give to agent").click(); page.wait_for_timeout(200)
    page.get_by_role("menu").get_by_role("menuitem", name="Sonnet 5.5").first.click(); page.wait_for_timeout(1200)
    check("the failed task waits, counted", waiting.get_by_role("article", name="Add stop-loss orders").count() == 1 and board_button.get_by_label("1 waiting, 1 with problems").count() == 1)
    waiting.get_by_role("article", name="Add stop-loss orders").hover()
    waiting.get_by_role("button", name="Hide Add stop-loss orders").click(); page.wait_for_timeout(200)
    check("hidden, and no longer counted", waiting.get_by_role("article").count() == 0 and board_button.get_by_label("1 waiting, 1 with problems").count() == 0)
    check("the task stays In Progress", page.evaluate("window.__tasks.find((t) => t.id === 'TASK-4').status") == "In Progress")
    page.screenshot(path=f"{SHOTS}/board_hidden.png")

    # Hidden cards stay hidden after the app restarts.
    open_board()
    merged = page.get_by_role("region", name="Merged")
    waiting = page.get_by_role("region", name="Waiting for review")
    check("still hidden after a restart", merged.get_by_role("article").count() == 0 and merged.get_by_role("button", name="Show 3 hidden").count() == 1)
    check("no page errors", not errors)
    if errors: print(errors)
    print(sum(checks), "of", len(checks))
    b.close()
