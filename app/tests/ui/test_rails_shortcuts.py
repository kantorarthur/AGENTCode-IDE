import sys
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()
theme = sys.argv[1] if len(sys.argv) > 1 else "dark"
record = """
const original = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "write_project_file") { (window.__writes = window.__writes || []).push(args.path); return 2000; }
  if (cmd === "run_start") { (window.__runs = window.__runs || []).push(args.request); return 1; }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

def drag(page, label, dx):
    box = page.get_by_role("separator", name=label).bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + 300
    page.mouse.move(x, y); page.mouse.down(); page.mouse.move(x + dx / 2, y, steps=5); page.mouse.move(x + dx, y, steps=5); page.mouse.up()
    page.wait_for_timeout(200)

def quick_input_visible(page):
    return page.evaluate("[...document.querySelectorAll('.quick-input-widget')].some(e => e.offsetParent !== null && getComputedStyle(e).display !== 'none')")

def record_shortcut(page, label, *keys):
    page.get_by_role("button", name=f"Change the shortcut of {label}").click()
    for key in keys:
        page.keyboard.press(key)
    page.wait_for_timeout(150)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080}, color_scheme=theme)
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(record)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    page.get_by_role("treeitem", name="src").click(); page.get_by_role("treeitem", name="main.cpp").click(); page.wait_for_timeout(2500)

    # 1. rails
    tools = page.get_by_role("navigation", name="Tools")
    folder_button = tools.get_by_role("button").first
    before_icon = folder_button.bounding_box()
    before_project = page.get_by_role("tree").bounding_box()
    drag(page, "Resize the left bar", 160)
    after_icon = folder_button.bounding_box()
    after_project = page.get_by_role("tree").bounding_box()
    check("left bar 160 px wider", abs(tools.bounding_box()["width"] - 206) <= 2)
    check("left icons keep size and place", after_icon == before_icon)
    check("project panel moved toward the middle", abs(after_project["x"] - before_project["x"] - 160) <= 2)
    panels = page.get_by_role("navigation", name="Panels")
    right_icon_before = panels.get_by_role("button").first.bounding_box()
    drag(page, "Resize the right bar", -120)
    check("right bar 120 px wider", abs(panels.bounding_box()["width"] - 166) <= 2)
    check("right icons keep size and place", panels.get_by_role("button").first.bounding_box() == right_icon_before)
    page.screenshot(path=f"{SHOTS}/rails_wide_{theme}.png")
    page.reload(); page.wait_for_timeout(2500)
    check("widths remembered after a restart", abs(page.get_by_role("navigation", name="Tools").bounding_box()["width"] - 206) <= 2 and abs(page.get_by_role("navigation", name="Panels").bounding_box()["width"] - 166) <= 2)
    page.get_by_role("separator", name="Resize the left bar").dblclick(); page.wait_for_timeout(200)
    check("double-click puts the bar back", abs(page.get_by_role("navigation", name="Tools").bounding_box()["width"] - 46) <= 1)
    drag(page, "Resize the left bar", 2000)
    check("bar stops at its maximum", abs(page.get_by_role("navigation", name="Tools").bounding_box()["width"] - 360) <= 2)
    page.get_by_role("separator", name="Resize the left bar").dblclick(); page.get_by_role("separator", name="Resize the right bar").dblclick(); page.wait_for_timeout(200)

    # reopen the file after the reload
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    page.get_by_role("treeitem", name="src").click(); page.get_by_role("treeitem", name="main.cpp").click(); page.wait_for_timeout(2500)

    # 2. settings tabs
    page.locator("header").get_by_role("button", name="Settings").click(); page.wait_for_timeout(300)
    tabs = page.get_by_role("tablist", name="Settings").get_by_role("tab")
    check("seven settings tabs", tabs.count() == 7 and tabs.all_inner_texts() == ["AGENTS & KEYS", "SKILLS", "APPEARANCE", "SHORTCUTS", "TOOLCHAIN", "LANGUAGES", "ABOUT"])
    check("agents tab shows the API key", page.get_by_label("Anthropic · API key").count() == 1 and page.get_by_role("radiogroup", name="Theme").count() == 0)
    page.screenshot(path=f"{SHOTS}/settings_agents_{theme}.png")
    page.get_by_role("tab", name="Appearance").click(); page.wait_for_timeout(150)
    check("appearance tab shows only the theme", page.get_by_role("radiogroup", name="Theme").count() == 1 and page.get_by_label("Anthropic · API key").count() == 0)
    page.screenshot(path=f"{SHOTS}/settings_appearance_{theme}.png")
    page.get_by_role("tab", name="Toolchain").click(); page.wait_for_timeout(300)
    check("toolchain tab", page.get_by_role("tabpanel").inner_text().find("TOOLCHAIN") >= 0)
    page.get_by_role("tab", name="Languages").click(); page.wait_for_timeout(300)
    check("languages tab", "LANGUAGE PROFILES" in page.get_by_role("tabpanel").inner_text())
    page.get_by_role("dialog", name="Settings").get_by_role("button", name="Close", exact=True).click(); page.wait_for_timeout(100)
    page.locator("header").get_by_role("button", name="Settings").click(); page.wait_for_timeout(200)
    check("settings reopens on the last tab", page.get_by_role("tab", name="Languages").get_attribute("aria-selected") == "true")
    page.get_by_role("dialog", name="Settings").get_by_role("button", name="Close", exact=True).click()
    page.get_by_role("button", name="Language profiles (Settings)").click(); page.wait_for_timeout(200)
    check("rail button opens Languages", page.get_by_role("tab", name="Languages").get_attribute("aria-selected") == "true")

    # 3. shortcuts tab
    page.get_by_role("tab", name="Shortcuts").click(); page.wait_for_timeout(200)
    panel = page.get_by_role("tabpanel")
    check("go to definition is F12", "F12" in page.get_by_role("button", name="Change the shortcut of Go to definition").inner_text())
    page.screenshot(path=f"{SHOTS}/settings_shortcuts_{theme}.png")
    record_shortcut(page, "Go to line", "a")
    check("a single letter is refused", "needed for typing" in panel.inner_text())
    page.keyboard.press("Escape"); page.wait_for_timeout(100)
    check("Esc cancels and keeps the old key", "G" in page.get_by_role("button", name="Change the shortcut of Go to line").inner_text())
    record_shortcut(page, "Go to line", "Control+Shift+L")
    check("new key shown", page.get_by_role("button", name="Change the shortcut of Go to line").inner_text().replace("\n", "").replace(" ", "") == "Ctrl+Shift+L")
    check("saved for the next start", '"editor.action.gotoLine":"Ctrl+Shift+L"' in page.evaluate("localStorage.getItem('agentic-ide.shortcuts')"))
    record_shortcut(page, "Build only", "Control+P")
    check("recording swallows app keys (no Go to file)", page.get_by_role("dialog", name="Go to file").count() == 0 if page.get_by_role("dialog", name="Go to file").count() == 0 else False)
    check("key taken from Go to file", "No shortcut" in page.get_by_role("button", name="Change the shortcut of Go to file").inner_text() and "Go to file" in panel.inner_text())
    page.screenshot(path=f"{SHOTS}/settings_shortcuts_changed_{theme}.png")
    record_shortcut(page, "Go to file", "Alt+P")
    page.get_by_label("Search the shortcuts").fill("f12")
    check("search by key", panel.get_by_role("button", name="Change the shortcut of Go to definition").count() == 1 and panel.get_by_role("button", name="Change the shortcut of Go to line").count() == 0)
    page.get_by_label("Search the shortcuts").fill("")
    page.get_by_role("dialog", name="Settings").get_by_role("button", name="Close", exact=True).click(); page.wait_for_timeout(200)

    # 4. the keys work
    editor = page.locator(".monaco-editor .view-lines").first
    editor.click(); page.wait_for_timeout(200)
    page.keyboard.press("Control+g"); page.wait_for_timeout(300)
    check("old Go to line key does nothing", not quick_input_visible(page))
    page.keyboard.press("Escape")
    page.keyboard.press("Control+Shift+L"); page.wait_for_timeout(300)
    check("new Go to line key opens it in the editor", quick_input_visible(page))
    page.keyboard.press("Escape"); page.wait_for_timeout(200)
    editor.click()
    page.keyboard.press("Alt+p"); page.wait_for_timeout(300)
    check("new Go to file key works with the cursor in the code", page.get_by_role("dialog", name="Go to file").count() == 1)
    page.keyboard.press("Escape"); page.wait_for_timeout(200)
    check("toolbar shows the new Build key", page.get_by_role("button", name="Build", exact=True).get_attribute("title") == "Build (Ctrl+P)")
    editor.click()
    page.keyboard.press("Control+p"); page.wait_for_timeout(500)
    runs = page.evaluate("window.__runs || []")
    check("Ctrl+P now builds", len(runs) == 1 and page.get_by_role("dialog", name="Go to file").count() == 0)
    # save still works from the editor
    editor.click(); page.keyboard.press("End"); page.keyboard.type(" "); page.wait_for_timeout(200)
    page.keyboard.press("Control+s"); page.wait_for_timeout(500)
    check("Ctrl+S saves from the editor", (page.evaluate("window.__writes") or []) == ["src/main.cpp"] or len(page.evaluate("window.__writes") or []) == 1)
    page.reload(); page.wait_for_timeout(2000)
    page.locator("header").get_by_role("button", name="Settings").click(); page.get_by_role("tab", name="Shortcuts").click(); page.wait_for_timeout(200)
    check("changes kept after a restart", page.get_by_role("button", name="Change the shortcut of Go to line").inner_text().replace("\n", "").replace(" ", "") == "Ctrl+Shift+L")
    page.get_by_role("button", name="Reset all (3)").click(); page.wait_for_timeout(200)
    check("reset all", page.evaluate("localStorage.getItem('agentic-ide.shortcuts')") == "{}" and "Ctrl+P" in page.get_by_role("button", name="Change the shortcut of Go to file").inner_text().replace("\n", "").replace(" ", ""))
    print("errors:", errors); print(sum(checks), "of", len(checks))
    b.close()
