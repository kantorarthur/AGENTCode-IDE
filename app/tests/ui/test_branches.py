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
window.__branch = "main"; window.__switches = []; window.__gone = [];
const list = () => [
  { name: "main", remote: false, current: window.__branch === "main", subject: "Merge Fix the missed fill", when: "2 hours ago", ahead: 1, behind: 0 },
  { name: "feature/stop-loss", remote: false, current: window.__branch === "feature/stop-loss", subject: "Stop-loss orders, first pass", when: "3 days ago", ahead: 0, behind: 2 },
  ...(window.__made ? [{ name: window.__made, remote: false, current: window.__branch === window.__made, subject: "Merge Fix the missed fill", when: "2 hours ago", ahead: 0, behind: 0 }] : []),
  { name: "origin/release-1.0", remote: true, current: false, subject: "Release 1.0", when: "2 weeks ago", ahead: 0, behind: 0 },
];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "git_branches") return list();
  if (cmd === "git_switch_branch") {
    window.__switches.push(args);
    if (window.__dirty) throw "You have changes of your own to src/main.cpp that are not committed, and switching would overwrite them. Commit or stash them first; nothing was changed.";
    if (args.create) window.__made = args.name;
    window.__branch = args.name.startsWith("origin/") ? args.name.slice(7) : args.name;
    if (window.__branch === "feature/stop-loss") window.__gone = ["src/order_book.cpp"];
    return window.__branch;
  }
  if (cmd === "read_project_file" && window.__gone.includes(args.path)) throw "No such file: " + args.path;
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
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    page.get_by_role("treeitem", name="src").click(); page.get_by_role("treeitem", name="order_book.cpp").click(); page.wait_for_timeout(400)
    page.get_by_role("treeitem", name="main.cpp").click(); page.wait_for_timeout(600)
    header = page.locator("header")
    trigger = header.get_by_role("button", name="main", exact=True)
    check("branch chip is a button", trigger.count() == 1 and trigger.get_attribute("aria-haspopup") == "menu")
    trigger.click(); page.wait_for_timeout(400)
    menu = page.get_by_role("menu")
    text = menu.inner_text()
    check("local branches with their last commit", "feature/stop-loss" in text and "Stop-loss orders, first pass · 3 days ago" in text)
    check("current branch marked", menu.get_by_role("menuitemradio", name="main").get_attribute("aria-checked") == "true")
    check("ahead and behind shown", "↑1" in text and "↓2" in text)
    check("remote-only branches in their own section", "only on the remote" in text.lower() and "origin/release-1.0" in text)
    page.screenshot(path=f"{SHOTS}/branches_menu_{theme}.png")

    # Typing filters; a name that does not exist offers a new branch.
    menu.get_by_role("textbox").fill("stop")
    check("typing filters", menu.get_by_role("menuitemradio").count() == 1)
    menu.get_by_role("textbox").fill("fix/depth")
    check("a new name offers a new branch from the current one", "New branch fix/depth from main" in menu.inner_text())

    # Switching with uncommitted changes in the way: git's reason, nothing changes.
    page.evaluate("window.__dirty = true")
    menu.get_by_role("textbox").fill("")
    menu.get_by_role("menuitemradio", name="feature/stop-loss").click(); page.wait_for_timeout(300)
    check("blocked switch explained in the menu", "Commit or stash them first" in page.get_by_role("menu").get_by_role("alert").inner_text() and header.get_by_role("button", name="main", exact=True).count() == 1)
    page.evaluate("window.__dirty = false")

    # Switch: the title bar follows, open files reload, a file the branch lacks closes.
    page.get_by_role("menu").get_by_role("menuitemradio", name="feature/stop-loss").click(); page.wait_for_timeout(800)
    check("switched", page.evaluate("window.__switches.at(-1)") == {"projectRoot": "/tmp/ORDER_BOOK", "name": "feature/stop-loss", "create": False})
    check("title bar shows the new branch", header.get_by_role("button", name="feature/stop-loss").count() == 1)
    check("notice", "Switched to feature/stop-loss." in page.get_by_role("status").inner_text())
    tabs = page.evaluate("[...document.querySelectorAll('[role=tab]')].map(t => t.textContent)")
    check("a file the branch does not have is closed", not any("order_book.cpp" in t for t in tabs) and any("main.cpp" in t for t in tabs))

    # A remote-only branch, and a new branch with Enter.
    header.get_by_role("button", name="feature/stop-loss").click(); page.wait_for_timeout(300)
    page.get_by_role("menu").get_by_role("menuitemradio", name="origin/release-1.0").click(); page.wait_for_timeout(600)
    check("a remote branch becomes a local one", header.get_by_role("button", name="release-1.0").count() == 1)
    header.get_by_role("button", name="release-1.0").click(); page.wait_for_timeout(300)
    page.get_by_role("menu").get_by_role("textbox").fill("fix/depth"); page.keyboard.press("Enter"); page.wait_for_timeout(600)
    check("Enter makes the new branch", page.evaluate("window.__switches.at(-1)")["create"] is True and header.get_by_role("button", name="fix/depth").count() == 1)

    # Unsaved edits stop the switch before git is asked.
    box = page.evaluate("(() => { const l = [...document.querySelectorAll('.monaco-editor .view-line')][0].getBoundingClientRect(); return [l.x + 40, l.y + l.height / 2]; })()")
    page.mouse.click(*box); page.keyboard.type("// edit "); page.wait_for_timeout(200)
    before = len(page.evaluate("window.__switches"))
    header.get_by_role("button", name="fix/depth").click(); page.wait_for_timeout(300)
    page.get_by_role("menu").get_by_role("menuitemradio", name="main").click(); page.wait_for_timeout(300)
    check("unsaved edits stop the switch", "Save or close src/main.cpp first" in page.get_by_role("menu").get_by_role("alert").inner_text() and len(page.evaluate("window.__switches")) == before)
    check("no page errors", not errors)
    for error in errors: print(error)
    b.close()
print(f"{sum(checks)}/{len(checks)} passed")
