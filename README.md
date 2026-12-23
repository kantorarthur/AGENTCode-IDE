# AGENTCode - https://agentcode.win

**Because everyone deserves to be able to use coding agents.**

AGENTCode is an agent-friendly desktop IDE built for **open-source agents** and for **ChatGPT, Claude, Gemini, DeepSeek and Mistral**. Run AI coding agents on open-source models such as Qwen, DeepSeek, gpt-oss or Llama on your own computer through Ollama or LM Studio: free, with no account, no key, and your code never leaves your machine. ChatGPT agents run on your ChatGPT plan, Claude agents with an Anthropic API key, and Gemini, DeepSeek or Mistral with your own key, side by side.

Every agent works in its own git worktree: you give it a task, watch how it works, and when it finishes the IDE builds, tests and lints its changes before you approve anything. Projects in any language: C/C++, Rust, Python, JavaScript/TypeScript, Go and Java are built in, and a new language is a JSON profile, not code.

![AGENTCode: the agent tree. An agent gets a task and starts helpers, another one reviews changes, and the results are accepted and merged](docs/demo.gif)

**[Download for Windows, macOS and Linux](https://github.com/kantorarthur/AGENTCode-IDE/releases/latest)** · [Quick start](#quick-start) · [Highlights](#highlights) · [Privacy](#privacy) · [Build from source](#build-from-source)

## Highlights

### See who is doing what

The agent tree shows every agent, the helpers it started and the review of its changes, live, on one screen. Give an agent its next task, stop it, send a failed test back to it, accept its changes or merge them right on its card, and drag an agent onto another one's changes to have it review them.

![The agent tree: one agent with three helpers at work, one with changes to accept and a review of them, one whose tests failed](docs/screenshots/agent-tree.png)

### Open-source agents, free and private

Run coding agents on Qwen, DeepSeek, gpt-oss or Llama on your own computer through Ollama or LM Studio, with no account and no key. No graphics card? Use open-source models in the cloud through OpenCode, with an OpenRouter or DeepSeek key.

<img src="docs/screenshots/open-source-agents.png" alt="Settings: an Ollama server on this computer with four open-source models, and OpenCode with OpenRouter and Gemini keys" width="640">

### Every agent in its own worktree

Deploy as many agents as you like, each with a name, a model and its own git worktree: they never touch each other's files or yours. The list on the right shows what each one is doing and what is waiting for you.

![Five agents on one project: the Reviewer's chat with the files it changed, and every agent's status on the right](docs/screenshots/agents.png)

### Watch them work, approve what they change

See every step an agent takes. When it finishes, its changes are built, tested and linted automatically, and nothing reaches your code until you accept it.

![An agent's answer with its diff and the build, tests and sanitizers that passed in its worktree](docs/screenshots/watch-and-approve.png)

### Tasks and pull requests on one board

Give tasks from your Backlog.md backlog to agents, get each one back as a pull request, let another agent review it, then merge it or push it to GitHub.

![The board: tasks to do, agents working, pull requests waiting for review, reviewed and done](docs/screenshots/tasks-and-pull-requests.png)

### You decide what an agent may touch

Limit an agent to the files and folders you choose: whatever it changes elsewhere is undone. Give it skills, rules added to its instructions only.

![Choosing the files and folders an agent may change, with its skills on the right](docs/screenshots/files-and-skills.png)

### Know the cost before you send

A forecast of what a message will cost, from its exact token count and what your past runs really cost, next to suggestions that make the task clearer.

<img src="docs/screenshots/cost-forecast.png" alt="The message box with a suggestion above it and the estimated cost of the message" width="520">

### A full editor around the agents

Language servers that install themselves, Build and Run, a debugger and a terminal, for C/C++, Rust, Python, JavaScript/TypeScript, Go and Java.

![The editor with clangd's completion, a live error, and the terminal below](docs/screenshots/editor.png)

**[All features, in detail →](docs/features.md)**

## Download

From the [latest release](https://github.com/kantorarthur/AGENTCode-IDE/releases/latest):

- **Windows 10 and 11:** `AGENTCode_x.y.z_x64-setup.exe`. The installer is not code-signed yet, so Windows SmartScreen may say "Windows protected your PC": choose **More info**, then **Run anyway**.
- **Linux (x64):** the `.AppImage` (it updates itself), or the `.deb` / `.rpm`.
- **macOS 13 or newer, Apple silicon:** `AGENTCode_x.y.z_aarch64.dmg`, or with [Homebrew](https://brew.sh):

  ```
  brew install --cask kantorarthur/tap/agentcode
  ```

  The app is not notarized by Apple yet, so the first time macOS will not open it: go to **System Settings > Privacy & Security** and choose **Open Anyway** or use following command:
  ```
  sudo xattr -r -d com.apple.quarantine "/Applications/AGENTCode.app"
  ```
  
  Intel Macs can [build it from source](#build-from-source).

AGENTCode updates itself: when a new version is out, it offers to install it.

## Quick start

1. **Install AGENTCode** from the [latest release](https://github.com/kantorarthur/AGENTCode-IDE/releases/latest).
2. **Connect agents** in Settings > Agents & keys, any of:
   - an open-source model server on your computer: start [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai) with a model (`ollama pull qwen3-coder`) and press Connect; free, nothing leaves your machine;
   - an OpenRouter, DeepSeek, Gemini or Mistral key, for open-source models in the cloud through OpenCode (installed from the same page);
   - an Anthropic API key, for Claude agents;
   - Sign in with ChatGPT, to use your ChatGPT plan.
3. **Open your project**: any folder. Agents need git with at least one commit; if the project has none, AGENTCode sets it up in one click, after asking.
4. **Deploy an agent** on the right: give it a name, a model and, if you like, the files it may change. Tell it what to do in its chat, or give it a task from Tasks and pull requests. When it finishes, its changes are built and tested; read the diff, then Accept to copy them into your files, or Merge to commit them into your branch. **Agent tree** in the title bar shows all your agents at once.

## Requirements

### To use it

- Windows 10/11 (x64), Linux (x64) or macOS 13 or newer (Apple silicon), and **git**.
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
4. The macOS build signed with an Apple Developer ID and notarized, and a build for Intel Macs.
5. Code-signed Windows installers.

## License

[MIT](LICENSE) © 2026 Arthur Kantor. Security problems: see [SECURITY.md](SECURITY.md).
