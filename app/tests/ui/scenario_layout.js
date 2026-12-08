(() => {
  const now = Date.now();
  const m = (role, text, ago, extra = {}) => ({ role, text, at: now - ago * 1000, ...extra });
  const agent = (id, name, model, skills, messages, costUsd) => ({ id, name, provider: "anthropic", model, skills, sessionId: id + "-session", threadId: null, started: messages.length > 0, skillsSent: skills, messages, costUsd });
  window.__root = "/tmp/ORDER_BOOK";
  window.__agents = [
    agent("optimizer-a1", "Optimizer", "claude-sonnet-5-5", ["full-optimizations", "strict-sanitizers"], [], null),
    agent("reviewer-b2", "Reviewer", "claude-sonnet-5-5", ["code-style"], [m("user", "Check the matching engine for races and missed fills.", 290), m("agent", "Found a missed fill when two orders share a price level; fixed it in `match()` and added a test.", 240, { costUsd: 0.62 })], 0.62),
    agent("sanitizer-c3", "Sanitizer", "claude-sonnet-5-5", ["strict-sanitizers"], [m("user", "ASan on every test, fix what it finds.", 740)], 0.12),
    agent("latency-d4", "Latency", "claude-opus-5-5", ["low-latency"], [m("user", "Remove locks from the hot path.", 3700)], 1.12),
    agent("docs-e5", "Docs", "claude-haiku-5-5", [], [m("user", "README for the public API.", 90000), m("agent", "Wrote README.md with the API and two examples.", 89800, { costUsd: 0.02 })], 0.02),
  ];
  const insertOld = "#include \"order_book.hpp\"\n\n#include <algorithm>\n\nvoid OrderBook::insert(const Order& order)\n{\n    orders.push_back(order);\n    std::sort(orders.begin(), orders.end(), byPrice);\n}\n\nstd::size_t OrderBook::depth() const\n{\n    return orders.size();\n}\n";
  const insertNew = "#include \"order_book.hpp\"\n\n#include <algorithm>\n\nvoid OrderBook::insert(const Order& order)\n{\n    auto position = std::lower_bound(orders.begin(), orders.end(), order, byPrice);\n    orders.insert(position, order);\n}\n\nstd::size_t OrderBook::depth() const\n{\n    return orders.size();\n}\n";
  const file = (path, status, original, modified) => ({ path, status, original, modified, too_large: false });
  window.__changesByTab = {
    "optimizer-a1": [file("src/order_book.cpp", "modified", insertOld, insertNew), file("include/order_book.hpp", "modified", "#pragma once\n#include <vector>\n\nclass OrderBook\n{\npublic:\n    void insert(const Order& order);\n};\n", "#pragma once\n#include <vector>\n\nclass OrderBook\n{\npublic:\n    OrderBook() { orders.reserve(1024); }\n    void insert(const Order& order);\n};\n")],
    "reviewer-b2": [file("src/matching.cpp", "modified", "a\nb\nc\n", "a\nb2\nc\nd\n"), file("tests/test_matching.cpp", "added", "", "TEST(Matching, SamePrice)\n{\n}\n"), file("include/order.hpp", "modified", "x\n", "x\ny\n")],
    "sanitizer-c3": [file("src/main.cpp", "modified", "int main()\n{\n}\n", "int main()\n{\n    return 0;\n}\n")],
    "latency-d4": [file("src/order_book.cpp", "modified", "a\n", "b\n")],
    "docs-e5": [],
  };
  window.__verifyByTab = { "sanitizer-c3": "trust", "latency-d4": "fail" };
  window.__scanFiles = ["include/order_book.hpp", "include/order.hpp", "src/main.cpp", "src/order_book.cpp", "src/matching.cpp", "tests/test_order_book.cpp", "bench/bench_insert.cpp", "CMakeLists.txt", "README.md", ".clang-format"]
    .map((path, index) => ({ path, bytes: 600 + index * 100, tokens: 150 + index * 20, counted: true }));
})();
