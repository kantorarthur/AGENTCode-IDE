import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()
tools = r"""
const original = window.__TAURI_INTERNALS__.invoke;
window.__scanFiles = [...window.__scanFiles, { path: "tools/report.py", bytes: 500, tokens: 120, counted: true }];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "read_project_file" && args.path.endsWith("report.py")) return { readOnly: false, note: null, path: args.path, content: "def total(values):\n    return sum(values)\n", modifiedMs: 1000 };
  if (cmd === "lsp_open" && args.language === "python") return { kind: "missing", tool: "basedpyright-langserver", hint: "pip install basedpyright", installable: false, language: "python" };
  if (cmd === "install_tool") (window.__installs = window.__installs || []).push(args.tool);
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={"width": 1920, "height": 1080}); page = ctx.new_page()
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(tools)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    page.get_by_role("treeitem", name="tools").click(); page.get_by_role("treeitem", name="report.py").click(); page.wait_for_timeout(1500)
    warning = page.get_by_role("alertdialog")
    check("not installable: shows how to install, Check again", warning.get_by_text("pip install basedpyright").count() == 1 and warning.get_by_role("button", name="Check again").count() == 1)
    page.screenshot(path=f"{SHOTS}/tools_warning_manual.png")
    warning.get_by_role("button", name="Check again").click(); page.wait_for_timeout(800)
    check("still missing after Check again: chip with Retry, no second warning", warning.count() == 0 and "not installed yet" in page.locator("header").inner_text())
    page.reload(); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    page.get_by_role("treeitem", name="tools").click(); page.get_by_role("treeitem", name="report.py").click(); page.wait_for_timeout(1500)
    check("asked again in a new session (not declined)", warning.count() == 1)
    warning.get_by_role("button", name="Don't install").click(); page.wait_for_timeout(300)
    check("declined: gone, nothing in the top bar, nothing installed", warning.count() == 0 and "basedpyright" not in page.locator("header").inner_text() and not page.evaluate("window.__installs"))
    page.reload(); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    page.get_by_role("treeitem", name="tools").click(); page.get_by_role("treeitem", name="report.py").click(); page.wait_for_timeout(1500)
    check("declined is remembered", warning.count() == 0)
    check("no page errors", not errors)
    print(sum(checks), "of", len(checks))
    b.close()
