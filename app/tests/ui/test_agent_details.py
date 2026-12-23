import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
extra = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "discard_agent") (window.__discarded = window.__discarded || []).push(args.tabId);
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    answer = {"accept": True}; asked = []
    def on_dialog(d):
        asked.append(d.message); d.accept() if answer["accept"] else d.dismiss()
    page.on("dialog", on_dialog)
    page.add_init_script(mock); page.add_init_script(extra)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    panel = page.locator("aside[aria-label=Agents]")
    for name in ["Books", "Other"]:
        panel.get_by_role("button", name="Deploy agent").click(); page.wait_for_timeout(300)
        page.get_by_label("Name").fill(name); page.get_by_role("dialog").get_by_role("button", name="Deploy", exact=True).click(); page.wait_for_timeout(500)
    panel.get_by_role("option", name="Books").click(); page.wait_for_timeout(300)
    for text in ["make insert faster", "add a test"]:
        page.get_by_label("Message to Books").fill(text); page.get_by_role("button", name="Send").click(); page.wait_for_timeout(2300)

    panel.get_by_role("option", name="Books").click(button="right"); page.wait_for_timeout(200)
    menu = page.get_by_role("menu", name="Books actions")
    check("right click opens the agent's menu", menu.count() == 1 and [t.strip() for t in menu.get_by_role("menuitem").all_inner_texts()] == ["See its changes", "Show details", "Delete agent from project"])
    page.screenshot(path=f"{SHOTS}/agent_menu.png")
    page.keyboard.press("Escape"); page.wait_for_timeout(100)
    check("Escape closes it", menu.count() == 0)
    panel.get_by_role("option", name="Books").click(button="right"); page.wait_for_timeout(100)
    menu.get_by_role("menuitem", name="Show details").click(); page.wait_for_timeout(300)
    details = page.get_by_role("dialog", name="Books")
    text = details.inner_text()
    check("details: name and model", "Sonnet 5.5 · Anthropic API" in text and "Claude agent CLI" in text)
    check("details: all tokens", "6.6k in all · 1.8k read, 4.8k written" in text)
    check("details: last answer", "900 read, 2.4k written · 6 steps" in text)
    check("details: cost and messages", "$0.59" in text and "2 sent · 2 answers" in text)
    check("details: work", "Whole project" in text and ".agentic_ide/worktrees/books-" in text and "agentic/books-" in text and "1 file" in text)
    check("details: deployed date", "Before details were kept" not in text)
    page.screenshot(path=f"{SHOTS}/agent_details.png")
    page.keyboard.press("Escape"); page.wait_for_timeout(100)
    check("details close", details.count() == 0)

    panel.get_by_role("option", name="Other").focus(); page.keyboard.press("Shift+F10"); page.wait_for_timeout(200)
    check("keyboard opens the menu", page.get_by_role("menu", name="Other actions").count() == 1)
    answer["accept"] = False
    page.get_by_role("menu", name="Other actions").get_by_role("menuitem", name="Delete agent from project").click(); page.wait_for_timeout(300)
    check("asks first; No keeps it", asked and "Delete Other from this project?" in asked[-1] and panel.get_by_role("option", name="Other").count() == 1)
    answer["accept"] = True
    panel.get_by_role("option", name="Other").click(button="right"); page.wait_for_timeout(100)
    page.get_by_role("menu", name="Other actions").get_by_role("menuitem", name="Delete agent from project").click(); page.wait_for_timeout(500)
    check("deleted from the project", panel.get_by_role("option", name="Other").count() == 0 and page.evaluate("window.__discarded.length") == 1)
    panel.get_by_role("option", name="Books").click(button="right"); page.wait_for_timeout(100)
    page.get_by_role("menu").get_by_role("menuitem", name="Show details").click(); page.wait_for_timeout(200)
    page.get_by_role("dialog", name="Books").get_by_role("button", name="Delete agent from project").click(); page.wait_for_timeout(500)
    check("warns about changes not accepted", "1 changed file you have not accepted is lost" in asked[-1])
    check("deleted from details, dialog closed", panel.get_by_role("option").count() == 0 and page.get_by_role("dialog").count() == 0)
    check("no page errors", not errors)
    if errors: print(errors)
    print(sum(checks), "of", len(checks))
    b.close()
