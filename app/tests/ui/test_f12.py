import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)
def point(page, text, nth=0):
    return page.evaluate("""([text, nth]) => { let seen = 0; for (const span of document.querySelectorAll('.monaco-editor .view-line span span')) {
        const i = span.textContent.indexOf(text); if (i < 0 || seen++ < nth) continue; const range = document.createRange();
        range.setStart(span.firstChild, i); range.setEnd(span.firstChild, i + 2); const r = range.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; } return null; }""", [text, nth])
def cursor_line(page):
    return page.evaluate("document.querySelector('.monaco-editor .current-line') ? Math.round(document.querySelector('.monaco-editor .current-line').getBoundingClientRect().y) : null")
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080}, color_scheme="dark")
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(scenario)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    page.get_by_role("treeitem", name="src").click(); page.get_by_role("treeitem", name="main.cpp").click()
    page.wait_for_selector(".squiggly-error", timeout=60000); page.wait_for_timeout(800)
    x, y = point(page, "book", 2); page.mouse.click(x + 2, y); page.wait_for_timeout(300)
    start = cursor_line(page)
    print("before:", page.evaluate("[...document.querySelectorAll('.monaco-editor .line-numbers.active-line-number')].map(e => e.textContent)"))
    page.keyboard.press("F12")
    for ms in (300, 800, 1500, 2500):
        page.wait_for_timeout(ms if ms == 300 else 500 if ms == 800 else 700 if ms == 1500 else 1000)
        print(ms, "peek:", page.locator(".peekview-widget").count(), "line7 active:", page.evaluate("[...document.querySelectorAll('.monaco-editor .line-numbers.active-line-number')].map(e => e.textContent)"))
    check("F12 goes to the definition of book (line 7)", cursor_line(page) is not None and cursor_line(page) < start)
    page.screenshot(path=f"{SHOTS}/f12_after.png")
    x, y = point(page, "depth"); page.mouse.click(x + 2, y); page.wait_for_timeout(300)
    page.keyboard.press("Shift+F12"); page.wait_for_timeout(2500)
    check("Shift+F12 opens the references", page.locator(".zone-widget .reference-zone-widget, .peekview-widget").count() > 0)
    page.keyboard.press("Escape"); page.wait_for_timeout(300)
    page.keyboard.press("Control+Space"); page.wait_for_timeout(1500)
    check("Ctrl+Space shows suggestions", page.locator(".suggest-widget.visible").count() == 1)
    print("errors:", errors); print(sum(checks), "of", len(checks))
    b.close()
