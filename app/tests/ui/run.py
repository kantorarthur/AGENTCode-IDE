"""Runs the interface suites against the production build, with the Tauri backend mocked.

    npm run build          # first, in app/
    npm run test:ui        # every suite
    npm run test:ui -- test_scope test_tools    # some of them

Each suite starts with a fresh demo project and a fresh language-server bridge. Linux and macOS
only: the mocks open the demo project at /tmp/lspdemo.
"""

import os
import shutil
import signal
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(os.path.dirname(HERE))
DEMO = "/tmp/lspdemo"
# Some suites open the same project under another name, to test how paths are shown.
DEMO_ALIAS = "/tmp/ORDER_BOOK"
PREVIEW = "http://localhost:4173/"
SUITE_TIMEOUT = 600


def fresh_demo_project():
    shutil.rmtree(DEMO, ignore_errors=True)
    shutil.copytree(os.path.join(HERE, "fixture", "lspdemo"), DEMO)
    if os.path.islink(DEMO_ALIAS) or os.path.exists(DEMO_ALIAS):
        os.remove(DEMO_ALIAS)
    os.symlink(DEMO, DEMO_ALIAS)


def wait_for(url, seconds):
    deadline = time.time() + seconds
    while time.time() < deadline:
        try:
            urllib.request.urlopen(url, timeout=2)
            return True
        except OSError:
            time.sleep(0.5)
    return False


def start(command, cwd):
    # Its own process group, so the language servers it starts stop with it.
    return subprocess.Popen(command, cwd=cwd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def stop(process):
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait()


def main():
    if not os.path.isdir(os.path.join(APP, "dist")):
        sys.exit("Build the interface first: npm run build")
    wanted = [name if name.endswith(".py") else f"{name}.py" for name in sys.argv[1:]]
    suites = wanted or sorted(name for name in os.listdir(HERE) if name.startswith("test_") and name.endswith(".py"))

    preview = start(["npx", "vite", "preview", "--port", "4173", "--strictPort"], APP)
    failed = []
    try:
        if not wait_for(PREVIEW, 60):
            sys.exit("vite preview did not start on port 4173")
        for suite in suites:
            fresh_demo_project()
            bridge = start([sys.executable, os.path.join(HERE, "lsp_bridge.py")], DEMO)
            time.sleep(1.5)
            started = time.time()
            try:
                result = subprocess.run([sys.executable, os.path.join(HERE, suite)], cwd=HERE, capture_output=True, text=True, timeout=SUITE_TIMEOUT)
                output = result.stdout + result.stderr
                code = result.returncode
            except subprocess.TimeoutExpired as error:
                output = (error.stdout or b"").decode(errors="replace") if isinstance(error.stdout, bytes) else (error.stdout or "")
                output += f"\nTimed out after {SUITE_TIMEOUT} s"
                code = -1
            finally:
                stop(bridge)
            lines = output.splitlines()
            passed = sum(line.startswith("PASS ") for line in lines)
            failures = [line for line in lines if line.startswith("FAIL ")]
            ok = code == 0 and not failures and passed > 0
            print(f"{'ok  ' if ok else 'FAIL'} {suite:<26} {passed} passed, {len(failures)} failed  ({time.time() - started:.0f} s)", flush=True)
            if not ok:
                failed.append(suite)
                # What went wrong: the failed checks, or the end of the output for a crash.
                for line in failures or lines[-25:]:
                    print(f"     {line}")
    finally:
        stop(preview)

    print(f"\n{len(suites) - len(failed)} of {len(suites)} suites passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
