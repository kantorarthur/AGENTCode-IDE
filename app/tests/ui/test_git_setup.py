import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()

fake = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__gitState = sessionStorage.getItem("gitState") || "none";
window.__answer = true;
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "plugin:dialog|confirm" || cmd === "plugin:dialog|message") { (window.__asked = window.__asked || []).push(args.message); return window.__answer ? (cmd === "plugin:dialog|message" ? "Ok" : true) : (cmd === "plugin:dialog|message" ? "Cancel" : false); }
  if (cmd === "git_set_up") {
    (window.__setUps = window.__setUps || []).push(args);
    if (window.__noIdentity) throw "git does not know your name and email yet, which every commit carries.";
    window.__gitState = "ready";
    return 12;
  }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1600, "height": 1000})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(fake)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1200)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    panel = page.locator("aside[aria-label=Agents]")
    notice = panel.get_by_role("status", name="Git")
    check("not a git repository: the panel says so", notice.count() == 1 and "not a git repository" in notice.inner_text())
    page.screenshot(path=f"{SHOTS}/git_notice.png")

    panel.get_by_role("button", name="Deploy agent").click(); page.wait_for_timeout(300)
    check("the deploy dialog says so too", page.get_by_role("dialog").get_by_role("status", name="Git").count() == 1)
    page.keyboard.press("Escape"); page.wait_for_timeout(200)

    # No: nothing happens.
    page.evaluate("window.__answer = false")
    notice.get_by_role("button", name="Set up git").click(); page.wait_for_timeout(400)
    asked = page.evaluate("window.__asked || []")
    check("asks first, saying what it does", asked and "git init" in asked[-1] and ".gitignore" in asked[-1] and "Initial commit" in asked[-1] and "Nothing is pushed" in asked[-1])
    check("no: nothing set up", not page.evaluate("window.__setUps") and notice.count() == 1)

    # A missing name and email: the error, and the notice stays.
    page.evaluate("window.__answer = true; window.__noIdentity = true")
    notice.get_by_role("button", name="Set up git").click(); page.wait_for_timeout(500)
    check("no identity: says how to set it, notice stays", page.get_by_text("git does not know your name and email").count() >= 1 and notice.count() == 1)
    alert_close = page.get_by_role("button", name="OK")
    if alert_close.count():
        alert_close.first.click(); page.wait_for_timeout(200)

    # Yes: set up, with the build folders of the project's languages left out.
    page.evaluate("window.__noIdentity = false")
    notice.get_by_role("button", name="Set up git").click(); page.wait_for_timeout(600)
    setup = page.evaluate("window.__setUps.at(-1)")
    check("set up with the project's ignore folders", isinstance(setup.get("ignoreDirs"), list))
    check("ready: the notice is gone, a message says so", notice.count() == 0 and page.get_by_text("Git is set up: the first commit has 12 files").count() >= 1)

    # A repository without a commit.
    page.evaluate("sessionStorage.setItem('gitState', 'empty')")
    page.reload(); page.wait_for_timeout(1200)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    check("no commit yet: Make the first commit", notice.count() == 1 and "no commit yet" in notice.inner_text() and notice.get_by_role("button", name="Make the first commit").count() == 1)

    # No git at all: how to get it, no button.
    page.evaluate("sessionStorage.setItem('gitState', 'missing')")
    page.reload(); page.wait_for_timeout(1200)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    check("git missing: says to install it, no button", notice.count() == 1 and "git-scm.com" in notice.inner_text() and notice.get_by_role("button").count() == 0)

    # Ready: nothing shown.
    page.evaluate("sessionStorage.setItem('gitState', 'ready')")
    page.reload(); page.wait_for_timeout(1200)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    check("ready: no notice", notice.count() == 0)

    check("no page errors", not errors)
    if errors:
        print(errors)
    print(sum(checks), "of", len(checks))
    b.close()
