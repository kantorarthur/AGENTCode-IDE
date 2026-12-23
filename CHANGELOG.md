# Changelog

All notable changes to AGENTCode are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0]

### Added

- Agent tree (the button next to Tasks and pull requests, or Ctrl+Shift+A): the project, its agents side by side and, under each, the helpers (sub-agents) it started for its last message, their own helpers, and the review of its changes, live. Every card shows the task, the current step, time, tokens and cost, and what it needs from you is done on the card: give the next task, stop the agent, trust or leave out a project's commands, send failed checks back, accept or merge changes. Click a card for everything it did and answered; drag an agent onto another one's changes to have it review them. Move with the mouse or the arrow keys, zoom, fold branches, and light up only what works, needs you or failed. Claude and ChatGPT agents show helpers live; OpenCode reports a helper only once it has finished.
- Accept or merge in the agent tree, in Tasks and pull requests and in an agent's chat (Merge is in the first two). Accept only copies the changes into your files; Merge commits them and merges into your branch, and asks first whether to push or to open a pull request on GitHub. What you accepted can still be merged later: the copies in your files become part of the merge.
- Right-click an agent to stop it, try again after it was stopped or failed, or see its changes.

### Changed

- The last column of Tasks and pull requests is called Done (it was Merged): it also shows what you accepted, and whether you have committed it yet.
- Changes that were accepted before a merge go into it as one commit in your name, with the message you give, instead of a separate "Changes accepted in AGENTCode".

### Fixed

- Accepting an agent's changes finishes its task in the backlog, as merging does, wherever you accept. Before, the task stayed on the board as "Finished without changing a file", and accepted changes left no trace there. Discarding changes in the chat gives the task back too.
- Merging after you accepted changes no longer stops because the accepted copies are not committed, or conflicts with them after you committed them yourself.
- Claude: a message in a conversation costs what that message added. Since Claude Code 2.1.277 the program reports the whole conversation's cost each time, and AGENTCode added it all again with every message, so an agent's cost, the session, today's total and the cost forecast were too high. Totals already saved are not corrected.
- Claude: when helpers work in the background, the agent gives one answer, paid once, when all of them have finished. Before, the chat showed several answers with the full cost added for each, and changes were checked while helpers could still be editing.
- ChatGPT and open-source agents (Codex): a helper that finishes no longer ends the agent's own work, with the helper's answer taken for the agent's.
- macOS: opened from the Finder or the Dock, AGENTCode now finds the programs on your shell's PATH (Homebrew, python.org's Python, `~/.cargo/bin`); before, it saw only `/usr/bin`. The Python language tools take the first Python 3.10 or newer, also when Apple's Python 3.9 comes first, and when there is none the message gives the install command for your system (it showed the Windows one everywhere).

## [0.1.2]

### Added

- Hide cards from the Tasks and pull requests board, in every column, to make room. Only the board changes: the backlog task, the agent, its changes and the merge history stay. A column shows how many cards it hid and can show them again; Merged has Hide all. A hidden card comes back by itself when it moves column or its agent runs again.
- macOS (Apple silicon, macOS 13 or newer): a `.dmg` in every release, updates like on Windows and Linux, and Homebrew: `brew install --cask kantorarthur/tap/agentcode`. It is signed ad hoc, not yet notarized by Apple, so the first launch has to be allowed in System Settings > Privacy & Security.

### Changed

- Fewer files in a release, with a table at the top that says which one to download: Windows has only the setup `.exe` now (no `.msi`), and the update signatures are in `latest.json` (the `.sig` files are not needed). If you installed 0.1.x from the `.msi`, uninstall it and install the `.exe`.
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

[Unreleased]: https://github.com/kantorarthur/AGENTCode-IDE/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/kantorarthur/AGENTCode-IDE/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/kantorarthur/AGENTCode-IDE/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/kantorarthur/AGENTCode-IDE/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/kantorarthur/AGENTCode-IDE/releases/tag/v0.1.0
