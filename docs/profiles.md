# Language profiles

AGENTCode knows nothing about any language in its code. Everything language-specific lives in
**profiles**: small JSON files that say how to recognise a project, which files belong to it, and
how to build, test, lint and benchmark it. Adding a language means writing a profile, not code.

The formal definition is [`core/profiles/profile.schema.json`](../core/profiles/profile.schema.json)
(JSON Schema 2020-12). Every profile is validated against it when it is loaded.

## Where profiles come from

Three layers, later ones win:

1. **Built-in** profiles in `core/profiles/*.json`, compiled into the app.
2. **User** profiles in the app's data folder, `profiles/*.json`. A user profile with the same `id`
   as a built-in one replaces it completely; a new `id` adds a language. Settings > Language profiles > Edit
   opens a profile in the editor (starting from the built-in text) and saves your copy there; a
   profile that does not load is not saved. Reset deletes your copy.
3. **Project** settings in `.agentic_ide/config.json` inside the project. They can change the
   commands of a step or add steps. Because a cloned repository could put any command there, the
   IDE shows these commands and asks once whether to trust them before running anything.

## Detection

When a project is opened, every profile's `markers` are looked for in the project root and one
folder below (for repositories that keep, for example, `backend/` and `frontend/` side by side).
A project can match several profiles: a C++ library with Python bindings is both `cpp` and `python`,
and verification runs the steps of each.

A marker is an exact file name (`Cargo.toml`) or a wildcard on the extension (`*.csproj`).

## Fields

| Field | Required | Meaning |
| --- | --- | --- |
| `schema_version` | yes | Always `1` for now. |
| `id` | yes | Unique id, lower case: `cpp`, `python`, `rust`. |
| `name` | yes | Shown in the IDE: `C/C++`, `Python`. |
| `markers` | yes | Files that identify the project. |
| `extensions` | yes | Source extensions, with the dot. These files appear in the explorer and count toward the token estimate. |
| `file_names` | no | Extra files without such an extension: `CMakeLists.txt`, `Makefile`. |
| `ignore_dirs` | no | Folders never scanned: `target`, `.venv`, `node_modules`. |
| `monaco_language` | no | Editor highlighting language: `cpp`, `python`, `rust`, `typescript`. |
| `version` | no | Rules to read the language version (see below). |
| `steps` | yes | Verification steps, in order. May be empty. |
| `agent_commands` | no | Programs Claude agents may run without asking, as `Bash(<name>:*)` permissions. Names with anything but letters, digits, `-`, `_`, `.` and `+` are ignored. |
| `variants` | no | Alternative tool setups chosen by a marker file (Maven or Gradle). |
| `run` | no | Commands for the Build and Run buttons (see below). |
| `lsp` | no | The language server for autocomplete, live errors and go to definition (see below). |

### Version rules

Tried in order, the first match wins. `pattern` is an ECMAScript regular expression applied to the
file; capture group 1 is the version, and `label` shows it with `{1}`.

```json
"version": [
  { "file": "CMakeLists.txt", "pattern": "CMAKE_CXX_STANDARD\\s+(\\d+)", "label": "C++{1}" },
  { "file": "CMakeLists.txt", "pattern": "cxx_std_(\\d+)", "label": "C++{1}" }
]
```

The label is used in the top bar, in prompt suggestions ("Use C++23…") and in the rules written to
`CLAUDE.md` and `AGENTS.md`.

### Steps

Each step runs one program in the agent's worktree, then reads its result.

| Field | Meaning |
| --- | --- |
| `id` | `build`, `test`, `lint`, `bench`, or any short id. |
| `name`, `caption` | Text in the verification panel. |
| `run` | Program and arguments, one item each. There is **no shell**, so quoting works the same on every platform. |
| `run_windows` | Replaces `run` on Windows when the command differs. |
| `pre`, `pre_windows` | Commands run before `run`, such as configuring a build. They are part of the same step, so the panel shows one result. |
| `format` | How to read the result (table below). |
| `report` | `stdout` (default): parse the output. `file`: the program writes a report to `{report}`. |
| `files_extensions` | Limits `{files}` to these extensions, for example `.cpp` only for clang-tidy. |
| `needs` | Steps that must pass first; otherwise this one is skipped. |
| `tools` | Programs that must be installed (default: the first item of `run`). `c++ compiler` stands for any C/C++ compiler: MSVC (found through the Visual Studio installer, as CMake finds it), GCC or Clang. |
| `optional` | Advisory: a missing tool skips the step, and a failure shows as a warning instead of failing verification. Use it for linters and type checkers. |
| `when_files` | Run only if one of these files exists, such as `tsconfig.json`. |
| `timeout_seconds` | Default 600. |
| `env` | Extra environment variables. |
| `platforms` | Restrict to `windows`, `macos`, `linux`. |

Programs are looked up on `PATH` the way the operating system does it, so on Windows `npm`, `mvn`
or `npx` find their `.cmd` launchers without `run_windows`. A program with a slash in it (`./gradlew`)
is a path relative to the step's folder. A build output that is not where the step says is searched
for below that folder, because multi-config generators (Visual Studio, Xcode) add `Release/`.

Placeholders, expanded inside each `run` and `pre` item:

| Placeholder | Value |
| --- | --- |
| `{root}` | The step's folder in the worktree being verified: the worktree itself, or the subfolder where the language was detected. Steps also run in this folder. |
| `{build_dir}` | A build folder for this agent and profile, outside the worktree, so build output never shows up as a change. |
| `{report}` | A file for tools that write a report. It is deleted before the step runs, so an old report is never read. |
| `{files}` | The changed files with this profile's extensions (or the step's `files_extensions`), **one argument each**. If there are none, the step is skipped. |

### Formats

A handful of formats cover almost every tool, so new languages rarely need new code.

| Format | Reads | Typical tools |
| --- | --- | --- |
| `exit-code` | Pass or fail from the exit code; the log is shown as is. | Anything |
| `gcc` | `file:line:col: error: text`; the column and the level are optional | GCC, Clang, Go, mypy, javac |
| `msvc` | `file(line,col): error CODE: text` | MSVC, TypeScript `tsc`, C# |
| `rustc` | `error[E0425]: text` followed by `--> file:line:col` | rustc, cargo, clippy |
| `junit` | JUnit XML test report | pytest, Jest, Maven, Gradle, `go-junit-report`, cargo-nextest, ctest |
| `sarif` | SARIF 2.1 lint report | Ruff, ESLint, Semgrep, CodeQL |
| `ctest` | ctest summary lines | ctest |
| `sanitizers` | AddressSanitizer, UBSan, ThreadSanitizer reports | C, C++ |
| `google-benchmark` | Google Benchmark JSON, compared with the same benchmark built from `HEAD` | C, C++ |

## Example: Python

```json
{
  "schema_version": 1,
  "id": "python",
  "name": "Python",
  "markers": ["pyproject.toml", "requirements.txt", "setup.py"],
  "extensions": [".py", ".pyi"],
  "ignore_dirs": [".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"],
  "monaco_language": "python",
  "version": [
    { "file": "pyproject.toml", "pattern": "requires-python\\s*=\\s*\"[^0-9]*([0-9]+\\.[0-9]+)", "label": "Python {1}" }
  ],
  "steps": [
    {
      "id": "test", "name": "Tests", "caption": "pytest",
      "run": ["pytest", "-q", "--junitxml={report}"],
      "format": "junit", "report": "file"
    },
    {
      "id": "lint", "name": "Lint", "caption": "ruff",
      "run": ["ruff", "check", "--output-format", "sarif", "{files}"],
      "format": "sarif", "optional": true
    },
    {
      "id": "types", "name": "Types", "caption": "mypy",
      "run": ["mypy", "{files}"],
      "format": "gcc", "optional": true
    }
  ],
  "agent_commands": ["python", "pytest", "ruff", "mypy"]
}
```

## Example: Java with Maven or Gradle

```json
{
  "schema_version": 1,
  "id": "java",
  "name": "Java",
  "markers": ["pom.xml", "build.gradle", "build.gradle.kts"],
  "extensions": [".java"],
  "ignore_dirs": ["target", "build", ".gradle"],
  "monaco_language": "java",
  "steps": [],
  "variants": [
    {
      "when": ["pom.xml"], "name": "Maven",
      "steps": [
        { "id": "test", "name": "Tests", "caption": "mvn test", "run": ["mvn", "-q", "test"], "format": "exit-code" }
      ],
      "agent_commands": ["mvn"]
    },
    {
      "when": ["build.gradle", "build.gradle.kts"], "name": "Gradle",
      "steps": [
        { "id": "test", "name": "Tests", "caption": "gradle test", "run": ["./gradlew", "test"], "run_windows": ["gradlew.bat", "test"], "format": "exit-code" }
      ],
      "agent_commands": ["gradle", "gradlew"]
    }
  ]
}
```

### Results

Steps whose `needs` have all passed (or only warned) run together, so tests and lint, or two
languages, run at the same time. A step is:

| Status | When |
| --- | --- |
| `pass` | It succeeded with no findings. |
| `warn` | It succeeded with warnings, or an `optional` step failed. Dependent steps still run. |
| `fail` | It failed, failing tests were reported, or it ran past `timeout_seconds`. |
| `missing` | A tool in `tools` is not installed. Settings > Toolchain shows how to install it. |
| `skipped` | A step it needs did not pass, `{files}` was empty, no tests were found, or the user stopped verification. |

A test report with zero tests is `skipped`, not `pass`: nothing was proven.

## Build and Run: `run`

The Build and Run buttons above the editor use the `run` section. It has two parts:

- `file`: a list of rules for the file open in the editor. The first rule whose `extensions`
  match is used, from any profile, so a lone `script.py` runs even in a C++ project.
- `project`: one rule for the whole project, in the folder where the language was detected.

```json
"run": {
  "file": [
    { "extensions": [".py"], "run": ["python3", "-u", "{file}"], "run_windows": ["python", "-u", "{file}"] }
  ],
  "project": { "when_files": ["main.py"], "run": ["python3", "-u", "main.py"] }
}
```

| Field | Meaning |
| --- | --- |
| `run` | The program to start. Its output streams to the Output panel and it reads what the user types there. |
| `build` | Commands before `run`. If one fails, the program does not start; errors are read with `format` and link to their line. |
| `configure` | Commands run only the first time (CMake's configure step). Later builds notice changes themselves. |
| `format` | `gcc` (default, also reads MSVC), `msvc`, `rustc` or `exit-code`. |
| `env`, `tools` | As for steps. `tools` defaults to the first word of every command that is a plain program name. |
| `*_windows` | `run_windows`, `build_windows`, `configure_windows` replace the field on Windows. |
| `extensions` (file) | Which files the rule runs. |
| `project_markers` (file) | Use the rule only for files inside a project that has one of these files, looked for from the file's folder up to the opened folder; `{root}` is that project's folder. The Java profile uses it so that a file in a Maven project runs through Maven, with the project's dependencies, and a lone `.java` file runs with `java`. |
| `scaffold` (file) | `cmake`: the IDE writes a small CMake project in `{scaffold_dir}` with the open file and the other C/C++ sources of its folder that have no `main()` of their own, so `main.c` + `list.c` build together while a folder of exercises runs only the open one. Headers are found next to the file and in `include/`. Any compiler CMake finds works (MSVC, GCC, Clang). `javac`: for Java without Maven or Gradle, every `.java` file of the file's source root (its folder minus the package folders) is listed in `{build_dir}/sources.txt`, and `{classpath}` holds the classes folder plus the `.jar` files of `lib/` or `libs/`. |
| `when_files` (project) | Use the rule only if one of these files exists. |
| `targets: "cmake"` (project) | After configuring, the executable targets are read from the CMake File API and offered in the selector; `{target}` and `{executable}` name the chosen one. |

Placeholders: `{root}` (the file's folder, or the language's project folder; commands run there),
`{build_dir}` (a build folder under `.agentic_ide/builds/run`, apart from verification builds),
`{file}`, `{file_dir}`, `{file_stem}` (the program name: the file name with anything but letters,
digits and `_` replaced), `{scaffold_dir}`, `{target}`, `{executable}`, `{main_class}` (Java: the
file's `package` plus its name, such as `shop.ui.Main`), `{classpath}` (with `scaffold: "javac"`).

When a rule has no `build` commands, the runner compiles while starting (`java Main.java`,
`go run`), so its errors are read from the program's output when it fails.

Unsaved files are saved before a build. Run always uses your project folder, never an agent's
worktree. Stop ends the program and everything it started.

### Debugging: `debug`

A `run` rule (file or project) can say how to debug what it builds. Debug (F5) builds exactly like
Run, then starts the program in the debugger instead of running it:

```json
"debug": { "adapter": ["lldb-dap", "gdb"], "program": "{build_dir}/{file_stem}", "cwd": "{file_dir}" }
```

| Field | Meaning |
| --- | --- |
| `adapter` | The debuggers that can debug it, first choice first: `lldb-dap` (C, C++, Rust; part of LLVM), `gdb` (GDB 14 or newer, which speaks the Debug Adapter Protocol), `debugpy` (Python) or `dlv` (Go, delve). The first one installed is used. |
| `program` | What to debug: the built program, or the script for Python, or the package or file for Go. Same placeholders as above, plus `{cargo_bin}`: the binary `cargo build` makes (the one named like the package, else the first). |
| `args`, `cwd` | The program's arguments and folder (default: where the rule's commands run). |
| `launch` | More fields for the debugger's launch request, as the debugger documents them (for example `{"stopOnEntry": true}`). |

Build the program with debug information: the built-in C/C++ rules configure CMake with
`CMAKE_BUILD_TYPE=Debug`, the Rust file rule passes `-g`, and `cargo build` makes a debug build.
The program's output and input use the Output panel, as with Run (on Windows, lldb-dap passes the
program's output but not yet what you type). debugpy and delve can be installed by the IDE (into its
own tools folder, like the language servers); lldb-dap and GDB come with LLVM and GDB.

The Output panel is not a full terminal: programs see a pipe, not a console, so colours and
full-screen programs do not work, and C or C++ output without a newline may wait in the
program's buffer until it flushes (`std::flush`, `fflush(stdout)`). Python and Node are started
unbuffered.

## Language server: `lsp`

The editor gets autocomplete, signature help, hover, live errors, go to definition (also into
files outside the project, such as `<vector>`, shown read-only), find references, rename across
files, formatting and the outline (Ctrl+Shift+O) from a language server. The profile names it:

```json
"lsp": {
  "command": ["clangd", "--background-index", "--compile-commands-dir={compile_commands_dir}"],
  "languages": ["cpp", "c"],
  "compile_commands": true
}
```

| Field | Meaning |
| --- | --- |
| `command` | The server and its arguments. It must speak LSP on stdin and stdout. |
| `command_windows` | Used instead of `command` on Windows, when given. |
| `languages` | Editor languages it serves (Monaco ids: `cpp`, `c`, `python`, `rust`, `go`, `java`). |
| `tools` | Programs that must be installed; defaults to the command's program. Missing ones show "not installed · Install…" in the top bar and appear in Settings > Toolchain. |
| `compile_commands` | C and C++ only: the IDE writes a `compile_commands.json` for clangd (see below). |
| `runs_project_code` | Files that make the server run the project's own code as soon as it starts; with one of them there, the IDE asks first (see below). |
| `initialization_options` | Sent as `initializationOptions` in `initialize`. |
| `settings` | Answers to the server's `workspace/configuration` requests, by section: `{"python.analysis": {"typeCheckingMode": "standard"}}`. |

Placeholders in `command`: `{root}` (the folder of the detected language), `{compile_commands_dir}`
and `{data_dir}` (both under `.agentic_ide/lsp/`, which git ignores). A server is started when the
first file of its language is opened and serves the folder its language was detected in; one more
folder with the same language (a second CMake project) gets its own server. If it stops working,
its chip in the top bar turns red with a Restart button, which also reopens your files.

TypeScript, JavaScript, JSON, CSS and HTML need no `lsp`: the editor has those built in.

The built-in profiles use clangd (C and C++), basedpyright (Python), rust-analyzer (Rust), gopls (Go)
and jdtls (Java). When one is missing, Install puts a copy in AGENTCode's own tools folder
(`%LOCALAPPDATA%\agentic-ide\tools` on Windows, `~/Library/Application Support/agentic-ide/tools` on
macOS, `~/.local/share/agentic-ide/tools` on Linux), never in the project or the system:

| Server | Where it comes from | How the download is checked |
| --- | --- | --- |
| clangd, rust-analyzer | the project's GitHub release | SHA-256: built into the IDE for the tested version, from GitHub for newer ones |
| basedpyright | PyPI, into its own Python environment (needs Python 3.10+, not Node) | pip checks every file against PyPI's SHA-256 |
| gopls | built by your Go with `go install` | Go's checksum database |
| jdtls | Eclipse's snapshot (needs Java 21+, found through `JAVA_HOME`, `PATH` or the usual JDK folders, IntelliJ's `~/.jdks` included) | HTTPS only |

Some servers run the project's own code as soon as they load it: rust-analyzer builds and runs
`build.rs` and procedural macros, jdtls a Gradle or Maven build. `runs_project_code` in the profile
lists the files that make this happen (`Cargo.toml`, `build.gradle`). When one of them is there, the
IDE asks before it starts the server, once per project; until you allow it, the editor only colors
these files.

A server you installed yourself (on `PATH`, or where the LLVM installer puts clangd) is always used
first. Each install goes to a new folder and replaces the old one only once it is complete, so a
failed or interrupted download leaves the previous copy working. Settings > Toolchain shows which
copy is in use, offers Update when a newer version exists (looked up at most once a day, never
installed without you) and Remove.

basedpyright is a fork of pyright that is published on PyPI. The profile sets
`"typeCheckingMode": "standard"` under `basedpyright.analysis`, pyright's usual strictness, instead of
basedpyright's stricter default.

### C and C++: where clangd finds your headers

clangd needs each file's compile flags. With `"compile_commands": true` the IDE writes them to
`.agentic_ide/lsp/<language>/compile_commands.json`, so nothing is added to your project:

1. **Right away, from the folders:** every `.c`/`.cpp` file gets `-std=c++23` (`-std=c17` for C),
   its own folder, its `include/` and the project's `include/` and `src/` as include paths.
2. **For CMake projects, a moment later:** CMake configures a private build folder
   (`.agentic_ide/lsp/<language>/cmake`) with the File API, and the file is rewritten with CMake's
   real include paths, defines and language standard for every target. This works with every
   generator, Visual Studio included. Saving `CMakeLists.txt` runs it again. A `CMakeLists.txt` can
   run any command, so the IDE asks once per project before the first time; until you allow it, the
   include paths come from the folders.

clangd reads headers from disk: after a rename across files, save the changed headers so the
other files see the new names.

## Project settings: `.agentic_ide/config.json`

```json
{
  "profiles": ["cpp", "python"],
  "steps": {
    "cpp": {
      "test": { "run": ["ctest", "--test-dir", "{build_dir}", "-L", "fast", "--output-junit", "{report}"], "format": "junit", "report": "file" }
    }
  },
  "extra_steps": [
    { "id": "e2e", "name": "E2E", "run": ["npm", "run", "e2e"], "format": "exit-code", "timeout_seconds": 1200 }
  ]
}
```

- `profiles` (optional) fixes the languages instead of detecting them.
- `steps` changes fields of a step of a profile, by profile id and step id. The changed step is
  validated again; if it is invalid, the profile's own step is used and the error is shown.
- `extra_steps` adds steps that run after all profile steps. Their `needs` may only name earlier
  extra steps.
- `run` changes a profile's project run rule, by profile id:
  `{"run": {"go": {"project": {"run": ["go", "run", "./cmd/server"]}}}}`. Fields not given keep the
  profile's value.
- `benchmark_target` (C++ only) names a Google Benchmark target. A `benchmark` step builds it in the
  agent's worktree and in a clean checkout of `HEAD`, runs both and compares them.

Git sees only this file inside `.agentic_ide/` (everything else there is local data), so a team can
commit it. The file is always read from your project folder, never from an agent's worktree, so an
agent cannot add commands to its own verification.

Every command this file adds is shown before it first runs, and runs only if you trust it: the
Windows ones too, whatever system you are on, with the environment variables and debugger settings it
changes. Trust is stored per project as a hash of that list, outside the project; any change asks again. You can
also run verification without the file's commands.

## Writing a new profile

1. Copy the closest built-in profile into the user `profiles/` folder and give it a new `id`.
2. Set `markers`, `extensions` and `ignore_dirs`.
3. Add steps. If the test runner can write JUnit XML and the linter SARIF, use those formats; any
   other tool works with `exit-code`.
4. Open a project of that language. Its steps show up in the verification panel and its tools in
   Settings > Toolchain, with install hints for the missing ones. If the profile is invalid, a
   message names the file and the field that is wrong, and the other profiles keep working.
