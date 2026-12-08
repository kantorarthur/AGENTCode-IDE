import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
oc = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__oc = { path: null, keys: {} };
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  const oc = window.__oc;
  if (cmd === "opencode_status") return { path: oc.path, installable: true, services: [["openrouter","OpenRouter"],["deepseek","DeepSeek"],["google","Gemini"],["mistral","Mistral"]].map(([id, name]) => ({ id, name, connected: !!oc.keys[id] })) };
  if (cmd === "install_tool" && args.tool === "opencode") { (window.__installs = window.__installs || []).push(args.tool); oc.path = "C:/Users/Kanto/AppData/opencode.exe"; return "installed"; }
  if (cmd === "opencode_set_key") { oc.keys[args.service] = args.key; return null; }
  if (cmd === "opencode_delete_key") { delete oc.keys[args.service]; return null; }
  if (cmd === "opencode_models") {
    const all = [];
    if (oc.keys.openrouter) all.push({ id: "openrouter/qwen/qwen3-coder", name: "Qwen3 Coder 480B A35B", service: "openrouter", inputCost: 0.3, outputCost: 1, context: 262144, released: "2025-07-22" },
                                     { id: "openrouter/deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro", service: "openrouter", inputCost: 0.9, outputCost: 1.5, context: 1048576, released: "2026-04-24" });
    if (oc.keys.google) all.push({ id: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro", service: "google", inputCost: 1.25, outputCost: 10, context: 1048576, released: "2025-03-20" });
    return all;
  }
  if (cmd === "core_call" && args.method === "forecast.run") (window.__forecasts = window.__forecasts || []).push(args.params);
  if (cmd === "start_agent" && args.args.provider === "opencode") {
    (window.__starts = window.__starts || []).push(args.args);
    const tabId = args.args.tabId;
    setTimeout(() => window.__emitAgent({ tabId, kind: "session", payload: { threadId: "ses_123" } }), 100);
    setTimeout(() => window.__emitAgent({ tabId, kind: "activity", payload: "edit heapsort.py" }), 200);
    setTimeout(() => window.__emitAgent({ tabId, kind: "result", payload: { success: true, text: "heapsort.py is written and sorts in place.", inputTokens: 5200, outputTokens: 800, turns: 1, costUsd: 0.0042 } }), 400);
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
    page.add_init_script(mock); page.add_init_script(oc)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Connect agents").click(); page.wait_for_timeout(400)
    dialog = page.get_by_role("dialog")
    labels = [l.strip().lower() for l in dialog.locator("section").all_inner_texts()]
    check("OpenCode right after local open-source", labels[1].startswith("open-source models in the cloud"))
    check("not installed yet", dialog.get_by_text("Not installed").count() == 1)
    dialog.get_by_role("button", name="Install OpenCode").click(); page.wait_for_timeout(600)
    check("installed through AGENTCode", page.evaluate("window.__installs") == ["opencode"])
    check("key fields for the four services", all(dialog.get_by_label(name, exact=True).count() == 1 for name in ["OpenRouter", "DeepSeek", "Gemini", "Mistral"]))
    check("no key yet", dialog.get_by_text("No key yet").count() == 1)
    dialog.get_by_label("OpenRouter", exact=True).fill("sk-or-123"); dialog.get_by_label("OpenRouter", exact=True).locator("xpath=..").get_by_role("button", name="Save").click(); page.wait_for_timeout(500)
    check("key saved", page.evaluate("window.__oc.keys.openrouter") == "sk-or-123")
    check("field cleared, says saved", dialog.get_by_label("OpenRouter", exact=True).input_value() == "" and "Key saved" in dialog.get_by_label("OpenRouter", exact=True).get_attribute("placeholder"))
    check("its models counted", dialog.get_by_text("2 models").count() == 1)
    page.screenshot(path=f"{SHOTS}/opencode_settings.png")
    dialog.get_by_role("button", name="Close", exact=True).click(); page.wait_for_timeout(300)
    check("start page: OpenCode ready", page.locator("div", has_text="OpenCode").filter(has_text="Ready").count() > 0)

    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    page.locator("aside[aria-label=Agents]").get_by_role("button", name="Deploy agent").click(); page.wait_for_timeout(300)
    options = [o.strip() for o in page.get_by_label("Model").locator("option").all_inner_texts()]
    check("OpenRouter models listed before Claude", options.index("Qwen3 Coder 480B A35B · OpenRouter · OpenCode") < options.index("Opus 5.5 · Anthropic API"))
    page.get_by_label("Model").select_option("openrouter/deepseek/deepseek-v4-pro")
    page.get_by_label("Name").fill("Deep"); page.get_by_role("button", name="Deploy", exact=True).click(); page.wait_for_timeout(600)
    page.get_by_label("Message to Deep").fill("create heapsort.py")
    page.wait_for_timeout(1500)
    sent = page.evaluate("(window.__forecasts || []).at(-1)")
    check("forecast asked with the model's prices, OpenCode's share and no cache", sent and sent["model"] == "openrouter/deepseek/deepseek-v4-pro" and sent["pricing"] == {"input_per_million": 0.9, "output_per_million": 1.5} and sent["overhead_tokens"] == 11000 and sent["prompt_cache"] is False)
    check("an estimate is shown", page.get_by_text("≈ $").count() >= 1 or page.get_by_text("Per token", exact=True).count() >= 1)
    page.get_by_role("button", name="Send").click(); page.wait_for_timeout(1500)
    start = page.evaluate("window.__starts.at(-1)")
    check("runs on OpenCode with the model's full id", start["provider"] == "opencode" and start["model"] == "openrouter/deepseek/deepseek-v4-pro")
    check("the answer shows", page.get_by_text("heapsort.py is written and sorts in place.").count() == 1)
    check("with what it cost", page.get_by_text("$0.0042").count() >= 1 or page.get_by_text("$0.00").count() >= 1)
    check("bar shows the model and OpenCode", "DeepSeek V4 Pro · OpenRouter" in page.get_by_title("The agent's model; deploy another agent to use a different one").first.inner_text())
    page.get_by_label("Message to Deep").fill("add a test"); page.get_by_role("button", name="Send").click(); page.wait_for_timeout(1200)
    check("second message continues the session", page.evaluate("window.__starts.at(-1).threadId") == "ses_123")
    page.screenshot(path=f"{SHOTS}/opencode_agent.png")

    page.locator("header").get_by_role("button", name="Settings").click(); page.wait_for_timeout(400)
    dialog = page.get_by_role("dialog")
    dialog.get_by_role("button", name="Remove the OpenRouter key").click(); page.wait_for_timeout(500)
    check("key removed, models gone", dialog.get_by_text("No key yet").count() == 1 and page.evaluate("Object.keys(window.__oc.keys).length") == 0)
    check("no page errors", not errors)
    if errors: print(errors[:3])
    b.close()
print(f"{sum(ok for _, ok in checks)}/{len(checks)} passed")
