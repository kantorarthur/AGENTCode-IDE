import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
local = r"""
localStorage.setItem("agentic-ide.settings", JSON.stringify({ localServer: "http://localhost:11434/v1" }));
const original = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "local_models") return ["gpt-oss:20b", "qwen3.5:4b-32k"];
  if (cmd === "stop_agent") { (window.__stops = window.__stops || []).push(args); return null; }
  if (cmd === "start_agent" && args.args.provider === "local") {
    (window.__starts = window.__starts || []).push(args.args);
    const tabId = args.args.tabId;
    const lines = ["$ python heapsort.py", "failed (exit 1): python: can't open file 'heapsort.py'", "edit heapsort.py",
                   "$ powershell -Command \"node -e 'require(\\\"fs\\\")'\"", "failed (exit 1): The string is missing the terminator",
                   "$ node --version", "failed (exit 1): 'node' is not recognized"];
    lines.forEach((line, index) => setTimeout(() => window.__emitAgent({ tabId, kind: "activity", payload: line }), 200 + index * 150));
    return { worktree: "/tmp/lspdemo/.agentic_ide/worktrees/" + tabId };
  }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name)
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(local)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    page.locator("aside[aria-label=Agents]").get_by_role("button", name="Deploy agent").click(); page.wait_for_timeout(300)
    options = page.get_by_label("Model").locator("option").all_inner_texts()
    check("small models are marked", "qwen3.5:4b-32k · Open source · small" in [o.strip() for o in options] and "gpt-oss:20b · Open source" in [o.strip() for o in options])
    page.get_by_label("Model").select_option("gpt-oss:20b")
    check("no note for a 20B model", page.get_by_text("A small model").count() == 0)
    page.get_by_label("Model").select_option("qwen3.5:4b-32k")
    check("note for a 4B model", page.get_by_text("A small model (4B)").count() == 1)
    page.screenshot(path=f"{SHOTS}/small_note.png")
    page.get_by_label("Name").fill("Qwen"); page.get_by_role("button", name="Deploy", exact=True).click(); page.wait_for_timeout(600)
    page.get_by_label("Message to Qwen").fill("create heapsort.py"); page.get_by_role("button", name="Send").click()
    page.wait_for_timeout(700)
    check("not stuck after one failure", page.get_by_label("Agent may be stuck").count() == 0)
    page.wait_for_timeout(1200)
    warn = page.get_by_label("Agent may be stuck")
    check("stuck after three failures in a row", warn.count() == 1 and "its last three commands failed" in warn.inner_text())
    check("blames the small model", "qwen3.5:4b-32k is a small model" in warn.inner_text())
    check("steps count the failures", page.get_by_text("edited 1 file, ran 3 commands, 3 failed").count() == 1)
    page.screenshot(path=f"{SHOTS}/stuck.png")
    warn.get_by_role("button", name="Stop the agent").click(); page.wait_for_timeout(500)
    check("stop asked", len(page.evaluate("window.__stops || []")) == 1)
    check("no page errors", not errors)
    if errors: print(errors)
    b.close()
print(f"{sum(ok for _, ok in checks)}/{len(checks)} passed")
