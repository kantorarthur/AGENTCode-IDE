import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, errorText } from "../lib/api";
import type { Theme } from "../lib/theme";
import { useStore } from "../store";

const color = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim();

/** The terminal's colours from the app's theme; the 16 ANSI colours are tuned per theme. */
function terminalTheme(theme: Theme): ITheme {
  const base = { background: color("raised"), foreground: color("ink"), cursor: color("signal-line"), cursorAccent: color("raised"), selectionBackground: `${color("signal-line")}55` };
  return theme === "dark"
    ? {
        ...base,
        black: "#2a2a27", red: "#ff7a6e", green: "#7fc79a", yellow: "#e8b65c", blue: "#8fb3e8", magenta: "#c9a2e3", cyan: "#7cc6c2", white: "#dcd8cf",
        brightBlack: "#8a857c", brightRed: "#ff9a90", brightGreen: "#9ad8b0", brightYellow: "#f0c97f", brightBlue: "#a9c6ef", brightMagenta: "#d8bbec", brightCyan: "#9ad6d2", brightWhite: "#f3f0ea",
      }
    : {
        ...base,
        black: "#151515", red: "#b3241a", green: "#2f7a4a", yellow: "#8a5a00", blue: "#1f5fa8", magenta: "#7b4fb5", cyan: "#00695c", white: "#57534c",
        brightBlack: "#7d786f", brightRed: "#d0352a", brightGreen: "#3c9460", brightYellow: "#a87000", brightBlue: "#2f78c8", brightMagenta: "#9566cc", brightCyan: "#00897b", brightWhite: "#2f2d2a",
      };
}

type SessionState = "idle" | "running" | "ended";

/** The user's shell in the open project's folder, like their own terminal. It keeps running while
 * other tabs of the panel are shown; a new project starts a new shell there. */
export function TerminalView({ visible, restartSignal }: { visible: boolean; restartSignal: number }) {
  const projectRoot = useStore((state) => state.projectRoot);
  const theme = useStore((state) => state.theme);
  const host = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const session = useRef<number | null>(null);
  const sessionRoot = useRef<string | null>(null);
  const [state, setState] = useState<SessionState>("idle");
  const [error, setError] = useState<string | null>(null);

  const fitNow = () => {
    try {
      fit.current?.fit();
    } catch {
      // Not laid out yet (hidden): fitted again when shown.
    }
  };

  const close = () => {
    if (session.current !== null) {
      void api.terminalClose(session.current).catch(() => undefined);
    }
    session.current = null;
    sessionRoot.current = null;
  };

  const start = async (root: string) => {
    const xterm = terminal.current;
    if (!xterm) {
      return;
    }
    close();
    fitNow();
    setError(null);
    setState("running");
    sessionRoot.current = root;
    try {
      session.current = await api.terminalOpen(root, xterm.cols, xterm.rows);
      xterm.focus();
    } catch (problem) {
      sessionRoot.current = null;
      setState("ended");
      setError(errorText(problem));
    }
  };

  // One xterm for the life of the panel.
  useEffect(() => {
    const xterm = new Terminal({
      fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
      fontSize: 13.5,
      lineHeight: 1.25,
      cursorBlink: true,
      scrollback: 5000,
      theme: terminalTheme(useStore.getState().theme),
    });
    const addon = new FitAddon();
    xterm.loadAddon(addon);
    xterm.open(host.current!);
    terminal.current = xterm;
    fit.current = addon;

    const input = xterm.onData((data) => {
      if (session.current !== null) {
        void api.terminalWrite(session.current, data).catch(() => undefined);
      } else if (data === "\r" && sessionRoot.current === null && useStore.getState().projectRoot) {
        // After the shell ended, Enter starts a new one.
        xterm.reset();
        void start(useStore.getState().projectRoot!);
      }
    });
    const resize = xterm.onResize(({ cols, rows }) => {
      if (session.current !== null) {
        void api.terminalResize(session.current, cols, rows).catch(() => undefined);
      }
    });
    const listeners = [
      listen<{ id: number; data: string }>("terminal-output", (event) => {
        if (event.payload.id === session.current) {
          xterm.write(event.payload.data);
        }
      }),
      listen<{ id: number; code: number | null }>("terminal-exit", (event) => {
        if (event.payload.id === session.current) {
          session.current = null;
          sessionRoot.current = null;
          setState("ended");
          xterm.write("\r\n\x1b[2m[The shell ended. Press Enter for a new one.]\x1b[0m\r\n");
        }
      }),
    ];
    const observer = new ResizeObserver(() => fitNow());
    observer.observe(host.current!);
    return () => {
      observer.disconnect();
      input.dispose();
      resize.dispose();
      for (const listener of listeners) {
        void listener.then((stop) => stop());
      }
      close();
      xterm.dispose();
    };
  }, []);

  useEffect(() => {
    if (terminal.current) {
      terminal.current.options.theme = terminalTheme(theme);
    }
  }, [theme]);

  // Another project: the shell of the old one ends; the next one starts in the new folder.
  useEffect(() => {
    if (sessionRoot.current !== null && sessionRoot.current !== projectRoot) {
      close();
      terminal.current?.reset();
      setState("idle");
    }
  }, [projectRoot]);

  // The shell starts the first time the tab is shown, and again on Restart.
  useEffect(() => {
    if (!visible) {
      return;
    }
    fitNow();
    terminal.current?.focus();
    if (projectRoot && session.current === null && state !== "ended" && sessionRoot.current === null) {
      void start(projectRoot);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, projectRoot, state]);

  useEffect(() => {
    if (restartSignal > 0 && projectRoot) {
      terminal.current?.reset();
      void start(projectRoot);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restartSignal]);

  return (
    <div className={`relative min-h-0 flex-1 ${visible ? "flex" : "hidden"} flex-col`}>
      {!projectRoot && <p className="px-5 py-3 text-[13.5px] text-muted">Open a project: the terminal starts in its folder.</p>}
      {error && <p className="px-5 pt-2 text-[13.5px] text-signal">{error}</p>}
      <div ref={host} aria-label="Terminal" className={`min-h-0 flex-1 px-3 pt-2 pb-1 ${projectRoot ? "" : "hidden"}`} />
    </div>
  );
}
