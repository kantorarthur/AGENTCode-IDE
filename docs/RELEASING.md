# Releasing AGENTCode

Notes for the maintainer: how a version is released, and what to keep in mind about the providers.

## Releasing a version

1. Set the version in `app/package.json` (the only place it is set: the app, its installer and the core read it from there) and add its section to `CHANGELOG.md`.
2. Commit, then tag and push the tag:

   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```

3. The **Release** workflow (`.github/workflows/release.yml`) builds the Windows installer (`setup.exe`), the Linux packages (AppImage, `.deb`, `.rpm`) and the macOS disk image for Apple silicon (`.dmg`), signs the update files and puts everything in a **draft** release, with a table at the top that says which file is for which system. Installed copies read the update signatures from `latest.json`; the `.sig` files next to the downloads are the same signatures and nobody needs them (0.1.2 still has them, although the workflow sets `uploadUpdaterSignatures: false`). It stops first if the tag does not match `app/package.json` or the signing key is missing.
4. Install from the draft on Windows (and Linux or a Mac if you can), check that it starts and that an agent runs, then press **Publish release**. Only a published release is offered to installed copies: they read `releases/latest/download/latest.json`.
5. Publishing starts the **Homebrew** workflow (`.github/workflows/homebrew.yml`): it writes `Casks/agentcode.rb` in [kantorarthur/homebrew-tap](https://github.com/kantorarthur/homebrew-tap) with the new version and the disk image's SHA-256, so `brew install --cask kantorarthur/tap/agentcode` and `brew upgrade` get it. To point the cask at a release again, run the workflow by hand (Actions > Homebrew > Run workflow) with the tag.

The repository must be public for installed copies to see new versions.

### The update signing key

Updates are signed with a minisign key. The public key is in `app/src-tauri/tauri.conf.json` (`plugins.updater.pubkey`); the private key and its password are the repository secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

Keep a copy of the private key outside the repository. **If it is lost, installed copies can never update again**: a new key means a new public key in the app, which only a manual reinstall brings.

### The Homebrew tap

The Homebrew workflow writes to the separate repository `kantorarthur/homebrew-tap` (Homebrew finds `kantorarthur/tap` there through the `homebrew-` prefix). It needs the repository secret `HOMEBREW_TAP_TOKEN`: a fine-grained personal access token limited to `kantorarthur/homebrew-tap`, with **Contents: Read and write** and nothing else. When it expires, the workflow stops with an error and the cask stays at the last version; make a new token and update the secret.

The official Homebrew repository (`homebrew/cask`) only takes apps that pass macOS Gatekeeper, so AGENTCode can only go there once it is signed with a Developer ID and notarized.

### Code signing

The installers are not code-signed yet. On Windows, SmartScreen says "Windows protected your PC" until the user chooses "More info", then "Run anyway"; the release notes say so. Signing needs a code-signing certificate (or Azure Trusted Signing) and `bundle.windows` settings in `tauri.conf.json`.

The macOS app is signed ad hoc (`bundle.macOS.signingIdentity` is `"-"` in `app/src-tauri/tauri.macos.conf.json`): Apple silicon only runs signed code, but an ad hoc signature names no developer, so Gatekeeper blocks the first launch until the user chooses Open Anyway in System Settings > Privacy & Security; the release notes and the README say so. To sign and notarize it, join the Apple Developer Program (99 USD a year), create a **Developer ID Application** certificate, and add these repository secrets, passed to the tauri-action step of the macOS job: `APPLE_CERTIFICATE` (the `.p12`, in base64), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY` (the certificate's name, `Developer ID Application: …`), and for notarization an App Store Connect API key: `APPLE_API_ISSUER`, `APPLE_API_KEY` and the `.p8` file through `APPLE_API_KEY_PATH`. Tauri then signs with the Developer ID and notarizes during the build.

## Providers and their terms

- **ChatGPT plan usage** follows https://developers.openai.com/siwc/token-sharing-open-source. OpenAI documents it for open-source, locally hosted apps; a paid or remotely hosted version needs OpenAI's interest form first. Credentials are kept in the app's data folder, written atomically and user-only. Review OpenAI's UI/UX guidelines for the sign-in button before a release: https://developers.openai.com/siwc/ui-ux-guidelines. The implementation is written from the protocol documentation; no code from OpenAI's devkit (non-commercial license) is included.
- **Gemini.** Google does not allow third-party apps to use Google AI subscriptions; Gemini works with a Google AI Studio key, through OpenCode.
- **Claude subscription login.** Anthropic does not allow third-party apps to offer claude.ai login or subscription rate limits without prior approval (see the note in https://code.claude.com/docs/en/agent-sdk/overview). The app therefore uses API keys. Add subscription login only with Anthropic's approval.
- **Branding.** The UI calls the provider "Claude Agent". Anthropic's guidelines do not allow presenting it as "Claude Code".
- **Prices** in `core/include/agentcore/pricing.hpp` were checked on 2026-11-30. The app can override them at runtime (`pricing.set`).

## What has been tested

The core on Linux with GCC 13 (also under ASan + UBSan) and Clang 18; the app on Windows. Every push runs the core's tests with GCC, Clang, MSVC and Apple Clang, the backend's tests on Linux and macOS, and the interface suites (`app/tests/ui`) on Linux.

Verification was run end to end on Linux with passing and failing sample projects in C++, Rust, Python, TypeScript and Go. Java detection is tested, but the Maven run could not download its plugins in the test environment.

Language servers were tested on Linux with clangd 22 (completion, live errors, definitions into project and system headers, references, rename, formatting, CMake include paths) and basedpyright (installed by the IDE from PyPI, every file checked); rust-analyzer, gopls and jdtls are configured but not yet tested. The IDE's own installs were tested against a local server (checked, mismatched and cut-off downloads) and with the real PyPI; the clangd and rust-analyzer release files were downloaded and their SHA-256 recorded, gopls was tested with a stand-in for Go.

Inline suggestions were tested against a fake Anthropic API (request, caching, cancellation, secrets and ignored files) and in the editor. A first try with the real API on Windows found two request errors (`stop_sequences` and `temperature`), both fixed; a full session with the real API is still to do.

The debugger was tested on Linux with real sessions of lldb-dap 18 and GDB 15 (C++ built through Run, breakpoints, stack, variables, input typed while debugging, stop) and debugpy 1.8 (installed by the IDE from PyPI), and with a Cargo project; delve and Windows (lldb-dap with MSVC builds) are not yet tested.

Open-source agents were tested with the real Codex CLI 0.172 against a stand-in server for OpenAI's Responses API (the model list, a full turn, no key sent) and the context fix against a stand-in for Ollama's API; with a real model, a first run in Ollama showed the 4k context problem that the fix answers. OpenCode 1.19.6 was tested on Linux against a stand-in model server (a full turn, its events, a failed command, the session continued, an edit outside the worktree refused); the four services were not tested with real keys.

Updates were tested with a Linux AppImage built with a test key against a local update server (the new version found and offered). Sanitizers are Linux and macOS only for now.

### Still to test by hand before a release

- inline suggestions with the real Anthropic API, for a whole session;
- a real review by a Claude agent and by a Codex agent;
- a pull request sent to GitHub with `gh`;
- Backlog.md and the debugger on Windows;
- the Linux packages from the first release;
- the macOS app on a real Mac: the window's title bar and buttons, an agent, an update, and `brew install`;
- installing an update end to end (from one published release to the next).
