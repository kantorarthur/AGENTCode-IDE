# AGENTCode

**Because everyone deserves to be able to use coding agents.**

AGENTCode is an agent-friendly desktop IDE built for **open-source agents**. Run AI coding agents on open-source models such as Qwen, DeepSeek, gpt-oss or Llama, on your own computer through Ollama or LM Studio: free, with no account, no key, and your code never leaves your machine. Claude and ChatGPT agents work right next to them.

Every agent works in its own git worktree: you give it a task, watch how it works, and when it finishes the IDE builds, tests and lints its changes before you approve anything. Projects in any language: C/C++, Rust, Python, JavaScript/TypeScript, Go and Java are built in, and a new language is a JSON profile, not code.

![AGENTCode: open a project, deploy an agent on its src folder, give it a task, then give a backlog task to another agent](docs/demo.gif)

**[Download for Windows and Linux](https://github.com/kantorarthur/AGENTCode-IDE/releases/latest)** · [Quick start](#quick-start) · [Features](#features) · [Privacy](#privacy) · [Build from source](#build-from-source)

## Download

From the [latest release](https://github.com/kantorarthur/AGENTCode-IDE/releases/latest):

- **Windows 10 and 11:** `AGENTCode_x.y.z_x64-setup.exe` (or the `.msi`). The installer is not code-signed yet, so Windows SmartScreen may say "Windows protected your PC": choose **More info**, then **Run anyway**.
- **Linux (x64):** the `.AppImage` (it updates itself), or the `.deb` / `.rpm`.
- **macOS:** no build yet; it can be [built from source](#build-from-source).

AGENTCode updates itself: when a new version is out, it offers to install it.

## Quick start

1. **Install AGENTCode** from the [latest release](https://github.com/kantorarthur/AGENTCode-IDE/releases/latest).
2. **Connect agents** in Settings > Agents & keys, any of:
   - an open-source model server on your computer: start [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai) with a model (`ollama pull qwen3-coder`) and press Connect; free, nothing leaves your machine;
   - an OpenRouter, DeepSeek, Gemini or Mistral key, for open-source models in the cloud through OpenCode (installed from the same page);
   - an Anthropic API key, for Claude agents;
   - Sign in with ChatGPT, to use your ChatGPT plan.
3. **Open your project**: any folder that is a git repository with at least one commit.
4. **Deploy an agent** on the right: give it a name, a model and, if you like, the files it may change. Tell it what to do in its chat, or give it a task from Tasks and pull requests. When it finishes, its changes are built and tested; read the diff and Accept, or merge its pull request.

## Requirements

### To use it

- Windows 10/11 or Linux (x64), and **git**.
- The agents' command-line tools, for the agents you use:
  - open-source models on your computer, and ChatGPT agents: the Codex CLI (`npm install -g @openai/codex`);
  - Claude agents: the Claude agent CLI (`npm install -g @anthropic-ai/claude-code`) and an Anthropic API key (Max, Ultra and Team plans include monthly API credits);
  - open-source models in the cloud: OpenCode, which Settings > Agents & keys installs for you.
- For building, testing and running your code: your language's tools. Settings > Toolchain shows what your project needs and how to install what is missing.
- Optional: the language servers (autocomplete and live errors) install themselves when you agree; the debugger uses lldb-dap or GDB for C, C++ and Rust, debugpy for Python and delve for Go.

### To build it

- CMake 3.25+ and a C++23 compiler: MSVC 17.8+ (Visual Studio 2022), GCC 13+ or Clang 17+
- Rust 1.82+ and Node.js 20+
- Tauri's platform prerequisites: https://v2.tauri.app/start/prerequisites/

## Features

- **Open-source agents, first.** Settings > Agents connects a model server you run: Ollama or LM Studio on your computer (one click each), or any server that answers OpenAI's Responses API at an address you give. Its models appear first when you deploy an agent, and open-source agents do everything the others do: chat, skills, verification, pull requests and reviews. They run through the Codex CLI in the same sandbox as ChatGPT agents, as a provider given on the command line, so your own Codex settings are not changed. Nothing is billed: the cost shows as Free. Agents need a context of at least 32k tokens and Ollama starts models with 4k: when an agent runs out of room, the chat says so in plain words and one click adds a copy of the model with a 32k context to Ollama (the model's files are shared, nothing is downloaded), moves the agent to it and sends the message again. Small open-source models (under 8B) are marked in the deploy dialog: they write code well enough but often get stuck using an agent's tools. Failed commands show in an agent's steps, and when they pile up the chat says the agent seems stuck, suggests a larger model when a small one is the likely cause, and offers to stop it.
- **Open-source models in the cloud, through OpenCode.** No graphics card? Settings > Agents installs [OpenCode](https://opencode.ai), the open-source agent (checked against npm's hash), and takes your own keys for OpenRouter, DeepSeek, Gemini or Mistral. OpenRouter's open-source models (DeepSeek, Qwen, Kimi, GLM, gpt-oss and more) come first, each with its price per token from OpenCode's catalog, and every answer shows what it cost. AGENTCode passes its settings in an environment variable, so your own OpenCode settings are not changed: agents may not read or change anything outside their worktree or push, Predict and reviews may neither edit nor run commands, and a call repeated in a loop is refused. OpenCode has no sandbox like Codex's, so the commands an agent runs still have your rights. Keys stay in the operating system's credential store.
- **Claude and ChatGPT agents too.** Claude agents run with an Anthropic API key (Max, Ultra and Team plans include monthly API credits for this). ChatGPT agents run on the user's ChatGPT plan through "Sign in with ChatGPT": the browser opens, the user signs in and allows plan usage, and Codex runs the agent with that token.
- **Named agents with a chat.** "Deploy agent" creates an agent with a name, a model and its skills, in its own `git worktree`, so agents never touch each other's files or your working tree. Select an agent to chat with it: every message continues the same conversation (`--resume` for Claude, `thread/resume` for Codex), and after each answer its changes are built, tested and shown as a diff. Accept copies them into your project and the agent carries on from there; Discard changes throws away what it did since. Right-click an agent for its details (model, tokens used, cost, messages, worktree and branch) or to delete it from the project. Agents and their chats are kept per project in `.agentic_ide/agents.json`.
- **The files an agent may change.** When you deploy an agent, or later from its panel, choose the files and folders it works on. It is told so, it can still read the rest of the project, and whatever it changes elsewhere is undone when it finishes and listed in its chat.
- **Tasks and pull requests.** Every agent's branch (`agentic/<agent>`) with changes is a pull request on one screen: agents still working, pull requests waiting, and what was merged. Open one to read all of its code on the left and, on the right, what the agent was asked, what it says it did and its build and test results. Merge brings it into the branch you are on with `git merge --no-ff` (your git name and email on the commits), Merge and push also pushes that branch, or the branch can go to GitHub as a pull request (with `gh`, or GitHub's page to open one). A confirmation shows the exact git commands first; a merge that cannot happen (a conflict, your own uncommitted changes to the same files) changes nothing. What was merged is kept in `.agentic_ide/pulls.json`.
- **Reviews by another agent.** "Ask for a review" gives a pull request to one of the project's other agents, or to a new review agent with the model you choose. The reviewer runs once, read-only, in the author's branch (Claude with only Read, Glob and Grep; Codex in its read-only sandbox), with the task and the diff, and answers for a person, in the task's language: problems (probably wrong, in red), questions about what it had to assume, and what it found fine, each linked to its line, which is marked in the code. "Ask … to fix it" and an answer to a question go to the author's chat; "It's fine" sets a problem aside. The board moves reviewed pull requests to their own column, red when something is wrong; a review of changes that changed since is marked as outdated. Reviews are kept in `.agentic_ide/reviews.json`.
- **Tasks from Backlog.md.** The first column of Tasks and pull requests is the project's [Backlog.md](https://github.com/MrLesk/Backlog.md) backlog: Markdown task files in `backlog/`, read and changed only through Backlog.md's own `backlog` command, so its board and command see the same tasks. The IDE uses your `backlog` when it is installed and can install its own copy (the platform build published on npm, checked against npm's sha512; no Node needed), and can set Backlog.md up in a project (no agent instruction files are written). "+ New task" adds one; "Give to agent" gives it to an idle agent or a new one: the task, its description and acceptance criteria become the agent's message and the task moves to In Progress, assigned to the agent. Merging the agent's pull request moves it to Done with where it went; Discard moves it back to To Do. The task files change in your working tree; commit them with your code.
- **Branches.** The branch name in the title bar is a menu: the project's branches with their last commit and how far each is ahead or behind its remote, the branches only on the remote (switching to one makes a local branch that follows it), and a new branch from the current one. Uncommitted changes that a switch would overwrite stop it, as do unsaved edits in the editor; open files follow the branch, and those it does not have are closed. Agents' own branches are not listed.
- **Cost forecast.** Prompt tokens are counted exactly with Anthropic's token counting endpoint (estimated by the core without a key). The forecast models a run as it really goes: every request resends the agent's own instructions and tools (about 18,000 tokens for Claude Code, 11,000 for OpenCode, measured on the wire), the prompt, and everything read so far, and with Anthropic's prompt cache only new tokens pay the full price. After five successful runs of the same kind on a model, the range (p50 to p90) is what those runs really cost; with five on other models, their tokens at this model's prices, discounted by what caching saved them. Claude models and OpenCode's (with the prices from its catalog) get a forecast; the tooltip says whether it comes from your runs or is a first estimate.
- **Predicted outcome.** A dry run with a small model in plan mode shows which files the agent would touch, without editing anything.
- **Prompt suggestions.** A rule-based linter flags missing targets, missing acceptance criteria, optimizations without a metric, a missing language version and similar gaps. One click appends the fix.
- **Skills per agent.** Skills are rules added to one agent's instructions only (`--append-system-prompt-file` for Claude, developer instructions for Codex); nothing is written into your project. Four come built in, written for C and C++: "C++ optimization", "Strict sanitizers", "Low-latency rules" and "Project code style". Add your own for any language, edit any of them, take one off a single agent, or delete it everywhere in Settings > Skills (built-in ones can be brought back).
- **Automatic verification, per language.** The steps come from the detected profiles: for example CMake build with warnings, ctest, ASan + UBSan and clang-tidy for C++; cargo build, test and clippy for Rust; pytest, Ruff and mypy for Python. Independent steps run at the same time; a repository with `backend/` in Rust and `frontend/` in TypeScript runs both. C++ projects can add a Google Benchmark comparison against a clean `HEAD` baseline.
- **Build and Run.** One button builds and runs the file in the editor (a single `.cpp` included, through a generated CMake project, so MSVC works without a developer prompt) or the project: a CMake target, `cargo run`, `npm start` and so on. Output streams into a panel with an input line for `std::cin` or `input()`; compile errors link to their line and are underlined in the editor. Ctrl+F5 runs, Ctrl+Shift+B builds, Shift+F5 stops.
- **Debugger.** F5 builds the same file or project and starts it in a debugger through the Debug Adapter Protocol: lldb-dap or GDB for C, C++ and Rust, debugpy for Python, delve for Go. Click left of a line number (or F9) for a breakpoint; breakpoints move with the code as you edit and are kept per project. When the program pauses, the Debug tab shows the call stack, the variables (opened member by member) and watch expressions, the editor marks the line, and hovering a name shows its value. F10, F11 and Shift+F11 step, F5 continues, F6 pauses, Ctrl+Shift+F5 restarts. The program's output and input stay in the Output panel. Java and JavaScript are not debugged yet.
- **Language servers.** Autocomplete, signature help, hover, live errors while you type, go to definition (also into system headers, read-only), find references, rename across files, formatting and the outline, from clangd, basedpyright, rust-analyzer, gopls or jdtls as each language profile names. A missing server is installed by the IDE itself, into its own tools folder, with the download checked (see docs/profiles.md). For C and C++ the IDE writes clangd's `compile_commands.json` itself, from CMake's File API when there is a `CMakeLists.txt` and from the folder layout otherwise. When a project needs a server that is not installed, a warning covers the screen until you choose Install or Don't install; a server you decline is not asked about again and can be installed later in Settings > Toolchain. The top bar stays quiet while servers work: it only shows an install in progress or a server that stopped working (Restart).
- **Inline suggestions (optional, off by default).** After a short pause in typing, Claude Haiku proposes the code that follows the cursor in grey; Tab accepts it, Ctrl+Right accepts a word, Alt+\\ asks for one in the middle of a line. It uses the Anthropic API key, caches the unchanged part of the prompt, cancels a call when you keep typing and stops for the day at a limit you set (default $1). Files ignored by git and secrets such as `.env` or keys are never sent. The cost shows in the top bar next to the session total.
- **Terminal.** The bottom panel's Terminal tab is your own shell (PowerShell on Windows, your login shell elsewhere) in the project's folder. It keeps running while you use the other tabs.
- **Editable language profiles.** Settings > Language profiles opens any language's profile (compiler, Build and Run commands, verification steps, language server) in the editor, checked against the profile schema as you type. Saving keeps your copy, used instead of the built-in one, and detection, Build and Run and the language servers pick it up at once; Reset goes back to the built-in profile.
- **Toolchain check.** Settings > Toolchain lists the tools the project's languages need (the C/C++ compiler included), their versions, and how to install the missing ones. An Install button opens the package manager's command (winget, brew, apt) in a terminal window, where the user answers its questions; a tool installed while the app runs is found without restarting it.
- **Updates and a log file.** AGENTCode looks for a new version when it starts and every few hours, and installs it in one click (updates are signed). Settings > About shows the version and opens the folder with `AGENTCode.log`, to attach to a bug report.

## Providers and terms

- **Open-source models** run on your own server (Ollama, LM Studio) or, through OpenCode, at OpenRouter, DeepSeek, Google (Gemini) or Mistral with your own key, under that service's terms.
- **ChatGPT** agents use your ChatGPT plan through "Sign in with ChatGPT", as OpenAI allows for open-source apps that run on your computer.
- **Claude** agents use an Anthropic API key. Anthropic does not allow third-party apps to sign in with a claude.ai account, so AGENTCode does not offer that.

Keys and sign-in tokens stay on your computer, in the operating system's credential store (the ChatGPT sign-in in the app's data folder, readable only by you).

## Privacy

- **What leaves your computer goes to the model you chose, and only there.** An agent's task, the instructions it gets and the code it reads go to that model's provider: Anthropic, OpenAI, or the OpenCode service whose key you gave. With a model server on your own computer, nothing leaves it.
- **Inline suggestions** (off by default) send the file you are typing in to Anthropic. Files ignored by git and files that look like secrets (`.env`, keys and certificates) are never sent.
- **Cost forecasts** count the prompt's tokens with Anthropic's token counting endpoint when you have an Anthropic key; without one, the count is estimated on your computer.
- **No telemetry.** AGENTCode itself sends nothing about you or your code anywhere. Besides the providers above, it only contacts GitHub to look for its own updates, and the download sites of the tools you let it install (also to see whether a newer version is out).
- **The log file** (`AGENTCode.log`) stays on your computer. It records what the app did and what failed, never your keys or the text of your files and prompts.

## Build from source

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
ctest --test-dir build-dev --output-on-failure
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

Interface tests (Linux or macOS; see [app/tests/ui/README.md](app/tests/ui/README.md)):

```bash
cd app
npm run build
npm run test:ui
```

Every push runs all of these on GitHub Actions. [CONTRIBUTING.md](CONTRIBUTING.md) has the code style; [docs/RELEASING.md](docs/RELEASING.md) explains how a version is released and what has been tested.

## Project configuration

Optional, in the project you open: `.agentic_ide/config.json`. It can fix the languages, change a step's command, add steps and, for C++, name a benchmark target:

```json
{ "benchmark_target": "bench_order_book" }
```

Commands from this file run only after you have seen and trusted them; see [docs/profiles.md](docs/profiles.md#project-settings-agentic_ideconfigjson). The IDE keeps its local data in `.agentic_ide/` (worktrees, build folders, run history) and adds a `.gitignore` there so none of it is committed, except `config.json`.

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

## Roadmap

1. Skills for languages other than C++ built in.
2. Skill buttons that also set up tooling (add a Google Benchmark target and CMake presets).
3. MSVC sanitizer support (`/fsanitize=address`).
4. A macOS build, signed and notarized.
5. Code-signed Windows installers.

## License

[MIT](LICENSE) © 2026 Arthur Kantor. Security problems: see [SECURITY.md](SECURITY.md).
