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
window.__runs = []; window.__dap = []; window.__pushed = []; window.__inputs = [];
let line = 7;
const frames = () => [
  { id: 1000, name: "OrderBook::insert(Order const&)", source: { path: "/tmp/ORDER_BOOK/src/order_book.cpp" }, line, column: 5 },
  { id: 1001, name: "main", source: { path: "/tmp/ORDER_BOOK/src/main.cpp" }, line: 8, column: 5 },
  { id: 1002, name: "__libc_start_call_main", line: 0, column: 0 },
];
const stop = (reason) => window.__emit("debug-event", { sessionId: 1, event: "stopped", body: { reason, threadId: 1, allThreadsStopped: true } });
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "run_start") {
    window.__runs.push(args);
    const id = window.__runs.length;
    setTimeout(() => window.__emit("run-started", { runId: id, title: "C/C++ · src/main.cpp", mode: "file" }), 20);
    setTimeout(() => window.__emit("run-output", { runId: id, stream: "build", text: "[2/2] Linking CXX executable main\n" }), 40);
    if (!args.request.debug) return id;
    if (window.__buildFails) {
      setTimeout(() => window.__emit("run-exit", { runId: id, phase: "build-failed", code: 1, durationMs: 300 }), 120);
      return id;
    }
    setTimeout(() => {
      window.__emit("debug-status", { sessionId: 1, state: "running", adapter: "lldb-dap" });
      for (const [path, list] of Object.entries(args.breakpoints || {})) {
        window.__emit("debug-event", { sessionId: 1, event: "breakpoints", body: { path, breakpoints: list.map((b, i) => ({ id: i + 1, verified: b.line !== 2, line: b.line })) } });
      }
      window.__emit("run-output", { runId: id, stream: "stdout", text: "inserting\n" });
      if (!window.__noStop) stop("breakpoint");
    }, 150);
    return id;
  }
  if (cmd === "debug_request") {
    window.__dap.push([args.command, args.arguments]);
    switch (args.command) {
      case "threads": return { threads: [{ id: 1, name: "main" }] };
      case "stackTrace": return { stackFrames: frames() };
      case "scopes": return { scopes: [{ name: "Locals", variablesReference: 1, expensive: false }, { name: "Registers", variablesReference: 9, expensive: false }] };
      case "variables":
        if (args.arguments.variablesReference === 1) return { variables: [{ name: "order", value: "{id=1, price=10050, quantity=200}", type: "const Order &", variablesReference: 2 }, { name: "count", value: "3", type: "int", variablesReference: 0 }] };
        if (args.arguments.variablesReference === 2) return { variables: [{ name: "price", value: "10050", variablesReference: 0 }, { name: "quantity", value: "200", variablesReference: 0 }] };
        return { variables: [] };
      case "evaluate":
        if (args.arguments.expression === "count * 2") return { result: "6", variablesReference: 0 };
        if (args.arguments.expression === "orders") return { result: "size=2", variablesReference: 0 };
        if (args.arguments.expression === "order.price") return { result: "10050", variablesReference: 0 };
        throw "use of undeclared identifier 'nothing'";
      case "next": case "stepIn": case "stepOut":
        line += 1;
        setTimeout(() => { window.__emit("debug-event", { sessionId: 1, event: "continued", body: { threadId: 1 } }); stop("step"); }, 50);
        return {};
      case "continue":
        setTimeout(() => window.__emit("debug-event", { sessionId: 1, event: "continued", body: { threadId: 1, allThreadsContinued: true } }), 20);
        setTimeout(() => {
          window.__emit("run-output", { runId: window.__runs.length, stream: "stdout", text: "1\n" });
          window.__emit("run-exit", { runId: window.__runs.length, phase: "exited", code: 0, durationMs: 1250 });
          window.__emit("debug-status", { sessionId: 1, state: "ended", adapter: "lldb-dap" });
        }, 200);
        return {};
      case "pause": setTimeout(() => stop("pause"), 50); return {};
    }
    return {};
  }
  if (cmd === "debug_set_breakpoints") { window.__pushed.push(args); return { breakpoints: args.breakpoints.map((b, i) => ({ id: 50 + i, verified: true, line: b.line })) }; }
  if (cmd === "run_input") { window.__inputs.push(args.text); return true; }
  if (cmd === "run_stop") {
    setTimeout(() => { window.__emit("run-exit", { runId: window.__runs.length, phase: "stopped", code: null, durationMs: 400 }); window.__emit("debug-status", { sessionId: 1, state: "ended", adapter: "lldb-dap" }); }, 30);
    return true;
  }
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

def line_box(page, text):
    return page.evaluate("""(text) => { for (const line of document.querySelectorAll('.monaco-editor .view-line')) { if (line.textContent.replace(/\\u00a0/g, ' ').includes(text)) { const r = line.getBoundingClientRect(); return [r.x, r.y + r.height / 2]; } } return null; }""", text)

def glyph_click(page, text):
    box = line_box(page, text)
    glyph = page.locator(".monaco-editor .margin").first.bounding_box()
    page.mouse.move(glyph["x"] + 9, box[1]); page.wait_for_timeout(80)
    page.mouse.click(glyph["x"] + 9, box[1])

def breakpoint_lines(page):
    return page.evaluate("""() => { const margin = document.querySelector('.monaco-editor .margin-view-overlays'); const lines = []; for (const mark of document.querySelectorAll('.monaco-editor .debug-breakpoint, .monaco-editor .debug-breakpoint-unverified')) { const top = mark.parentElement.getBoundingClientRect().top; lines.push([mark.className.includes('unverified') ? 'hollow' : 'dot', Math.round(top)]); } return lines; }""")

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080}, color_scheme=theme)
    errors = []; page.on("pageerror", lambda e: errors.append(str(e) + " :: " + (e.stack or "")[:600]))
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(fake)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1800)
    page.get_by_role("treeitem", name="src").click(); page.get_by_role("treeitem", name="main.cpp").click()
    page.wait_for_selector(".monaco-editor .view-line", timeout=30000); page.wait_for_timeout(600)

    # Breakpoints: a click left of the line numbers, F9 on the cursor's line; kept per project.
    glyph_click(page, "book.insert"); page.wait_for_timeout(200)
    check("click in the margin adds a breakpoint", len(breakpoint_lines(page)) == 1)
    box = line_box(page, "OrderBook book;"); page.mouse.click(box[0] + 120, box[1]); page.keyboard.press("F9"); page.wait_for_timeout(200)
    check("F9 adds one on the cursor's line", len(breakpoint_lines(page)) == 2)
    page.keyboard.press("F9"); page.wait_for_timeout(150)
    check("F9 again removes it", len(breakpoint_lines(page)) == 1)
    stored = page.evaluate("JSON.parse(localStorage.getItem('agentic-ide.breakpoints'))")
    check("saved for the project", stored == {"/tmp/ORDER_BOOK": {"src/main.cpp": [8]}})
    # Lines added above move it with its code.
    box = line_box(page, "int main()"); page.mouse.click(box[0] + 5, box[1]); page.keyboard.press("Home"); page.keyboard.press("Enter"); page.wait_for_timeout(200)
    stored = page.evaluate("JSON.parse(localStorage.getItem('agentic-ide.breakpoints'))")
    check("an edit above moves it down", stored == {"/tmp/ORDER_BOOK": {"src/main.cpp": [9]}})
    page.keyboard.press("Backspace"); page.wait_for_timeout(200)
    stored = page.evaluate("JSON.parse(localStorage.getItem('agentic-ide.breakpoints'))")
    check("and back up", stored == {"/tmp/ORDER_BOOK": {"src/main.cpp": [8]}})

    # The toolbar: Debug button, Run is Ctrl+F5 now.
    header = page.locator("header")
    check("Debug button with F5", header.get_by_role("button", name="Debug").get_attribute("title") == "Build and debug (F5)")
    check("Run without the debugger: Ctrl+F5", header.get_by_role("button", name="Run").get_attribute("title") == "Build and run (Ctrl+F5)")
    page.keyboard.press("Control+F5"); page.wait_for_timeout(300)
    runs = page.evaluate("window.__runs")
    check("Ctrl+F5 runs without debugging", len(runs) == 1 and runs[0]["request"]["debug"] is False and runs[0]["breakpoints"] is None)
    page.evaluate("window.__emit('run-exit', { runId: 1, phase: 'exited', code: 0, durationMs: 100 })"); page.wait_for_timeout(200)

    # F5: build and debug, with the breakpoints; paused on the breakpoint inside insert().
    page.keyboard.press("F5"); page.wait_for_timeout(900)
    runs = page.evaluate("window.__runs")
    check("F5 starts debugging with the breakpoints", len(runs) == 2 and runs[1]["request"]["debug"] is True and runs[1]["breakpoints"] == {"src/main.cpp": [{"line": 8}]})
    check("the Debug tab opens when paused", page.get_by_role("tab", name="debug").get_attribute("aria-selected") == "true")
    panel = page.get_by_role("region", name="Output")
    check("status says why it paused", "Paused on a breakpoint" in panel.inner_text() and "lldb-dap" in panel.inner_text())
    check("the stopped file is opened", page.evaluate("document.querySelector('[aria-label=\"Output\"]') !== null") and "order_book.cpp" in page.locator("main, body").first.inner_text())
    stack = page.get_by_role("region", name="Call stack")
    check("call stack lists the frames", "OrderBook::insert" in stack.inner_text() and "order_book.cpp:7" in stack.inner_text() and "main.cpp:8" in stack.inner_text())
    check("current line marked in the editor", page.locator(".monaco-editor .debug-current-line").count() >= 1)
    variables = page.get_by_role("region", name="Variables")
    page.wait_for_timeout(300)
    check("locals open, registers hidden", "order" in variables.inner_text() and "count" in variables.inner_text() and "Registers" not in variables.inner_text())
    variables.get_by_role("button", name="order", exact=False).first.click(); page.wait_for_timeout(300)
    check("a struct opens to its members", "price" in variables.inner_text() and "10050" in variables.inner_text())
    watch = page.get_by_role("region", name="Watch")
    watch.get_by_role("textbox", name="Expression to watch").fill("count * 2"); page.keyboard.press("Enter"); page.wait_for_timeout(300)
    watch.get_by_role("textbox", name="Expression to watch").fill("nothing"); page.keyboard.press("Enter"); page.wait_for_timeout(300)
    check("watches are evaluated", "count * 2" in watch.inner_text() and "= 6" in watch.inner_text().replace("\n", " ") and "undeclared" in watch.inner_text())
    page.screenshot(path=f"{SHOTS}/debug_paused_{theme}.png")
    page.locator("header").get_by_role("group", name="Debugging").screenshot(path=f"{SHOTS}/debug_controls_{theme}.png")

    # Hover shows a value while paused.
    box = line_box(page, "orders.insert(position, order)")
    page.mouse.move(box[0] + 40, box[1]); page.wait_for_timeout(300); page.mouse.move(box[0] + 44, box[1]); page.wait_for_timeout(1600)
    hover = page.evaluate("[...document.querySelectorAll('.monaco-hover-content')].map(e => e.textContent).join('|')")
    check("hover evaluates the expression", "orders = size=2" in hover)
    if "orders = size=2" not in hover: print("HOVER:", hover, [e for e in page.evaluate("window.__dap") if e[0] == "evaluate"])
    page.mouse.move(10, 10)

    # A breakpoint added while paused goes to the debugger at once.
    glyph_click(page, "return orders.size()"); page.wait_for_timeout(600)
    pushed = page.evaluate("window.__pushed")
    check("new breakpoint sent while debugging", len(pushed) == 1 and pushed[0]["path"] == "src/order_book.cpp" and pushed[0]["breakpoints"] == [{"line": 13}])

    # Steps: F10, F11, Shift+F11 on the stopped thread; the marked line follows.
    page.keyboard.press("F10"); page.wait_for_timeout(500)
    page.keyboard.press("F11"); page.wait_for_timeout(500)
    page.keyboard.press("Shift+F11"); page.wait_for_timeout(500)
    steps = [entry for entry in page.evaluate("window.__dap") if entry[0] in ("next", "stepIn", "stepOut")]
    check("F10, F11, Shift+F11 step", [s[0] for s in steps] == ["next", "stepIn", "stepOut"] and all(s[1] == {"threadId": 1} for s in steps))
    check("after a step the stack is read again", "order_book.cpp:10" in stack.inner_text() and "Paused after a step" in panel.inner_text())

    # Selecting another frame shows its file and line.
    stack.get_by_role("button", name="main main.cpp").click(); page.wait_for_timeout(500)
    check("selecting a frame opens its file", page.locator(".monaco-editor .debug-current-line").count() >= 1 and "book.insert" in page.evaluate("[...document.querySelectorAll('.monaco-editor .debug-current-line')].length ? [...document.querySelectorAll('.monaco-editor .view-line')].map(l => l.textContent).join('\\n') : ''"))

    # Program input still goes through the Output tab.
    page.get_by_role("tab", name="output").click()
    page.get_by_role("textbox", name="Input for the program").fill("42"); page.keyboard.press("Enter"); page.wait_for_timeout(200)
    check("input reaches the program", page.evaluate("window.__inputs") == ["42\n"])
    check("program output in Output", "inserting" in panel.inner_text())

    # F5 continues; the program ends and the session with it.
    page.keyboard.press("F5"); page.wait_for_timeout(700)
    check("F5 continues", any(entry[0] == "continue" for entry in page.evaluate("window.__dap")))
    check("exit shown in Output", "Exited with code 0" in panel.inner_text())
    check("controls gone after the end", page.locator("header").get_by_role("group", name="Debugging").count() == 0)
    check("no line marked after the end", page.locator(".monaco-editor .debug-current-line").count() == 0)

    # A failed build ends the debug start too.
    page.evaluate("window.__buildFails = true"); page.keyboard.press("F5"); page.wait_for_timeout(600)
    check("build failure: no debug session", page.locator("header").get_by_role("group", name="Debugging").count() == 0 and "Build failed" in panel.inner_text())
    page.evaluate("window.__buildFails = false")

    # Stop while running; Pause; Restart.
    page.evaluate("window.__noStop = true"); page.keyboard.press("F5"); page.wait_for_timeout(600)
    controls = page.locator("header").get_by_role("group", name="Debugging")
    check("running: Pause offered, steps disabled", controls.get_by_role("button", name="Pause").is_enabled() and controls.get_by_role("button", name="Step over").is_disabled())
    page.keyboard.press("F6"); page.wait_for_timeout(600)
    check("F6 pauses", any(entry[0] == "pause" for entry in page.evaluate("window.__dap")) and controls.get_by_role("button", name="Continue").count() == 1)
    before = len(page.evaluate("window.__runs"))
    page.keyboard.press("Control+Shift+F5"); page.wait_for_timeout(900)
    check("restart starts a new debug run", len(page.evaluate("window.__runs")) == before + 1 and page.evaluate("window.__runs")[-1]["request"]["debug"] is True)
    check("restart debugs the same file, not the one shown now", page.evaluate("window.__runs")[-1]["request"]["file"] == "src/main.cpp")
    page.keyboard.press("Shift+F5"); page.wait_for_timeout(500)
    check("Shift+F5 stops", page.locator("header").get_by_role("group", name="Debugging").count() == 0 and "Stopped" in panel.inner_text())

    # Idle Debug tab explains and lists breakpoints; shortcuts in Settings.
    page.get_by_role("tab", name="debug").click(); page.wait_for_timeout(200)
    check("idle tab explains", "F5 builds" in panel.inner_text() and "2 breakpoints" in panel.inner_text())
    page.screenshot(path=f"{SHOTS}/debug_idle_{theme}.png")
    header.get_by_role("button", name="Settings").click(); page.get_by_role("tab", name="Shortcuts").click(); page.wait_for_timeout(200)
    dialog = page.get_by_role("dialog", name="Settings")
    text = dialog.inner_text()
    check("Settings list the Debug shortcuts", "Step over" in text and "F10" in text and "Start debugging, or continue" in text)
    page.keyboard.press("Escape")
    check("no page errors", not errors)
    for error in errors: print(error)
    b.close()
print(f"{sum(checks)}/{len(checks)} passed")
