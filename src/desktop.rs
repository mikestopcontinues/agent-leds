//! The Claude desktop app: which sessions the user has looked at, and which
//! Claude Code session each of its sessions runs.
//!
//! Claude Code has no hook for a session being read. The desktop app does
//! keep a file per session that records when the session was last opened.
//! The files are the app's own and undocumented, so everything here treats a
//! file it cannot read as a session nobody has looked at.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime};

use serde::Deserialize;

use crate::config::home;

const APP: &str = "com.anthropic.claudefordesktop";
/// The user is at the Mac if they touched it this recently.
const ACTIVE: Duration = Duration::from_secs(5);

/// What the app records about a session that matters here.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Session {
    /// The session id that Claude Code's hooks report, once the session has one.
    cli_session_id: Option<String>,
    /// When the session was last opened in the app, in Unix milliseconds.
    last_focused_at: Option<u64>,
}

/// The app's session files as last read. A file is some hundreds of
/// kilobytes, so each is parsed once per time the app writes it.
#[derive(Default)]
pub struct Desktop {
    read: HashMap<PathBuf, (SystemTime, Session)>,
}

impl Desktop {
    /// The sessions the user has looked at since `since`, with when: those
    /// opened in the app since then, and the one that is open now if the user
    /// is using the app. Being in front is not enough for that: the user may
    /// be away from the screen.
    pub fn looked_at(&mut self, since: u64, now: u64) -> HashMap<String, u64> {
        let sessions = sessions(&home());
        let mut looked = self.opened(&sessions, since);
        if idle() < ACTIVE
            && app_in_front()
            && let Some(open) = self.open(&sessions)
        {
            looked.insert(open, now);
        }
        looked
    }

    /// When each session was last opened, for those opened at or after `since`.
    fn opened(&mut self, sessions: &Path, since: u64) -> HashMap<String, u64> {
        let mut opened = HashMap::new();
        for (written, file) in files(sessions) {
            // The app writes a session's file when it is opened, so one
            // written before `since` cannot say the session was opened after it.
            if ms(written) < since {
                break;
            }
            if let Some(session) = self.session(written, &file)
                && let (Some(id), Some(at)) = (session.cli_session_id, session.last_focused_at)
                && at >= since
            {
                let latest = opened.entry(id).or_default();
                *latest = at.max(*latest);
            }
        }
        opened
    }

    /// The session that is open in the app: the one opened last. None if that
    /// is not a Claude Code session, or cannot be told.
    fn open(&mut self, sessions: &Path) -> Option<String> {
        let mut last: Option<(u64, Option<String>)> = None;
        for (written, file) in files(sessions) {
            // No file written before the latest opening found can hold a later one.
            if last.as_ref().is_some_and(|(at, _)| ms(written) < *at) {
                break;
            }
            // A file that cannot be read may be the open session's, caught
            // while the app writes it. Naming another session as the open
            // one would mark it read unseen.
            let session = self.session(written, &file)?;
            if let Some(at) = session.last_focused_at
                && last.as_ref().is_none_or(|(latest, _)| at > *latest)
            {
                last = Some((at, session.cli_session_id));
            }
        }
        last?.1
    }

    /// What a session file says, read again only if it was written since.
    fn session(&mut self, written: SystemTime, file: &Path) -> Option<Session> {
        if let Some((read, session)) = self.read.get(file)
            && *read == written
        {
            return Some(session.clone());
        }
        let session: Session = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
        self.read
            .insert(file.to_owned(), (written, session.clone()));
        Some(session)
    }
}

/// The app's session files for the account at `home`.
pub fn sessions(home: &Path) -> PathBuf {
    home.join("Library/Application Support/Claude/claude-code-sessions")
}

/// The Claude Code session the app's session `local`, as its log names it
/// (`local_<id>`), runs: the `cliSessionId` its file in `sessions` records.
pub fn cli_session(sessions: &Path, local: &str) -> Option<String> {
    if !local.starts_with("local_") || local.contains('/') {
        return None;
    }
    let name = format!("{local}.json");
    let inside = |folder: &Path| fs::read_dir(folder).into_iter().flatten().flatten();
    let file = inside(sessions)
        .flat_map(|account| inside(&account.path()))
        .map(|organization| organization.path().join(&name))
        .find(|file| file.is_file())?;
    let session: Session = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
    session.cli_session_id
}

fn ms(time: SystemTime) -> u64 {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "Unix epoch milliseconds fit in u64 for ~584 million years"
    )]
    time.duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64)
}

/// The session files with when each was written, most recently written
/// first. They sit at `<account>/<organization>/local_<id>.json`.
fn files(sessions: &Path) -> Vec<(SystemTime, PathBuf)> {
    let inside = |folder: &Path| -> Vec<PathBuf> {
        fs::read_dir(folder)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .collect()
    };
    let mut files: Vec<(SystemTime, PathBuf)> = inside(sessions)
        .iter()
        .flat_map(|account| inside(account))
        .flat_map(|organization| inside(&organization))
        .filter(|file| {
            file.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    name.starts_with("local_")
                        && std::path::Path::new(name)
                            .extension()
                            .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
                })
        })
        .filter_map(|file| Some((fs::metadata(&file).ok()?.modified().ok()?, file)))
        .collect();
    files.sort_unstable_by(|a, b| b.cmp(a));
    files
}

/// How long ago the user last touched the keyboard, mouse or trackpad.
fn idle() -> Duration {
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, event: u32) -> f64;
    }
    // The login session's combined event state.
    const COMBINED_SESSION_STATE: i32 = 0;
    const ANY_INPUT: u32 = u32::MAX;
    // SAFETY: the function takes two plain values and returns one.
    let seconds =
        unsafe { CGEventSourceSecondsSinceLastEventType(COMBINED_SESSION_STATE, ANY_INPUT) };
    Duration::try_from_secs_f64(seconds).unwrap_or(Duration::MAX)
}

/// Whether the desktop app is the frontmost app. A daemon has no window, so
/// it asks the system's own tool.
fn app_in_front() -> bool {
    let lsappinfo = |args: &[&str]| {
        let output = Command::new("/usr/bin/lsappinfo")
            .args(args)
            .output()
            .ok()?;
        Some(String::from_utf8_lossy(&output.stdout).trim().to_owned())
    };
    lsappinfo(&["front"])
        .and_then(|app| lsappinfo(&["info", "-only", "bundleid", &app]))
        .is_some_and(|info| info.contains(APP))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder of session files as the app lays them out, removed when dropped.
    struct Sessions(tempfile::TempDir);

    impl Sessions {
        fn new() -> Sessions {
            let sessions = Sessions(tempfile::tempdir().unwrap());
            fs::create_dir_all(sessions.join("account/organization")).unwrap();
            sessions
        }

        fn write(&self, name: &str, text: &str) {
            fs::write(self.join("account/organization").join(name), text).unwrap();
        }

        fn session(&self, id: &str, focused: u64) {
            self.write(
                &format!("local_{id}.json"),
                &format!(r#"{{"cliSessionId":"{id}","lastFocusedAt":{focused},"title":"x"}}"#),
            );
        }
    }

    impl std::ops::Deref for Sessions {
        type Target = Path;

        fn deref(&self) -> &Path {
            self.0.path()
        }
    }

    /// A session file the desktop app wrote, with its long and personal
    /// fields left out: tests/fixtures/claude/looked.daemon.json, which the
    /// fixture check names for Claude Code's Looked.
    #[test]
    fn the_app_s_own_session_file_says_when_it_was_opened() {
        let sessions = Sessions::new();
        let fixture =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/claude/looked.daemon.json");
        let id = "0b62eed6-7d2b-48af-aa10-f9e4bb191b9d";
        sessions.write(
            &format!("local_{id}.json"),
            &fs::read_to_string(fixture).unwrap(),
        );
        let mut desktop = Desktop::default();
        assert_eq!(
            desktop.opened(&sessions, 1794760894468),
            HashMap::from([(id.to_owned(), 1794760894468)])
        );
        assert!(desktop.opened(&sessions, 1794760894469).is_empty());
        assert_eq!(desktop.open(&sessions).as_deref(), Some(id));
    }

    #[test]
    fn the_app_s_session_names_the_claude_code_session_it_runs() {
        let sessions = Sessions::new();
        sessions.session("0b62", 100);
        assert_eq!(
            cli_session(&sessions, "local_0b62").as_deref(),
            Some("0b62")
        );
        assert_eq!(cli_session(&sessions, "local_none"), None);
        assert_eq!(cli_session(&sessions, "local_../x"), None);
        sessions.write("local_chat.json", r#"{"title":"no Claude Code session"}"#);
        assert_eq!(cli_session(&sessions, "local_chat"), None);
    }

    #[test]
    fn the_system_says_how_long_the_user_has_been_idle() {
        assert!(idle() < Duration::MAX);
    }

    #[test]
    fn a_session_opened_since_then_was_looked_at() {
        let sessions = Sessions::new();
        sessions.session("before", 100);
        sessions.session("after", 300);
        let mut desktop = Desktop::default();
        assert_eq!(
            desktop.opened(&sessions, 200),
            HashMap::from([("after".to_owned(), 300)])
        );
        // A file written before then is not even read.
        let later = ms(files(&sessions)[0].0) + 1;
        assert!(desktop.opened(&sessions, later).is_empty());
    }

    #[test]
    fn the_open_session_is_the_one_opened_last() {
        let sessions = Sessions::new();
        let mut desktop = Desktop::default();
        assert_eq!(desktop.open(&sessions), None);
        sessions.session("first", 100);
        sessions.session("last", 300);
        sessions.session("middle", 200);
        assert_eq!(desktop.open(&sessions).as_deref(), Some("last"));
        // The app writes a file again when its session is opened.
        sessions.session("first", 400);
        assert_eq!(desktop.open(&sessions).as_deref(), Some("first"));
    }

    #[test]
    fn files_that_say_nothing_are_ignored() {
        let sessions = Sessions::new();
        sessions.session("opened", 100);
        sessions.write("local_other.json", r#"{"title":"never opened"}"#);
        sessions.write("archived-sessions.idx", "x");
        let mut desktop = Desktop::default();
        assert_eq!(desktop.opened(&sessions, 0).len(), 1);
        assert_eq!(desktop.open(&sessions).as_deref(), Some("opened"));
        // A folder that is not there is no sessions at all.
        assert!(desktop.opened(&sessions.join("missing"), 0).is_empty());
    }

    #[test]
    fn no_session_is_named_open_when_that_cannot_be_told() {
        let sessions = Sessions::new();
        sessions.session("opened", 100);
        let mut desktop = Desktop::default();
        // The session opened last is not a Claude Code session.
        sessions.write("local_chat.json", r#"{"lastFocusedAt":200}"#);
        assert_eq!(desktop.open(&sessions), None);
        // A file caught half written might be the open session's.
        sessions.write("local_chat.json", r#"{"lastFocusedAt":2"#);
        assert_eq!(desktop.open(&sessions), None);
        assert_eq!(desktop.opened(&sessions, 0).len(), 1);
    }
}
