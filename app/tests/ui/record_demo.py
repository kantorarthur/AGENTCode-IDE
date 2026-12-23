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

scenario = open(os.path.join(HERE, "scenario_tree.js")).read()

# On top of the agent tree's scenario: a backlog, and agents that work for a few seconds, like real
# ones, when they are given something. Lead starts helpers.
demo = r"""
localStorage.setItem("agentcode.lsp.declined", JSON.stringify(["basedpyright-langserver", "pyright-langserver"]));
window.__root = "/tmp/order-book";
const task = (id, title, status, priority) => ({ id, title, status, priority, assignees: [], labels: [], acceptanceCriteriaCount: 2, acceptanceCriteriaCompleted: 0, ordinal: 1000, createdAt: null, description: "", acceptanceCriteria: [] });
window.__tasks = [task("TASK-7", "Add stop-loss orders", "To Do", "high"), task("TASK-8", "Cancel an order by id", "To Do", "medium"), task("TASK-9", "Benchmark insert with 1M orders", "To Do", "low"), task("TASK-4", "Remove the allocation from insert", "In Progress", "high")];
Object.assign(window.__agents.find((agent) => agent.id === "latency-1"), { taskId: "TASK-4" });
window.__agents.find((agent) => agent.id === "latency-1").messages[0].text = "Task TASK-4 from the project's backlog: Remove the allocation from insert";
window.__agents.find((agent) => agent.id === "feed-1").messages[0].text = "Parse the add-order message in tools/feed.go.";
window.__reviews = [];
window.__history = [{ tabId: "docs-0", agent: "Docs", title: "README for the public API", branch: "agentic/docs-0", target: "main", outcome: "merged", commit: "72c6bff", pushed: true, url: null, files: ["README.md"], at: Date.now() - 86400000, uncommitted: false }];
window.__verifyByTab = { "feed-1": "fail" };
window.__changesByTab["feed-1"] = [{ path: "tools/feed.go", status: "modified", original: "a\n", modified: "b\nc\n", too_large: false }];
const parser = [
  { path: "src/parser.cpp", status: "modified", original: "bool parse(View bytes, Message& out)\n{\n    const auto length = bytes[0];\n    return read(bytes, length, out);\n}\n", modified: "bool parse(View bytes, Message& out)\n{\n    if(bytes.empty())\n        return false;\n\n    const auto length = bytes[0];\n    if(length > bytes.size())\n        return false;\n\n    return read(bytes, length, out);\n}\n", too_large: false },
  { path: "tests/fuzz_parser.cpp", status: "added", original: "", modified: "FUZZ_TEST(Parser, RejectsMalformed);\nTEST(Parser, Empty);\nTEST(Parser, TooLong);\n", too_large: false },
];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function lead() {
  const helper = (id, update) => window.__helper("lead-1", { id, ...(update.status === "done" ? { endedAt: Date.now() } : {}), ...update });
  const step = (name, input) => window.__step("lead-1", name, input);
  await wait(250); step("Read", { file_path: "src/parser.cpp" });
  await wait(350); helper("a", { name: "general-purpose", task: "Fuzz the message parser", prompt: "Write a fuzz target for src/parser.cpp, run it for a minute and list what breaks it.", status: "running", model: "claude-sonnet-5-5", step: "Reading src/parser.cpp" });
  await wait(330); helper("b", { name: "Explore", task: "Find every length that is trusted", prompt: "Look for lengths read from a message and used without a check.", status: "running", model: "claude-haiku-5-5", step: "Searching for length" });
  await wait(380); helper("c", { parent: "a", name: "Explore", task: "Collect sample messages", status: "running", model: "claude-haiku-5-5", step: "Reading tools/feed.go" });
  const steps = ["Writing tests/fuzz_parser.cpp", "Running cmake --build build", "Running ./build/fuzz_parser", "Reading crash-3f1a", "Editing src/parser.cpp", "Running ./build/fuzz_parser", "Reading crash-91bc", "Editing src/parser.cpp", "Running ./build/fuzz_parser", "Running ctest"];
  for (let index = 0; index < steps.length; ++index) {
    await wait(620);
    helper("a", { step: steps[index], tokens: 6200 + index * 4300 });
    if (index === 1) step("Edit", { file_path: "src/parser.cpp" });
    if (index === 2) helper("c", { step: "Reading tests/data", tokens: 5100 });
    if (index === 3) helper("b", { status: "done", tokens: 12900, answer: "Four places, and two trust the length without checking it." });
    if (index === 5) helper("c", { status: "done", tokens: 8400, answer: "31 messages, 9 of them malformed." });
    if (index === 6) step("Edit", { file_path: "tests/fuzz_parser.cpp" });
  }
  await wait(400); helper("a", { status: "done", tokens: 51800, answer: "Nothing breaks it any more: 2.1M inputs in a minute." });
  await wait(300);
  window.__changesByTab["lead-1"] = parser;
  window.__answer("lead-1", "The parser rejects malformed messages now, and a fuzz test proves it.", 0.62);
}
async function feed() {
  await wait(400); window.__emitAgent({ tabId: "feed-1", kind: "activity", payload: "Read tools/feed.go" });
  await wait(1300); window.__emitAgent({ tabId: "feed-1", kind: "activity", payload: "edit tools/feed.go" });
  await wait(1900); window.__emitAgent({ tabId: "feed-1", kind: "activity", payload: "$ go test ./tools/..." });
  await wait(1700); window.__verifyByTab = {};
  window.__emitAgent({ tabId: "feed-1", kind: "result", payload: { success: true, text: "The price was read as big endian. All 48 tests pass.", inputTokens: 21000, outputTokens: 1400, turns: 5, costUsd: 0 } });
}
async function review(request) {
  const say = (kind, payload) => window.__emit("review-event", { tabId: request.tabId, kind, payload });
  for (const file of ["src/order_book.cpp", "include/order_book.hpp", "tests/test_book.cpp"]) {
    await wait(430); say("activity", `Reading ${file}`);
  }
  await wait(500);
  const done = { tabId: request.tabId, reviewer: request.reviewer, model: request.model, verdict: "looksRight", summary: "Orders with the same price keep their order.", notes: [], diffHash: "a", costUsd: 0.02, at: Date.now(), outdated: false };
  window.__reviews = [done]; say("done", done);
}
const before = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  const kept = (outcome, more) => ({ tabId: args.tabId, agent: args.agent, title: args.title, branch: "agentic/" + args.tabId, target: "main", outcome, commit: "", pushed: false, url: null, files: window.__changesByTab[args.tabId].map((change) => change.path), at: Date.now(), uncommitted: false, ...more });
  switch (cmd) {
    case "backlog_status": return { installed: true, initialized: true, statuses: ["To Do", "In Progress", "Done"] };
    case "backlog_tasks": return window.__tasks.map(({ description, acceptanceCriteria, ...rest }) => rest);
    case "backlog_update": window.__tasks.find((candidate) => candidate.id === args.id).status = args.status; return null;
    case "pull_plan": return { target: "main", branch: "agentic/" + args.tabId, remote: "git@github.com:arthur/order-book.git", githubCli: true, identity: "Arthur <arthur@example.com>" };
    case "pull_history": return window.__history.map((record) => ({ ...record }));
    case "undo_outside_scope": return [];
    case "start_agent": void (args.args.tabId === "lead-1" ? lead() : feed()); return { worktree: null };
    case "review_start": void review(args.request); return null;
    case "accept_agent": { const record = kept("accepted", { uncommitted: true }); window.__history.unshift(record); window.__changesByTab[args.tabId] = []; return { applied: record.files, conflicts: [] }; }
    case "pull_merge": { const record = kept("merged", { commit: "9f3c2aa", pushed: args.push }); window.__history.unshift(record); window.__changesByTab[args.tabId] = []; return { record, pushError: null }; }
  }
  return before(cmd, args);
};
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
            page.add_init_script(scenario)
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
                locator.press_sequentially(text, delay=30)
                mark(f"{name}:end", locator.bounding_box())

            # Not in the GIF: the project is open, with a file in the editor and one agent's tests failed.
            page.goto("http://localhost:4173/")
            page.wait_for_timeout(900)
            page.get_by_role("button", name="Add project").click()
            page.wait_for_timeout(1500)
            page.evaluate("window.__emitAgent({ tabId: 'feed-1', kind: 'result', payload: { success: true, text: 'ok', inputTokens: 1, outputTokens: 1, turns: 1, costUsd: 0 } })")
            page.get_by_role("treeitem", name="src").click()
            page.wait_for_timeout(200)
            page.get_by_role("treeitem", name="order_book.cpp").click()
            page.wait_for_timeout(2500)
            page.mouse.move(*position)
            page.wait_for_timeout(300)

            card = lambda key: page.locator(f'[data-card="{key}"]')
            mark("start")
            page.wait_for_timeout(700)

            # The agent tree, and a task for Lead: it starts helpers.
            click(page.locator("header").get_by_role("button", name="Agent tree"), "tree", pause=0.1, steps=16)
            page.wait_for_timeout(900)
            mark("lead", card("lead-1").bounding_box())
            message = page.get_by_label("Message Lead", exact=True)
            click(message, "message", pause=0.05, steps=16)
            typing(message, "Reject every malformed message, and prove it", "message")
            page.keyboard.press("Enter")
            mark("lead-working")
            page.wait_for_timeout(2300)

            # What another agent got wrong goes back to it.
            click(card("feed-1").get_by_role("button", name="Ask it to fix this"), "fix", pause=0.1, steps=18)
            page.wait_for_timeout(450)

            # Docs reviews what Latency changed.
            box = card("docs-1").bounding_box()
            glide(box["x"] + 110, box["y"] + 26, 14)
            mark("drag")
            page.mouse.down()
            target = card("latency-1").bounding_box()
            glide(target["x"] + 130, target["y"] + 60, 26)
            page.wait_for_timeout(450)
            page.mouse.up()
            mark("drop", target)
            page.wait_for_timeout(500)

            # What a helper is doing.
            click(card("lead-1/a"), "helper", pause=0.05, steps=18)
            page.wait_for_timeout(1700)
            click(page.get_by_role("complementary").get_by_role("button", name="Close"), "helper-close", pause=0.05, steps=16)
            page.wait_for_timeout(250)

            # Accept one, merge the other.
            click(card("latency-1").get_by_role("button", name="Accept", exact=True), "accept", pause=0.1, steps=18)
            page.wait_for_timeout(500)
            merge = card("lead-1").get_by_role("button", name="Merge", exact=True)
            merge.wait_for(state="visible")
            mark("lead-done")
            page.wait_for_timeout(500)
            click(merge, "merge", pause=0.1, steps=18)
            page.wait_for_timeout(500)
            dialog = page.get_by_role("dialog")
            mark("merge-dialog", dialog.bounding_box())
            click(dialog.get_by_role("button", name="Merge", exact=True), "merge-confirm", pause=0.35, steps=16)
            page.wait_for_timeout(700)

            # The board knows.
            click(page.locator("header button[title^='Tasks and pull requests']"), "board", pause=0.05, steps=18)
            page.wait_for_timeout(700)
            mark("board-done", page.get_by_role("region", name="Done").bounding_box())
            page.wait_for_timeout(1500)

            # And back to the tree.
            click(page.locator("header").get_by_role("button", name="Agent tree"), "tree-again", pause=0.05, steps=16)
            glide(WIDTH * 0.62, HEIGHT * 0.8, 14)
            page.wait_for_timeout(1300)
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
