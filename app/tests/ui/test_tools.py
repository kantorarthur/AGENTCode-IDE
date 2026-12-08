import sys
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS = os.environ.get("UI_SCREENSHOTS", os.path.join(HERE, "screenshots"))
os.makedirs(SHOTS, exist_ok=True)
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()
theme = sys.argv[1] if len(sys.argv) > 1 else "dark"
tools = r"""
const original = window.__TAURI_INTERNALS__.invoke;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
window.__calls = [];
window.__clangd = "23.1.0";
window.__bpTries = 0;
window.__scanFiles = [...window.__scanFiles, { path: "tools/report.py", bytes: 500, tokens: 120, counted: true }];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "read_project_file" && args.path.endsWith("report.py")) return { readOnly: false, note: null, path: args.path, content: "def total(values):\n    return sum(values)\n", modifiedMs: 1000 };
  if (["install_tool", "remove_tool", "tool_updates"].includes(cmd)) window.__calls.push([cmd, JSON.stringify(args)]);
  if (cmd === "lsp_open" && args.language === "python") {
    if (!window.__bpInstalled) return { kind: "missing", tool: "basedpyright-langserver", hint: "Install puts basedpyright 1.40.2 in AGENTCode's own Python environment (about 70 MB). It needs Python 3.10 or newer", installable: true, language: "python" };
    return { kind: "none" };
  }
  if (cmd === "toolchain_status") {
    const list = [
      { tool: "cmake", found: true, path: "/usr/bin/cmake", version: "cmake version 3.31.6", hint: "", neededBy: ["C/C++ · Build"], optional: false, installable: true, managedVersion: null },
    ];
    list.push(window.__clangd
      ? { tool: "clangd", found: true, path: "/home/arthur/.local/share/agentic-ide/tools/clangd/x/bin/clangd", version: `clangd ${window.__clangd} · installed by AGENTCode`, hint: "", neededBy: ["C/C++ · Language server"], optional: true, installable: true, managedVersion: window.__clangd }
      : { tool: "clangd", found: false, path: null, version: null, hint: "Install downloads clangd 23.1.0 for AGENTCode (about 30 MB)", neededBy: ["C/C++ · Language server"], optional: true, installable: true, managedVersion: null });
    list.push(window.__bpInstalled
      ? { tool: "basedpyright-langserver", found: true, path: "/x/venv/bin/basedpyright-langserver", version: "basedpyright 1.40.2 · installed by AGENTCode", hint: "", neededBy: ["Python · Language server"], optional: true, installable: true, managedVersion: "1.40.2" }
      : { tool: "basedpyright-langserver", found: false, path: null, version: null, hint: "Install puts basedpyright 1.40.2 in AGENTCode's own Python environment (about 70 MB). It needs Python 3.10 or newer", neededBy: ["Python · Language server"], optional: true, installable: true, managedVersion: null });
    return list;
  }
  if (cmd === "tool_updates") return window.__clangd === "23.1.0" ? [{ tool: "clangd", installed: "23.1.0", latest: "23.1.1" }] : [];
  if (cmd === "install_tool" && args.tool === "basedpyright-langserver") {
    window.__bpTries += 1;
    window.__emit("tool-install", { tool: args.tool, phase: "installing", percent: null, message: "" });
    await wait(700);
    if (window.__bpTries === 1) {
      window.__emit("tool-install", { tool: args.tool, phase: "failed", percent: null, message: "basedpyright needs Python 3.10 or newer" });
      throw "basedpyright needs Python 3.10 or newer: winget install --id Python.Python.3.12 -e";
    }
    window.__bpInstalled = true;
    window.__emit("tool-install", { tool: args.tool, phase: "done", percent: 100, message: "" });
    return "installed";
  }
  if (cmd === "install_tool" && args.tool === "clangd") {
    for (const percent of [0, 30, 60, 90]) { window.__emit("tool-install", { tool: "clangd", phase: "downloading", percent, message: "" }); await wait(300); }
    window.__emit("tool-install", { tool: "clangd", phase: "unpacking", percent: null, message: "" }); await wait(300);
    window.__clangd = args.version || "23.1.0";
    window.__emit("tool-install", { tool: "clangd", phase: "done", percent: 100, message: "" });
    return "installed";
  }
  if (cmd === "remove_tool") { if (args.tool === "clangd") window.__clangd = null; return null; }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080}, color_scheme=theme)
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("dialog", lambda d: d.accept())
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(tools)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    page.get_by_role("treeitem", name="tools").click(); page.get_by_role("treeitem", name="report.py").click(); page.wait_for_timeout(1500)
    header = page.locator("header")
    warning = page.get_by_role("alertdialog")
    check("missing basedpyright: full-screen warning", warning.count() == 1 and "basedpyright" in warning.inner_text() and "for Python" in warning.inner_text())
    check("top bar shows no server status", "ready" not in header.inner_text() and "basedpyright" not in header.inner_text())
    page.screenshot(path=f"{SHOTS}/tools_warning_{theme}.png")
    page.keyboard.press("Escape"); page.mouse.click(20, 20); page.wait_for_timeout(200)
    check("only a choice closes it", warning.count() == 1)
    warning.get_by_role("button", name="Install", exact=True).click(); page.wait_for_timeout(250)
    check("warning closes, top bar shows installing", warning.count() == 0 and "installing" in header.inner_text())
    header.screenshot(path=f"{SHOTS}/tools_chip_installing_{theme}.png")
    page.wait_for_timeout(900)
    check("failed install says so and offers Try again", "install failed" in header.inner_text() and header.get_by_role("button", name="Try again").count() == 1 and warning.count() == 0)
    header.screenshot(path=f"{SHOTS}/tools_chip_failed_{theme}.png")
    header.get_by_role("button", name="Try again").click(); page.wait_for_timeout(1300)
    check("second install works and the chip goes away", "basedpyright" not in header.inner_text() and page.evaluate("window.__bpTries") == 2)

    page.locator("header").get_by_role("button", name="Settings").click()
    page.get_by_role("tab", name="Toolchain").click(); page.wait_for_timeout(600)
    panel = page.get_by_role("tabpanel")
    text = panel.inner_text()
    check("managed clangd shows its version", "clangd 23.1.0 · installed by AGENTCode" in text)
    check("update offered", panel.get_by_role("button", name="Update to 23.1.1").count() == 1)
    check("updates looked up without forcing", ["tool_updates", '{"force":false}'] in page.evaluate("window.__calls"))
    page.screenshot(path=f"{SHOTS}/tools_settings_{theme}.png")
    panel.get_by_role("button", name="Check now").click(); page.wait_for_timeout(300)
    check("Check now forces a lookup", ["tool_updates", '{"force":true}'] in page.evaluate("window.__calls"))
    panel.get_by_role("button", name="Update to 23.1.1").click(); page.wait_for_timeout(350)
    check("update shows progress", "Downloading" in panel.inner_text())
    page.wait_for_timeout(1500)
    check("update installs the new version", ["install_tool", '{"tool":"clangd","version":"23.1.1"}'] in page.evaluate("window.__calls") and "clangd 23.1.1 · installed by AGENTCode" in panel.inner_text())
    check("no update offered any more", panel.get_by_role("button", name="Update to 23.1.1").count() == 0)
    page.screenshot(path=f"{SHOTS}/tools_settings_updated_{theme}.png")
    panel.get_by_role("button", name="Remove").first.click(); page.wait_for_timeout(800)
    check("remove deletes it and Install comes back", ["remove_tool", '{"tool":"clangd"}'] in page.evaluate("window.__calls") and "Install downloads clangd" in panel.inner_text())
    page.screenshot(path=f"{SHOTS}/tools_settings_removed_{theme}.png")
    print("errors:", errors); print(sum(checks), "of", len(checks))
    b.close()
