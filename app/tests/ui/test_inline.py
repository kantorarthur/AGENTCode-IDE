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
window.__inline = [];
window.__cancels = [];
window.__inlineText = "book.size() > 0 ? 1 : 0";
window.__inlineDelay = 150;
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "inline_complete") {
    window.__inline.push(args.request);
    await new Promise((r) => setTimeout(r, window.__inlineDelay));
    if (window.__cancels.includes(args.request.requestId)) return null;
    return { text: window.__inlineText, costUsd: 0.0004, inputTokens: 40, outputTokens: 9, cacheReadTokens: 0, cacheWriteTokens: 600, milliseconds: 640 };
  }
  if (cmd === "inline_cancel") { window.__cancels.push(args.requestId); return null; }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)
def ghost(page):
    return page.evaluate("[...document.querySelectorAll('.ghost-text-decoration, .ghost-text')].map(e => e.textContent).join('|')")
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080}, color_scheme=theme)
    errors = []; page.on("pageerror", lambda e: errors.append(str(e) + " :: " + (e.stack or "")[:600]))
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(fake)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    page.get_by_role("treeitem", name="src").click(); page.get_by_role("treeitem", name="main.cpp").click()
    page.wait_for_selector(".squiggly-error", timeout=60000); page.wait_for_timeout(800)

    # Off by default: typing asks nothing.
    editor = page.locator(".monaco-editor .view-lines").first
    def end_of(line_text):
        box = page.evaluate("""(text) => { for (const line of document.querySelectorAll('.monaco-editor .view-line')) { if (line.textContent.replace(/\u00a0/g, ' ').includes(text)) { const r = line.getBoundingClientRect(); return [r.x + 30, r.y + r.height / 2]; } } return null; }""", line_text)
        page.mouse.click(box[0], box[1]); page.keyboard.press("End")
    end_of("return missingValue"); page.keyboard.press("Enter"); page.keyboard.type("int x = "); page.wait_for_timeout(900)
    check("off by default: no request", len(page.evaluate("window.__inline")) == 0)

    page.locator("header").get_by_role("button", name="Settings").click()
    page.get_by_role("tab", name="Agents & keys").click(); page.wait_for_timeout(200)
    group = page.get_by_role("radiogroup", name="Inline suggestions")
    check("settings show Off", group.get_by_role("radio", name="Off").get_attribute("aria-checked") == "true")
    group.get_by_role("radio", name="On").click(); page.wait_for_timeout(100)
    page.get_by_role("dialog", name="Settings").get_by_text("Inline suggestions").scroll_into_view_if_needed()
    page.screenshot(path=f"{SHOTS}/inline_settings_{theme}.png")
    page.get_by_role("dialog", name="Settings").get_by_role("button", name="Close", exact=True).click(); page.wait_for_timeout(200)

    # A pause asks once, with the context; the ghost text appears.
    end_of("int x ="); page.keyboard.type("v"); page.keyboard.press("Backspace"); page.wait_for_timeout(1200)
    sent = page.evaluate("window.__inline")
    check("a pause asks for a suggestion", len(sent) == 1)
    if sent:
        r = sent[0]
        check("context: path, language, line, before and after", r["path"] == "src/main.cpp" and r["language"] == "C++23" and r["lineBefore"].endswith("int x = ") and "OrderBook book;" in r["before"] and r["after"].startswith("\n") and "}" in r["after"])
        check("symbols from clangd", "main" in r["symbols"])
    check("ghost text shown", "book.size()" in ghost(page))
    page.screenshot(path=f"{SHOTS}/inline_ghost_{theme}.png")
    # Typing the first characters keeps the rest without a new call.
    page.keyboard.type("boo"); page.wait_for_timeout(900)
    check("typing through needs no new call", len(page.evaluate("window.__inline")) == 1 and "k.size()" in ghost(page))
    page.keyboard.press("Tab"); page.wait_for_timeout(300)
    line = page.evaluate("[...document.querySelectorAll('.monaco-editor .view-line')].map(l => l.textContent.replace(/\\u00a0/g, ' ')).find(t => t.includes('int x ='))")
    check("Tab accepts it", line is not None and "int x = book.size() > 0 ? 1 : 0" in line.replace(" ", " "))
    # Under 2000 px wide the inline part is in the cost's tooltip (the title bar has no room for it).
    check("session cost shows the inline part", "inline suggestions $" in (page.locator("header .readout").get_attribute("title") or ""))

    # In the middle of code: only on request (Alt+\).
    before = len(page.evaluate("window.__inline"))
    end_of("book.insert"); page.keyboard.press("Home"); page.keyboard.press("End"); [page.keyboard.press("ArrowLeft") for _ in range(4)]
    page.keyboard.type(" "); page.keyboard.press("Backspace"); page.wait_for_timeout(900)
    check("mid-line: no automatic call", len(page.evaluate("window.__inline")) == before)
    page.keyboard.press("Alt+Backslash"); page.wait_for_timeout(600)
    check("Alt+\\ asks anyway", len(page.evaluate("window.__inline")) == before + 1)
    page.keyboard.press("Escape"); page.wait_for_timeout(200)
    check("Esc hides it", ghost(page) == "")

    # A keystroke during a slow call cancels it.
    page.evaluate("window.__inlineDelay = 1500")
    end_of("int x ="); page.keyboard.press("Enter"); page.keyboard.type("auto y"); page.wait_for_timeout(700)
    page.keyboard.type(" ="); page.wait_for_timeout(300)
    check("typing again cancels the call in flight", len(page.evaluate("window.__cancels")) >= 1)
    page.wait_for_timeout(2500)
    page.evaluate("window.__inlineDelay = 150")

    # The daily limit stops it.
    page.locator("header").get_by_role("button", name="Settings").click(); page.wait_for_timeout(200)
    limit = page.get_by_label("Daily limit"); limit.fill("0"); limit.press("Enter"); page.wait_for_timeout(100)
    page.get_by_role("dialog", name="Settings").get_by_role("button", name="Close", exact=True).click(); page.wait_for_timeout(200)
    count = len(page.evaluate("window.__inline"))
    end_of("auto y ="); page.keyboard.type(" 1"); page.keyboard.press("Backspace"); page.wait_for_timeout(1000)
    check("over the limit: no call, a notice", len(page.evaluate("window.__inline")) == count and "daily limit" in page.locator("[role=status]").inner_text())
    print("errors:", errors); print(sum(checks), "of", len(checks))
    b.close()
