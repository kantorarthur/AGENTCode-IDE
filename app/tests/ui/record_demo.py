"""Records the README's demo: the real interface (production build) with the backend mocked, driven
like a user would, with a visible cursor. Writes the page's frames (Chrome's screencast) and a timeline
of the clicks; make_demo_gif.py turns them into docs/demo.gif.

    npm run build && npx vite preview --port 4173 --strictPort   # in app/, keep it running
    python3 tests/ui/record_demo.py /tmp/agentcode-demo
"""

import base64
import json
import os
import shutil
import subprocess
import sys
import time

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/agentcode-demo"
PROJECT = "/tmp/order-book"
# The GIF is about 1100 px wide: a window this size stays readable, and zooms of up to about 1.5x
# barely enlarge the pixels.
WIDTH, HEIGHT = 1440, 900

# The demo project before the agent's change: insert sorts the whole book every time.
ORDER_BOOK_CPP = """#include "order_book.hpp"

#include <algorithm>

namespace
{
bool byPrice(const Order& left, const Order& right)
{
    return left.price < right.price;
}
}

void OrderBook::insert(const Order& order)
{
    orders.push_back(order);
    std::sort(orders.begin(), orders.end(), byPrice);
}

size_t OrderBook::depth() const
{
    return orders.size();
}
"""

mock = open(os.path.join(HERE, "mock_agents.js")).read()

# The demo's project, its backlog and an agent that takes a few seconds, like a real one.
demo = r"""
localStorage.setItem("agentic-ide.recent-projects", JSON.stringify(["/tmp/order-book", "/home/arthur/latency-lab", "/home/arthur/pricing-engine"]));
localStorage.setItem("agentcode.lsp.declined", JSON.stringify(["basedpyright-langserver", "pyright-langserver"]));
window.__root = "/tmp/order-book";
const original = window.__TAURI_INTERNALS__.invoke;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
window.__tasks = [
  { id: "TASK-7", title: "Add stop-loss orders", status: "To Do", priority: "high", assignees: [], labels: [], acceptanceCriteriaCount: 2, acceptanceCriteriaCompleted: 0, ordinal: 1000, createdAt: null,
    description: "Orders that sell when the price falls below a level.", acceptanceCriteria: [{ index: 1, text: "Tests for stop-loss pass", checked: false }, { index: 2, text: "Insert stays O(log n)", checked: false }] },
  { id: "TASK-8", title: "Cancel an order by id", status: "To Do", priority: "medium", assignees: [], labels: [], acceptanceCriteriaCount: 1, acceptanceCriteriaCompleted: 0, ordinal: 1500, createdAt: null, description: "", acceptanceCriteria: [] },
  { id: "TASK-9", title: "Benchmark insert with 1M orders", status: "To Do", priority: "low", assignees: [], labels: [], acceptanceCriteriaCount: 1, acceptanceCriteriaCompleted: 0, ordinal: 2000, createdAt: null, description: "", acceptanceCriteria: [] },
  { id: "TASK-1", title: "Set up CMake", status: "Done", priority: null, assignees: [], labels: [], acceptanceCriteriaCount: 0, acceptanceCriteriaCompleted: 0, ordinal: 0, createdAt: null },
];
window.__changesByTab = {};
const insertOld = "void OrderBook::insert(const Order& order)\n{\n    orders.push_back(order);\n    std::sort(orders.begin(), orders.end(), byPrice);\n}\n";
const insertNew = "void OrderBook::insert(const Order& order)\n{\n    const auto position = std::lower_bound(orders.begin(), orders.end(), order, byPrice);\n    orders.insert(position, order);\n}\n";
const stopOld = "struct Order\n{\n    uint64_t id;\n    int64_t price;\n    uint32_t quantity;\n};\n";
const stopNew = "struct Order\n{\n    uint64_t id;\n    int64_t price;\n    uint32_t quantity;\n    std::optional<int64_t> stopPrice;\n};\n";
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "backlog_status") return { installed: true, initialized: true, statuses: ["To Do", "In Progress", "Done"] };
  if (cmd === "backlog_tasks") return window.__tasks.map(({ description, acceptanceCriteria, ...rest }) => rest);
  if (cmd === "backlog_task") return window.__tasks.find((task) => task.id === args.id);
  if (cmd === "backlog_update") { const task = window.__tasks.find((t) => t.id === args.id); task.status = args.status; if (args.assignee) task.assignees = ["@" + args.assignee]; return null; }
  if (cmd === "pull_plan") return { target: "main", branch: "agentic/" + args.tabId, remote: null, githubCli: false, identity: "Arthur <arthur@example.com>" };
  if (cmd === "pull_history") return [];
  if (cmd === "reviews_load") return { reviews: [], running: [] };
  if (cmd === "undo_outside_scope") return [];
  if (cmd === "start_agent") {
    (window.__starts = window.__starts || []).push(args.args);
    const tabId = args.args.tabId;
    const stop = args.args.prompt.includes("stop-loss");
    const say = (payload) => window.__emit("agent-event", { tabId, kind: "message", payload });
    const tool = (name, input) => say({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
    (async () => {
      await wait(500); tool("Read", { file_path: "include/order_book.hpp" });
      await wait(700); tool("Read", { file_path: "src/order_book.cpp" });
      await wait(800); tool("Edit", { file_path: stop ? "include/order_book.hpp" : "src/order_book.cpp" });
      await wait(800); tool("Bash", { command: "cmake --build build && ctest --test-dir build" });
      await wait(900);
      window.__changesByTab[tabId] = stop
        ? [{ path: "include/order_book.hpp", status: "modified", original: stopOld, modified: stopNew, too_large: false }]
        : [{ path: "src/order_book.cpp", status: "modified", original: insertOld, modified: insertNew, too_large: false }];
      say({ type: "result", subtype: "success", is_error: false, num_turns: 7, total_cost_usd: stop ? 0.38 : 0.21, usage: { input_tokens: 18400, output_tokens: 2100 },
        result: stop ? "Orders now carry an optional stop price, and the book triggers them when the price falls below it. Added two tests; all pass." : "insert() now finds the place with lower_bound and inserts there, so the book stays sorted and the best price is the first element: O(1) instead of a sort on every insert. Tests pass." });
    })();
    return { worktree: "/tmp/order-book/.agentic_ide/worktrees/" + tabId };
  }
  if (cmd === "run_verification") {
    const plan = [["build", "Build", "cmake --build"], ["test", "Tests", "ctest"], ["asan", "Sanitizers", "ASan + UBSan"], ["tidy", "clang-tidy", "clang-tidy"]].map(([id, name, caption]) => ({ key: `cpp::${id}`, group: "C/C++", name, caption, optional: false }));
    window.__emit("verify-plan", { tabId: args.tabId, steps: plan });
    const steps = [];
    for (const entry of plan) {
      await wait(450);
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

# A cursor drawn in the page (the recording has no real one), with a ring on every click.
cursor = r"""
window.addEventListener("DOMContentLoaded", () => {
  const style = document.createElement("style");
  style.textContent = `
    #demo-cursor { position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none; width: 26px; height: 26px; transform: translate(-3px, -2px); filter: drop-shadow(0 2px 3px rgba(0,0,0,.35)); }
    .demo-ring { position: fixed; z-index: 2147483646; pointer-events: none; width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%; border: 2.5px solid #e5484d; animation: demo-ring .55s ease-out forwards; }
    @keyframes demo-ring { from { transform: scale(.6); opacity: 1; } to { transform: scale(3.2); opacity: 0; } }`;
  document.head.appendChild(style);
  const arrow = document.createElement("div");
  arrow.id = "demo-cursor";
  arrow.innerHTML = '<svg viewBox="0 0 24 24" width="26" height="26"><path d="M3 2l7.5 19 2.6-7.6L21 11z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  document.body.appendChild(arrow);
  window.addEventListener("mousemove", (event) => { arrow.style.left = event.clientX + "px"; arrow.style.top = event.clientY + "px"; }, true);
  window.addEventListener("mousedown", (event) => {
    const ring = document.createElement("div");
    ring.className = "demo-ring"; ring.style.left = event.clientX + "px"; ring.style.top = event.clientY + "px";
    document.body.appendChild(ring); setTimeout(() => ring.remove(), 700);
  }, true);
});
"""


def main():
    shutil.rmtree(PROJECT, ignore_errors=True)
    shutil.copytree(os.path.join(HERE, "fixture", "lspdemo"), PROJECT)
    with open(os.path.join(PROJECT, "src", "order_book.cpp"), "w") as file:
        file.write(ORDER_BOOK_CPP)
    os.makedirs(OUT, exist_ok=True)
    frames_dir = os.path.join(OUT, "frames")
    shutil.rmtree(frames_dir, ignore_errors=True)
    os.makedirs(frames_dir)
    frames = []
    bridge = subprocess.Popen([sys.executable, os.path.join(HERE, "lsp_bridge.py")], cwd=PROJECT, env={**os.environ, "UI_DEMO_PROJECT": PROJECT}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    time.sleep(1.5)
    timeline = []
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            context = browser.new_context(viewport={"width": WIDTH, "height": HEIGHT}, color_scheme="light")
            page = context.new_page()
            screencast = context.new_cdp_session(page)

            def on_frame(event):
                name = os.path.join(frames_dir, f"{len(frames):05d}.png")
                with open(name, "wb") as file:
                    file.write(base64.b64decode(event["data"]))
                frames.append({"file": os.path.basename(name), "t": event["metadata"]["timestamp"]})
                screencast.send("Page.screencastFrameAck", {"sessionId": event["sessionId"]})

            screencast.on("Page.screencastFrame", on_frame)
            screencast.send("Page.startScreencast", {"format": "png", "everyNthFrame": 1})
            start = time.time()
            page.add_init_script(mock)
            page.add_init_script(demo)
            page.add_init_script(cursor)
            position = [WIDTH * 0.62, HEIGHT * 0.78]

            def mark(name, box=None):
                entry = {"name": name, "t": round(time.time() - start, 3)}
                if box:
                    entry["box"] = [round(value) for value in (box["x"], box["y"], box["width"], box["height"])]
                timeline.append(entry)

            def glide(x, y, steps=28):
                page.mouse.move(x, y, steps=steps)
                position[:] = [x, y]

            def click(locator, name, pause=0.35, steps=28):
                locator.wait_for(state="visible")
                box = locator.bounding_box()
                x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
                mark(f"{name}:approach", box)
                glide(x, y, steps)
                page.wait_for_timeout(int(pause * 1000))
                mark(name, box)
                page.mouse.down(); page.wait_for_timeout(90); page.mouse.up()

            def typing(locator, text, name):
                mark(f"{name}:start", locator.bounding_box())
                locator.press_sequentially(text, delay=55)
                mark(f"{name}:end", locator.bounding_box())

            page.goto("http://localhost:4173/")
            page.wait_for_timeout(600)
            page.mouse.move(*position)
            mark("welcome")
            page.wait_for_timeout(1800)

            # Open the project from the recent list.
            click(page.get_by_title("/tmp/order-book", exact=True), "open-project", pause=0.6, steps=40)
            page.wait_for_timeout(1900)
            mark("project-open")

            # A look at the code.
            tree = page.get_by_role("tree")
            click(tree.get_by_role("treeitem", name="src"), "open-src")
            page.wait_for_timeout(400)
            click(tree.get_by_role("treeitem", name="order_book.cpp"), "open-file")
            page.wait_for_timeout(1600)

            # Deploy an agent on src/ only.
            click(page.locator("aside[aria-label=Agents]").get_by_role("button", name="Deploy agent"), "deploy")
            page.wait_for_timeout(500)
            dialog = page.get_by_role("dialog")
            mark("deploy-dialog", dialog.bounding_box())
            name = page.get_by_label("Name")
            name.press("Control+a")
            typing(name, "Optimizer", "name")
            page.wait_for_timeout(300)
            click(dialog.get_by_role("button", name="Choose files"), "choose-files")
            page.wait_for_timeout(500)
            scope = page.get_by_role("dialog", name="What Optimizer works on")
            mark("scope-dialog", scope.bounding_box())
            click(scope.get_by_role("radio", name="Only what I choose"), "only-chosen")
            page.wait_for_timeout(300)
            click(scope.get_by_label("src", exact=True), "check-src")
            page.wait_for_timeout(500)
            click(scope.get_by_role("button", name="Save"), "save-scope")
            page.wait_for_timeout(600)
            click(dialog.get_by_role("button", name="Deploy", exact=True), "deploy-confirm")
            page.wait_for_timeout(900)

            # Give it a task in the chat; it works, its change is built and tested.
            box = page.get_by_label("Message to Optimizer")
            click(box, "message")
            typing(box, "Keep the book sorted on insert, so the best price is O(1).", "message")
            page.wait_for_timeout(300)
            click(page.get_by_role("button", name="Send"), "send")
            mark("agent-working")
            page.wait_for_timeout(7200)
            mark("agent-done")
            page.wait_for_timeout(1200)

            # Tasks from the backlog: give one to a new agent.
            click(page.locator("header button[title^='Tasks and pull requests']"), "board")
            page.wait_for_timeout(1300)
            mark("board-open")
            card = page.get_by_role("region", name="To do").get_by_role("article", name="Add stop-loss orders")
            click(card.get_by_role("button", name="Give to agent"), "give")
            page.wait_for_timeout(500)
            menu = page.get_by_role("menu")
            mark("give-menu", menu.bounding_box())
            click(menu.get_by_role("menuitem", name="Sonnet 5.5 API key"), "give-new-agent", pause=0.5)
            page.wait_for_timeout(1500)
            mark("task-working")
            page.wait_for_timeout(5600)
            mark("task-done", page.get_by_role("region", name="Waiting for review").bounding_box())
            glide(WIDTH * 0.62, HEIGHT * 0.86)
            page.wait_for_timeout(2200)
            mark("end")
            screencast.send("Page.stopScreencast")
            context.close()
            browser.close()
    finally:
        os.killpg(bridge.pid, 9)
    for frame in frames:
        frame["t"] = round(frame["t"] - start, 3)
    json.dump({"width": WIDTH, "height": HEIGHT, "timeline": timeline, "frames": frames}, open(os.path.join(OUT, "timeline.json"), "w"), indent=1)
    print(f"{OUT}: {len(frames)} frames, {len(timeline)} marks, {timeline[-1]['t']} s")


if __name__ == "__main__":
    main()
