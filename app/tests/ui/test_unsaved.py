"""Files that are not saved are asked about before another project opens, the window closes or an update restarts the app."""
import json
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
mock = open(os.path.join(HERE, "mock_agents.js")).read()
extra = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__calls = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd.startsWith("plugin:window|") || cmd.startsWith("plugin:updater|") || cmd.startsWith("plugin:process|")) window.__calls.push(cmd);
  if (cmd === "plugin:updater|check") return { rid: 7, currentVersion: "0.1.0", version: "0.2.0", date: "2026-12-20", body: "Fixes", rawJson: {} };
  return original(cmd, args);
};
localStorage.setItem("agentic-ide.recent-projects", JSON.stringify(["/tmp/lspdemo", "/tmp/SECOND"]));
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

permissions = json.load(open(os.path.join(HERE, "..", "..", "src-tauri", "capabilities", "default.json")))["permissions"]
check("the window may close itself after the question", "core:window:allow-destroy" in permissions)
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    answer = {"accept": False}; asked = []
    def on_dialog(d):
        asked.append(d.message); d.accept() if answer["accept"] else d.dismiss()
    page.on("dialog", on_dialog)
    page.add_init_script(mock); page.add_init_script(extra)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    tab = page.get_by_role("tab", name="main.cpp")
    calls = lambda cmd: page.evaluate("window.__calls").count(cmd)
    def close_window(): page.evaluate("window.__emit('tauri://close-requested', null)"); page.wait_for_timeout(400)
    def switch():
        page.get_by_role("button", name="Change project").click(); page.wait_for_timeout(200)
        page.get_by_role("menuitem", name="SECOND").click(); page.wait_for_timeout(1200)

    # The edit that must not get lost.
    page.get_by_role("treeitem", name="src").click(); page.get_by_role("treeitem", name="main.cpp").click()
    page.wait_for_selector(".monaco-editor .view-line", timeout=30000); page.wait_for_timeout(600)
    page.locator(".monaco-editor .view-line").first.click(); page.keyboard.type("// edit "); page.wait_for_timeout(200)
    edited = lambda: tab.count() == 1 and "// edit" in page.locator(".monaco-editor .view-line").first.inner_text().replace(" ", " ")
    check("main.cpp is edited", edited())

    switch()
    check("opening another project asks, naming the file", asked == ["src/main.cpp has unsaved changes. Open the other project and lose them?"])
    check("Cancel stays in the project with the edit", edited())

    close_window()
    check("closing the window asks", asked[-1] == "src/main.cpp has unsaved changes. Close AGENTCode and lose them?")
    check("Cancel keeps the window open", calls("plugin:window|destroy") == 0 and edited())

    page.locator("header").get_by_role("button", name="Settings").click(); page.wait_for_timeout(300)
    page.get_by_role("dialog").get_by_role("tab", name="About").click(); page.wait_for_timeout(300)
    # The check a few seconds after start has found the update by now.
    page.get_by_role("dialog").get_by_role("button", name="Install and restart").click(); page.wait_for_timeout(400)
    check("installing an update asks; Cancel does not install", "Install the update" in asked[-1] and calls("plugin:updater|download_and_install") == 0)
    page.get_by_role("dialog").get_by_role("button", name="Close", exact=True).click(); page.wait_for_timeout(300)

    # OK goes on; without unsaved files nothing is asked.
    answer["accept"] = True
    switch()
    check("OK opens the other project", tab.count() == 0 and len(asked) == 4)
    close_window()
    check("nothing unsaved: the window closes without a question", calls("plugin:window|destroy") == 1 and len(asked) == 4)
    check("no page errors", not errors)
    if errors: print(errors)
    b.close()
print(sum(checks), "of", len(checks))
