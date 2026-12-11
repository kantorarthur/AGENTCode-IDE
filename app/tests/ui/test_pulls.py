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
window.__history = [{ tabId: "old-1", agent: "Optimizer", title: "Price levels as a sorted map", branch: "agentic/old-1", target: "main", outcome: "merged", commit: "4be91c0", pushed: true, url: null, files: ["src/order_book.cpp"], at: Date.now() - 86400000 }];
window.__calls = []; window.__opened = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "pull_plan") return { target: "main", branch: "agentic/" + args.tabId, remote: window.__noRemote ? null : "git@github.com:arthur/order-book.git", githubCli: false, identity: "Arthur Kantor <arthur@example.com>" };
  if (cmd === "pull_history") return window.__history;
  if (cmd === "pull_merge") {
    window.__calls.push(["merge", args]);
    if (window.__mergeFails) throw "The merge was stopped: these files were also changed on main and git cannot combine them: src/main.cpp. Nothing was changed.";
    const record = { tabId: args.tabId, agent: args.agent, title: args.title, branch: "agentic/" + args.tabId, target: "main", outcome: "merged", commit: "9f3c2aa", pushed: args.push, url: null, files: ["src/matching.cpp"], at: Date.now() };
    window.__history = [record, ...window.__history];
    window.__changesByTab[args.tabId] = [];
    return { record, pushError: null };
  }
  if (cmd === "pull_github") {
    window.__calls.push(["github", args]);
    const record = { tabId: args.tabId, agent: args.agent, title: args.title, branch: "agentic/" + args.tabId, target: "main", outcome: "github", commit: "77aa001", pushed: true, url: "https://github.com/arthur/order-book/compare/main...agentic/" + args.tabId + "?expand=1", files: [], at: Date.now() };
    window.__history = [record, ...window.__history];
    window.__changesByTab[args.tabId] = [];
    return record;
  }
  if (cmd === "open_github_page") { window.__opened.push(args.url); return null; }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080}, color_scheme=theme)
    errors = []; page.on("pageerror", lambda e: errors.append(str(e) + " :: " + (e.stack or "")[:600]))
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(fake)
    # The mock has no event plugin: listeners removed when the editor unmounts need this.
    page.add_init_script("window.__TAURI_EVENT_PLUGIN_INTERNALS__ = window.__TAURI_EVENT_PLUGIN_INTERNALS__ || { unregisterListener() {} };")
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(2000)
    header = page.locator("header")
    button = header.get_by_role("button", name="Tasks and pull requests")
    check("button in the title bar with the waiting count", button.count() == 1 and "4" in button.inner_text())
    button.click(); page.wait_for_timeout(500)
    screen = page.get_by_role("main", name="Tasks and pull requests")
    check("the screen replaces the editor and panels", screen.count() == 1 and page.get_by_role("navigation", name="Tools").count() == 1)
    waiting = page.get_by_role("region", name="Waiting for review")
    merged = page.get_by_role("region", name="Merged")
    text = waiting.inner_text()
    check("waiting pull requests listed with their agent", "Check the matching engine for races and missed fills." in text and "Changes by Optimizer" in text and "Reviewer" in text)
    check("files and lines counted", "3 files · +4 −1" in text.replace("\n", " ") or "3 files" in text)
    check("merged history shown", "Price levels as a sorted map" in merged.inner_text() and "merged into main · pushed" in merged.inner_text())
    check("agents without changes are not listed", "Docs" not in text)
    page.screenshot(path=f"{SHOTS}/pulls_board_{theme}.png")

    # Open one: code on the left, what it is about on the right.
    waiting.get_by_role("button", name="Check the matching engine for races and missed fills.", exact=True).click(); page.wait_for_timeout(500)
    code = page.get_by_label("Code")
    about = page.get_by_label("About this pull request")
    check("code of every file on the left", "src/matching.cpp" in code.inner_text() and "tests/test_matching.cpp" in code.inner_text() and "new file" in code.inner_text().lower())
    check("the task and the agent's summary on the right", "Check the matching engine for races and missed fills." in about.inner_text() and "Found a missed fill" in about.inner_text() and "Not reviewed yet" in about.inner_text())
    check("branch into main shown", "agentic/reviewer-b2 → main" in screen.inner_text())
    page.screenshot(path=f"{SHOTS}/pulls_detail_{theme}.png")

    # Merge and push: the confirmation shows the exact commands first; nothing runs before.
    screen.get_by_role("button", name="Merge and push").click(); page.wait_for_timeout(300)
    dialog = page.get_by_role("dialog", name="Merge into main and push")
    commands = dialog.get_by_label("Commands").inner_text()
    check("confirmation lists the git commands", "git merge --no-ff agentic/reviewer-b2" in commands and "git push origin main" in commands and "Arthur Kantor" in dialog.inner_text())
    check("nothing ran before confirming", page.evaluate("window.__calls.length") == 0)
    page.screenshot(path=f"{SHOTS}/pulls_confirm_{theme}.png")
    dialog.get_by_role("checkbox").check(); page.wait_for_timeout(100)
    check("GitHub option changes the commands", "git push -u origin agentic/reviewer-b2" in page.get_by_role("dialog").get_by_label("Commands").inner_text())
    page.get_by_role("dialog").get_by_role("checkbox").uncheck()
    page.get_by_role("dialog").get_by_role("button", name="Cancel").click(); page.wait_for_timeout(200)
    check("cancel runs nothing", page.evaluate("window.__calls.length") == 0 and page.get_by_role("dialog").count() == 0)

    # A failed merge shows git's reason and changes nothing.
    page.evaluate("window.__mergeFails = true")
    screen.get_by_role("button", name="Merge into main").click(); page.wait_for_timeout(200)
    page.get_by_role("dialog").get_by_role("button", name="Merge", exact=True).click(); page.wait_for_timeout(400)
    check("merge failure explained in the dialog", "Nothing was changed" in page.get_by_role("alert").inner_text() and page.get_by_role("dialog").count() == 1)
    page.get_by_role("dialog").get_by_role("button", name="Cancel").click()
    page.evaluate("window.__mergeFails = false")

    # Merge and push for real: back to the board, the pull request moves to Merged.
    screen.get_by_role("button", name="Merge and push").click(); page.wait_for_timeout(200)
    page.get_by_role("dialog").get_by_role("textbox").fill("Fix the missed fill at one price level")
    page.get_by_role("dialog").get_by_role("button", name="Merge and push").click(); page.wait_for_timeout(800)
    calls = page.evaluate("window.__calls")
    check("merge called with push and the edited title", calls[-1][0] == "merge" and calls[-1][1]["push"] is True and calls[-1][1]["title"] == "Fix the missed fill at one price level" and calls[-1][1]["agent"] == "Reviewer")
    check("notice says it was merged and pushed", "Merged into main (9f3c2aa) and pushed." in page.get_by_role("status").inner_text())
    check("back on the board, moved to Merged", "Fix the missed fill at one price level" in merged.inner_text() and "Check the matching engine" not in waiting.inner_text())
    check("count went down", "3" in button.inner_text())

    # GitHub: push the branch and open the page.
    waiting.get_by_role("button", name="ASan on every test, fix what it finds.", exact=True).click(); page.wait_for_timeout(300)
    screen.get_by_role("button", name="Merge and push").click(); page.wait_for_timeout(200)
    page.get_by_role("dialog").get_by_role("checkbox").check()
    page.get_by_role("dialog").get_by_role("button", name="Push and open").click(); page.wait_for_timeout(800)
    check("GitHub pull request opened in the browser", page.evaluate("window.__opened")[-1].startswith("https://github.com/arthur/order-book/compare/main...agentic/sanitizer-c3"))
    check("listed as on GitHub", "pull request on GitHub" in merged.inner_text())

    # Back to the editor.
    button.click(); page.wait_for_timeout(300)
    check("button closes the screen", page.get_by_role("main", name="Tasks and pull requests").count() == 0)
    check("no page errors", not errors)
    for error in errors: print(error)
    b.close()
print(f"{sum(checks)}/{len(checks)} passed")
