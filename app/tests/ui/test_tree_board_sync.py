"""What is decided in one place shows in the others: the agent tree, Tasks and pull requests, the chat."""
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()

# A backlog with its own status names, agents that change one file (or none, window.__noChanges), and
# a history kept the way the backend keeps it.
fake = r"""
const original = window.__TAURI_INTERNALS__.invoke;
const task = (id, title) => ({ id, title, status: "Backlog", priority: null, assignees: [], labels: [], acceptanceCriteriaCount: 0, acceptanceCriteriaCompleted: 0, ordinal: 1000, createdAt: null, description: "", acceptanceCriteria: [] });
window.__tasks = [task("TASK-1", "Sort the book"), task("TASK-2", "Reject bad prices"), task("TASK-3", "Run the tests"), task("TASK-4", "Rename depth"), task("TASK-5", "Count levels"), task("TASK-6", "Cancel by id")];
const agent = (n) => ({ id: "agent-" + n, name: "Agent " + n, provider: "anthropic", model: "claude-sonnet-5-5", skills: [], sessionId: "s-" + n, threadId: null, started: true, costUsd: null, taskId: "TASK-" + n,
  messages: [{ role: "user", text: `Task TASK-${n} from the project's backlog: ${window.__tasks[n - 1].title}`, at: Date.now() - 60000 }, { role: "agent", text: "I am done.", at: Date.now() - 30000, costUsd: null, failed: false }] });
window.__agents = [1, 2, 3, 4, 5, 6].map(agent);
const file = (n) => [{ path: `src/file${n}.cpp`, status: "modified", original: "a", modified: "b", too_large: false }];
window.__changesByTab = { "agent-1": file(1), "agent-2": file(2), "agent-3": [], "agent-4": file(4), "agent-5": file(5), "agent-6": file(6) };
window.__history = []; window.__updates = []; window.__merges = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  const record = (outcome, more) => ({ tabId: args.tabId, agent: args.agent, title: args.title, branch: "agentic/" + args.tabId, target: "main", outcome, commit: "", pushed: false, url: null, files: (window.__changesByTab[args.tabId] || []).map((change) => change.path), at: Date.now(), uncommitted: false, ...more });
  switch (cmd) {
    case "backlog_status": window.__statusReads = (window.__statusReads || 0) + 1; return { installed: true, initialized: true, statuses: ["Backlog", "Doing", "Shipped"] };
    case "backlog_tasks": return window.__tasks.map(({ description, acceptanceCriteria, ...rest }) => rest);
    case "backlog_task": return window.__tasks.find((task) => task.id === args.id);
    case "backlog_update": window.__updates.push(args); window.__tasks.find((task) => task.id === args.id).status = args.status; return null;
    case "pull_plan": return { target: "main", branch: "agentic/" + args.tabId, remote: "git@github.com:arthur/book.git", githubCli: false, identity: "Arthur <a@b.c>" };
    case "pull_history": return window.__history.map((entry) => ({ ...entry }));
    case "reviews_load": return { reviews: [], running: [] };
    case "reset_agent_changes": window.__changesByTab[args.tabId] = []; return null;
    case "accept_agent": {
      if (window.__conflicts && !args.force) return { applied: [], conflicts: window.__conflicts };
      const kept = record("accepted", { uncommitted: true });
      window.__history.unshift(kept); window.__changesByTab[args.tabId] = [];
      return { applied: kept.files, conflicts: [] };
    }
    case "pull_merge": {
      if (window.__mergeFails) throw "You have changes of your own to src/file2.cpp that are not committed";
      window.__merges.push(args);
      const merged = record("merged", { commit: "9f3c2aa", pushed: args.push });
      const earlier = window.__history.filter((entry) => entry.tabId === args.tabId && entry.outcome === "accepted");
      earlier.forEach((entry) => Object.assign(entry, { outcome: "merged", commit: "9f3c2aa", uncommitted: false }));
      if (merged.files.length > 0 || earlier.length === 0) window.__history.unshift(merged);
      window.__changesByTab[args.tabId] = [];
      return { record: merged, pushError: null };
    }
  }
  return original(cmd, args);
};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
"""
checks = []
def check(name, ok): checks.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080}, color_scheme="dark")
    errors = []; page.on("pageerror", lambda e: errors.append(str(e))); page.on("dialog", lambda d: d.accept())
    page.add_init_script(mock); page.add_init_script(fake)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    tree = lambda: (page.locator("header button[title^='Agent tree']").click(), page.wait_for_timeout(600))
    board = lambda: (page.locator("header button[title^='Tasks and pull requests']").click(), page.wait_for_timeout(600))
    column = lambda name: page.get_by_role("main", name="Tasks and pull requests").get_by_role("region", name=name)
    card = lambda n: page.locator(f'[data-card="agent-{n}"]')
    updates = lambda: page.evaluate("window.__updates")
    dialog = page.get_by_role("dialog")

    # Accept in the tree.
    tree()
    check("a card shows its task", "TASK-1" in card(1).inner_text())
    card(1).get_by_role("button", name="Accept", exact=True).click(); page.wait_for_timeout(600)
    check("Accept finishes the task, with the backlog's own word for it", [(u["id"], u["status"]) for u in updates()] == [("TASK-1", "Shipped")] and "src/file1.cpp" in updates()[0]["summary"])
    check("the card says it is not committed, and offers to merge", "1 accepted file is not committed yet" in card(1).inner_text() and card(1).get_by_role("button", name="Merge into main").count() == 1 and "TASK-1" not in card(1).inner_text())
    page.screenshot(path=f"{SHOTS}/tree_accepted.png")
    board()
    done = column("Done").get_by_role("article", name="Sort the book")
    check("the board has it under Done", done.count() == 1 and "accepted into your files" in done.inner_text() and "Not committed yet" in done.inner_text())
    check("and nowhere else", "Sort the book" not in column("Waiting for review").inner_text() and "Sort the book" not in column("To do").inner_text())
    page.screenshot(path=f"{SHOTS}/board_accepted.png")

    # Merge what was accepted, from the board; the tree knows.
    done.get_by_role("button", name="Merge into main").click(); page.wait_for_timeout(400)
    check("merging says the accepted copies go in", "What you accepted from Agent 1" in dialog.inner_text() and dialog.get_by_label("Commit message").input_value() == "Sort the book")
    dialog.get_by_role("button", name="Merge", exact=True).click(); page.wait_for_timeout(600)
    check("the same card is merged now", done.count() == 1 and "merged into main" in done.inner_text() and "Not committed" not in done.inner_text())
    tree()
    check("the tree no longer offers it", "not committed" not in card(1).inner_text())

    # Merge in the tree.
    page.evaluate("window.__mergeFails = true")
    card(2).get_by_role("button", name="Merge", exact=True).click(); page.wait_for_timeout(400)
    check("Merge asks first, and shows what will run", "git merge --no-ff agentic/agent-2" in dialog.inner_text() and dialog.get_by_role("radio").count() == 3 and page.evaluate("window.__merges.length") == 1)
    title = dialog.get_by_label("Commit message"); title.fill(""); title.press_sequentially("Reject 0-10 + bad prices")
    check("keys typed there do not move the tree", title.input_value() == "Reject 0-10 + bad prices" and page.get_by_title("Back to 100%").inner_text() != "" )
    page.screenshot(path=f"{SHOTS}/tree_merge.png")
    dialog.get_by_role("button", name="Merge", exact=True).click(); page.wait_for_timeout(400)
    check("git's reason stays in the dialog", "that are not committed" in dialog.get_by_role("alert").inner_text() and "To accept" in card(2).inner_text())
    page.evaluate("window.__mergeFails = false")
    dialog.get_by_text("push main to origin").click(); dialog.get_by_role("button", name="Merge and push").click(); page.wait_for_timeout(700)
    merge = page.evaluate("window.__merges.at(-1)")
    check("merged and pushed", merge["title"] == "Reject 0-10 + bad prices" and merge["push"] is True and dialog.count() == 0 and "To accept" not in card(2).inner_text())
    check("its task is finished", (updates()[-1]["id"], updates()[-1]["status"]) == ("TASK-2", "Shipped") and "Merged into main (9f3c2aa) and pushed" in updates()[-1]["summary"])

    # A task without changes, and changes thrown away.
    check("a task without changes waits for a decision", "No changes" in card(3).inner_text() and "I am done." in card(3).inner_text())
    card(3).get_by_role("button", name="Mark done").click(); page.wait_for_timeout(400)
    check("Mark done", (updates()[-1]["id"], updates()[-1]["status"]) == ("TASK-3", "Shipped") and "No changes" not in card(3).inner_text())
    card(4).click(position={"x": 120, "y": 14}); page.wait_for_timeout(300)
    page.get_by_role("complementary").get_by_role("button", name="Discard").click(); page.wait_for_timeout(500)
    check("Discard gives the task back", (updates()[-1]["id"], updates()[-1]["status"]) == ("TASK-4", "Backlog"))
    board()
    check("the board agrees", "Rename depth" in column("To do").inner_text() and "Reject 0-10 + bad prices" in column("Done").inner_text() and "Run the tests" not in column("Waiting for review").inner_text())

    # Accept on the board: the tree knows.
    page.evaluate("window.__conflicts = ['src/file5.cpp']")
    column("Waiting for review").get_by_role("button", name="Count levels", exact=True).click(); page.wait_for_timeout(400)
    page.get_by_role("button", name="Accept", exact=True).click(); page.wait_for_timeout(300)
    check("the board can accept too, and asks about conflicts", "You changed these files since the agent started" in page.get_by_role("alert").first.inner_text())
    page.get_by_role("button", name="Overwrite").click(); page.wait_for_timeout(500)
    page.evaluate("window.__conflicts = null")
    check("accepted there", (updates()[-1]["id"], updates()[-1]["status"]) == ("TASK-5", "Shipped"))
    tree()
    check("the tree agrees", "1 accepted file is not committed yet" in card(5).inner_text())

    # Accept in the chat: both know.
    card(6).dblclick(position={"x": 120, "y": 14}); page.wait_for_timeout(500)
    page.get_by_role("button", name="Accept diff").click(); page.wait_for_timeout(600)
    check("accepting in the chat finishes the task", (updates()[-1]["id"], updates()[-1]["status"]) == ("TASK-6", "Shipped"))
    board()
    check("and the board has it", "Cancel by id" in column("Done").inner_text() and "Finished without changing a file" not in column("Waiting for review").inner_text())
    # Committed in a terminal meanwhile.
    page.evaluate("window.__history.forEach((entry) => { entry.uncommitted = false; }); window.dispatchEvent(new Event('focus'))"); page.wait_for_timeout(400)
    check("what the user committed is not offered to merge", "Not committed yet" not in column("Done").inner_text())
    check("no page errors", not errors)
    b.close()
print(errors, sum(checks), "of", len(checks))
