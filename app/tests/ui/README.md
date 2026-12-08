# Interface tests

Playwright suites that drive the real interface (the production build in `app/dist`) with the Tauri
backend mocked in the page (`mock_agents.js`). The language servers are real: `lsp_bridge.py`
speaks LSP to clangd and pyright for a small demo project (`fixture/lspdemo`).

## Running

Linux or macOS (the mocks open the demo project at `/tmp/lspdemo`). You need:

- Python 3.10+ with Playwright: `pip install -r tests/ui/requirements.txt`, then `python3 -m playwright install chromium`
- `clangd` and `pyright-langserver` on the PATH (`apt install clangd`, `npm install -g pyright`)

From `app/`:

```bash
npm run build
npm run test:ui                         # every suite
npm run test:ui -- test_scope test_tools  # some of them
```

Each suite gets a fresh copy of the demo project and its own bridge. Screenshots go to
`tests/ui/screenshots/` (ignored by git), or to the folder in `UI_SCREENSHOTS`.

## Writing a suite

A suite is a script named `test_*.py` that prints one `PASS <name>` or `FAIL <name>` line per check
and exits with 0. Start from a short one such as `test_agent_details.py`: load `mock_agents.js`
with `page.add_init_script`, override the commands your feature calls, then click through it the
way a user would (by role and label, not by CSS class).

## The README's demo

`docs/demo.gif` is recorded from the same mocked interface, so it can be made again after the
interface changes:

```bash
npm run build
npx vite preview --port 4173 --strictPort &       # keep it running
python3 tests/ui/record_demo.py /tmp/agentcode-demo
python3 tests/ui/make_demo_gif.py /tmp/agentcode-demo ../docs/demo.gif
```

`record_demo.py` drives the interface like a user, with a drawn cursor, and saves the page's frames
and a timeline of the clicks; `make_demo_gif.py` adds the zooms, plays the slow parts faster and
encodes the GIF with ffmpeg.

The screenshots in `docs/screenshots/` (one per highlight in the README) are taken the same way:

```bash
python3 tests/ui/shoot_readme.py ../docs/screenshots
```
