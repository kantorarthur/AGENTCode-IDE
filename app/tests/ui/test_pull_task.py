import sys
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()
fake = r"""
const now = Date.now();
// Reviewer's first task was merged; it was then asked for something else.
const reviewer = window.__agents.find((agent) => agent.id === "reviewer-b2");
reviewer.messages.push({ role: "user", text: "write a c++ main clear", at: now - 100000 });
reviewer.messages.push({ role: "agent", text: "I created main.cpp.", at: now - 90000 });
// Sanitizer was asked twice since its last accept (pullSince), the first before it.
const sanitizer = window.__agents.find((agent) => agent.id === "sanitizer-c3");
sanitizer.pullSince = now - 500000;
sanitizer.messages.push({ role: "user", text: "Also run UBSan.", at: now - 400000 });
const original = window.__TAURI_INTERNALS__.invoke;
window.__reviewStarts = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "pull_history") return [{ tabId: "reviewer-b2", agent: "Reviewer", title: "Check the matching engine for races and missed fills.", branch: "agentic/reviewer-b2", target: "main", outcome: "merged", commit: "72c6bff", pushed: true, url: null, files: ["file.txt"], at: now - 200000 }];
  if (cmd === "reviews_load") return { reviews: [], running: [] };
  if (cmd === "pull_plan") return { target: "main", branch: "agentic/" + args.tabId, remote: null, githubCli: false, identity: "A <a@b>" };
  if (cmd === "review_start") { window.__reviewStarts.push(args.request); return null; }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(fake)
    page.add_init_script("window.__TAURI_EVENT_PLUGIN_INTERNALS__ = window.__TAURI_EVENT_PLUGIN_INTERNALS__ || { unregisterListener() {} };")
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(2000)
    page.locator("header").get_by_role("button", name="Tasks and pull requests").click(); page.wait_for_timeout(800)
    waiting = page.get_by_role("region", name="Waiting for review")
    check("after a merge, the title is the next message", waiting.get_by_role("button", name="write a c++ main clear", exact=True).count() == 1 and "Check the matching engine" not in waiting.inner_text())
    check("only messages since the last accept count", waiting.get_by_role("button", name="Also run UBSan.", exact=True).count() == 1)
    waiting.get_by_role("button", name="write a c++ main clear", exact=True).click(); page.wait_for_timeout(400)
    about = page.get_by_label("About this pull request")
    check("asked: only this pull request's message", "write a c++ main clear" in about.inner_text() and "Check the matching engine" not in about.inner_text())
    page.get_by_role("region", name="Review").get_by_role("button", name="Ask for a review").click(); page.wait_for_timeout(200)
    page.get_by_role("menu").get_by_role("menuitem", name="Optimizer").first.click(); page.wait_for_timeout(300)
    check("the reviewer gets this pull request's task", page.evaluate("window.__reviewStarts[0].task") == "write a c++ main clear")
    check("no page errors", not errors)
    b.close()
print(f"{sum(checks)}/{len(checks)} passed")
