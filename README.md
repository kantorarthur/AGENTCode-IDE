# AGENTCode

An agent-friendly desktop IDE built for **open-source agents**. Run AI coding agents on open-source models such as Qwen, DeepSeek, gpt-oss or Llama, on your own computer through Ollama or LM Studio: free, with no account, no key, and your code never leaves your machine. Claude and ChatGPT agents work right next to them.

AGENTCode makes it easy to orchestrate agents on projects in any language: every agent works in its own git worktree, you watch how it works, and when it finishes the IDE builds, tests and lints its changes before you approve anything.

Languages are described by **profiles**, JSON files that say how to recognise a project and how to build, test and lint it. C/C++, Rust, Python, JavaScript/TypeScript, Go and Java (Maven or Gradle) are built in; adding a language means writing a profile, not code. See [docs/profiles.md](docs/profiles.md).

## Features

- **Open-source agents, first.** Settings > Agents connects a model server you run: Ollama or LM Studio on your computer (one click each), or any server that answers OpenAI's Responses API at an address you give. Its models appear first when you deploy an agent, and open-source agents do everything the others do: chat, skills, verification, pull requests and reviews. They run through the Codex CLI in the same sandbox as ChatGPT agents, as a provider given on the command line, so your own Codex settings are not changed. Nothing is billed: the cost shows as Free. Agents need a context of at least 32k tokens and Ollama starts models with 4k: when an agent runs out of room, the chat says so in plain words and one click adds a copy of the model with a 32k context to Ollama (the model's files are shared, nothing is downloaded), moves the agent to it and sends the message again. Small open-source models (under 8B) are marked in the deploy dialog: they write code well enough but often get stuck using an agent's tools. Failed commands show in an agent's steps, and when they pile up the chat says the agent seems stuck, suggests a larger model when a small one is the likely cause, and offers to stop it.
- **Open-source models in the cloud, through OpenCode.** No graphics card? Settings > Agents installs [OpenCode](https://opencode.ai), the open-source agent (checked against npm's hash), and takes your own keys for OpenRouter, DeepSeek, Gemini or Mistral. OpenRouter's open-source models (DeepSeek, Qwen, Kimi, GLM, gpt-oss and more) come first, each with its price per token from OpenCode's catalog, and every answer shows what it cost. AGENTCode passes its settings in an environment variable, so your own OpenCode settings are not changed: agents may not read or change anything outside their worktree or push, Predict and reviews may neither edit nor run commands, and a call repeated in a loop is refused. OpenCode has no sandbox like Codex's, so the commands an agent runs still have your rights. Keys stay in the operating system's credential store.
- **Claude and ChatGPT agents too.** Claude agents run with an Anthropic API key (Max, Ultra and Team plans include monthly API credits for this). ChatGPT agents run on the user's ChatGPT plan through "Sign in with ChatGPT": the browser opens, the user signs in and allows plan usage, and Codex runs the agent with that token.
- **Named agents with a chat.** "Deploy agent" creates an agent with a name, a model and its skills, in its own `git worktree`, so agents never touch each other's files or your working tree. Select an agent to chat with it: every message continues the same conversation (`--resume` for Claude, `thread/resume` for Codex), and after each answer its changes are built, tested and shown as a diff. Accept copies them into your project and the agent carries on from there; Discard changes throws away what it did since. Agents and their chats are kept per project in `.agentic_ide/agents.json`.
- **Tasks and pull requests.** Every agent's branch (`agentic/<agent>`) with changes is a pull request on one screen: agents still working, pull requests waiting, and what was merged. Open one to read all of its code on the left and, on the right, what the agent was asked, what it says it did and its build and test results. Merge brings it into the branch you are on with `git merge --no-ff` (your git name and email on the commits), Merge and push also pushes that branch, or the branch can go to GitHub as a pull request (with `gh`, or GitHub's page to open one). A confirmation shows the exact git commands first; a merge that cannot happen (a conflict, your own uncommitted changes to the same files) changes nothing. What was merged is kept in `.agentic_ide/pulls.json`.
- **Reviews by another agent.** "Ask for a review" gives a pull request to one of the project's other agents, or to a new review agent with the model you choose. The reviewer runs once, read-only, in the author's branch (Claude with only Read, Glob and Grep; Codex in its read-only sandbox), with the task and the diff, and answers for a person, in the task's language: problems (probably wrong, in red), questions about what it had to assume, and what it found fine, each linked to its line, which is marked in the code. "Ask … to fix it" and an answer to a question go to the author's chat; "It's fine" sets a problem aside. The board moves reviewed pull requests to their own column, red when something is wrong; a review of changes that changed since is marked as outdated. Reviews are kept in `.agentic_ide/reviews.json`.
- **Tasks from Backlog.md.** The first column of Tasks and pull requests is the project's [Backlog.md](https://github.com/MrLesk/Backlog.md) backlog: Markdown task files in `backlog/`, read and changed only through Backlog.md's own `backlog` command, so its board and command see the same tasks. The IDE uses your `backlog` when it is installed and can install its own copy (the platform build published on npm, checked against npm's sha512; no Node needed), and can set Backlog.md up in a project (no agent instruction files are written). "+ New task" adds one; "Give to agent" gives it to an idle agent or a new one: the task, its description and acceptance criteria become the agent's message and the task moves to In Progress, assigned to the agent. Merging the agent's pull request moves it to Done with where it went; Discard moves it back to To Do. The task files change in your working tree; commit them with your code.
- **Branches.** The branch name in the title bar is a menu: the project's branches with their last commit and how far each is ahead or behind its remote, the branches only on the remote (switching to one makes a local branch that follows it), and a new branch from the current one. Uncommitted changes that a switch would overwrite stop it, as do unsaved edits in the editor; open files follow the branch, and those it does not have are closed. Agents' own branches are not listed.
- **Cost forecast.** Prompt tokens are counted exactly with Anthropic's token counting endpoint (estimated by the core without a key). The forecast models a run as it really goes: every request resends the agent's own instructions and tools (about 18,000 tokens for Claude Code, 11,000 for OpenCode, measured on the wire), the prompt, and everything read so far, and with Anthropic's prompt cache only new tokens pay the full price. After five successful runs of the same kind on a model, the range (p50 to p90) is what those runs really cost; with five on other models, their tokens at this model's prices, discounted by what caching saved them. Claude models and OpenCode's (with the prices from its catalog) get a forecast; the tooltip says whether it comes from your runs or is a first estimate.
- **Predicted outcome.** A dry run with a small model in plan mode shows which files the agent would touch, without editing anything.
- **Prompt suggestions.** A rule-based linter flags missing targets, missing acceptance criteria, optimizations without a metric, a missing language version and similar gaps. One click appends the fix.
- **Skills per agent (C++ for now).** "C++ optimization", "Strict sanitizers", "Low-latency rules" and "Project code style" are chosen per agent and added to that agent's instructions only (`--append-system-prompt-file` for Claude, developer instructions for Codex); nothing is written into your project. The icon on each skill shows exactly what the agent reads. All four are written for C and C++, so they can be chosen only in C and C++ projects.
- **Automatic verification, per language.** The steps come from the detected profiles: for example CMake build with warnings, ctest, ASan + UBSan and clang-tidy for C++; cargo build, test and clippy for Rust; pytest, Ruff and mypy for Python. Independent steps run at the same time; a repository with `backend/` in Rust and `frontend/` in TypeScript runs both. C++ projects can add a Google Benchmark comparison against a clean `HEAD` baseline.
- **Build and Run.** One button builds and runs the file in the editor (a single `.cpp` included, through a generated CMake project, so MSVC works without a developer prompt) or the project: a CMake target, `cargo run`, `npm start` and so on. Output streams into a panel with an input line for `std::cin` or `input()`; compile errors link to their line and are underlined in the editor. Ctrl+F5 runs, Ctrl+Shift+B builds, Shift+F5 stops.
- **Debugger.** F5 builds the same file or project and starts it in a debugger through the Debug Adapter Protocol: lldb-dap or GDB for C, C++ and Rust, debugpy for Python, delve for Go. Click left of a line number (or F9) for a breakpoint; breakpoints move with the code as you edit and are kept per project. When the program pauses, the Debug tab shows the call stack, the variables (opened member by member) and watch expressions, the editor marks the line, and hovering a name shows its value. F10, F11 and Shift+F11 step, F5 continues, F6 pauses, Ctrl+Shift+F5 restarts. The program's output and input stay in the Output panel. Java and JavaScript are not debugged yet.
- **Language servers.** Autocomplete, signature help, hover, live errors while you type, go to definition (also into system headers, read-only), find references, rename across files, formatting and the outline, from clangd, basedpyright, rust-analyzer, gopls or jdtls as each language profile names. A missing server is installed by the IDE itself, into its own tools folder, with the download checked (see docs/profiles.md). For C and C++ the IDE writes clangd's `compile_commands.json` itself, from CMake's File API when there is a `CMakeLists.txt` and from the folder layout otherwise. A chip in the top bar shows each server: ready, indexing, stopped working (Restart) or not installed (Install).
- **Inline suggestions (optional, off by default).** After a short pause in typing, Claude Haiku proposes the code that follows the cursor in grey; Tab accepts it, Ctrl+Right accepts a word, Alt+\\ asks for one in the middle of a line. It uses the Anthropic API key, caches the unchanged part of the prompt, cancels a call when you keep typing and stops for the day at a limit you set (default $1). Files ignored by git and secrets such as `.env` or keys are never sent. The cost shows in the top bar next to the session total.
- **Editable language profiles.** Settings > Language profiles opens any language's profile (compiler, Build and Run commands, verification steps, language server) in the editor, checked against the profile schema as you type. Saving keeps your copy, used instead of the built-in one, and detection, Build and Run and the language servers pick it up at once; Reset goes back to the built-in profile.
- **Toolchain check.** Settings > Toolchain lists the tools the project's languages need (the C/C++ compiler included), their versions, and how to install the missing ones. An Install button opens the package manager's command (winget, brew, apt) in a terminal window, where the user answers its questions; a tool installed while the app runs is found without restarting it.

## Architecture

```
app/                 Tauri 2 desktop app
  src/               React + TypeScript UI (Tailwind, Monaco diff editor, Zustand)
  src-tauri/         Rust: process management, git worktrees, API key storage, verification pipeline,
                     Sign in with ChatGPT (OAuth + PKCE on a loopback port), Codex app-server client
                     (ChatGPT plan or an open-source model server), OpenCode client
core/                C++23 compute core ("agentcore"), a sidecar process
  profiles/          built-in language profiles (JSON) and their schema, compiled into the core
  include/agentcore  language profiles and detection, text scanning, project scan, pricing,
                     forecast, prompt linter, report parsers (gcc, msvc, rustc, JUnit XML, SARIF,
                     ctest, sanitizers), benchmark comparison, skills
  tools/main.cpp     JSON-lines server on stdin/stdout, served by a thread pool
  tests/ bench/      GoogleTest suite and Google Benchmark suite
```

The Rust layer starts processes and talks to the operating system; the C++ core does the parsing and number crunching. They talk over stdin/stdout, one JSON object per line:

```json
{"id": 7, "method": "prompt.lint", "params": {"prompt": "make it faster", "languages": ["Rust 2021 edition"]}}
{"id": 7, "result": {"task_kind": "optimize", "issues": [ ... ]}}
```

## Performance work in the core

Every optimization has a benchmark next to it (`core/bench/core_bench.cpp`). Measured on a 2-core Linux VM with GCC 13, `-O3`, LTO:

| What | Plain version | Optimized | Technique |
| --- | --- | --- | --- |
| Token estimation, 64 KB | 495 MiB/s | 9.9 GiB/s | AVX2, 32 bytes per step, runtime CPU dispatch |
| Token estimation, 16 MB | 529 MiB/s | 5.6 GiB/s | same (memory bound at this size) |
| Token estimation, 64 MB | 4.1 GiB/s (1 thread) | 6.4 GiB/s (2 threads) | chunks on threads, cache-line padded results |
| Project scan, 600 files | 6.3 ms (1 thread) | 3.9 ms (4 threads) | work stealing through one atomic counter |
| Build log parsing | | 6.5 GiB/s | `string_view` everywhere, `memchr`-backed line splitting, one cheap reject per line |

Where a technique does not pay off, it is not used: small inputs stay on one thread, because starting threads costs more than scanning a few megabytes. `constexpr` tables, `static_assert` checks and `std::string_view` are used throughout; `[[likely]]`/`[[unlikely]]` only mark branches whose bias is known (progress lines in build logs, the AVX2 path on modern CPUs). The binary is not built with `-march=native`, because it ships to other machines: the AVX2 path is chosen at runtime.

## Requirements

- CMake 3.25+ and a C++23 compiler: MSVC 17.8+ (Visual Studio 2022), GCC 13+ or Clang 17+ (to build the IDE's core)
- Rust 1.80+ and Node.js 20+
- Tauri's platform prerequisites: https://v2.tauri.app/start/prerequisites/
- For Claude agents: the Claude agent CLI (`npm install -g @anthropic-ai/claude-code`) and an Anthropic API key, entered in Settings and stored in the OS credential store
- For open-source models in the cloud: an OpenRouter, DeepSeek, Gemini or Mistral key (OpenCode is installed from Settings, or use your own `npm install -g opencode-ai`)
- For open-source agents: the Codex CLI (`npm install -g @openai/codex`) and a model server, such as [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai) with a model downloaded (`ollama pull qwen3-coder`)
- For ChatGPT agents: the Codex CLI (`npm install -g @openai/codex`) and a ChatGPT Go, Plus, Pro or Business plan
- For verification: the tools of your project's language (Settings > Toolchain shows which)
- For debugging (optional): lldb-dap (part of LLVM, also in Xcode's command line tools) or GDB 14+ for C, C++ and Rust; debugpy for Python and delve for Go, which the IDE can install itself
- For autocomplete and live errors (optional): the language's server. The Install button in the top bar puts clangd, rust-analyzer, basedpyright (needs Python 3.10+), gopls (needs Go) or jdtls (needs Java 21+) in the IDE's own folder; one you installed yourself is used first

## Build and run

```bash
cd app
npm install
npm run build:core     # builds core/ in Release and copies it next to the Tauri app
npm run tauri dev      # development
npm run tauri build    # installer for your platform
```

The version is set in one place, `app/package.json`: the app, its installer and the core read it from there.

Core tests and benchmarks:

```bash
cd core
cmake -S . -B build-dev -DCMAKE_BUILD_TYPE=Release
cmake --build build-dev --parallel
./build-dev/agentcore_tests
./build-dev/agentcore_bench
```

Backend tests (worktrees, conflict handling when accepting a diff, the verification scheduler with real processes, project config trust, run records, the ChatGPT callback listener and PKCE):

```bash
cd app/src-tauri
cargo test
```

To run whole sample projects through detection and the real tools (one folder per project in `SAMPLES_DIR`):

```bash
SAMPLES_DIR=/path/to/samples cargo test sample_projects -- --ignored --nocapture
```

## Project configuration

Optional, in the project you open: `.agentic_ide/config.json`. It can fix the languages, change a step's command, add steps and, for C++, name a benchmark target:

```json
{ "benchmark_target": "bench_order_book" }
```

Commands from this file run only after you have seen and trusted them; see [docs/profiles.md](docs/profiles.md#project-settings-agentic_ideconfigjson). The IDE keeps its local data in `.agentic_ide/` (worktrees, build folders, run history) and adds a `.gitignore` there so none of it is committed, except `config.json`.

## Notes before a public release

- **ChatGPT plan usage** follows https://developers.openai.com/siwc/token-sharing-open-source. OpenAI documents it for open-source, locally hosted apps; a paid or remotely hosted version needs OpenAI's interest form first. Credentials are kept in the app's data folder, written atomically and user-only. Review OpenAI's UI/UX guidelines for the sign-in button before release: https://developers.openai.com/siwc/ui-ux-guidelines. The implementation is written from the protocol documentation; no code from OpenAI's devkit (non-commercial license) is included.
- **Gemini.** Google does not allow third-party apps to use Google AI subscriptions; a Gemini provider would use a Google AI Studio or Vertex AI API key.
- **Claude subscription login.** Anthropic does not allow third-party apps to offer claude.ai login or subscription rate limits without prior approval (see the note in https://code.claude.com/docs/en/agent-sdk/overview). The app therefore uses API keys. Add subscription login only with Anthropic's approval.
- **Branding.** The UI calls the provider "Claude Agent". Anthropic's guidelines do not allow presenting it as "Claude Code".
- **Prices** in `core/include/agentcore/pricing.hpp` were checked on 2026-11-30. The app can override them at runtime (`pricing.set`).
- **Tested so far:** the core on Linux with GCC 13 (also under ASan + UBSan) and Clang 18; the app on Windows. Verification was run end to end on Linux with passing and failing sample projects in C++, Rust, Python, TypeScript and Go. Java detection is tested, but the Maven run could not download its plugins in the test environment. Language servers were tested on Linux with clangd 22 (completion, live errors, definitions into project and system headers, references, rename, formatting, CMake include paths) and basedpyright (installed by the IDE from PyPI, every file checked); rust-analyzer, gopls and jdtls are configured but not yet tested. The IDE's own installs were tested against a local server (checked, mismatched and cut-off downloads) and with the real PyPI; the clangd and rust-analyzer release files were downloaded and their SHA-256 recorded, gopls was tested with a stand-in for Go. Inline suggestions were tested against a fake Anthropic API (request, caching, cancellation, secrets and ignored files) and in the editor, but not yet against the real API. The debugger was tested on Linux with real sessions of lldb-dap 18 and GDB 15 (C++ built through Run, breakpoints, stack, variables, input typed while debugging, stop) and debugpy 1.8 (installed by the IDE from PyPI), and with a Cargo project; delve and Windows (lldb-dap with MSVC builds) are not yet tested. Open-source agents were tested with the real Codex CLI 0.172 against a stand-in server for OpenAI's Responses API (the model list, a full turn, no key sent) and the context fix against a stand-in for Ollama's API; with a real model, a first run in Ollama showed the 4k context problem that the fix answers. OpenCode 1.19.6 was tested on Linux against a stand-in model server (a full turn, its events, a failed command, the session continued, an edit outside the worktree refused); the four services were not tested with real keys. Sanitizers are Linux and macOS only for now.

## Roadmap

1. Skills for languages other than C++.
2. Skill buttons that also set up tooling (add a Google Benchmark target and CMake presets).
3. MSVC sanitizer support (`/fsanitize=address`).
