"""Takes the README's screenshots (docs/screenshots/*.png) from the real interface with the backend
mocked, one per highlight.

    npm run build && npx vite preview --port 4173 --strictPort &   # in app/
    python3 tests/ui/shoot_readme.py ../docs/screenshots
"""

import os
import shutil
import subprocess
import sys
import time

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "..", "..", "..", "docs", "screenshots"))
PROJECT = "/tmp/order-book"
WIDTH, HEIGHT = 1440, 900

sys.path.insert(0, HERE)
from record_demo import ORDER_BOOK_CPP  # noqa: E402

mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()

extras = r"""
window.__root = "/tmp/order-book";
localStorage.setItem("agentic-ide.settings", JSON.stringify({ localServer: "http://localhost:11434/v1", theme: "light" }));
localStorage.setItem("agentcode.lsp.declined", JSON.stringify(["basedpyright-langserver", "pyright-langserver"]));
const original = window.__TAURI_INTERNALS__.invoke;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
window.__tasks = [
  { id: "TASK-7", title: "Add stop-loss orders", status: "To Do", priority: "high", assignees: [], labels: [], acceptanceCriteriaCount: 2, acceptanceCriteriaCompleted: 0, ordinal: 1000, createdAt: null },
  { id: "TASK-8", title: "Cancel an order by id", status: "To Do", priority: "medium", assignees: [], labels: [], acceptanceCriteriaCount: 1, acceptanceCriteriaCompleted: 0, ordinal: 1500, createdAt: null },
  { id: "TASK-9", title: "Benchmark insert with 1M orders", status: "To Do", priority: "low", assignees: [], labels: [], acceptanceCriteriaCount: 1, acceptanceCriteriaCompleted: 0, ordinal: 2000, createdAt: null },
];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "local_models") return ["qwen3-coder:30b", "gpt-oss:20b", "deepseek-coder-v2:16b", "llama3.3:70b"];
  if (cmd === "opencode_status") return { path: "C:/Users/you/AppData/Local/AGENTCode/tools/opencode.exe", installable: true, services: [["openrouter", "OpenRouter", true], ["deepseek", "DeepSeek", false], ["google", "Gemini", true], ["mistral", "Mistral", false]].map(([id, name, connected]) => ({ id, name, connected })) };
  if (cmd === "opencode_models") return [
    { id: "openrouter/qwen/qwen3-coder", name: "Qwen3 Coder 480B A35B", service: "openrouter", inputCost: 0.3, outputCost: 1, context: 262144, released: "2025-07-22" },
    { id: "openrouter/deepseek/deepseek-v4-pro", name: "DeepSeek V4 Pro", service: "openrouter", inputCost: 0.9, outputCost: 1.5, context: 1048576, released: "2026-04-24" },
    { id: "openrouter/moonshotai/kimi-k3", name: "Kimi K3", service: "openrouter", inputCost: 0.6, outputCost: 2.5, context: 262144, released: "2026-05-02" },
    { id: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro", service: "google", inputCost: 1.25, outputCost: 10, context: 1048576, released: "2025-03-20" }];
  if (cmd === "backlog_status") return { installed: true, initialized: true, statuses: ["To Do", "In Progress", "Done"] };
  if (cmd === "backlog_tasks") return window.__tasks;
  if (cmd === "pull_plan") return { target: "main", branch: "agentic/" + args.tabId, remote: null, githubCli: true, identity: "You <you@example.com>" };
  if (cmd === "pull_history") return [{ tabId: "docs-e5", agent: "Docs", title: "README for the public API.", branch: "agentic/docs-e5", target: "main", outcome: "merged", commit: "72c6bff", pushed: true, url: null, files: ["README.md"], at: Date.now() - 86000000 }];
  if (cmd === "reviews_load") return { reviews: [], running: [] };
  if (cmd === "run_verification") {
    const plan = [["build", "Build", "cmake --build"], ["test", "Tests", "ctest"], ["asan", "Sanitizers", "ASan + UBSan"], ["tidy", "clang-tidy", "clang-tidy"]].map(([id, name, caption]) => ({ key: `cpp::${id}`, group: "C/C++", name, caption, optional: false }));
    window.__emit("verify-plan", { tabId: args.tabId, steps: plan });
    const steps = [];
    for (const entry of plan) {
      await wait(150);
      const step = { key: entry.key, group: entry.group, name: entry.name, status: "pass", summary: entry.name === "Tests" ? "48 passed" : "pass", detail: null };
      steps.push(step);
      window.__emit("verify-progress", { tabId: args.tabId, step });
    }
    return { needsTrust: null, steps, warnings: [] };
  }
  return original(cmd, args);
};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = window.__TAURI_EVENT_PLUGIN_INTERNALS__ || { unregisterListener() {} };
"""


def fresh_project():
    shutil.rmtree(PROJECT, ignore_errors=True)
    shutil.copytree(os.path.join(HERE, "fixture", "lspdemo"), PROJECT)
    with open(os.path.join(PROJECT, "src", "order_book.cpp"), "w") as file:
        file.write(ORDER_BOOK_CPP)


def tree_shot(browser):
    """The agent tree has its own scenario: agents in every state, one with helpers at work."""
    page = browser.new_page(viewport={"width": WIDTH, "height": 900}, device_scale_factor=1.5, color_scheme="light")
    for script in (mock, open(os.path.join(HERE, "scenario_tree.js")).read()):
        page.add_init_script(script)
    page.goto("http://localhost:4173/")
    page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click()
    page.wait_for_timeout(1500)
    page.locator("header").get_by_role("button", name="Agent tree").click()
    page.wait_for_timeout(500)
    helper = lambda **update: page.evaluate("(update) => window.__helper('lead-1', update)", update)
    page.evaluate("window.__verifyByTab = { 'feed-1': 'fail' }; window.__changesByTab['feed-1'] = window.__changesByTab['latency-1']")
    page.evaluate("window.__emitAgent({ tabId: 'feed-1', kind: 'result', payload: { success: true, text: 'ok', inputTokens: 1, outputTokens: 1, turns: 1, costUsd: 0 } })")
    page.get_by_label("Message Lead", exact=True).fill("Make the parser reject every malformed message, and prove it with tests.")
    page.keyboard.press("Enter")
    page.wait_for_timeout(300)
    helper(id="a", name="general-purpose", task="Fuzz the message parser", prompt="Write a fuzz target for src/parser.cpp and run it for a minute.", status="running", model="claude-sonnet-5-5")
    helper(id="b", name="Explore", task="List every place that reads a length field", prompt="Find them.", status="running", model="claude-haiku-5-5")
    helper(id="c", parent="a", name="Explore", task="Collect sample messages", status="running", model="claude-haiku-5-5")
    for step in ("Reading src/parser.cpp", "Writing tests/fuzz_parser.cpp", "Running cmake --build build --target fuzz_parser", "Running ./build/fuzz_parser -max_total_time=60"):
        helper(id="a", step=step, tokens=31200)
    helper(id="c", step="Reading tools/feed.go", tokens=8400)
    helper(id="b", status="done", answer="Four places, and two of them trust the length without checking it.", tokens=12900)
    page.evaluate("window.__step('lead-1', 'Edit', { file_path: 'src/parser.cpp' })")
    page.mouse.move(WIDTH - 5, 895)
    page.wait_for_timeout(9000)
    page.screenshot(path=os.path.join(OUT, "agent-tree.png"))
    print("saved agent-tree")
    page.close()


def main():
    os.makedirs(OUT, exist_ok=True)
    fresh_project()
    bridge = subprocess.Popen([sys.executable, os.path.join(HERE, "lsp_bridge.py")], cwd=PROJECT, env={**os.environ, "UI_DEMO_PROJECT": PROJECT}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    time.sleep(1.5)
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            tree_shot(browser)
            page = browser.new_page(viewport={"width": WIDTH, "height": HEIGHT}, device_scale_factor=1.5, color_scheme="light")
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            for script in (mock, scenario, extras):
                page.add_init_script(script)

            def shot(name, **options):
                page.mouse.move(WIDTH - 5, HEIGHT - 5)
                page.wait_for_timeout(300)
                page.screenshot(path=os.path.join(OUT, f"{name}.png"), **options)
                print("saved", name)

            def padded(box, pad=12):
                return {"x": max(0, box["x"] - pad), "y": max(0, box["y"] - pad), "width": min(WIDTH, box["width"] + 2 * pad), "height": min(HEIGHT, box["height"] + 2 * pad)}

            page.goto("http://localhost:4173/")
            page.wait_for_timeout(1500)

            # 1. Open-source agents: the model server on this computer, and OpenCode's services.
            page.locator("header").get_by_role("button", name="Settings").click()
            page.wait_for_timeout(800)
            dialog = page.get_by_role("dialog")
            shot("open-source-agents", clip=padded(dialog.bounding_box(), 0))
            dialog.get_by_role("button", name="Close", exact=True).click()
            page.wait_for_timeout(300)

            # 2. Agents, each in its own worktree.
            page.get_by_role("button", name="Add project").click()
            page.wait_for_timeout(2200)
            panel = page.locator("aside[aria-label=Agents]")
            panel.get_by_role("option", name="Reviewer").click()
            page.wait_for_timeout(1200)
            shot("agents")

            # 3. Watch it work, then its changes are built and tested.
            panel.get_by_role("option", name="Optimizer").click()
            page.wait_for_timeout(800)
            page.get_by_label("Message to Optimizer").fill("Keep the book sorted on insert, so the best price is O(1). Measure insert before and after.")
            page.get_by_role("button", name="Send").click()
            page.wait_for_timeout(3500)
            shot("watch-and-approve")

            # 4. Tasks and pull requests.
            page.locator("header button[title^='Tasks and pull requests']").click()
            page.wait_for_timeout(1500)
            shot("tasks-and-pull-requests")
            page.locator("header button[title='Back to the editor']").click()
            page.wait_for_timeout(600)

            # 5. The files an agent may change, and its skills (Optimizer is still selected).
            panel.get_by_role("region", name="What Optimizer works on").get_by_role("button", name="Change").click()
            page.wait_for_timeout(400)
            scope = page.get_by_role("dialog", name="What Optimizer works on")
            scope.get_by_role("radio", name="Only what I choose").click()
            scope.get_by_role("tree").get_by_role("button", name="Open src").click()
            scope.get_by_label("src", exact=True).check()
            scope.get_by_role("tree").get_by_role("button", name="Open include").click()
            scope.get_by_label("order_book.hpp").check()
            page.wait_for_timeout(300)
            shot("files-and-skills")
            scope.get_by_role("button", name="Save").click()
            page.wait_for_timeout(400)

            # 6. The cost before sending.
            box = page.get_by_label("Message to Optimizer")
            box.fill("Add a benchmark for insert with 1M orders and report the median in the README.")
            page.wait_for_timeout(2000)
            # The message box with its suggestion above and the estimate (≈ $) in its corner.
            parts = [box.bounding_box(), page.get_by_text("Suggestion", exact=True).bounding_box(), page.get_by_text("≈ $").first.bounding_box(), page.get_by_text("Verify on finish").first.bounding_box()]
            left = min(part["x"] for part in parts) - 24
            top = min(part["y"] for part in parts) - 16
            right = max(part["x"] + part["width"] for part in parts) + 24
            bottom = max(part["y"] + part["height"] for part in parts) + 12
            shot("cost-forecast", clip={"x": left, "y": top, "width": right - left, "height": bottom - top})

            # 7. The editor: a language server's completion and the terminal (the chat tabs closed).
            for name in ("Optimizer", "Reviewer"):
                close = page.get_by_role("button", name=f"Close the tab of {name}")
                if close.count():
                    close.first.click()
                    page.wait_for_timeout(200)
            page.get_by_role("tree").get_by_role("treeitem", name="src").click()
            page.wait_for_timeout(300)
            page.get_by_role("tree").get_by_role("treeitem", name="order_book.cpp").click()
            page.wait_for_timeout(2500)
            page.get_by_role("button", name="Terminal in the project folder").click()
            page.wait_for_timeout(800)
            editor = page.locator(".monaco-editor").first
            editor.click()
            page.keyboard.press("Control+End")
            page.keyboard.press("Enter")
            page.keyboard.type("void OrderBook::clear()\n{\norders.")
            page.wait_for_timeout(4000)
            shot("editor")
            browser.close()
            if errors:
                print("page errors:", errors)
    finally:
        os.killpg(bridge.pid, 9)


if __name__ == "__main__":
    main()
