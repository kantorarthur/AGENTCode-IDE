// Agents in every state, for the agent tree: one with helpers at work, one waiting for the user,
// one that failed its tests, one with changes a review found problems in, a new one.
(() => {
  const ago = (seconds) => Date.now() - seconds * 1000;
  const agent = (id, name, model, task, more = {}) => ({
    id, name, provider: model.startsWith("gpt") ? "openai-chatgpt" : "anthropic", model, skills: [], sessionId: "s-" + id, threadId: null, started: task !== "", costUsd: null, totalInputTokens: 0, totalOutputTokens: 0, runs: 1,
    messages: task ? [{ role: "user", text: task, at: ago(190) }, { role: "agent", text: "Done.", at: ago(20), costUsd: null }] : [], ...more });
  window.__agents = [
    agent("lead-1", "Lead", "claude-opus-5-5", "", { runs: 0 }),
    agent("latency-1", "Latency", "claude-sonnet-5-5", "Remove the allocation from OrderBook::insert and keep the order of equal prices.", { costUsd: 0.41, totalInputTokens: 88000, totalOutputTokens: 6200 }),
    agent("feed-1", "Feed", "gpt-5.5", "Parse the ITCH add-order message in tools/feed.go.", { totalInputTokens: 41000, totalOutputTokens: 3100 }),
    agent("docs-1", "Docs", "claude-haiku-5-5", "", { runs: 0 }),
  ];
  const changed = [{ path: "src/order_book.cpp", status: "modified", original: "void OrderBook::insert(const Order& order)\n{\n    orders.push_back(order);\n}\n", modified: "void OrderBook::insert(const Order& order)\n{\n    auto position = std::upper_bound(orders.begin(), orders.end(), order, byPrice);\n    orders.insert(position, order);\n}\n", too_large: false }];
  window.__changesByTab = { "lead-1": [], "latency-1": changed, "feed-1": [], "docs-1": [] };
  const note = (id, kind, text, file, line) => ({ id, kind, file: file ?? null, line: line ?? null, text, status: "open", answer: null });
  window.__reviews = [{ tabId: "latency-1", reviewer: "Review agent", model: "claude-sonnet-5-5", verdict: "problems", summary: "Fast, but one case can read past the end.", diffHash: "a", costUsd: 0.03, at: ago(5), outdated: false,
    notes: [note(1, "problem", "With an empty book this reads the first order before checking that there is one.", "src/order_book.cpp", 3), note(2, "fine", "Orders with the same price keep their order.")] }];
  const original = window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
    if (cmd === "start_agent") { (window.__starts = window.__starts || []).push(args.args); return { worktree: null }; }
    if (cmd === "stop_agent") { (window.__stops = window.__stops || []).push(args.tabId); window.__emitAgent({ tabId: args.tabId, kind: "stopped", payload: window.__partial ?? null }); return true; }
    if (cmd === "accept_agent") { (window.__accepts = window.__accepts || []).push(args); if (window.__conflicts && !args.force) return { applied: [], conflicts: window.__conflicts }; window.__changesByTab[args.tabId] = []; return { applied: ["src/order_book.cpp"], conflicts: [] }; }
    if (cmd === "pull_history") return [];
    if (cmd === "reviews_load") return { reviews: window.__reviews, running: [] };
    if (cmd === "review_note") return null;
    return original(cmd, args);
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__helper = (tabId, update) => window.__emitAgent({ tabId, kind: "helper", payload: update });
  window.__step = (tabId, name, input) => window.__emitAgent({ tabId, kind: "message", payload: { type: "assistant", message: { content: [{ type: "tool_use", name, input }] } } });
  window.__answer = (tabId, result, cost, more = {}) => window.__emitAgent({ tabId, kind: "message", payload: { type: "result", is_error: false, result, num_turns: 3, total_cost_usd: cost, session_cost_usd: cost, usage: { input_tokens: 52000, output_tokens: 3100 }, ...more } });
})();
