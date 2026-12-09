"""Opening a file asks before a tool runs the project's own code: CMake, or a server such as rust-analyzer."""
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()
# A Rust file, whose server starts only once the user allowed it.
rust = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__scanFiles = [...window.__scanFiles, { path: "lib.rs", bytes: 500, tokens: 120, counted: true }];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "detect_project") { const detection = await original(cmd, args); return { ...detection, monaco: { ...detection.monaco, ".rs": "rust" } }; }
  if (cmd === "read_project_file" && args.path === "lib.rs") return { readOnly: false, note: null, path: args.path, content: "pub fn total() {}\n", modifiedMs: 1000 };
  if (cmd === "lsp_open" && args.language === "rust") {
    (window.__rustOpens = window.__rustOpens || []).push(args.path);
    return (window.__allowed || []).some(([tool]) => tool === "rust-analyzer") ? { kind: "none" } : { kind: "untrusted", tool: "rust-analyzer" };
  }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(rust)
    def open_project():
        page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
        page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    def ask(root="/tmp/ORDER_BOOK"):
        # The backend asks (it has not run CMake) when clangd has started.
        page.evaluate("root => window.__emit('lsp-trust', { projectRoot: root, tool: 'cmake' })", root); page.wait_for_timeout(400)
    question = page.get_by_role("alertdialog", name="Run this project's CMakeLists.txt?")

    open_project()
    ask("/tmp/another")
    check("a late question about another project is not shown", question.count() == 0)
    ask()
    check("the question says what CMake can do", question.count() == 1 and "can run any command" in question.inner_text())
    page.screenshot(path=f"{SHOTS}/cmake_question.png")
    question.get_by_role("button", name="Don't run it").click(); page.wait_for_timeout(300)
    check("no: nothing runs", question.count() == 0 and not page.evaluate("window.__allowed"))
    ask()
    check("no is not asked again in this session", question.count() == 0)

    open_project()
    ask()
    question.get_by_role("button", name="Run CMake").click(); page.wait_for_timeout(300)
    check("yes: CMake is allowed for this project only", question.count() == 0 and page.evaluate("window.__allowed") == [["cmake", "/tmp/ORDER_BOOK"]])

    server = page.get_by_role("alertdialog", name="Start rust-analyzer for this project?")
    page.get_by_role("treeitem", name="lib.rs").click(); page.wait_for_timeout(1200)
    check("a server that runs build scripts asks on its own", server.count() == 1 and "build scripts" in server.inner_text())
    page.screenshot(path=f"{SHOTS}/rust_analyzer_question.png")
    opens = len(page.evaluate("window.__rustOpens"))
    server.get_by_role("button", name="Start rust-analyzer").click(); page.wait_for_timeout(600)
    check("yes: the file is opened with the server", server.count() == 0 and page.evaluate("window.__allowed.at(-1)") == ["rust-analyzer", "/tmp/ORDER_BOOK"] and len(page.evaluate("window.__rustOpens")) == opens + 1)

    open_project()
    page.get_by_role("treeitem", name="lib.rs").click(); page.wait_for_timeout(1200)
    server.get_by_role("button", name="Don't run it").click(); page.wait_for_timeout(300)
    check("no: the file is still open to edit", server.count() == 0 and page.locator(".monaco-editor").count() >= 1 and not page.evaluate("window.__allowed"))
    check("no page errors", not errors)
    print(errors, sum(checks), "of", len(checks))
    b.close()
