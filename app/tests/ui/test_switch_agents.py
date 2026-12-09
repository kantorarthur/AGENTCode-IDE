"""Opening another project while an agent works: both projects keep their agents and chats."""
import os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
mock = open(os.path.join(HERE, "mock_agents.js")).read()
# Two projects with their own agents.json, the second slow to read, and one whose file is damaged.
extra = r"""
const original = window.__TAURI_INTERNALS__.invoke;
const agent = (id, name) => ({ id, name, provider: "anthropic", model: "claude-sonnet-5-5", skills: [], sessionId: "s-" + id, threadId: null, started: true, costUsd: 1, messages: [{ role: "user", text: "Chat with " + name, at: 1 }] });
window.__disk = { "/tmp/lspdemo": [agent("worker-1", "Worker")], "/tmp/SECOND": [agent("keeper-1", "Keeper"), agent("keeper-2", "Second keeper")], "/tmp/DAMAGED": null };
window.__verified = [];
window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
  if (cmd === "agents_load") { const saved = window.__disk[args.projectRoot]; if (!saved) throw "agents.json is damaged"; return structuredClone(saved); }
  if (cmd === "agents_save") { window.__disk[args.projectRoot] = structuredClone(args.agents); return null; }
  if (cmd === "core_call" && args.method === "project.scan" && args.params.root === "/tmp/SECOND") await new Promise((done) => setTimeout(done, 1500));
  if (cmd === "run_verification") { window.__verified.push([args.projectRoot, args.tabId]); }
  return original(cmd, args);
};
localStorage.setItem("agentic-ide.recent-projects", JSON.stringify(["/tmp/lspdemo", "/tmp/SECOND", "/tmp/DAMAGED"]));
"""
checks = []
def check(name, ok): checks.append(ok); print(("PASS " if ok else "FAIL ") + name)
with sync_playwright() as p:
    b = p.chromium.launch(); page = b.new_page(viewport={"width": 1920, "height": 1080})
    errors = []; page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(mock); page.add_init_script(extra); page.add_init_script("window.__slow = true")
    page.goto("http://localhost:4173/"); page.wait_for_timeout(1500)
    page.get_by_role("button", name="Add project").click(); page.wait_for_timeout(1200)
    panel = page.locator("aside[aria-label=Agents]")
    disk = lambda root: page.evaluate("(root) => window.__disk[root]", root)
    texts = lambda saved: [m["text"] for m in saved["messages"]]
    def switch(name):
        page.get_by_role("button", name="Change project").click(); page.wait_for_timeout(200)
        page.get_by_role("menuitem", name=name).click()

    page.get_by_label("Message to Worker").fill("make insert faster"); page.get_by_role("button", name="Send").click(); page.wait_for_timeout(900)
    # The agent answers while the second project is still being read.
    switch("SECOND"); page.wait_for_timeout(300)
    page.evaluate("""() => { window.__changes = true; window.__emitAgent({ tabId: "worker-1", kind: "message", payload: { type: "result", subtype: "success", is_error: false, num_turns: 2, total_cost_usd: 0.25, usage: { input_tokens: 10, output_tokens: 5 }, result: "Finished while you were away." } }); }""")
    page.wait_for_timeout(800)
    check("a project being opened keeps its agents.json", [a["id"] for a in disk("/tmp/SECOND")] == ["keeper-1", "keeper-2"])
    page.wait_for_timeout(1500)
    check("its agents are shown", panel.get_by_role("option").count() == 2 and panel.get_by_role("option", name="Keeper", exact=False).count() == 2)
    check("with their chats", all(len(a["messages"]) == 1 for a in disk("/tmp/SECOND")))
    worker = disk("/tmp/lspdemo")
    check("the answer is saved in the agent's own project", len(worker) == 1 and texts(worker[0])[-1] == "Finished while you were away." and worker[0]["costUsd"] == 1.25)
    check("its changes were checked in its own project", page.evaluate("window.__verified") == [["/tmp/lspdemo", "worker-1"]])

    switch("lspdemo"); page.wait_for_timeout(1200)
    check("back in the first project: the answer is in the chat", panel.get_by_role("option").count() == 1 and page.get_by_text("Finished while you were away.").count() >= 1)
    check("the agent is free again", page.get_by_role("button", name="Stop", exact=True).last.is_disabled() and page.get_by_role("button", name="Accept diff").is_enabled())

    # A change made just before leaving is saved, although writes are batched.
    panel.get_by_role("button", name="Deploy agent").click(); page.wait_for_timeout(300)
    page.get_by_label("Name").fill("Late"); page.get_by_role("dialog").get_by_role("button", name="Deploy", exact=True).click()
    page.get_by_role("button", name="Change project").click(); page.get_by_role("menuitem", name="SECOND").click(); page.wait_for_timeout(600)
    check("an agent deployed right before leaving is saved", [a["name"] for a in disk("/tmp/lspdemo")] == ["Worker", "Late"])

    # Opening another project before the last one was read: the last one chosen is shown, with its agents.
    switch("lspdemo"); page.wait_for_timeout(2500)
    check("the project chosen last is shown with its agents", panel.get_by_role("option").count() == 2 and panel.get_by_role("option", name="Late").count() == 1)
    check("the other project still has its agents", [a["id"] for a in disk("/tmp/SECOND")] == ["keeper-1", "keeper-2"])

    # A damaged agents.json is not written over.
    switch("DAMAGED"); page.wait_for_timeout(1000)
    check("a damaged file is reported", "agents.json is damaged" in page.get_by_role("alert").first.inner_text())
    page.keyboard.press("Escape"); page.wait_for_timeout(200)
    panel.get_by_role("button", name="Deploy agent").click(); page.wait_for_timeout(300)
    page.get_by_label("Name").fill("New"); page.get_by_role("dialog").get_by_role("button", name="Deploy", exact=True).click(); page.wait_for_timeout(800)
    check("and left as it is", disk("/tmp/DAMAGED") is None)
    check("no page errors", not errors)
    if errors: print(errors)
    b.close()
print(sum(checks), "of", len(checks))
