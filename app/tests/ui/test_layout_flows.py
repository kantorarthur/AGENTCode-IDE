import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
checks = []
def check(name, ok): checks.append((name, bool(ok))); print(("PASS " if ok else "FAIL ") + name)
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.add_init_script(mock); page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    check("branch shown", page.locator("header").get_by_text("main", exact=True).count() == 1)
    # deploy from the agents panel
    page.locator("aside[aria-label=Agents]").get_by_role("button", name="Deploy agent").click(); page.wait_for_timeout(300)
    page.get_by_label("Name").fill("Optimizer"); page.get_by_role("button", name="Deploy", exact=True).click(); page.wait_for_timeout(600)
    agents = page.locator("aside[aria-label=Agents]")
    check("agent listed", agents.get_by_role("option", name="Optimizer").count() == 1)
    check("chat open in the middle", page.get_by_label("Message to Optimizer").count() == 1)
    # skills from the composer
    page.get_by_role("switch", name="C++ optimization").click(); page.wait_for_timeout(200)
    check("skill switched on", page.get_by_role("switch", name="C++ optimization").get_attribute("aria-checked") == "true")
    # send, reply, verification
    page.get_by_label("Message to Optimizer").fill("Make insert faster."); page.get_by_role("button", name="Send").click(); page.wait_for_timeout(3500)
    start = page.evaluate("window.__starts")[-1]
    check("skill text sent", "Build with -O3" in start["instructions"])
    check("reply in transcript", page.get_by_text("OrderBook::insert now keeps the vector sorted", exact=False).count() == 1)
    check("change card", page.get_by_role("button", name="Open diff").count() == 1)
    check("verification card", page.get_by_text("Sanitizers", exact=True).count() == 1)
    check("pill to accept", agents.get_by_text("1 file to accept").count() == 1)
    check("today's spend counted", page.get_by_text("$0.41").count() >= 2)
    # accept
    page.get_by_role("button", name="Accept diff").click(); page.wait_for_timeout(800)
    check("accepted: no changes left", page.get_by_role("button", name="Open diff").count() == 0)
    # verify on finish off: second message is not verified
    page.get_by_role("button", name="Verify on finish").click()
    page.get_by_label("Message to Optimizer").fill("Add a test."); page.keyboard.press("Control+Enter"); page.wait_for_timeout(3000)
    check("no verification when off", page.get_by_text("Building and testing", exact=False).count() == 0 and page.get_by_role("button", name="Open diff").count() == 1)
    # clicking the selected agent closes its chat; again reopens
    agents.get_by_role("option", name="Optimizer").click(); page.wait_for_timeout(300)
    check("chat closed", page.get_by_label("Message to Optimizer").count() == 0)
    agents.get_by_role("option", name="Optimizer").click(); page.wait_for_timeout(300)
    check("chat reopened", page.get_by_label("Message to Optimizer").count() == 1)
    # close tab, reopen from the list
    page.get_by_label("Close the tab of Optimizer").click(); page.wait_for_timeout(300)
    check("tab closed, agent kept", page.get_by_role("tab").count() == 0 and agents.get_by_role("option", name="Optimizer").count() == 1)
    agents.get_by_role("option", name="Optimizer").click(); page.wait_for_timeout(300)
    check("tab back", page.get_by_role("tab").count() == 1)
    # rails hide and show panels
    page.get_by_role("button", name="Hide the project panel").click(); page.wait_for_timeout(200)
    check("project panel hidden", page.locator("aside[aria-label=Project]").count() == 0)
    page.get_by_role("button", name="Show the project panel").click()
    page.get_by_role("button", name="Hide the agents panel").click(); page.wait_for_timeout(200)
    check("agents panel hidden", page.locator("aside[aria-label=Agents]").count() == 0)
    page.get_by_role("button", name="Show the agents panel").click(); page.wait_for_timeout(200)
    # rail: changed files only
    page.get_by_role("button", name="Only the files the selected agent changed").click(); page.wait_for_timeout(300)
    tree = page.get_by_role("tree", name="Project files")
    check("changed-only tree", tree.get_by_role("treeitem").filter(has_text="order_book.cpp").count() == 1 and tree.get_by_role("treeitem").filter(has_text="main.cpp").count() == 0)
    page.get_by_role("button", name="Show all").click()
    # predict outcome
    page.get_by_label("Message to Optimizer").fill("Plan a faster insert.")
    agents.get_by_role("button", name="Predict", exact=True).click(); page.wait_for_timeout(2500)
    check("prediction on the right", agents.get_by_role("button", name="Predict again").count() == 1)
    # add skill from the composer
    agents.get_by_role("button", name="Add skill Your own rules for agents").click(); page.wait_for_timeout(200)
    d = page.get_by_role("dialog"); d.get_by_label("Name").fill("Embedded C rules"); d.get_by_label("Instructions · what the agent reads").fill("No heap.")
    d.get_by_role("button", name="Add skill").click(); page.wait_for_timeout(300)
    check("new skill chip", page.get_by_role("switch", name="Embedded C rules").count() == 1)
    # notifications keep notices
    page.get_by_role("button", name="Notifications").click(); page.wait_for_timeout(200)
    check("notifications list", page.get_by_role("dialog", name="Notifications").count() == 1)
    page.keyboard.press("Escape")
    # remove
    page.get_by_role("button", name="Remove", exact=True).click(); page.wait_for_timeout(500)
    check("agent removed", agents.get_by_role("option").count() == 0)
    print("errors:", errors)
    print(sum(ok for _, ok in checks), "of", len(checks), "passed")
    b.close()
