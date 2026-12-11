import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
# The interface as it runs on a Mac: macOS draws the close, minimize and zoom buttons itself
# (tauri.macos.conf.json), over the left end of the top bar.
mac = 'Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });'
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch()
    for platform in ("mac", "other"):
        page = b.new_page(viewport={"width": 1440, "height": 900})
        errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
        if platform == "mac":
            page.add_init_script(mac)
        page.add_init_script(mock)
        page.goto("http://localhost:4173/"); page.wait_for_timeout(1200)
        header = page.locator("header").first
        controls = page.get_by_role("group", name="Window")
        padding = header.evaluate("(element) => [getComputedStyle(element).paddingLeft, getComputedStyle(element).paddingRight]")
        if platform == "mac":
            check("mac: no drawn window buttons", controls.count() == 0)
            check("mac: room on the left for the system's buttons", padding[0] == "84px")
            logo = header.get_by_text("AGENT").first.bounding_box()
            check("mac: the logo starts after them", logo is not None and logo["x"] >= 84)
            page.screenshot(path=f"{SHOTS}/macos_top_bar.png", clip={"x": 0, "y": 0, "width": 1440, "height": 60})
        else:
            check("windows and linux: the app draws its window buttons", controls.count() == 1 and controls.get_by_role("button", name="Close").count() == 1)
            check("windows and linux: no gap on the left", float(padding[0].removesuffix("px")) < 20 and padding[1] == "146px")
        check(f"{platform}: no page errors", not errors)
        if errors: print(errors)
        page.close()
    print(sum(checks), "of", len(checks))
    b.close()
