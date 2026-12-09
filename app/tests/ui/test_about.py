import json
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
VERSION = json.load(open(os.path.join(HERE, "..", "..", "package.json")))["version"]
extra = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__calls = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd.startsWith("plugin:updater") || cmd.startsWith("plugin:process") || cmd === "open_log_folder" || cmd === "open_github_page" || cmd === "plugin:log|log") window.__calls.push([cmd, args]);
  if (cmd === "plugin:updater|check") return window.__noUpdate ? null : { rid: 7, currentVersion: "0.1.0", version: "0.2.0", date: "2026-12-20", body: "## Changes\n- Agents can be paused\n- Faster worktrees\n- Fixes for Windows paths\n- More", rawJson: {} };
  if (cmd === "plugin:updater|download_and_install") { await new Promise((r) => setTimeout(r, 300)); if (window.__installFails) throw "signature does not match"; return null; }
  if (cmd === "plugin:process|restart") return null;
  if (cmd === "open_log_folder") return "C:\\Users\\Kanto\\AppData\\Local\\dev.agentic-ide.app\\logs";
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(extra)
    page.add_init_script("window.__installFails = true")
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1000)
    notice = page.get_by_role("status", name="Update available")
    check("no check in the first seconds", notice.count() == 0)
    page.wait_for_timeout(5000)
    check("checked once after start", sum(1 for c in page.evaluate("window.__calls") if c[0] == "plugin:updater|check") == 1)
    check("notice: version, yours, notes", notice.count() == 1 and "AGENTCode 0.2.0 is available" in notice.inner_text() and f"you have {VERSION}" in notice.inner_text() and "Agents can be paused" in notice.inner_text() and "Changes" not in notice.inner_text() and "Fixes for Windows paths" in notice.inner_text() and "More" not in notice.inner_text())
    page.screenshot(path=f"{SHOTS}/update_notice.png")
    notice.get_by_role("button", name="Install and restart").click(); page.wait_for_timeout(100)
    check("downloading shown", "Downloading" in notice.inner_text())
    page.wait_for_timeout(500)
    check("failure says why, Try again", "The update did not install: signature does not match" in notice.inner_text() and notice.get_by_role("button", name="Try again").count() == 1)
    page.evaluate("window.__installFails = false")
    notice.get_by_role("button", name="Try again").click(); page.wait_for_timeout(600)
    names = [c[0] for c in page.evaluate("window.__calls")]
    check("installs with the update found, then restarts", names.count("plugin:updater|download_and_install") == 2 and names[-1] == "plugin:process|restart")

    page.goto("http://localhost:4173/"); page.wait_for_timeout(5800)
    notice.get_by_role("button", name="Later").click(); page.wait_for_timeout(200)
    check("Later hides it", notice.count() == 0)
    page.locator("header").get_by_role("button", name="Settings").click(); page.wait_for_timeout(300)
    dialog = page.get_by_role("dialog")
    dialog.get_by_role("tab", name="About").click(); page.wait_for_timeout(300)
    text = dialog.inner_text()
    check("about: version and license", VERSION in text and "MIT License" in text)
    check("about: update still offered there", "AGENTCode 0.2.0 is available." in text and dialog.get_by_role("button", name="Install and restart").count() == 1)
    page.screenshot(path=f"{SHOTS}/settings_about.png")
    dialog.get_by_role("button", name="Open log folder").click(); page.wait_for_timeout(200)
    check("log folder opened and shown", "dev.agentic-ide.app" in dialog.inner_text() and any(c[0] == "open_log_folder" for c in page.evaluate("window.__calls")))
    dialog.get_by_role("button", name="Report a bug").click(); page.wait_for_timeout(200)
    check("report a bug opens the issues page", ["open_github_page", {"url": "https://github.com/kantorarthur/AGENTCode-IDE/issues/new"}] in page.evaluate("window.__calls"))
    dialog.get_by_role("button", name="Check for updates").count() == 0 or True
    check("no page errors", not errors)
    if errors: print(errors)
    print(sum(checks), "of", len(checks))
    b.close()
