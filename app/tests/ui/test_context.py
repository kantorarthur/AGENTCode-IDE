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
  if (cmd === "local_models") return window.__made ? ["qwen3.5:4b", "qwen3.5:4b-32k"] : ["qwen3.5:4b"];
  if (cmd === "local_longer_context") {
    (window.__lengthen = window.__lengthen || []).push(args);
    if (window.__lmstudio) throw "AGENTCode can raise the context only on Ollama. In LM Studio, set Context Length to 32768 in the model's load settings and load it again.";
    window.__made = true; return { model: args.model + "-32k", context: 32768 };
  }
  if (cmd === "start_agent" && args.args.provider === "local" && !args.args.model.endsWith("-32k")) {
    (window.__starts = window.__starts || []).push(args.args);
    const tabId = args.args.tabId;
    setTimeout(() => window.__emitAgent({ tabId, kind: "message", payload: { type: "result", subtype: "error", is_error: true, num_turns: 1, total_cost_usd: 0,
      result: "stream disconnected before completion: request (7646 tokens) exceeds the available context size (4096 tokens), try increasing it" } }), 300);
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
    page.get_by_label("Model").select_option("qwen3.5:4b")
    page.get_by_label("Name").fill("Qwen"); page.get_by_role("button", name="Deploy", exact=True).click(); page.wait_for_timeout(600)
    page.get_by_label("Message to Qwen").fill("create heapsort.py and implement heapsort"); page.get_by_role("button", name="Send").click(); page.wait_for_timeout(1500)
    card = page.get_by_label("Context too short")
    check("the error is explained", card.count() == 1 and "too little room" in card.inner_text())
    check("names the model and the numbers", "qwen3.5:4b" in card.inner_text() and "4,096" in card.inner_text() and "7,000" in card.inner_text())
    page.screenshot(path=f"{SHOTS}/context_card.png")
    card.get_by_role("button", name="Use a 32k context and retry").click(); page.wait_for_timeout(2500)
    check("asked Ollama for the agent's model", page.evaluate("window.__lengthen[0]") == {"server": "http://localhost:11434/v1", "model": "qwen3.5:4b"})
    starts = page.evaluate("window.__starts")
    check("the message was sent again on the new model", len(starts) == 2 and starts[1]["model"] == "qwen3.5:4b-32k" and starts[1]["prompt"].endswith("create heapsort.py and implement heapsort"))
    check("a note says which model", page.get_by_text("Now on qwen3.5:4b-32k, with room for 32k tokens").count() == 1)
    check("the card is gone after a good answer", page.get_by_label("Context too short").count() == 0)
    check("the bar shows the new model", "qwen3.5:4b-32k" in page.get_by_title("The agent's model; deploy another agent to use a different one").first.inner_text())
    page.screenshot(path=f"{SHOTS}/context_fixed.png")

    # LM Studio: the button explains instead.
    page.evaluate("window.__lmstudio = true; window.__made = false")
    page.locator("aside[aria-label=Agents]").get_by_role("button", name="Deploy agent").click(); page.wait_for_timeout(300)
    page.get_by_label("Model").select_option("qwen3.5:4b")
    page.get_by_label("Name").fill("Second"); page.get_by_role("button", name="Deploy", exact=True).click(); page.wait_for_timeout(600)
    page.get_by_label("Message to Second").fill("hello"); page.get_by_role("button", name="Send").click(); page.wait_for_timeout(1500)
    card = page.get_by_label("Context too short")
    card.get_by_role("button", name="Use a 32k context and retry").click(); page.wait_for_timeout(800)
    check("not Ollama: says what to do in LM Studio", card.get_by_text("only on Ollama").count() == 1)
    check("button usable again", card.get_by_role("button", name="Use a 32k context and retry").is_enabled())
    check("no page errors", not errors)
    if errors: print(errors)
    b.close()
print(f"{sum(ok for _, ok in checks)}/{len(checks)} passed")
