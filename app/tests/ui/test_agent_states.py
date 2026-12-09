"""What an agent shows when a run costs money, dies at once, or is stopped; files clicked twice; no keyring."""
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
mock = open(os.path.join(HERE, "mock_agents.js")).read()
extra = r"""
const original = window.__TAURI_INTERNALS__.invoke;
const agent = (id, name, provider, model) => ({ id, name, provider, model, skills: [], sessionId: "s-" + id, threadId: null, started: false, costUsd: null, messages: [] });
window.__agents = [agent("cloud-1", "Cloud", "opencode", "openrouter/qwen/qwen3-coder"), agent("plan-1", "Plan", "openai-chatgpt", "gpt-5.5")];
window.__reads = [];
localStorage.setItem("agentic-ide.recent-projects", JSON.stringify(["/tmp/lspdemo", "/tmp/OTHER"]));
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  // As on a Linux desktop without a Secret Service.
  if (window.__noKeyring && (cmd === "api_key_status" || cmd === "chatgpt_status")) throw "no secret service";
  if (cmd === "local_models") { window.__localAsked = true; return ["qwen3-coder:30b"]; }
  if (cmd === "read_project_file") { window.__reads.push(args.path); await new Promise((done) => setTimeout(done, 300)); }
  if (cmd === "stop_agent") return !!window.__stopped;
  if (cmd === "start_agent") {
    const tabId = args.args.tabId;
    if (window.__diesAtOnce) {
      // The events come before the answer to start_agent.
      window.__emitAgent({ tabId, kind: "error", payload: "Cannot start Codex: not found" });
      window.__emitAgent({ tabId, kind: "exited", payload: { code: null } });
    } else if (!window.__silent) {
      setTimeout(() => window.__emitAgent({ tabId, kind: "result", payload: { success: true, text: "Done here.", inputTokens: 10, outputTokens: 5, turns: 1, costUsd: tabId === "cloud-1" ? 0.42 : 0 } }), 200);
    }
    return { worktree: null };
  }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(extra)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    panel = page.locator("aside[aria-label=Agents]")
    saved = lambda id: next(a for a in page.evaluate("window.__saved") if a["id"] == id)
    def send(name, text):
        if page.get_by_label(f"Message to {name}").count() == 0:
            panel.get_by_role("option", name=name).click(); page.wait_for_timeout(300)
        page.get_by_label(f"Message to {name}").fill(text); page.get_by_role("button", name="Send").click(); page.wait_for_timeout(900)
    stop = lambda: page.get_by_role("button", name="Stop", exact=True).last

    send("Cloud", "sort it")
    check("a paid run on OpenCode is counted", abs(saved("cloud-1")["costUsd"] - 0.42) < 1e-9 and "$0.42" in page.locator("header").inner_text())
    send("Cloud", "again")
    check("and added to the next one", abs(saved("cloud-1")["costUsd"] - 0.84) < 1e-9)
    send("Plan", "sort it")
    check("a run on the ChatGPT plan has no price", saved("plan-1")["costUsd"] is None)

    page.evaluate("window.__diesAtOnce = true")
    send("Plan", "once more")
    check("an agent that dies at once is not left running", stop().is_disabled() and "exited before finishing" in saved("plan-1")["messages"][-1]["text"])
    page.evaluate("window.__diesAtOnce = false; window.__silent = true")
    send("Plan", "and again")
    check("a running agent can be stopped", stop().is_enabled())
    stop().click(); page.wait_for_timeout(400)
    check("Stop frees an agent nothing runs for any more", stop().is_disabled())

    page.get_by_role("treeitem", name="src").click(); page.wait_for_timeout(200)
    page.get_by_role("treeitem", name="order_book.cpp").dblclick(); page.wait_for_timeout(1200)
    check("a double click reads the file twice", page.evaluate("window.__reads.filter((path) => path === 'src/order_book.cpp').length") == 2)
    page.locator(".monaco-editor").first.click(); page.keyboard.type("x"); page.wait_for_timeout(400)
    asked = []
    page.once("dialog", lambda dialog: (asked.append(dialog.message), dialog.dismiss()))
    page.get_by_role("button", name="Change project").click(); page.get_by_role("menuitem", name="OTHER").click(); page.wait_for_timeout(500)
    check("and opens it once", len(asked) == 1 and asked[0].startswith("src/order_book.cpp has unsaved changes"))
    check("no page errors", not errors)

    # Without a keyring: no saved keys, everything else works.
    page = b.new_page(viewport={"width": 1920, "height": 1080})
    page.add_init_script("window.__noKeyring = true; localStorage.setItem('agentic-ide.settings', JSON.stringify({ localServer: 'http://localhost:11434/v1' }))")
    page.add_init_script(mock); page.add_init_script(extra)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    check("the missing keyring is reported", "cannot be read: no secret service" in page.get_by_role("alert").first.inner_text())
    check("local models are still listed", page.evaluate("window.__localAsked") is True)
    page.keyboard.press("Escape"); page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    check("the skills are still there", page.get_by_text("Strict sanitizers").count() >= 1)
    b.close()
print(errors, sum(checks), "of", len(checks))
