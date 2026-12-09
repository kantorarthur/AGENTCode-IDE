# Opening a C++ file of a CMake project asks before the project's CMakeLists.txt runs.
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()
# The backend asks (it has not run CMake) when the server for a C++ file starts.
asks = r"""
const internals = window.__TAURI_INTERNALS__;
const original = internals.invoke;
window.__askCmake = (projectRoot) => window.__cmakeCallback({ event: "lsp-cmake", id: 1, payload: { projectRoot } });
const transform = internals.transformCallback;
const seen = {};
internals.transformCallback = (callback) => { const id = transform(callback); seen[id] = callback; return id; };
internals.invoke = async (cmd, args) => {
  if (cmd === "plugin:event|listen" && args.event === "lsp-cmake") window.__cmakeCallback = seen[args.handler];
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(asks)
    def open_project():
        page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
        page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    ask = lambda root="/tmp/ORDER_BOOK": (page.evaluate("root => window.__askCmake(root)", root), page.wait_for_timeout(400))
    question = page.get_by_role("alertdialog", name="Run this project's CMakeLists.txt?")

    open_project()
    ask("/tmp/another")
    check("a late question about another project is not shown", question.count() == 0)
    ask()
    check("the question says what CMake can do", question.count() == 1 and "can run any command" in question.inner_text())
    page.screenshot(path=f"{SHOTS}/cmake_question.png")
    question.get_by_role("button", name="Don't run it").click(); page.wait_for_timeout(300)
    check("no: nothing runs", question.count() == 0 and not page.evaluate("window.__cmakeAllowed"))
    ask()
    check("no is not asked again in this session", question.count() == 0)

    open_project()
    ask()
    question.get_by_role("button", name="Run CMake").click(); page.wait_for_timeout(300)
    check("yes: CMake is allowed for this project only", question.count() == 0 and page.evaluate("window.__cmakeAllowed") == ["/tmp/ORDER_BOOK"])
    check("no page errors", not errors)
    print(errors, sum(checks), "of", len(checks))
    b.close()
