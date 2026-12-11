import sys
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()
theme = sys.argv[1] if len(sys.argv) > 1 else "dark"
fake = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__reviews = {
  "sanitizer-c3": { tabId: "sanitizer-c3", reviewer: "Reviewer", model: "claude-sonnet-5-5", verdict: "looksRight", summary: "Small and safe.", notes: [{ id: 1, kind: "fine", file: null, line: null, text: "main() now returns 0 on every path.", status: "open", answer: null }], diffHash: "aa", costUsd: 0.03, at: Date.now() - 600000, outdated: false },
  "latency-d4": { tabId: "latency-d4", reviewer: "Reviewer", model: "claude-sonnet-5-5", verdict: "problems", summary: "", notes: [{ id: 1, kind: "problem", file: "src/order_book.cpp", line: 1, text: "x", status: "open", answer: null }], diffHash: "bb", costUsd: 0.02, at: Date.now() - 900000, outdated: true },
};
window.__reviewStarts = []; window.__noteCalls = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "pull_plan") return { target: "main", branch: "agentic/" + args.tabId, remote: "git@github.com:arthur/order-book.git", githubCli: false, identity: "Arthur Kantor <arthur@example.com>" };
  if (cmd === "pull_history") return [];
  if (cmd === "reviews_load") return { reviews: Object.values(window.__reviews), running: [] };
  if (cmd === "review_stop") return true;
  if (cmd === "review_note") { window.__noteCalls.push(args); const note = window.__reviews[args.tabId].notes.find((n) => n.id === args.note); note.status = args.status; note.answer = args.answer; return null; }
  if (cmd === "review_start") {
    window.__reviewStarts.push(args.request);
    const tabId = args.request.tabId;
    setTimeout(() => window.__emit("review-event", { tabId, kind: "activity", payload: "Reading src/order_book.cpp" }), 150);
    if (window.__reviewFails) { setTimeout(() => window.__emit("review-event", { tabId, kind: "failed", payload: "The reviewer did not answer with a review" }), 500); return null; }
    setTimeout(() => {
      const review = { tabId, reviewer: args.request.reviewer, model: args.request.model, verdict: "problems", summary: "Fast, but it changes the order of equal prices.",
        notes: [
          { id: 1, kind: "problem", file: "src/order_book.cpp", line: 7, text: "When two orders have the same price, this puts the new one in front of the older one, so a later order is filled first. It should be upper_bound.", status: "open", answer: null },
          { id: 2, kind: "question", file: "include/order_book.hpp", line: 7, text: "Space for 1024 orders is reserved up front. Is a book rarely deeper than that?", status: "open", answer: null },
          { id: 3, kind: "fine", file: null, line: null, text: "depth() is unchanged and still O(1).", status: "open", answer: null },
        ], diffHash: "cc", costUsd: 0.04, at: Date.now(), outdated: false };
      window.__reviews[tabId] = review;
      window.__emit("review-event", { tabId, kind: "done", payload: review });
    }, 900);
    return null;
  }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080}, color_scheme=theme)
    errors = []; page.on("pageerror", lambda e: errors.append(str(e) + " :: " + (e.stack or "")[:600]))
    page.on("console", lambda m: errors.append("console: " + m.text) if m.type == "error" and "Maximum update depth" in m.text else None)
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(fake)
    page.add_init_script("window.__TAURI_EVENT_PLUGIN_INTERNALS__ = window.__TAURI_EVENT_PLUGIN_INTERNALS__ || { unregisterListener() {} };")
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(2000)
    header = page.locator("header")
    header.get_by_role("button", name="Tasks and pull requests").click(); page.wait_for_timeout(700)
    screen = page.get_by_role("main", name="Tasks and pull requests")
    waiting = page.get_by_role("region", name="Waiting for review")
    reviewed = page.get_by_role("region", name="Reviewed")
    check("four columns", [page.get_by_role("region", name=n).count() for n in ["Agent working", "Waiting for review", "Reviewed", "Merged"]] == [1, 1, 1, 1])
    check("a review that looks right goes to Reviewed, green", "ASan on every test" in reviewed.inner_text() and "Looks right" in reviewed.inner_text())
    check("an outdated review waits again", "Remove locks from the hot path." in waiting.inner_text() and "Changed after Reviewer's review" in waiting.inner_text())
    check("not reviewed shown", "Not reviewed yet" in waiting.inner_text())

    # Ask Reviewer to review Optimizer's pull request.
    waiting.get_by_role("button", name="Changes by Optimizer", exact=True).click(); page.wait_for_timeout(500)
    review_panel = page.get_by_role("region", name="Review")
    check("detail offers a review", "Not reviewed yet" in review_panel.inner_text())
    review_panel.get_by_role("button", name="Ask for a review").click(); page.wait_for_timeout(200)
    menu = page.get_by_role("menu")
    check("reviewers: other agents and new review agents", "Reviewer" in menu.inner_text() and "Optimizer" not in menu.inner_text().split("A NEW REVIEW AGENT")[0].split("A new review agent")[0] and "Opus 5.5" in menu.inner_text())
    page.screenshot(path=f"{SHOTS}/reviews_ask_{theme}.png")
    menu.get_by_role("menuitem", name="Reviewer").first.click(); page.wait_for_timeout(350)
    started = page.evaluate("window.__reviewStarts[0]")
    check("review started with the author's task and the reviewer's model and skills", started["tabId"] == "optimizer-a1" and started["author"] == "Optimizer" and started["reviewer"] == "Reviewer" and started["model"] == "claude-sonnet-5-5" and "Skills for this agent" in started["instructions"])
    check("while it runs: who and what it reads", "Reviewer is reviewing" in review_panel.inner_text() and "Reading src/order_book.cpp" in review_panel.inner_text())
    page.wait_for_timeout(900)
    text = review_panel.inner_text()
    check("verdict in red with counts", "Something is wrong — 1 problem, 1 question" in text)
    check("notes in plain words, problems first", text.index("Probably wrong") < text.index("Question for you") < text.index("Looks fine"))
    code = page.get_by_label("Code")
    check("note numbers marked on their lines", code.get_by_label("Note 1").count() == 1 and code.get_by_label("Note 2").count() == 1)
    page.screenshot(path=f"{SHOTS}/reviews_detail_{theme}.png")

    # The line link scrolls the code to the line.
    review_panel.get_by_role("button", name="src/order_book.cpp, line 7").click(); page.wait_for_timeout(600)
    check("line link shows the line", page.evaluate("(() => { const r = document.querySelector('[data-line=\"src/order_book.cpp:7\"]').getBoundingClientRect(); return r.top > 0 && r.bottom < innerHeight; })()"))

    # Ask the author to fix it: a message in Optimizer's chat, and the note is marked.
    starts_before = len(page.evaluate("window.__starts || []"))
    review_panel.get_by_role("button", name="Ask Optimizer to fix it").click(); page.wait_for_timeout(500)
    agent_starts = page.evaluate("window.__starts || []")
    check("the problem goes to the author as a message", len(agent_starts) == starts_before + 1 and agent_starts[-1]["tabId"] == "optimizer-a1" and "Reviewer reviewed your changes and found this (src/order_book.cpp, line 7)" in agent_starts[-1]["prompt"] and "upper_bound" in agent_starts[-1]["prompt"])
    check("note marked as sent", page.evaluate("window.__noteCalls")[-1]["status"] == "sent" and "Sent to Optimizer." in review_panel.inner_text())
    page.wait_for_timeout(1500)  # the mock agent finishes

    # Answer the question: to the author too.
    review_panel.get_by_role("textbox", name="Your answer to question 2").fill("Yes, rarely above 500.")
    review_panel.get_by_role("button", name="Send").click(); page.wait_for_timeout(500)
    agent_starts = page.evaluate("window.__starts")
    check("the answer goes to the author with the question", "Space for 1024 orders" in agent_starts[-1]["prompt"] and "My answer: Yes, rarely above 500." in agent_starts[-1]["prompt"])
    check("answer kept on the note", page.evaluate("window.__noteCalls")[-1]["answer"] == "Yes, rarely above 500." and "You answered: Yes, rarely above 500." in review_panel.inner_text())

    # Merging despite a problem: the confirmation says so. (The problem was sent, so it is not open any more.)
    page.wait_for_timeout(1500)
    page.get_by_role("button", name="Tasks and pull requests", exact=True).first.click(); page.wait_for_timeout(500)

    # On the board: Reviewer's own PR asks for a review; a failure is shown.
    page.evaluate("window.__reviewFails = true")
    page.get_by_role("region", name="Waiting for review").get_by_role("button", name="Check the matching engine for races and missed fills.", exact=True).click(); page.wait_for_timeout(400)
    page.get_by_role("region", name="Review").get_by_role("button", name="Ask for a review").click(); page.wait_for_timeout(200)
    page.get_by_role("menu").get_by_role("menuitem", name="Haiku 5.5 API key").click(); page.wait_for_timeout(900)
    started = page.evaluate("window.__reviewStarts.at(-1)")
    check("a new review agent with the chosen model", started["reviewer"] == "Review agent" and started["model"] == "claude-haiku-5-5" and started["instructions"] == "")
    check("a failed review says why", "The last review did not finish: The reviewer did not answer with a review" in page.get_by_role("region", name="Review").inner_text())

    # A problem left open: red card on the board, red count in the title bar, and the confirmation warns.
    page.evaluate("window.__reviewFails = false")
    page.get_by_role("region", name="Review").get_by_role("button", name="Ask for a review").click(); page.wait_for_timeout(200)
    page.get_by_role("menu").get_by_role("menuitem", name="Optimizer").first.click(); page.wait_for_timeout(1300)
    screen.get_by_role("button", name="Merge and push").click(); page.wait_for_timeout(300)
    dialog = page.get_by_role("dialog")
    check("confirmation warns about the open problem", "The review says something is wrong (1 problem not resolved)." in dialog.inner_text() and dialog.get_by_role("button", name="Merge and push anyway").count() == 1)
    dialog.get_by_role("button", name="Cancel").click()
    page.get_by_role("button", name="Tasks and pull requests", exact=True).first.click(); page.wait_for_timeout(500)
    red = page.get_by_role("region", name="Reviewed").get_by_role("button", name="Check the matching engine for races and missed fills.", exact=True)
    check("a message from a review does not become the title", page.get_by_role("region", name="Reviewed").get_by_role("button", name="Changes by Optimizer", exact=True).count() + page.get_by_role("region", name="Waiting for review").get_by_role("button", name="Changes by Optimizer", exact=True).count() == 1)
    check("red card in Reviewed with the problem", red.count() == 1 and "Something is wrong" in red.inner_text() and "When two orders have the same price" in red.inner_text())
    badge = header.get_by_label("waiting, 1 with problems", exact=False)
    check("title bar count turns red", badge.count() == 1)
    page.screenshot(path=f"{SHOTS}/reviews_board_{theme}.png")
    check("no page errors", not errors)
    for error in errors: print(error)
    b.close()
print(f"{sum(checks)}/{len(checks)} passed")
