"""The agent tree: agents, what they started and what they need, as cards that can be worked with."""
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_tree.js")).read()
extra = r"""
// Saved by a version that did not keep sessionCostUsd: its last reply has the conversation's total.
window.__agents.push({ id: "old-1", name: "Old", provider: "anthropic", model: "claude-sonnet-5-5", skills: [], sessionId: "s-old", threadId: null, started: true, costUsd: 0.5,
  messages: [{ role: "user", text: "tidy up", at: Date.now() - 9e5 }, { role: "agent", text: "Done.", at: Date.now() - 8e5, costUsd: 0.3, failed: false }] });
window.__changesByTab["old-1"] = [];
const before = window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "review_start") { (window.__reviewStarts = window.__reviewStarts || []).push(args.request); return null; }
  if (cmd === "run_verification") { (window.__verified = window.__verified || []).push(args); }
  return before(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080}, color_scheme="dark")
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(extra)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    page.keyboard.press("Control+Shift+A"); page.wait_for_timeout(700)
    screen = page.get_by_role("main", name="Agent tree")
    tree = screen.get_by_role("tree")
    card = lambda key: page.locator(f'[data-card="{key}"]')
    labels = lambda: [item.get_attribute("aria-label") for item in tree.get_by_role("treeitem").all()]
    helper = lambda **update: page.evaluate("(update) => window.__helper('lead-1', update)", update)
    saved = lambda id: next(a for a in page.evaluate("window.__saved") if a["id"] == id)
    starts = lambda: page.evaluate("window.__starts || []")
    box = lambda key: card(key).bounding_box()
    zoom = lambda: screen.get_by_title("Back to 100%").inner_text()

    check("a shortcut opens it, every agent is a card with how it is doing", labels() == ["lspdemo", "Lead, new", "Latency, to accept", "Review, 1 to fix", "Feed, idle", "Docs, new", "Old, idle"])
    check("agents are side by side under the project", box("lead-1")["y"] == box("docs-1")["y"] > box("project")["y"] and box("latency-1")["x"] > box("lead-1")["x"])

    # A task given on the card, and helpers that appear while it works.
    page.get_by_label("Message Lead", exact=True).fill("Make the parser reject malformed messages"); page.keyboard.press("Enter"); page.wait_for_timeout(300)
    check("a task is given on the card", starts()[-1]["prompt"] == "Make the parser reject malformed messages" and "Lead, working" in labels())
    helper(id="a", name="general-purpose", task="Fuzz the parser", prompt="Write a fuzz target.", status="running", model="claude-sonnet-5-5")
    helper(id="b", name="Explore", task="Find every length field", prompt="Find them.", status="running", model="claude-haiku-5-5")
    helper(id="c", parent="a", name="Explore", task="Collect samples", status="running")
    helper(id="a", step="Reading src/parser.cpp", tokens=12400)
    page.evaluate("window.__step('lead-1', 'Edit', { file_path: 'src/parser.cpp' })")
    page.wait_for_timeout(1300)
    check("helpers appear under it, a helper's helper under that", labels()[1:5] == ["Lead, working", "Fuzz the parser, working", "Collect samples, working", "Find every length field, working"])
    check("moved in level by level", box("lead-1")["x"] < box("lead-1/a")["x"] < box("lead-1/a/c")["x"] if card("lead-1/a/c").count() else box("lead-1")["x"] < box("lead-1/a")["x"] < box("lead-1/c")["x"])
    check("cards are live: step, tokens, time", "Edit src/parser.cpp" in card("lead-1").inner_text() and all(text in card("lead-1/a").inner_text() for text in ["Reading src/parser.cpp", "12.4k"]) and any(f"{n}s" in card("lead-1/a").inner_text() for n in (1, 2, 3)))
    check("one line per card", page.locator(".tree-line-new").count() == len(labels()) - 1 and page.locator(".tree-line-flow").count() == 4)
    check("the title bar counts what works", "4" in page.locator("header").get_by_role("button", name="Agent tree").inner_text())
    helper(id="b", status="done", answer="Four places:\n- src/parser.cpp:41", tokens=8000); page.wait_for_timeout(700)
    check("a finished helper says what it found", "Four places:" in card("lead-1/b").inner_text() and "Find every length field, done" in labels())
    page.screenshot(path=f"{SHOTS}/agent_tree.png")

    # The inspector.
    card("lead-1/b").click(); page.wait_for_timeout(400)
    about = page.get_by_role("complementary", name="About Find every length field")
    check("a click opens everything about a helper", all(text in about.inner_text() for text in ["Started by Lead", "Haiku 5.5", "8.0k", "src/parser.cpp:41", "Find them.", "part of Lead's cost"]))
    about.get_by_role("button", name="Started by Lead").click(); page.wait_for_timeout(300)
    lead = page.get_by_role("complementary", name="About Lead")
    check("and leads to who started it", "Edit src/parser.cpp" in lead.inner_text() and lead.get_by_role("button", name="Send this message").is_disabled())
    page.keyboard.press("Escape"); card("lead-1").focus(); page.keyboard.press("Escape"); page.wait_for_timeout(200)
    check("Escape closes it", lead.count() == 0)

    # Folding, keys, zoom, moving around.
    page.get_by_role("button", name="Hide 1 under Fuzz the parser").click(); page.wait_for_timeout(400)
    check("a branch folds", "Collect samples, working" not in labels() and page.get_by_role("button", name="Show 1 under Fuzz the parser").count() == 1)
    card("project").focus(); page.keyboard.press("ArrowDown"); page.keyboard.press("ArrowRight"); page.wait_for_timeout(200)
    active = lambda: page.evaluate("document.activeElement.dataset.card")
    first = active(); page.keyboard.press("ArrowLeft"); second = active()
    check("arrows go from card to card", first and second and first != second and "/" not in second)
    page.keyboard.press("Enter"); page.wait_for_timeout(200)
    check("Enter opens the card", page.get_by_role("complementary").count() == 1); page.keyboard.press("Escape")
    check("the whole tree is in view", box("old-1")["x"] + box("old-1")["width"] < 1870)
    start = zoom(); page.mouse.move(960, 900); page.keyboard.down("Control"); page.mouse.wheel(0, -300); page.keyboard.up("Control"); page.wait_for_timeout(200)
    check("Ctrl and scroll zoom", int(zoom()[:-1]) > int(start[:-1]))
    where = box("project"); page.mouse.move(960, 900); page.mouse.down(); page.mouse.move(1060, 860, steps=4); page.mouse.up()
    check("dragging the background moves the tree", abs(box("project")["x"] - where["x"] - 100) < 2 and abs(box("project")["y"] - where["y"] + 40) < 2)
    page.get_by_role("button", name="Fit the tree in the window").click(); page.wait_for_timeout(500)
    check("fit brings it back", zoom() == start)

    # The counts light up which.
    screen.get_by_role("button", name="need you").click(); page.wait_for_timeout(300)
    lit = lambda key: card(key).get_attribute("data-dimmed") is None
    check("a count lights up which cards it means", lit("latency-1") and lit("latency-1/review") and not lit("docs-1"))
    screen.get_by_role("button", name="need you").click(); page.wait_for_timeout(300)

    card("latency-1/review").click(); page.wait_for_timeout(300)
    page.get_by_role("button", name="Ask Latency to fix it").click(); page.wait_for_timeout(300)
    check("a finding goes back to the author", "With an empty book" in starts()[-1]["prompt"] and "Review, sent back" in labels() and "Latency, working" in labels())
    page.evaluate("window.__answer('latency-1', 'Fixed.', 0.05)"); page.wait_for_timeout(700)
    page.get_by_role("complementary").get_by_role("button", name="Close").click(); page.wait_for_timeout(300)

    # What agents need is decided on the card.
    page.evaluate("window.__conflicts = ['src/order_book.cpp']")
    card("latency-1").get_by_role("button", name="Accept").click(); page.wait_for_timeout(300)
    check("a conflict is told on the card", "You changed these since the agent started" in card("latency-1").inner_text())
    card("latency-1").get_by_role("button", name="Overwrite").click(); page.wait_for_timeout(600)
    check("changes are accepted there", page.evaluate("window.__accepts.at(-1).force") is True and "Latency, idle" in labels() and "Review, 1 to fix" not in labels())

    page.evaluate("window.__verifyByTab = { 'feed-1': 'fail' }; window.__changesByTab['feed-1'] = [{ path: 'tools/feed.go', status: 'modified', original: 'a', modified: 'b', too_large: false }]")
    result = lambda tab: page.evaluate("(tabId) => window.__emitAgent({ tabId, kind: 'result', payload: { success: true, text: 'ok', inputTokens: 1, outputTokens: 1, turns: 1, costUsd: 0 } })", tab)
    page.get_by_label("Message Feed", exact=True).fill("parse it"); page.keyboard.press("Enter"); page.wait_for_timeout(200)
    result("feed-1"); page.wait_for_timeout(700)
    check("a failure says why", "Feed, tests failed" in labels() and "3 of 48 failed" in card("feed-1").inner_text())
    card("feed-1").get_by_role("button", name="Ask it to fix this").click(); page.wait_for_timeout(300)
    check("and is sent back to the agent", "Tests: 3 of 48 failed" in starts()[-1]["prompt"] and starts()[-1]["tabId"] == "feed-1")
    page.evaluate("window.__verifyByTab['feed-1'] = 'trust'"); result("feed-1"); page.wait_for_timeout(700)
    check("commands to trust are shown first", "Feed, needs you" in labels() and "cmake --preset asan" in card("feed-1").inner_text())
    page.evaluate("window.__verifyByTab = {}")
    card("feed-1").get_by_role("button", name="Run without them").click(); page.wait_for_timeout(600)
    check("and can be left out", page.evaluate("window.__verified.at(-1).ignoreProjectConfig") is True and "Feed, to accept" in labels())

    # An agent dragged onto another one's changes reviews them.
    a, t = box("docs-1"), box("feed-1")
    page.mouse.move(a["x"] + 90, a["y"] + 24); page.mouse.down(); page.mouse.move(t["x"] + 120, t["y"] + 40, steps=8); page.wait_for_timeout(100)
    check("dragging an agent says what a drop does", page.get_by_text("Docs reviews Feed's changes").count() == 1)
    page.screenshot(path=f"{SHOTS}/agent_tree_drag.png")
    page.mouse.up(); page.wait_for_timeout(300)
    review = page.evaluate("window.__reviewStarts")
    check("the drop starts the review, once", len(review) == 1 and review[0]["tabId"] == "feed-1" and review[0]["reviewer"] == "Docs" and "Review by Docs, reading" in labels() and page.get_by_role("complementary").count() == 0)
    page.evaluate("""window.__emit("review-event", { tabId: "feed-1", kind: "failed", payload: "The reviewer ended without an answer" })"""); page.wait_for_timeout(200)
    check("a review that fails says why", "Review, failed" in labels() and "ended without an answer" in card("feed-1/review").inner_text())
    card("feed-1/review").click(); page.wait_for_timeout(300)
    check("the next click after a drag selects again", page.get_by_role("complementary", name="About Review").count() == 1)
    page.get_by_role("complementary").get_by_role("button", name="Close").click(); page.wait_for_timeout(200)

    # Costs: one answer for a run with helpers; a message costs what it adds.
    page.evaluate("window.__answer('lead-1', 'Two helpers are on it.\\n\\nThe parser is fine.', 0.24)"); page.wait_for_timeout(700)
    check("helpers of a finished run are not left working", not any("working" in label for label in labels()))
    check("the run is paid once", abs(saved("lead-1")["costUsd"] - 0.24) < 1e-9 and saved("lead-1")["sessionCostUsd"] == 0.24 and "$0.24" in card("lead-1").inner_text())
    page.get_by_label("Message Lead", exact=True).fill("and the printer"); page.keyboard.press("Enter"); page.wait_for_timeout(300)
    check("the next message starts without helpers and says what was paid", card("lead-1/a").count() == 0 and starts()[-1]["sessionCostUsd"] == 0.24)
    page.get_by_label("Message Old", exact=True).fill("go on"); page.keyboard.press("Enter"); page.wait_for_timeout(300)
    check("an agent saved before that is not charged again", starts()[-1]["sessionCostUsd"] == 0.3)
    helper(id="d", task="Check the printer", status="running"); page.wait_for_timeout(200)
    page.evaluate("window.__partial = { text: 'A helper is on it.', costUsd: 0.01 }")
    page.get_by_role("button", name="Stop Lead").click(); page.wait_for_timeout(500)
    check("Stop stops its helpers and pays for what it did", "Check the printer, stopped" in labels() and abs(saved("lead-1")["costUsd"] - 0.25) < 1e-9 and saved("lead-1")["messages"][-1]["text"] == "A helper is on it.\n\nStopped.")
    card("lead-1").click(button="right"); page.wait_for_timeout(200)
    page.get_by_role("menuitem", name="Try again").click(); page.wait_for_timeout(300)
    check("the menu tries again", starts()[-1]["prompt"] == "and the printer" and "Lead, working" in labels())

    card("feed-1").get_by_role("button", name="See diff").click(); page.wait_for_timeout(600)
    check("See diff goes to the agent's changes", screen.count() == 0 and page.get_by_role("tab", name="Feed").count() == 1 and page.get_by_text("tools/feed.go").count() >= 1)
    page.locator("aside[aria-label=Agents]").get_by_role("button", name="Agent tree").click(); page.wait_for_timeout(500)
    card("docs-1").dblclick(position={"x": 90, "y": 20}); page.wait_for_timeout(500)
    check("a double click opens the chat", screen.count() == 0 and page.get_by_label("Message to Docs").count() == 1)
    page.get_by_role("button", name="Agent tree").first.click(); page.wait_for_timeout(300)
    page.get_by_role("button", name="Tasks and pull requests").click(); page.wait_for_timeout(400)
    check("Tasks and pull requests take its place", screen.count() == 0 and page.get_by_role("main", name="Tasks and pull requests").count() == 1)
    check("no page errors", not errors)
    b.close()
print(errors, sum(checks), "of", len(checks))
