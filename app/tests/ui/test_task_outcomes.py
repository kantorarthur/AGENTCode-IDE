import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()

# A backlog with two tasks, and agents that either cannot start (the model server is down) or
# finish without changing a file, or (window.__changesNext) change one.
fake = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__tasks = [
  { id: "TASK-3", title: "Run the tests", status: "To Do", priority: "medium", assignees: [], labels: [], acceptanceCriteriaCount: 0, acceptanceCriteriaCompleted: 0, ordinal: 1000, createdAt: null, description: "", acceptanceCriteria: [] },
  { id: "TASK-4", title: "Add stop-loss orders", status: "To Do", priority: "high", assignees: [], labels: [], acceptanceCriteriaCount: 0, acceptanceCriteriaCompleted: 0, ordinal: 1500, createdAt: null, description: "", acceptanceCriteria: [] },
];
window.__updates = [];
window.__changesByTab = {};
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "backlog_status") return { installed: true, initialized: true, statuses: ["To Do", "In Progress", "Done"] };
  if (cmd === "backlog_tasks") return window.__tasks.map(({ description, acceptanceCriteria, ...rest }) => rest);
  if (cmd === "backlog_task") return window.__tasks.find((task) => task.id === args.id);
  if (cmd === "backlog_update") { window.__updates.push(args); const task = window.__tasks.find((t) => t.id === args.id); task.status = args.status; if (args.assignee) task.assignees = ["@" + args.assignee]; return null; }
  if (cmd === "pull_plan") return { target: "main", branch: "agentic/" + args.tabId, remote: null, githubCli: false, identity: "A <a@b>" };
  if (cmd === "pull_history") return [];
  if (cmd === "reviews_load") return { reviews: [], running: [] };
  if (cmd === "start_agent") {
    (window.__starts = window.__starts || []).push(args.args);
    if (window.__serverDown) throw "Cannot reach the model server at http://localhost:11434/v1. Start Ollama or LM Studio, then try again.";
    const tabId = args.args.tabId;
    setTimeout(() => {
      if (window.__changesNext) window.__changesByTab[tabId] = [{ path: "src/order_book.cpp", status: "modified", original: "a\n", modified: "b\n", too_large: false }];
      window.__emit("agent-event", { tabId, kind: "message", payload: { type: "result", subtype: "success", is_error: false, num_turns: 3, total_cost_usd: 0.02, usage: { input_tokens: 500, output_tokens: 200 },
        result: "I ran ctest: all 48 tests pass. Nothing needed changing." } });
    }, 400);
    return { worktree: "/tmp/lspdemo/.agentic_ide/worktrees/" + tabId };
  }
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
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1200)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    board_button = page.locator("header button[title^='Tasks and pull requests'], header button[title='Back to the editor']")
    board_button.click(); page.wait_for_timeout(700)
    todo = page.get_by_role("region", name="To do")
    waiting = page.get_by_role("region", name="Waiting for review")

    def give(title, menu_item="Sonnet 5.5"):
        todo.get_by_role("article", name=title).get_by_role("button", name="Give to agent").click(); page.wait_for_timeout(200)
        page.get_by_role("menu").get_by_role("menuitem", name=menu_item).first.click(); page.wait_for_timeout(1200)

    # 1. The model server is down: the task stays, red, with the error.
    page.evaluate("window.__serverDown = true")
    give("Add stop-loss orders")
    card = waiting.get_by_role("article", name="Add stop-loss orders")
    check("failed task stays on the board", card.count() == 1 and todo.get_by_role("article", name="Add stop-loss orders").count() == 0)
    check("it says it failed, with the error", "The agent failed" in card.inner_text() and "Cannot reach the model server" in card.inner_text())
    check("it is red", "signal" in (card.get_attribute("class") or ""))
    check("the top bar counts it as a problem", board_button.get_by_label("1 waiting, 1 with problems").count() == 1)
    page.screenshot(path=f"{SHOTS}/task_failed.png")

    # Try again, still down: still there. Then the server is up: it works.
    card.get_by_role("button", name="Try again").click(); page.wait_for_timeout(800)
    check("try again sends the task again", len(page.evaluate("window.__starts")) == 2 and "Add stop-loss orders" in page.evaluate("window.__starts.at(-1).prompt") and card.count() == 1)
    page.evaluate("window.__serverDown = false; window.__changesNext = true")
    card.get_by_role("button", name="Try again").click(); page.wait_for_timeout(1600)
    pull = waiting.get_by_role("button", name="Add stop-loss orders", exact=True)
    check("once it works, its pull request waits for review", pull.count() == 1 and card.count() == 0)
    check("no failed line on it any more", "Last run failed" not in pull.inner_text())

    # 2. A task done without changing a file stays, with what the agent said.
    page.evaluate("window.__changesNext = false")
    give("Run the tests")
    done = waiting.get_by_role("article", name="Run the tests")
    check("task without changes stays on the board", done.count() == 1 and todo.get_by_role("article", name="Run the tests").count() == 0)
    check("it says so, with the agent's answer", "Finished without changing a file" in done.inner_text() and "all 48 tests pass" in done.inner_text())
    check("not red", "signal-line/55" not in (done.get_attribute("class") or ""))
    page.screenshot(path=f"{SHOTS}/task_no_changes.png")

    # Back to To do, then given again and marked done.
    done.get_by_role("button", name="Back to To do").click(); page.wait_for_timeout(600)
    check("back to To do", todo.get_by_role("article", name="Run the tests").count() == 1 and done.count() == 0 and page.evaluate("window.__updates.at(-1).status") == "To Do")
    check("the backlog says why", "finished without changing a file" in page.evaluate("window.__updates.at(-1).notes"))
    give("Run the tests")
    done.get_by_role("button", name="Mark done").click(); page.wait_for_timeout(600)
    check("mark done: Done in the backlog, card gone", page.evaluate("window.__updates.at(-1).status") == "Done" and done.count() == 0 and todo.get_by_role("article", name="Run the tests").count() == 0)

    # Open chat leaves the board and shows the agent's chat.
    page.evaluate("window.__serverDown = true")
    page.evaluate("window.__tasks.push({ id: 'TASK-5', title: 'Cancel by id', status: 'To Do', priority: null, assignees: [], labels: [], acceptanceCriteriaCount: 0, acceptanceCriteriaCompleted: 0, ordinal: 3000, createdAt: null, description: '', acceptanceCriteria: [] })")
    board_button.click(); page.wait_for_timeout(300); board_button.click(); page.wait_for_timeout(700)
    # The agent that did TASK-3 is free again: it gets this task, and its card has this task's title.
    give("Cancel by id", menu_item="TASK-3")
    failed = waiting.get_by_role("article", name="Cancel by id")
    check("an agent reused for a new task shows the new task", failed.count() == 1 and "Run the tests" not in failed.inner_text() and "TASK-5" in failed.inner_text())
    failed.get_by_role("button", name="Open chat").click(); page.wait_for_timeout(600)
    check("open chat shows the agent's chat", page.get_by_label("Message to TASK-3").count() == 1 and page.get_by_text("Cannot reach the model server").count() >= 1)

    check("no page errors", not errors)
    if errors:
        print(errors)
    print(sum(checks), "of", len(checks))
    b.close()
