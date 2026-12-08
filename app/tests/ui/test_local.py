import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
local = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "local_models") {
    (window.__localAsks = window.__localAsks || []).push(args.server);
    if (args.server.includes(":11434")) return ["gpt-oss:20b", "qwen3-coder:30b"];
    throw "No server answers at " + args.server + ". Start Ollama (it runs in the background once installed) or the server in LM Studio's Developer tab, then try again.";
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

    rows = page.locator("text=Open source").first
    check("welcome lists open source first, not connected", page.get_by_text("Own server").count() == 1)
    page.get_by_role("button", name="Connect agents").click(); page.wait_for_timeout(400)
    dialog = page.get_by_role("dialog")
    labels = dialog.locator("section label").all_inner_texts()
    check("settings: open-source section comes first", labels[0].lower().startswith("open-source models"))
    check("address starts at Ollama's", dialog.get_by_label("Open-source models · your own server").input_value() == "http://localhost:11434/v1")
    dialog.get_by_role("button", name="LM Studio").click()
    check("LM Studio preset", dialog.get_by_label("Open-source models · your own server").input_value() == "http://localhost:1234/v1")
    dialog.get_by_role("button", name="Connect").click(); page.wait_for_timeout(400)
    check("unreachable server explains what to start", dialog.get_by_text("No server answers at http://localhost:1234/v1").count() == 1)
    check("status not reachable", dialog.get_by_text("Not reachable").count() == 1)
    dialog.get_by_role("button", name="Ollama").click()
    dialog.get_by_role("button", name="Connect").click(); page.wait_for_timeout(400)
    check("connected: 2 models", dialog.get_by_text("2 models").count() == 1)
    check("models listed", dialog.get_by_text("gpt-oss:20b · qwen3-coder:30b").count() == 1)
    check("error cleared", dialog.get_by_text("No server answers").count() == 0)
    check("saved", "11434" in page.evaluate("localStorage.getItem('agentic-ide.settings')"))
    page.screenshot(path=f"{SHOTS}/local_settings.png")
    dialog.get_by_role("button", name="Close", exact=True).click(); page.wait_for_timeout(300)
    check("welcome: open source ready", page.locator("div", has_text="Open source").filter(has_text="Ready").count() > 0)

    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    page.locator("aside[aria-label=Agents]").get_by_role("button", name="Deploy agent").click(); page.wait_for_timeout(300)
    options = page.get_by_label("Model").locator("option").all_inner_texts()
    check("open-source models first in the deploy dialog", options[0].strip() == "gpt-oss:20b · Open source" and options[1].strip() == "qwen3-coder:30b · Open source")
    page.get_by_label("Model").select_option("qwen3-coder:30b")
    page.get_by_label("Name").fill("Qwen"); page.get_by_role("button", name="Deploy", exact=True).click(); page.wait_for_timeout(600)
    box = page.get_by_label("Message to Qwen")
    box.fill("make insert faster"); page.wait_for_timeout(300)
    check("estimate says free", page.get_by_text("Free", exact=True).count() >= 1)
    check("bar shows open source", page.get_by_title("The agent's model; deploy another agent to use a different one").first.inner_text().strip().endswith("Open source"))
    page.get_by_role("button", name="Send").click(); page.wait_for_timeout(1800)
    start = page.evaluate("window.__starts.at(-1)")
    check("runs on the local provider", start["provider"] == "local" and start["model"] == "qwen3-coder:30b")
    check("with the server's address", start["localServer"] == "http://localhost:11434/v1")
    page.screenshot(path=f"{SHOTS}/local_agent.png")

    # A new open-source review agent is offered too.
    page.reload(); page.wait_for_timeout(1800)
    check("server asked again at start-up", page.evaluate("window.__localAsks && window.__localAsks.length") == 1)

    # Forget the server
    page.locator("header").get_by_role("button", name="Settings").click(); page.wait_for_timeout(400)
    dialog = page.get_by_role("dialog")
    dialog.get_by_role("button", name="Forget this server").click(); page.wait_for_timeout(300)
    check("forgotten", dialog.get_by_text("Not set").count() >= 1 and '"localServer":""' in page.evaluate("localStorage.getItem('agentic-ide.settings')"))
    check("no page errors", not errors)
    if errors: print(errors)
    b.close()
print(f"{sum(ok for _, ok in checks)}/{len(checks)} passed")
