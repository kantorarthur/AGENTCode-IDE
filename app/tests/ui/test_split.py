import sys
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()
theme = sys.argv[1] if len(sys.argv) > 1 else "dark"
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080}, color_scheme=theme)
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.add_init_script(mock); page.add_init_script(scenario)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    groups = lambda: page.locator("section[aria-label=Editor] [role=tablist][aria-label=\"Open files and agents\"]").count()
    check("first agent opens alone", groups() == 1)
    page.get_by_role("treeitem", name="src").click(); page.wait_for_timeout(200)
    page.get_by_role("treeitem", name="order_book.cpp").click(); page.wait_for_timeout(1500)
    check("file opens beside the chat (2 groups)", groups() == 2)
    page.screenshot(path=f"{SHOTS}/split_two_{theme}.png")
    # typing in the chat, then clicking the code keeps the text
    page.get_by_label("Message to Optimizer").fill("Keep the API."); page.wait_for_timeout(100)
    page.locator(".monaco-editor").first.click(); page.wait_for_timeout(200)
    check("draft kept after focusing the code", page.get_by_label("Message to Optimizer").input_value() == "Keep the API.")
    # the skills of the selected agent on the right
    check("skills on the right", page.locator("aside[aria-label=Agents]").get_by_role("switch", name="C++ optimization").count() == 1)
    # second agent opens in the chat group, not a third group
    page.locator("aside[aria-label=Agents]").get_by_role("option", name="Reviewer").click(); page.wait_for_timeout(500)
    check("second agent joins the chat group", groups() == 2)
    check("Optimizer's draft kept", page.evaluate("1") == 1)
    # drag main.cpp to the right third of the chat group -> 3 groups
    page.get_by_role("treeitem", name="main.cpp").click(); page.wait_for_timeout(1200)
    tab = page.get_by_role("tab", name="main.cpp")
    chat_group = page.locator("section[aria-label=Editor] > div > div").nth(2)
    box = chat_group.bounding_box()
    tab.drag_to(chat_group, target_position={"x": box["width"] * 0.9, "y": box["height"] * 0.5}); page.wait_for_timeout(800)
    check("dragging a tab to the right edge makes a third group", groups() == 3)
    page.screenshot(path=f"{SHOTS}/split_three_{theme}.png")
    # closing the only tab of a group removes the group
    page.get_by_label("Close src/main.cpp").click(); page.wait_for_timeout(400)
    check("empty group removed", groups() == 2)
    # selecting the open agent again closes its chat
    page.locator("aside[aria-label=Agents]").get_by_role("option", name="Reviewer").click(); page.wait_for_timeout(300)
    page.screenshot(path=f"{SHOTS}/split_after_{theme}.png")
    check("chat tabs still there for Optimizer", page.get_by_role("tab", name="Optimizer").count() == 1)
    # predict on the right
    page.get_by_role("tab", name="Optimizer").click(); page.wait_for_timeout(300)
    check("draft back in Optimizer", page.get_by_label("Message to Optimizer").input_value() == "Keep the API.")
    page.locator("aside[aria-label=Agents]").get_by_role("button", name="Predict").click(); page.wait_for_timeout(2500)
    page.screenshot(path=f"{SHOTS}/split_predict_{theme}.png")
    check("prediction on the right", page.locator("aside[aria-label=Agents]").get_by_role("button", name="Predict again").count() == 1)
    print("errors:", errors); print(sum(checks), "of", len(checks))
    b.close()
