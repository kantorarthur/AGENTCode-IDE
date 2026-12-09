"""Questions wait for their answer: nothing is deleted or closed before the user says yes."""
import json
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
mock = open(os.path.join(HERE, "mock_agents.js")).read()
# The answer is held back until the test gives it, as when a person is reading the question.
extra = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__asked = []; window.__discarded = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "plugin:dialog|message") { window.__asked.push(args.message); return new Promise((answer) => (window.__answer = answer)); }
  if (cmd === "discard_agent") window.__discarded.push(args.tabId);
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

permissions = json.load(open(os.path.join(HERE, "..", "..", "src-tauri", "capabilities", "default.json")))["permissions"]
check("the window may show questions", "dialog:allow-message" in permissions)
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(extra)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    asked = lambda: page.evaluate("window.__asked")
    def answer(text): page.evaluate("(text) => window.__answer(text)", text); page.wait_for_timeout(400)

    # Deleting an agent.
    panel = page.locator("aside[aria-label=Agents]")
    panel.get_by_role("button", name="Deploy agent").click(); page.wait_for_timeout(300)
    page.get_by_label("Name").fill("Books"); page.get_by_role("dialog").get_by_role("button", name="Deploy", exact=True).click(); page.wait_for_timeout(500)
    def delete():
        panel.get_by_role("option", name="Books").click(button="right"); page.wait_for_timeout(150)
        page.get_by_role("menu").get_by_role("menuitem", name="Delete agent from project").click(); page.wait_for_timeout(400)
    kept = lambda: panel.get_by_role("option", name="Books").count() == 1 and page.evaluate("window.__discarded.length") == 0
    delete()
    check("deleting an agent asks", len(asked()) == 1 and "Delete Books from this project?" in asked()[0])
    check("nothing is deleted before the answer", kept())
    delete()
    check("asked once while the question is open", len(asked()) == 1 and kept())
    answer("Cancel")
    check("Cancel keeps the agent", kept())
    delete(); answer("Ok")
    check("OK deletes it", panel.get_by_role("option", name="Books").count() == 0 and page.evaluate("window.__discarded.length") == 1)

    # Closing a file that is not saved.
    page.get_by_role("treeitem", name="src").click(); page.get_by_role("treeitem", name="main.cpp").click()
    page.wait_for_selector(".monaco-editor .view-line", timeout=30000); page.wait_for_timeout(600)
    page.locator(".monaco-editor .view-line").first.click(); page.keyboard.type("// edit "); page.wait_for_timeout(200)
    tab = page.get_by_role("tab", name="main.cpp")
    page.get_by_label("Close src/main.cpp").click(); page.wait_for_timeout(400)
    check("closing an unsaved file asks", "src/main.cpp has unsaved changes. Close it anyway?" == asked()[-1])
    check("the file stays open before the answer", tab.count() == 1)
    answer("Cancel")
    check("Cancel keeps the file and the edit", tab.count() == 1 and "// edit" in page.locator(".monaco-editor .view-line").first.inner_text().replace(" ", " "))
    page.get_by_label("Close src/main.cpp").click(); page.wait_for_timeout(200); answer("Ok")
    check("OK closes it", tab.count() == 0)
    check("no page errors", not errors)
    if errors: print(errors)
    b.close()
print(sum(checks), "of", len(checks))
