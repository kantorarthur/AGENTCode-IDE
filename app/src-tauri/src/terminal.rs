//! The terminal in the bottom panel: the user's own shell in a pseudo-terminal, started in the
//! project folder, as in their terminal app. Output goes to the UI as "terminal-output" events,
//! keystrokes come back as writes, and the size follows the panel.

use crate::run::RunEvents;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::json;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Arc, Mutex};

struct Session {
    master: Box<dyn MasterPty + Send>,
    /// To the thread that writes to the shell. A program that does not read its input (a build, a
    /// sleep) makes the write wait, which must not hold up the window or the other terminals.
    input: mpsc::Sender<Vec<u8>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct TerminalManager {
    sessions: Arc<Mutex<HashMap<u32, Session>>>,
    next_id: AtomicU32,
}

/// The shell the user gets in their own terminal: PowerShell 7 or Windows PowerShell on Windows,
/// their login shell ($SHELL) elsewhere.
fn shell_command() -> CommandBuilder {
    #[cfg(windows)]
    {
        for shell in ["pwsh.exe", "powershell.exe"] {
            if let Ok(path) = which::which(shell) {
                let mut command = CommandBuilder::new(path);
                command.arg("-NoLogo");
                return command;
            }
        }
        CommandBuilder::new_default_prog()
    }
    #[cfg(not(windows))]
    {
        CommandBuilder::new_default_prog()
    }
}

/// The text in `pending` that is complete UTF-8; a character cut between two reads waits for the rest.
fn take_text(pending: &mut Vec<u8>) -> String {
    match std::str::from_utf8(pending) {
        Ok(text) => {
            let text = text.to_string();
            pending.clear();
            text
        }
        Err(error) if error.error_len().is_none() => {
            let valid = error.valid_up_to();
            let text = String::from_utf8_lossy(&pending[..valid]).into_owned();
            pending.drain(..valid);
            text
        }
        Err(_) => {
            let text = String::from_utf8_lossy(pending).into_owned();
            pending.clear();
            text
        }
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.max(2), cols: cols.max(10), pixel_width: 0, pixel_height: 0 }
}

impl TerminalManager {
    /// Starts the shell in `directory` and returns the session id.
    pub fn open(&self, events: Arc<dyn RunEvents>, directory: &Path, cols: u16, rows: u16) -> Result<u32, String> {
        if !directory.is_dir() {
            return Err(format!("{} is not a folder", directory.display()));
        }
        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(|error| format!("Cannot open a terminal: {error}"))?;
        let mut command = shell_command();
        command.cwd(directory);
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        let mut child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| format!("Cannot start the shell: {error}"))?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(|error| error.to_string())?;
        let mut writer = pair.master.take_writer().map_err(|error| error.to_string())?;
        let killer = child.clone_killer();
        let (input, pending_input) = mpsc::channel::<Vec<u8>>();

        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        self.sessions
            .lock()
            .map_err(|_| "The terminal list is locked".to_string())?
            .insert(id, Session { master: pair.master, input, killer });

        // Ends when the session goes (its sender with it) or the shell does (the write fails).
        std::thread::spawn(move || {
            for data in pending_input {
                if writer.write_all(&data).and_then(|()| writer.flush()).is_err() {
                    break;
                }
            }
        });

        let output_events = events.clone();
        std::thread::spawn(move || {
            let mut buffer = [0u8; 8192];
            let mut pending = Vec::new();
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) | Err(_) => break,
                    Ok(count) => {
                        pending.extend_from_slice(&buffer[..count]);
                        let text = take_text(&mut pending);
                        if !text.is_empty() {
                            output_events.emit("terminal-output", json!({ "id": id, "data": text }));
                        }
                    }
                }
            }
        });

        // When the shell ends, the session goes (closing the terminal, which also ends the reader).
        let sessions = self.sessions.clone();
        std::thread::spawn(move || {
            let code = child.wait().ok().map(|status| status.exit_code());
            if let Ok(mut sessions) = sessions.lock() {
                sessions.remove(&id);
            }
            events.emit("terminal-exit", json!({ "id": id, "code": code }));
        });
        Ok(id)
    }

    /// Sends keystrokes or pasted text to the shell, in order, without waiting for it to read them.
    pub fn write(&self, id: u32, data: &str) -> Result<(), String> {
        let sessions = self.sessions.lock().map_err(|_| "The terminal list is locked".to_string())?;
        let session = sessions.get(&id).ok_or("The terminal has ended")?;
        session.input.send(data.as_bytes().to_vec()).map_err(|_| "The terminal has ended".to_string())
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<(), String> {
        let sessions = self.sessions.lock().map_err(|_| "The terminal list is locked".to_string())?;
        if let Some(session) = sessions.get(&id) {
            session.master.resize(size(cols, rows)).map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    /// Ends the shell and everything it started in the terminal.
    pub fn close(&self, id: u32) {
        let session = self.sessions.lock().ok().and_then(|mut sessions| sessions.remove(&id));
        if let Some(mut session) = session {
            let _ = session.killer.kill();
        }
    }

    pub fn close_all(&self) {
        let ids: Vec<u32> = self.sessions.lock().map(|sessions| sessions.keys().copied().collect()).unwrap_or_default();
        for id in ids {
            self.close(id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use serde_json::Value;
    #[cfg(unix)]
    use std::time::{Duration, Instant};

    // The shell tests run on Unix only (they start /bin/sh); so does what records their events.
    #[cfg(unix)]
    #[derive(Default)]
    struct Recorder {
        events: Mutex<Vec<(String, Value)>>,
    }

    #[cfg(unix)]
    impl RunEvents for Recorder {
        fn emit(&self, event: &str, payload: Value) {
            self.events.lock().unwrap().push((event.to_string(), payload));
        }
    }

    #[cfg(unix)]
    impl Recorder {
        fn output(&self) -> String {
            self.events
                .lock()
                .unwrap()
                .iter()
                .filter(|(event, _)| event == "terminal-output")
                .map(|(_, payload)| payload["data"].as_str().unwrap_or("").to_string())
                .collect()
        }

        fn wait_for(&self, test: impl Fn(&Recorder) -> bool) -> bool {
            let start = Instant::now();
            while start.elapsed() < Duration::from_secs(10) {
                if test(self) {
                    return true;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            false
        }
    }

    #[test]
    fn utf8_cut_between_reads_waits_for_the_rest() {
        let text = "ăîș ok".as_bytes();
        let mut pending = text[..2].to_vec(); // "ă" is two bytes: here only the first
        pending.truncate(1);
        assert_eq!(take_text(&mut pending), "");
        pending.extend_from_slice(&text[1..]);
        assert_eq!(take_text(&mut pending), "ăîș ok");
        assert!(pending.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn shell_starts_in_the_folder_runs_commands_and_ends() {
        let folder = std::env::temp_dir().join(format!("agentic_terminal_{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let recorder = Arc::new(Recorder::default());
        let manager = TerminalManager::default();
        let id = manager.open(recorder.clone(), &folder, 100, 30).unwrap();

        manager.write(id, "pwd; echo marker-$((40 + 2))\n").unwrap();
        let folder_name = folder.file_name().unwrap().to_string_lossy().to_string();
        assert!(recorder.wait_for(|recorder| recorder.output().contains("marker-42") && recorder.output().contains(&folder_name)), "{}", recorder.output());

        manager.resize(id, 140, 40).unwrap();
        manager.write(id, "exit\n").unwrap();
        assert!(recorder.wait_for(|recorder| recorder.events.lock().unwrap().iter().any(|(event, _)| event == "terminal-exit")));
        assert!(manager.write(id, "echo late\n").is_err());
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[cfg(unix)]
    #[test]
    fn a_large_paste_into_a_busy_terminal_does_not_wait() {
        let folder = std::env::temp_dir().join(format!("agentic_terminal_paste_{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let recorder = Arc::new(Recorder::default());
        let manager = TerminalManager::default();
        let id = manager.open(recorder.clone(), &folder, 80, 24).unwrap();
        let other = manager.open(recorder.clone(), &folder, 80, 24).unwrap();
        // The program reads nothing for 2 seconds, then everything.
        manager.write(id, "stty raw -echo; echo bu''sy; sleep 2; head -c 300000 > pasted; stty sane; echo do''ne\n").unwrap();
        assert!(recorder.wait_for(|recorder| recorder.output().contains("busy")), "{}", recorder.output());

        let start = Instant::now();
        manager.write(id, &"x".repeat(300_000)).unwrap();
        manager.write(other, "echo free-$((1 + 1))\n").unwrap();
        assert!(start.elapsed() < Duration::from_millis(500), "the paste held up the window for {:?}", start.elapsed());
        assert!(recorder.wait_for(|recorder| recorder.output().contains("done")), "the paste arrives");
        assert_eq!(std::fs::metadata(folder.join("pasted")).unwrap().len(), 300_000);
        assert!(recorder.output().contains("free-2"));
        manager.close_all();
        let _ = std::fs::remove_dir_all(&folder);
    }

    #[cfg(unix)]
    #[test]
    fn closing_ends_the_shell() {
        let recorder = Arc::new(Recorder::default());
        let manager = TerminalManager::default();
        let id = manager.open(recorder.clone(), &std::env::temp_dir(), 80, 24).unwrap();
        manager.close(id);
        assert!(recorder.wait_for(|recorder| recorder.events.lock().unwrap().iter().any(|(event, _)| event == "terminal-exit")));
        assert!(manager.open(recorder, Path::new("/definitely/not/here"), 80, 24).is_err());
    }
}
