"""The Output panel keeps up with a program that writes a lot, in order, and shows all of it at the end."""
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
mock = open(os.path.join(HERE, "mock_agents.js")).read()
scenario = open(os.path.join(HERE, "scenario_layout.js")).read()
extra = r"""
const original = window.__TAURI_INTERNALS__.invoke;
let runs = 0;
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "run_start") { runs += 1; window.__emit("run-started", { runId: runs, title: "demo", mode: "project" }); return runs; }
  if (cmd === "run_input") return true;
  return original(cmd, args);
};
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)

with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(scenario); page.add_init_script(extra)
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1500)
    output = page.locator("section[aria-label=Output] pre").first
    page.keyboard.press("F5")
    page.wait_for_timeout(500)
    if output.count() == 0 or not output.is_visible():
        page.get_by_role("button", name="Run", exact=False).first.click(); page.wait_for_timeout(500)

    # 40,000 lines, each flushed by itself (std::endl): one event per line.
    seconds = page.evaluate("""() => { const start = performance.now();
        for (let i = 0; i < 40000; i++) window.__emit("run-output", { runId: 1, stream: "stdout", text: `line ${i}\\n` });
        return (performance.now() - start) / 1000; }""")
    print("40,000 events:", round(seconds, 2), "s")
    check("40,000 lines are taken in less than a second", seconds < 1)
    page.wait_for_timeout(1000)
    text = output.inner_text()
    check("every line is shown, in order", text.startswith("line 0\nline 1\n") and text.rstrip().endswith("line 39998\nline 39999") and text.count("\n") >= 39999)
    check("in a few pieces", output.locator("span").count() < 100)

    page.evaluate("""() => { window.__emit("run-output", { runId: 1, stream: "stderr", text: "a warning\\n" }); window.__emit("run-output", { runId: 1, stream: "stdout", text: "Name? " }); }""")
    page.locator("section[aria-label=Output] form input").fill("Ana"); page.keyboard.press("Enter"); page.wait_for_timeout(300)
    page.evaluate("""() => { window.__emit("run-output", { runId: 1, stream: "stdout", text: "Hello Ana\\n" }); window.__emit("run-exit", { runId: 1, phase: "exited", code: 0, durationMs: 1200 }); }""")
    page.wait_for_timeout(200)
    check("errors, the prompt, the answer and the last line keep their order", output.inner_text().rstrip().endswith("a warning\nName? Ana\nHello Ana"))
    check("errors keep their colour", output.locator("span.text-signal").last.inner_text().strip() == "a warning")
    check("no page errors", not errors)
    b.close()
print(errors, sum(checks), "of", len(checks))
