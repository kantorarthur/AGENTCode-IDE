# Contributing to AGENTCode

Thanks for helping. Bug reports, fixes, new language profiles and new skills are all welcome.

## Reporting a bug

Open an issue with:

- what you did, what you expected and what happened;
- the AGENTCode version and your operating system (Settings > About);
- the log file: Settings > About > **Open log folder**, then attach `AGENTCode.log`. It holds what the app did, never your API keys or the text of your files.

A security problem goes to [SECURITY.md](SECURITY.md) instead, not to a public issue.

## Building

You need CMake 3.25+ with a C++23 compiler (MSVC 17.8+, GCC 13+ or Clang 17+), Rust 1.82+, Node.js 20+ and
[Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/) for your system.

```bash
cd app
npm install
npm run build:core     # the C++ core, copied next to the Tauri app
npm run tauri dev
```

## Before you open a pull request

Run the checks the CI runs:

```bash
# C++ core
cmake -S core -B core/build-dev -DCMAKE_BUILD_TYPE=Release
cmake --build core/build-dev --parallel
ctest --test-dir core/build-dev --output-on-failure

# Rust backend
cd app/src-tauri
cargo test
cargo clippy --all-targets -- -D warnings

# Interface
cd ..
npm run build          # type check and production build
npm run test:ui        # Linux or macOS: see tests/ui/README.md
```

## Code style

- **All code, comments and interface text in English.** Interface text is short and plain: say what happens, in the words a user would use.
- **C++** (core): C++23, Allman braces, `if(` with no space before the parenthesis, and a one-line body on the next line without braces:

  ```cpp
  if(count == 0)
      return std::nullopt;
  for(const auto& entry : entries)
  {
      total += entry.size;
      ++files;
  }
  ```

  Descriptive names, no abbreviations. Warnings are errors (`-Wall -Wextra -Wpedantic -Wshadow -Wconversion -Werror`, `/W4 /WX` on MSVC).
- **Rust**: no clippy warnings. Errors that reach the user are full sentences that say what to do.
- **TypeScript/React**: strict TypeScript; state in the zustand stores (`store.ts`, `uiStore.ts`); Tailwind classes and the colors from `styles.css`.

## Adding a language

Languages are JSON profiles in `core/profiles/`. [docs/profiles.md](docs/profiles.md) explains every field; a new profile usually needs no code.

## License

By contributing you agree that your contribution is released under the [MIT License](LICENSE).
