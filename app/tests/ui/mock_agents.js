(() => {
  const callbacks = {};
  const handlers = {};
  let next = 1;
  const scanFiles = ["include/order_book.hpp","src/order_book.cpp","src/main.cpp","tools/report.py","tools/feed.go","tools/Client.java"].map((path,i)=>({path,bytes:600+i*100,tokens:150+i*20,counted:true}));
  const original = "pub fn balance(entries: &[Entry]) -> i64 {\n    let mut total = 0;\n    for entry in entries {\n        total += entry.amount;\n    }\n    total\n}\n";
  const modified = "pub fn balance(entries: &[Entry]) -> i64 {\n    entries.iter().map(|entry| entry.amount).sum()\n}\n\npub fn balance_by_account(entries: &[Entry]) -> HashMap<AccountId, i64> {\n    let mut totals = HashMap::with_capacity(entries.len());\n    for entry in entries {\n        *totals.entry(entry.account).or_insert(0) += entry.amount;\n    }\n    totals\n}\n";
  const step = (profile, directory, id, name, caption, optional=false) => ({ key: `${profile}:${directory}:${id}`, group: profile === "rust" ? "Rust · api" : "JavaScript / TypeScript · web", name, caption, optional });
  const plan = [
    step("rust","api","build","Build","cargo build"), step("rust","api","test","Tests","cargo test"), step("rust","api","lint","Clippy","cargo clippy", true),
    step("javascript","web","types","Types","tsc --noEmit"), step("javascript","web","build","Build","npm run build"), step("javascript","web","test","Tests","npm test")];
  const results = [["pass","pass"],["pass","pass"],["warn","2 warnings"],["pass","pass"],["pass","pass"],["missing","npm not found"]];
  const detection = {
    languages: [
      { id: "cpp", name: "C/C++", directory: "", variant: "", version: "C++23", monaco_language: "cpp", run: {}, lsp: { command: ["clangd"], languages: ["cpp", "c"] } },
      { id: "python", name: "Python", directory: "tools", variant: "", version: "Python 3.13", monaco_language: "python", run: {}, lsp: { command: ["pyright-langserver"], languages: ["python"] } }],
    run_files: [{ profile: "cpp", name: "C/C++", extensions: [".cpp", ".cc", ".c"] }, { profile: "python", name: "Python", extensions: [".py"] }],
    agent_commands: ["cmake"], scan: { extensions: [".cpp",".hpp",".py",".go"], file_names: [], ignore_dirs: [] },
    monaco: { ".hpp": "cpp", ".h": "cpp", ".py": "python", ".go": "go", ".java": "java" }, config: { present: false, error: "", commands: [] }, profile_errors: [] };
  window.__cppProfile = JSON.stringify({ schema_version: 1, id: "cpp", name: "C/C++", markers: ["CMakeLists.txt"], extensions: [".cpp"], steps: [], lsp: { command: ["clangd", "--background-index"], languages: ["cpp", "c"], compile_commands: true } }, null, 2) + "\n";
  const bridge = (path, body) => fetch("http://127.0.0.1:4181" + path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());
  setInterval(async () => { for (const e of await bridge("/events")) emit(e.event, e.payload); }, 80);
  const core = (method, params) => {
    switch (method) {
      case "core.info": return { version: "0.1.0", scan_backend: "avx2", hardware_threads: 16 };
      case "skills.catalog": return { skills: [
        { id: "full-optimizations", name: "C++ optimization", summary: "-O3, LTO, PGO, benchmark gate", only_for: ["cpp"], content: "---\nname: rule\n---\n# Rule\nBuild with -O3 and measure before and after.", memory_line: "" },
        { id: "strict-sanitizers", name: "Strict sanitizers", summary: "ASan + UBSan after every edit", only_for: ["cpp"], content: "---\nname: rule\n---\n# Rule\nBuild with -O3 and measure before and after.", memory_line: "" },
        { id: "low-latency", name: "Low-latency rules", summary: "No allocation or locks in the hot path", only_for: ["cpp"], content: "---\nname: rule\n---\n# Rule\nBuild with -O3 and measure before and after.", memory_line: "" },
        { id: "code-style", name: "Project code style", summary: "clang-format and clang-tidy on every change", only_for: ["cpp"], content: "---\nname: rule\n---\n# Rule\nBuild with -O3 and measure before and after.", memory_line: "" }] };
      case "skills.installed": return { installed: [] };
      case "project.scan": return { files: window.__scanFiles || scanFiles, total_bytes: 41000, total_lines: 3120, estimated_tokens: 12840, skipped_files: 0,
        languages: [{ id: "rust", name: "Rust", directory: "api", version: "Rust 2021 edition" }, { id: "javascript", name: "JavaScript / TypeScript", directory: "web", version: "TypeScript 5.6" }],
        extensions: [".rs",".ts",".tsx",".js"], toolchain: { project_name: "", cxx_standard: "", uses_cmake: false, has_compile_commands: false, has_clang_format: false, has_claude_md: true } };
      case "prompt.lint": return { task_kind: "optimize", issues: [
        { rule: "no-target", severity: "warning", message: "Name the files or functions to change, so the agent does not search the whole project.", suggestion: "Target: api/src/ledger.rs." },
        { rule: "optimize-without-metric", severity: "warning", message: "An optimization needs a measurable goal, otherwise the agent cannot tell when it is done.", suggestion: "Done when the relevant benchmark improves by at least 10% and all tests pass." },
        { rule: "no-version", severity: "info", message: "State the language version so the agent uses the right features.", suggestion: "Use Rust 2021 edition and TypeScript 5.6 and keep the public API unchanged." }] };
      case "forecast.run": {
        const table = { "claude-opus-5-5": [0.41, 0.88], "claude-sonnet-5-5": [0.13, 0.27], "claude-haiku-5-5": [0.02, 0.05] };
        const [low, high] = table[params.model] ?? [0, 0];
        return { model: params.model, task_kind: "optimize", prompt_tokens: 12840, input_tokens_low: 51000, input_tokens_high: 150000, output_tokens_low: 5000, output_tokens_high: 18000, cost_low: low, cost_high: high, sample_count: 0, from_history: false };
      }
      default: return {};
    }
  };
  const emit = (event, payload) => { const cb = callbacks[handlers[event]]; if (cb) cb({ event, id: 1, payload }); };
  let verifications = 0;
  // As in the app, where the dialog plugin replaces window.confirm: it returns a promise, so code
  // that uses it as a yes or no goes on without an answer. Questions go through plugin:dialog|message,
  // shown here as the browser's own dialog (Playwright's "dialog" event).
  const browserConfirm = window.confirm.bind(window);
  window.confirm = async () => { throw new Error("window.confirm does not wait in the app: use askFirst from lib/confirm"); };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback: (cb) => { const id = next++; callbacks[id] = cb; return id; },
    unregisterCallback: () => {},
    convertFileSrc: (p) => p,
    invoke: async (cmd, args) => {
      switch (cmd) {
        case "core_call": return core(args.method, args.params);
        case "api_key_status": return !window.__noKey;
        case "chatgpt_status": return { connected: true, email: "arthur@example.com", planUsage: true };
        case "chatgpt_models": return [{ slug: "gpt-5.5", displayName: "GPT-5.5" }];
        case "profiles_directory": return "C:\\Users\\Kanto\\AppData\\Roaming\\dev.agentic-ide\\profiles";
        case "detect_project": return detection;
        case "toolchain_status": return [
          { tool: "cargo", found: true, path: "/home/arthur/.cargo/bin/cargo", version: "cargo 1.92.0 (2025-11-10)", hint: "", neededBy: ["Rust · Build", "Rust · Tests"], optional: false },
          { tool: "cargo-clippy", found: true, path: "/home/arthur/.cargo/bin/cargo-clippy", version: "clippy 0.1.92", hint: "", neededBy: ["Rust · Clippy"], optional: true },
          { tool: "npm", found: false, path: null, version: null, hint: "winget install OpenJS.NodeJS.LTS", neededBy: ["JavaScript / TypeScript · Build", "JavaScript / TypeScript · Tests"], optional: false },
          { tool: "npx", found: false, path: null, version: null, hint: "winget install OpenJS.NodeJS.LTS", neededBy: ["JavaScript / TypeScript · Types"], optional: false }];
        case "plugin:event|listen": handlers[args.event] = args.handler; return next++;
        case "plugin:dialog|message": return browserConfirm(args.message) ? "Ok" : "Cancel";
        case "plugin:dialog|open": return window.__root || "/tmp/lspdemo";
        case "read_project_file": return { readOnly: false, note: null, path: args.path, content: (await bridge("/file?path=" + encodeURIComponent(args.path))).content, modifiedMs: 1000 };
        case "read_external_file": return (await bridge("/external?path=" + encodeURIComponent(args.path))).content;
        case "lsp_open":
          if (args.language === "java") return window.__jdtls
            ? { kind: "missing", tool: "java", hint: "Java 21 or newer: winget install --id EclipseAdoptium.Temurin.21.JDK -e", installable: true, language: "java" }
            : { kind: "missing", tool: "jdtls", hint: "Install downloads it for Agentic IDE (about 50 MB). It runs on Java 21 or newer", installable: true, language: "java" };
          return bridge("/open", { path: args.path, language: args.language });
        case "lsp_request": return (await bridge("/request", args)).result;
        case "lsp_notify": await bridge("/notify", args); return null;
        case "lsp_stop": await bridge("/stop", args); return null;
        case "lsp_stop_all": return null;
        case "lsp_allow": (window.__allowed = window.__allowed || []).push([args.tool, args.projectRoot]); return null;
        case "install_tool": {
          if (args.tool !== "jdtls") return "terminal";
          for (const percent of [0, 12, 37, 64, 88, 100]) { emit("tool-install", { tool: "jdtls", phase: "downloading", percent, message: "" }); await new Promise((r) => setTimeout(r, 400)); }
          emit("tool-install", { tool: "jdtls", phase: "unpacking", percent: null, message: "" }); await new Promise((r) => setTimeout(r, 600));
          window.__jdtls = true;
          emit("tool-install", { tool: "jdtls", phase: "done", percent: 100, message: "" });
          return "installed";
        }
        case "count_prompt_tokens": return { tokens: 12840, exact: true };
        case "user_skills_load": return window.__userSkills || { custom: [], overrides: {} };
        case "user_skills_save": window.__userSkills = args.skills; return null;
        case "agents_load": return window.__agents || [];
        case "agents_save": window.__saved = args.agents; return null;
        case "reset_agent_changes": window.__changes = false; return null;
        case "accept_agent": window.__changes = false; return { applied: ["src/order_book.cpp"], conflicts: [] };
        case "profiles_list": return { errors: [], profiles: [
          { id: "cpp", name: "C/C++", source: "cpp.json", extensions: [".cpp"], custom: !!window.__customCpp },
          { id: "python", name: "Python", source: "python.json", extensions: [".py"], custom: false },
          { id: "rust", name: "Rust", source: "rust.json", extensions: [".rs"], custom: false },
          { id: "go", name: "Go", source: "go.json", extensions: [".go"], custom: false },
          { id: "java", name: "Java", source: "java.json", extensions: [".java"], custom: false },
          { id: "javascript", name: "JavaScript / TypeScript", source: "javascript.json", extensions: [".ts"], custom: false }] };
        case "profile_open": return { id: args.id, path: "/data/profiles/" + args.id + ".json", custom: !!window.__customCpp, builtin: true, content: window.__cppProfile };
        case "profile_save": { try { JSON.parse(args.content); } catch { throw "Not saved: cpp.json: invalid JSON"; } window.__customCpp = true; window.__cppProfile = args.content; return null; }
        case "profile_reset": window.__customCpp = false; return null;
        case "start_agent": {
          (window.__starts = window.__starts || []).push(args.args);
          const tabId = args.args.tabId; const second = args.args.resume;
          const message = (payload) => emit("agent-event", { tabId, kind: "message", payload });
          setTimeout(() => message({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "src/order_book.cpp" } }] } }), 300);
          setTimeout(() => message({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "src/order_book.cpp" } }] } }), 700);
          if (!window.__slow) setTimeout(() => { window.__changes = true; message({ type: "result", subtype: "success", is_error: false, num_turns: 6, total_cost_usd: second ? 0.18 : 0.41, usage: { input_tokens: 900, output_tokens: 2400 },
            result: second ? "Added a test for the empty book and for equal prices. Both pass." : "OrderBook::insert now keeps the vector sorted with lower_bound, so depth() and best price are O(1). I also reserved 1024 levels up front." }); }, 1200);
          return { worktree: "/tmp/lspdemo/.agentic_ide/worktrees/" + tabId };
        }
        case "terminal_open": { (window.__terminals = window.__terminals || []).push(args); setTimeout(() => emit("terminal-output", { id: 1, data: "PS " + args.cwd + "> " }), 50); window.__termLine = ""; return 1; }
        case "terminal_write": { window.__termWrites = (window.__termWrites || "") + args.data;
          if (args.data === "\r") { const line = window.__termLine; window.__termLine = ""; emit("terminal-output", { id: 1, data: "\r\n" + (line === "pwd" ? (window.__terminals.at(-1).cwd + "\r\n") : "") + "PS " + window.__terminals.at(-1).cwd + "> " }); }
          else { window.__termLine += args.data; emit("terminal-output", { id: 1, data: args.data }); }
          return null; }
        case "terminal_resize": window.__termSize = [args.cols, args.rows]; return null;
        case "terminal_close": (window.__termClosed = window.__termClosed || []).push(args.id); return null;
        case "git_branch": return window.__branch === undefined ? "main" : window.__branch;
        case "git_state": return window.__gitState || "ready";
        case "changed_files": if (window.__changesByTab && args.tabId in window.__changesByTab) return window.__changesByTab[args.tabId];
          if (!window.__changes) return []; return [{ path: "src/order_book.cpp", status: "modified", original: "void OrderBook::insert(const Order& order)\n{\n    orders.push_back(order);\n}\n", modified: "void OrderBook::insert(const Order& order)\n{\n    auto position = std::lower_bound(orders.begin(), orders.end(), order, byPrice);\n    orders.insert(position, order);\n}\n", too_large: false }];
        case "_unused_changed_files": return [{ path: "api/src/ledger.rs", status: "modified", original, modified, too_large: false }, { path: "web/src/ledger.test.ts", status: "modified", original: "test('balance', () => {});\n", modified: "test('balance', () => {});\ntest('by account', () => {});\n", too_large: false }];
        case "run_verification": {
          const mode = (window.__verifyByTab || {})[args.tabId];
          if (mode === "trust") return { needsTrust: { hash: "abc", commands: ["cmake --preset asan", "ctest --preset asan"] }, steps: [], warnings: [] };
          if (mode === "fail") {
            const failPlan = [["build","Build","cmake --build"],["test","Tests","ctest"]].map(([id,name,caption]) => ({ key: `cpp::${id}`, group: "C/C++", name, caption, optional: false }));
            emit("verify-plan", { tabId: args.tabId, steps: failPlan });
            const failSteps = [{ key: "cpp::build", group: "C/C++", name: "Build", status: "pass", summary: "pass", detail: null }, { key: "cpp::test", group: "C/C++", name: "Tests", status: "fail", summary: "3 of 48 failed", detail: null }];
            return { needsTrust: null, steps: failSteps, warnings: [] };
          }
          const cppPlan = [["build","Build","cmake --build"],["test","Tests","ctest"],["asan","Sanitizers","ASan + UBSan"]].map(([id,name,caption]) => ({ key: `cpp::${id}`, group: "C/C++", name, caption, optional: false }));
          emit("verify-plan", { tabId: args.tabId, steps: cppPlan });
          const steps = cppPlan.map((entry) => ({ key: entry.key, group: entry.group, name: entry.name, status: "pass", summary: "pass", detail: null }));
          for (const s of steps) emit("verify-progress", { tabId: args.tabId, step: s });
          return { needsTrust: null, steps, warnings: [] };
        }
        default: return null;
      }
    },
  };
  window.__emitAgent = (payload) => emit("agent-event", payload);
  window.__emit = emit;
})();
