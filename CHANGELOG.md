# Changelog

All notable changes to AGENTCode are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- macOS: opened from the Finder or the Dock, AGENTCode now finds the programs on your shell's PATH (Homebrew, python.org's Python, `~/.cargo/bin`); before, it saw only `/usr/bin`. The Python language tools take the first Python 3.10 or newer, also when Apple's Python 3.9 comes first, and when there is none the message gives the install command for your system (it showed the Windows one everywhere).

## [0.1.2]

### Added

- Hide cards from the Tasks and pull requests board, in every column, to make room. Only the board changes: the backlog task, the agent, its changes and the merge history stay. A column shows how many cards it hid and can show them again; Merged has Hide all. A hidden card comes back by itself when it moves column or its agent runs again.
- macOS (Apple silicon, macOS 13 or newer): a `.dmg` in every release, updates like on Windows and Linux, and Homebrew: `brew install --cask kantorarthur/tap/agentcode`. It is signed ad hoc, not yet notarized by Apple, so the first launch has to be allowed in System Settings > Privacy & Security.

### Changed

- Fewer files in a release, with a table at the top that says which one to download: Windows has only the setup `.exe` now (no `.msi`), and the update signatures are only in `latest.json` (no `.sig` files). If you installed 0.1.x from the `.msi`, uninstall it and install the `.exe`.
- The program is now called `agentcode` (it was `agentic-ide`), for example `/usr/bin/agentcode` on Linux. Settings, agents and keys are kept.

### Fixed

- The debugger stops at breakpoints when the project folder is reached through a symbolic link (macOS does this with some folders), and the stack shows the project's own paths.

## [0.1.1]

### Added

- Set up git in one click for a project without git or without a commit. AGENTCode asks first, runs `git init`, adds a `.gitignore` if there is none (dependencies, build output, `.env` files and keys stay out) and makes the first commit. Nothing is pushed.

### Fixed

- A task that fails no longer disappears from the board: it stays in red with the error, and you can try again, mark it done, open the chat or move it back to To do.
- A task an agent finishes without changing anything stays on the board instead of disappearing.
- An agent given a new task no longer shows the title of its previous one.

## [0.1.0]

The first public release, for Windows and Linux.

### Agents

- Named agents, each in its own git worktree, with a chat that continues the same conversation.
- Open-source agents on your own computer through Ollama or LM Studio (with a one-click fix for Ollama's small default context), or on open-source models in the cloud through OpenCode with an OpenRouter, DeepSeek, Gemini or Mistral key.
- Claude agents with an Anthropic API key, and ChatGPT agents on your ChatGPT plan through Codex.
- The files and folders an agent may change, chosen per agent; changes it makes anywhere else are undone.
- Skills: rules added to one agent's instructions. Edit them, add your own, remove one from a single agent or delete it everywhere.
- Agent details on right click: model, tokens used, cost, messages, worktree and branch; delete an agent from there.
- Cost forecast before you send, from the prompt's exact token count and the history of real runs.
- Warnings when a model is too small for agent work or an agent seems stuck.

### Reviewing changes

- Every change is built, tested and linted automatically with the steps of the project's languages.
- Pull requests on one screen; another agent can review one, with problems marked on the line; merge locally or push to GitHub.
- Tasks from a Backlog.md backlog, given to an agent in one click.

### Editor

- Language servers that install themselves (clangd, rust-analyzer, basedpyright, gopls, jdtls), with a full-screen warning when one is missing.
- Optional AI inline suggestions.
- Build and Run, a debugger (lldb-dap, GDB, debugpy, delve) and an integrated terminal.
- Language profiles for C/C++, Rust, Python, JavaScript/TypeScript, Go and Java, editable in the app.

### App

- Automatic updates from GitHub Releases, signed.
- A log file to attach to bug reports (Settings > About > Open log folder).

[Unreleased]: https://github.com/kantorarthur/AGENTCode-IDE/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/kantorarthur/AGENTCode-IDE/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/kantorarthur/AGENTCode-IDE/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/kantorarthur/AGENTCode-IDE/releases/tag/v0.1.0
