//! Junie, from its own files. Each process writes a sidecar,
//! `processes/<pid>-<session>-<hash>.json`, naming the session it takes and
//! when it took it. One process can take session after session, as `/new`
//! does, and keeps every sidecar it wrote until `/quit` removes them all,
//! oldest first; a process killed leaves them behind. So the sidecar with
//! the newest `startedAt` for a pid names the session it runs. Each session
//! appends its events to `sessions/<session>/events.jsonl`, which its first
//! prompt creates: the prompt, the task it starts, the waits on the user, a
//! failure or a cancel, the result, and the task's end. No hook is needed.
//!
//! Junie keeps its folder at `$JUNIE_HOME`, or at `.junie` in the account's
//! home directory, which it takes from the system and never from `$HOME`.
//!
//! What its files say was seen in real sessions of Junie CLI 26.11.1
//! (4020.10). The rules no real session reached were taken from captures of
//! 26.8.24 that others published, and Irrlicht's parser above all, and are
//! declared inferred. An events log has reached hundreds of gigabytes, as
//! Junie writes terminal output into it, so it is only ever read from its
//! end or from where it began after its session did.

use std::collections::{BTreeSet, HashMap};
use std::ffi::{CStr, OsStr};
use std::fs;
use std::io;
use std::mem;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::ptr;
use std::time::UNIX_EPOCH;

use anyhow::Result;
use serde::Deserialize;
use serde::de::IgnoredAny;

use super::tail::{self, Tail};
use super::{Event, Hook, Observation, Seed, Source, Start, Strange, Told, Unread};
use crate::config;
use crate::coverage::{Declared, Evidence};
use crate::fsm::{Channel, Signal};
use crate::harness::{Harness, ends_on_question};
use crate::liveness::{self, Kernel, Liveness, StartCheck};
use crate::queue::TurnKey;

const fn file(signal: Signal, record: &'static str, cite: &'static str) -> Declared {
    Declared::new(signal, Channel::File, Evidence::Observed, record, cite)
}

const fn inferred(signal: Signal, record: &'static str, cite: &'static str) -> Declared {
    Declared::new(signal, Channel::File, Evidence::Inferred, record, cite)
}

/// What Junie's files tell: as 4020.10 was seen to write them, and what
/// others' captures and parsers say of what it was not.
pub const SIGNALS: &[Declared] = &[
    file(
        Signal::Started,
        "a sidecar in processes/ whose startedAt is the newest read for its pid, whose process started no later than the millisecond of startedAt, as a launch, /new and a resume write one",
        "probe-junie 4020.10 s1-s8",
    ),
    inferred(
        Signal::Started,
        "a CurrentDirectoryUpdatedEvent naming a new folder; 4020.10's name the project or nothing",
        "probe-junie session_start; Irrlicht parser_test.go cwdUpdateLine",
    ),
    file(
        Signal::Prompted,
        "a UserPromptEvent, a follow-up's with a RealtimeFollowUpAttachment and a retry's with a ContinueTaskAttachment among them, or a TaskStartedEvent, which alone starts a follow-up's task or a run of junie <task>, keyed by its taskId",
        "probe-junie 4020.10 s1 turns 1-9, s4, s8",
    ),
    file(
        Signal::PermissionAsked,
        "a SessionA2uxEvent in state INPUT_REQUIRED whose block carries an approvalRequest and is not COMPLETED, once per stepId; by default 4020.10 asks only to edit a hidden, config or build file, or one outside the project",
        "probe-junie 4020.10 s5 (FileChangesBlockUpdatedEvent, ApproveEditFileData)",
    ),
    file(
        Signal::QuestionAsked,
        "a SessionA2uxEvent in state INPUT_REQUIRED whose block is an AskAsyncRequestUpdatedEvent and is not COMPLETED, once per stepId",
        "probe-junie 4020.10 s1 turns 5, 6",
    ),
    inferred(
        Signal::QuestionAsked,
        "the same of a ChoiceRequestUpdatedEvent, which 4020.10 never wrote",
        "Irrlicht parser.go parseInputRequest",
    ),
    file(
        Signal::Answered,
        "the last waiting step written again as COMPLETED or in a state other than INPUT_REQUIRED, as an approval, a denial and an Esc on an approval do, or a UserAsyncResponseEvent or CancelAgentEvent while a step waits",
        "probe-junie 4020.10 s1 turns 5, 6, s5",
    ),
    inferred(
        Signal::Answered,
        "a UserResponseEvent while a step waits, which 4020.10 never wrote",
        "Irrlicht parser.go parseUserResponse",
    ),
    file(
        Signal::TurnEnded,
        "TaskState after a task started, COMPLETED or CANCELED, unless it completes a task with a follow-up it has not taken; or a SessionA2uxEvent in state FAILED during a task",
        "probe-junie 4020.10 s1-s8",
    ),
    inferred(
        Signal::TurnEnded,
        "TaskState COMPLETED for a task whose follow-up a UserMessagesCommittedToHistory named before it, as the task that took it; 4020.10 took every follow-up in a task of its own",
        "probe-junie 4020.10 s1 turns 7-8, where each task commits the prompts it takes",
    ),
    file(
        Signal::TurnEndedAsking,
        "TaskState after a task started whose last ResultBlockUpdatedEvent result ends its last line in a question mark",
        "probe-junie 4020.10 s1 turns 2, 4",
    ),
    file(
        Signal::TurnFailed,
        "a SessionA2uxEvent in state FAILED during a task, as its AgentFailureEvent is; a run of junie <task> writes no TaskState after it, and an interactive run's says COMPLETED and tells nothing",
        "probe-junie 4020.10 s4 (dead proxy), s8 (network cut mid-task)",
    ),
    inferred(
        Signal::TurnFailed,
        "TaskState FAILED, which 4020.10 never wrote, or a TaskState after an AgentTaskFailedEvent with no block in state FAILED before it, which 4020.10 always wrote first",
        "Irrlicht parser.go parseTaskState, parseAgentTaskFailed",
    ),
    file(
        Signal::Interrupted,
        "TaskState after a task started that had a CancelAgentEvent, as Esc writes; or TaskState CANCELED, which a process resuming the session writes for the task a killed one left",
        "probe-junie 4020.10 s1 turns 6, 9, s3",
    ),
    file(
        Signal::Ended,
        "a newer sidecar for the pid naming another session, as /new writes; the sidecar deleted, as /quit does; or its process gone, as after kill -9 or SIGTERM",
        "probe-junie 4020.10 s1, s2, s3, s5",
    ),
];

/// Junie's folder given `$JUNIE_HOME`: that, or `.junie` in the account's
/// home directory, which Junie takes from the system and never from `$HOME`.
pub fn folder(junie_home: Option<&OsStr>) -> PathBuf {
    match junie_home {
        Some(home) if !home.is_empty() => PathBuf::from(home),
        _ => account_home().join(".junie"),
    }
}

/// The home directory the system records for the user the daemon runs as,
/// or `$HOME` for an account it has no record of.
fn account_home() -> PathBuf {
    // SAFETY: passwd is plain data, for which all zeroes is a valid value.
    let mut record: libc::passwd = unsafe { mem::zeroed() };
    let mut buffer = vec![0 as libc::c_char; 16 << 10];
    let mut found = ptr::null_mut();
    // SAFETY: the record and the buffer outlive the call, which writes only
    // into them and `found`, and the buffer's length is the one given.
    let status = unsafe {
        libc::getpwuid_r(
            libc::getuid(),
            &raw mut record,
            buffer.as_mut_ptr(),
            buffer.len(),
            &raw mut found,
        )
    };
    if status != 0 || found.is_null() || record.pw_dir.is_null() {
        return config::home();
    }
    // SAFETY: pw_dir points to a NUL-terminated string in the buffer.
    let dir = unsafe { CStr::from_ptr(record.pw_dir) };
    PathBuf::from(OsStr::from_bytes(dir.to_bytes()))
}

/// A sidecar as Junie writes it.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sidecar {
    pid: i32,
    session_id: String,
    #[serde(default)]
    project_path: String,
    /// When the process took the session, in Unix milliseconds.
    started_at: u64,
}

impl Sidecar {
    fn liveness(&self) -> Liveness {
        Liveness::Process {
            pid: self.pid,
            start: StartCheck::NotAfterMs(self.started_at),
        }
    }
}

/// One line of an events log, with only the fields that carry state.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    kind: String,
    task_id: Option<String>,
    /// A TaskState's state.
    state: Option<String>,
    /// What a SessionA2uxEvent wraps.
    event: Option<Envelope>,
    /// When it was written, in Unix milliseconds. A block's goes backwards,
    /// but a prompt's or a task start's is the time of its writing.
    timestamp_ms: Option<u64>,
    /// A prompt's id.
    request_id: Option<String>,
    /// A prompt's attachments: a RealtimeFollowUpAttachment for one typed
    /// while a task runs.
    #[serde(default)]
    custom_attachments: Vec<Attachment>,
    /// The prompts a UserMessagesCommittedToHistory says the agent took.
    #[serde(default)]
    user_message_ids: Vec<String>,
}

#[derive(Deserialize)]
struct Attachment {
    kind: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Envelope {
    /// The session's state, stamped on every block update.
    state: Option<String>,
    agent_event: Option<Block>,
}

/// A block of the agent's work, written again each time its status changes,
/// and once more as COMPLETED when its task ends.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Block {
    kind: String,
    step_id: Option<String>,
    status: Option<String>,
    /// Set while a tool waits for the user's approval.
    approval_request: Option<IgnoredAny>,
    /// A ResultBlockUpdatedEvent's final text.
    result: Option<String>,
    /// A CurrentDirectoryUpdatedEvent's folder, often empty.
    current_directory: Option<String>,
}

impl Block {
    /// Whether the update is stamped with the session waiting on the user and
    /// the step is not COMPLETED. A step that waited is answered by an update
    /// that is not open: one COMPLETED, as in the replay of a task's blocks at
    /// its end, or stamped with another state.
    fn open(&self, state: Option<&str>) -> bool {
        state == Some("INPUT_REQUIRED") && self.status.as_deref() != Some("COMPLETED")
    }

    /// What an open step waits on the user for: an approval, a question, or
    /// nothing.
    fn waits(&self, state: Option<&str>) -> BTreeSet<Signal> {
        let mut waits = BTreeSet::new();
        if !self.open(state) {
            return waits;
        }
        if self.approval_request.is_some() {
            waits.insert(Signal::PermissionAsked);
        }
        if matches!(
            self.kind.as_str(),
            "AskAsyncRequestUpdatedEvent" | "ChoiceRequestUpdatedEvent"
        ) {
            waits.insert(Signal::QuestionAsked);
        }
        waits
    }
}

impl Record {
    fn read(line: &[u8]) -> Option<Record> {
        serde_json::from_slice(line).ok()
    }

    /// Whether a prompt was typed while a task ran, for it to take or to
    /// run next.
    fn follows_up(&self) -> bool {
        self.custom_attachments
            .iter()
            .any(|attachment| attachment.kind == "RealtimeFollowUpAttachment")
    }

    fn starts_turn(&self) -> bool {
        matches!(self.kind.as_str(), "UserPromptEvent" | "TaskStartedEvent")
    }

    /// Whether the record was written before `start`, in Unix milliseconds.
    fn before(&self, start: u64) -> bool {
        self.timestamp_ms.is_some_and(|written| written < start)
    }

    /// The session state and block of a SessionA2uxEvent.
    fn block(&self) -> Option<(Option<&str>, &Block)> {
        let envelope = self.event.as_ref()?;
        Some((envelope.state.as_deref(), envelope.agent_event.as_ref()?))
    }

    /// Whether the record says a task is under way or waits on the user.
    fn works(&self) -> bool {
        self.block()
            .is_some_and(|(state, _)| matches!(state, Some("IN_PROGRESS" | "INPUT_REQUIRED")))
    }

    /// The record on a line, counted in `strange` if it is none, or of a
    /// kind or with a block Junie was not seen to write.
    fn counted(line: &[u8], strange: &mut Strange) -> Option<Record> {
        let record = strange.parsed(Record::read(line))?;
        strange.kind(&record.kind, KINDS);
        if let Some((_, block)) = record.block() {
            strange.kind(&block.kind, BLOCKS);
        }
        Some(record)
    }
}

/// The kinds of record Junie was seen to write, in real sessions of 4020.10,
/// in others' captures of 26.8.24 and in the parsers of Irrlicht and
/// agentsview.
const KINDS: &[&str] = &[
    "AgentTaskFailedEvent",
    "CancelAgentEvent",
    "SessionA2uxEvent",
    "SessionCostTrajectorySnapshotEvent",
    "SessionTitleSetEvent",
    "SkillsStatusEvent",
    "SystemMessageEvent",
    "TaskStartedEvent",
    "TaskState",
    "UserAsyncResponseEvent",
    "UserMessagesCommittedToHistory",
    "UserMessagesDroppedFromHistory",
    "UserMessagesFailedInHistory",
    "UserPromptEvent",
    "UserResponseEvent",
];

/// The kinds of block a SessionA2uxEvent was seen to wrap, from the same.
const BLOCKS: &[&str] = &[
    "AgentCurrentStatusUpdatedEvent",
    "AgentFailureEvent",
    "AgentPatchCreatedEvent",
    "AgentTaskNameUpdatedEvent",
    "AgentThoughtBlockUpdatedEvent",
    "AskAsyncRequestUpdatedEvent",
    "AvailablePullRequestsEvent",
    "ChoiceRequestUpdatedEvent",
    "ContextWindowReportEvent",
    "CurrentDirectoryUpdatedEvent",
    "CustomAgentBlockUpdatedEvent",
    "EnvironmentVariablesUpdatedEvent",
    "FileChangesBlockUpdatedEvent",
    "LlmResponseMetadataEvent",
    "MarkdownBlockUpdatedEvent",
    "McpBlockUpdatedEvent",
    "NextPromptSuggestionEvent",
    "ResultBlockUpdatedEvent",
    "SubagentSpawnedEvent",
    "TerminalBlockUpdatedEvent",
    "TipSuggestionCreatedEvent",
    "ToolBlockUpdatedEvent",
    "ViewFilesBlockUpdatedEvent",
];

/// What the task under way has said of itself, which its end is told with.
#[derive(Default)]
struct Task {
    failed: bool,
    cancelled: bool,
    result: String,
    /// A prompt typed while it ran that it has not taken, which Junie runs
    /// as the next task once this one completes.
    follow_up: Option<String>,
}

/// What the files have said of one session a process runs.
struct Session {
    /// The sidecar of the process that runs it.
    sidecar: PathBuf,
    liveness: Liveness,
    cwd: String,
    log: Option<Tail>,
    /// Whether the last read of the log stopped at its budget.
    behind: bool,
    /// The task under way, from its start to its TaskState.
    task: Option<Task>,
    turn: Option<TurnKey>,
    /// The steps waiting on the user, by stepId.
    waiting: BTreeSet<String>,
    told: Told,
}

/// Junie's sessions, from its sidecars and events logs.
pub struct Junie {
    processes_dir: PathBuf,
    sessions_dir: PathBuf,
    /// Every sidecar read, by its path.
    sidecars: HashMap<PathBuf, Sidecar>,
    /// The newest startedAt read for each pid, so that an older sidecar
    /// left after the newest is deleted never takes its process back.
    newest: HashMap<i32, u64>,
    sessions: HashMap<String, Session>,
    /// What its reads could not make sense of, since it was last asked.
    strange: Strange,
}

impl Junie {
    /// The source of Junie's folder, `root`.
    pub fn new(root: &Path) -> Junie {
        Junie {
            processes_dir: root.join("processes"),
            sessions_dir: root.join("sessions"),
            sidecars: HashMap::new(),
            newest: HashMap::new(),
            sessions: HashMap::new(),
            strange: Strange::default(),
        }
    }

    fn is_sidecar(&self, path: &Path) -> bool {
        path.parent() == Some(&self.processes_dir)
            && path
                .extension()
                .is_some_and(|extension| extension == "json")
    }

    /// The session an events log belongs to. The logs of a session's tasks
    /// and subagents are further down, and are never read.
    fn log_of(&self, path: &Path) -> Option<String> {
        let folder = path.parent()?;
        if path.file_name()? != "events.jsonl" || folder.parent() != Some(&self.sessions_dir) {
            return None;
        }
        Some(folder.file_name()?.to_str()?.to_owned())
    }

    fn log(&self, id: &str) -> PathBuf {
        self.sessions_dir.join(id).join("events.jsonl")
    }

    fn sidecar_files(&self) -> Vec<PathBuf> {
        let mut files: Vec<PathBuf> = fs::read_dir(&self.processes_dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| self.is_sidecar(path))
            .collect();
        for known in self.sidecars.keys() {
            if !files.contains(known) {
                files.push(known.clone());
            }
        }
        files
    }

    /// Reads one sidecar again. One that cannot be read or is half written
    /// keeps what it said before; the write that finishes it is another event.
    fn read_sidecar(&mut self, path: &Path) -> Result<(), Unread> {
        match fs::read(path) {
            Ok(bytes) => {
                let sidecar: Sidecar =
                    serde_json::from_slice(&bytes).map_err(|e| Unread::new(path, e))?;
                let newest = self.newest.entry(sidecar.pid).or_default();
                *newest = (*newest).max(sidecar.started_at);
                self.sidecars.insert(path.to_owned(), sidecar);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                self.sidecars.remove(path);
            }
            Err(error) => return Err(Unread::new(path, error)),
        }
        Ok(())
    }

    /// The session each process runs, by the newest sidecar for its pid,
    /// with that sidecar: the newest of them when several processes name one
    /// session. Ties go to the greater path, so every read agrees. A pid
    /// whose newest sidecar is gone runs none.
    fn running(&self) -> Vec<(String, PathBuf, Sidecar)> {
        let newer = |(path, sidecar): (&PathBuf, &Sidecar), than: (&PathBuf, &Sidecar)| {
            (sidecar.started_at, path) > (than.1.started_at, than.0)
        };
        let mut owners: HashMap<i32, (&PathBuf, &Sidecar)> = HashMap::new();
        for entry in &self.sidecars {
            let (_, sidecar) = entry;
            if sidecar.started_at < self.newest[&sidecar.pid] {
                continue;
            }
            match owners.get(&sidecar.pid) {
                Some(&owner) if !newer(entry, owner) => {}
                _ => {
                    owners.insert(sidecar.pid, entry);
                }
            }
        }
        let mut sessions: HashMap<&str, (&PathBuf, &Sidecar)> = HashMap::new();
        for owner in owners.into_values() {
            match sessions.get(owner.1.session_id.as_str()) {
                Some(&other) if !newer(owner, other) => {}
                _ => {
                    sessions.insert(&owner.1.session_id, owner);
                }
            }
        }
        let mut running: Vec<(String, PathBuf, Sidecar)> = sessions
            .into_iter()
            .map(|(id, (path, sidecar))| (id.to_owned(), path.clone(), sidecar.clone()))
            .collect();
        running.sort_by(|a, b| a.0.cmp(&b.0));
        running
    }

    /// Follows the sidecars as they are now: ends each session no process
    /// runs any more, or that another process took, and starts each one a
    /// live process took.
    fn sync(&mut self, k: &dyn Kernel, out: &mut Vec<Observation>) {
        let running = self.running();
        let mut lost: Vec<String> = self
            .sessions
            .iter()
            .filter(|(id, session)| {
                !running.iter().any(|(other, path, sidecar)| {
                    other == *id
                        && *path == session.sidecar
                        && sidecar.liveness() == session.liveness
                })
            })
            .map(|(id, _)| id.clone())
            .collect();
        lost.sort();
        for id in &lost {
            self.sessions.remove(id);
        }
        // A sidecar a process that is gone left behind starts nothing.
        let taken: Vec<(String, PathBuf, Sidecar)> = running
            .into_iter()
            .filter(|(id, _, sidecar)| {
                !self.sessions.contains_key(id) && liveness::alive(k, &sidecar.liveness())
            })
            .collect();
        for id in lost {
            if !taken.iter().any(|(other, _, _)| *other == id) {
                out.push(Observation::new(
                    Harness::Junie,
                    &id,
                    Channel::File,
                    Event::one(Signal::Ended),
                    None,
                ));
            }
        }
        for (id, path, sidecar) in taken {
            if let Err(unread) = self.start(&id, path, &sidecar, false, out) {
                eprintln!(
                    "agent-leds: reading {}: {}",
                    unread.path.display(),
                    unread.error
                );
            }
        }
    }

    /// Starts following a session its process took. Of a log begun before
    /// the process took the session, as for a resume, only what that process
    /// wrote counts. When `seeding`, the log is read back to where that left
    /// the session, which is told after its start. Otherwise the session
    /// begins idle: a resumed log tells what the process wrote to it already,
    /// and a log the process began is read from its first line. A log that
    /// cannot be read is followed from what is written to it next, and is
    /// returned.
    fn start(
        &mut self,
        id: &str,
        sidecar_path: PathBuf,
        sidecar: &Sidecar,
        seeding: bool,
        out: &mut Vec<Observation>,
    ) -> Result<(), Unread> {
        self.sessions.insert(
            id.to_owned(),
            Session {
                sidecar: sidecar_path,
                liveness: sidecar.liveness(),
                cwd: sidecar.project_path.clone(),
                log: None,
                behind: false,
                task: None,
                turn: None,
                waiting: BTreeSet::new(),
                told: Told::default(),
            },
        );
        let log = self.log(id);
        let created = created_ms(&log);
        let since = match created {
            Ok(created) if created < sidecar.started_at => Some(sidecar.started_at),
            _ => None,
        };
        let mut read = Vec::new();
        let mut unread = None;
        if created.is_ok()
            && (seeding || since.is_some())
            && let Err(error) = self.read_back(id, &log, since, &mut read)
        {
            unread = Some(Unread::new(&log, error));
            #[expect(clippy::expect_used, reason = "session was inserted immediately above")]
            let session = self.sessions.get_mut(id).expect("just started");
            session.log = Tail::at_end(&log).ok();
        }
        let session = &self.sessions[id];
        let started = Observation::new(
            Harness::Junie,
            id,
            Channel::File,
            Event::Started(Start {
                cwd: session.cwd.clone(),
                liveness: session.liveness.clone(),
            }),
            session.turn.clone(),
        );
        if seeding {
            out.extend(
                session
                    .told
                    .seeded(vec![started], session.turn.as_ref(), |_| Channel::File),
            );
        } else {
            out.push(started);
            out.extend(read);
        }
        unread.map_or(Ok(()), Err)
    }

    /// Opens a session's log at its end, and tells into `out` what its tail
    /// says: read back to where its last task began or, of a log a process
    /// resumed after taking the session at `since`, from the first task that
    /// process began.
    fn read_back(
        &mut self,
        id: &str,
        path: &Path,
        since: Option<u64>,
        out: &mut Vec<Observation>,
    ) -> io::Result<()> {
        let (lines, tail) = tail::tail_back(path, &mut self.strange, |line| {
            Record::read(line).is_some_and(|record| record.starts_turn())
        })?;
        let strange = &mut self.strange;
        let mut records: Vec<Record> = lines
            .iter()
            .filter_map(|line| Record::counted(line, strange))
            .collect();
        // What came before the first task the process began is a dead
        // process's. A task start's stamp tells whose it is; a block's does
        // not, since a task's end writes its blocks again with their first
        // stamps, a dead process's among them.
        if let Some(start) = since {
            let first = records
                .iter()
                .position(|record| record.starts_turn() && !record.before(start));
            records.drain(..first.unwrap_or(records.len()));
        }
        #[expect(
            clippy::expect_used,
            reason = "session stays tracked throughout seeding"
        )]
        let session = self.sessions.get_mut(id).expect("started");
        session.log = Some(tail);
        // A task's work without its start: the task began further back.
        if !records.iter().any(Record::starts_turn) && records.iter().any(Record::works) {
            session.task = Some(Task::default());
            tell(id, session, [Signal::Prompted], out);
        }
        for record in &records {
            self.record(id, record, out);
        }
        Ok(())
    }

    /// Reads what was appended to a session's log, from its first line if
    /// it was begun after the session was started.
    fn read_log(&mut self, id: &str, out: &mut Vec<Observation>) {
        let path = self.log(id);
        let Some(session) = self.sessions.get_mut(id) else {
            return;
        };
        if session.log.is_none() {
            // Not written yet: the session's first prompt creates it.
            let Ok(tail) = Tail::at_start(&path) else {
                return;
            };
            session.log = Some(tail);
        }
        let read = tail::follow(
            &mut session.log,
            &path,
            &mut session.behind,
            &mut self.strange,
        );
        let Ok(lines) = read else {
            return;
        };
        for line in lines {
            if let Some(record) = Record::counted(&line, &mut self.strange) {
                self.record(id, &record, out);
            }
        }
    }

    /// What one line of the log says. A task's cancel and result are told
    /// with its end, which Junie writes after each of them.
    fn record(&mut self, id: &str, record: &Record, out: &mut Vec<Observation>) {
        #[expect(
            clippy::expect_used,
            reason = "record is only called for tracked sessions"
        )]
        let session = self.sessions.get_mut(id).expect("tracked");
        match record.kind.as_str() {
            // A prompt typed while a task runs steers it, or starts the next
            // task once it ends.
            "UserPromptEvent" if record.follows_up() => {
                let task = session.task.get_or_insert_with(Task::default);
                task.follow_up.clone_from(&record.request_id);
                tell(id, session, [Signal::Prompted], out);
            }
            "UserPromptEvent" => {
                session.task = Some(Task::default());
                session.turn = None;
                session.waiting.clear();
                tell(id, session, [Signal::Prompted], out);
            }
            // After its prompt, or alone when a task is resumed or runs a
            // follow-up.
            "TaskStartedEvent" => {
                session.task.get_or_insert_with(Task::default);
                session.turn = record.task_id.clone().map(TurnKey);
                tell(id, session, [Signal::Prompted], out);
            }
            // The task took the follow-up.
            "UserMessagesCommittedToHistory" => {
                if let Some(task) = &mut session.task
                    && task
                        .follow_up
                        .as_ref()
                        .is_some_and(|prompt| record.user_message_ids.contains(prompt))
                {
                    task.follow_up = None;
                }
            }
            "AgentTaskFailedEvent" => {
                if let Some(task) = &mut session.task {
                    task.failed = true;
                }
            }
            // A cancel names no step either, and ends whatever waited.
            "CancelAgentEvent" => {
                if let Some(task) = &mut session.task {
                    task.cancelled = true;
                }
                if !session.waiting.is_empty() {
                    session.waiting.clear();
                    tell(id, session, [Signal::Answered], out);
                }
            }
            // An answer names no step: whatever waited is answered.
            "UserAsyncResponseEvent" | "UserResponseEvent" => {
                if !session.waiting.is_empty() {
                    session.waiting.clear();
                    tell(id, session, [Signal::Answered], out);
                }
            }
            // Junie writes one TaskState for each task, whatever its state:
            // CANCELED when a process resuming the session finds it left
            // under way by one that was killed.
            "TaskState" => {
                // Only a task that started ends.
                let Some(mut task) = session.task.take() else {
                    return;
                };
                task.failed |= record.state.as_deref() == Some("FAILED");
                task.cancelled |= record.state.as_deref() == Some("CANCELED");
                // Junie starts a follow-up the task did not take as soon as
                // the task completes.
                if task.follow_up.is_some() && !task.failed && !task.cancelled {
                    session.waiting.clear();
                    return;
                }
                end(id, session, task, out);
            }
            "SessionA2uxEvent" => update(id, session, record, out),
            _ => {}
        }
    }
}

/// Tells the end of a task, from what it said of itself.
#[expect(
    clippy::needless_pass_by_value,
    reason = "consumes the finished task from session.task.take()"
)]
fn end(id: &str, session: &mut Session, task: Task, out: &mut Vec<Observation>) {
    session.waiting.clear();
    let mut end = BTreeSet::from([Signal::TurnEnded]);
    if task.failed {
        end.insert(Signal::TurnFailed);
    }
    if task.cancelled {
        end.insert(Signal::Interrupted);
    }
    if ends_on_question(&task.result) {
        end.insert(Signal::TurnEndedAsking);
    }
    tell(id, session, end, out);
}

/// What one block update in a SessionA2uxEvent says.
fn update(id: &str, session: &mut Session, record: &Record, out: &mut Vec<Observation>) {
    let Some((state, block)) = record.block() else {
        return;
    };
    // A task whose start was not read is named by its other records.
    if session.task.is_some() && session.turn.is_none() {
        session.turn = record.task_id.clone().map(TurnKey);
    }
    // A task that failed is over there: a run of `junie <task>` writes no
    // TaskState after it, and the one an interactive run writes says
    // COMPLETED, as it goes on to retry.
    if state == Some("FAILED")
        && let Some(mut task) = session.task.take()
    {
        task.failed = true;
        end(id, session, task, out);
        return;
    }
    match block.kind.as_str() {
        "ResultBlockUpdatedEvent" => {
            if let (Some(task), Some(result)) = (&mut session.task, &block.result) {
                task.result.clone_from(result);
            }
        }
        "CurrentDirectoryUpdatedEvent" => {
            let folder = block.current_directory.as_deref().unwrap_or_default();
            if !folder.is_empty() && folder != session.cwd {
                folder.clone_into(&mut session.cwd);
                out.push(Observation::new(
                    Harness::Junie,
                    id,
                    Channel::File,
                    Event::Started(Start {
                        cwd: session.cwd.clone(),
                        liveness: session.liveness.clone(),
                    }),
                    session.turn.clone(),
                ));
            }
        }
        _ => {}
    }
    let Some(step) = &block.step_id else {
        return;
    };
    let waits = block.waits(state);
    if !waits.is_empty() {
        if session.waiting.insert(step.clone()) {
            tell(id, session, waits, out);
        }
    } else if !block.open(state) && session.waiting.remove(step) && session.waiting.is_empty() {
        tell(id, session, [Signal::Answered], out);
    }
}

/// When a file was created, in Unix milliseconds.
fn created_ms(path: &Path) -> io::Result<u64> {
    let created = fs::metadata(path)?.created()?;
    #[expect(
        clippy::cast_possible_truncation,
        reason = "Unix epoch milliseconds fit in u64 for ~584 million years"
    )]
    Ok(created
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis() as u64))
}

/// Tells what one line of the log says.
fn tell(
    id: &str,
    session: &mut Session,
    signals: impl IntoIterator<Item = Signal>,
    out: &mut Vec<Observation>,
) {
    out.push(session.told.observe(
        Harness::Junie,
        id,
        Channel::File,
        signals,
        session.turn.clone(),
    ));
}

impl Source for Junie {
    fn harness(&self) -> Harness {
        Harness::Junie
    }

    fn roots(&self) -> Vec<PathBuf> {
        vec![self.processes_dir.clone(), self.sessions_dir.clone()]
    }

    fn seed(&mut self, k: &dyn Kernel, _bound: &[(String, Liveness)]) -> Result<Seed> {
        let mut unread = Vec::new();
        for path in self.sidecar_files() {
            unread.extend(self.read_sidecar(&path).err());
        }
        let mut seeded = Vec::new();
        for (id, path, sidecar) in self.running() {
            if liveness::alive(k, &sidecar.liveness()) {
                unread.extend(self.start(&id, path, &sidecar, true, &mut seeded).err());
            }
        }
        Ok(Seed {
            observations: seeded,
            unread,
        })
    }

    fn changed(&mut self, k: &dyn Kernel, paths: Option<&[PathBuf]>) -> Vec<Observation> {
        let mut out = Vec::new();
        let sidecars: Vec<PathBuf> = match paths {
            Some(paths) => paths
                .iter()
                .filter(|path| self.is_sidecar(path))
                .cloned()
                .collect(),
            None => self.sidecar_files(),
        };
        for path in &sidecars {
            // Read again at its next change.
            let _ = self.read_sidecar(path);
        }
        if paths.is_none() || !sidecars.is_empty() {
            self.sync(k, &mut out);
        }
        let mut logs: Vec<String> = if let Some(paths) = paths {
            paths.iter().filter_map(|path| self.log_of(path)).collect()
        } else {
            let mut ids: Vec<String> = self.sessions.keys().cloned().collect();
            ids.sort();
            ids
        };
        // A session started just now reads what its log holds of it.
        for o in &out {
            if let Event::Started(_) = o.event
                && !logs.contains(&o.key.id)
            {
                logs.push(o.key.id.clone());
            }
        }
        for id in logs {
            self.read_log(&id, &mut out);
        }
        out
    }

    fn hook(&mut self, _k: &dyn Kernel, _hook: &Hook) -> Vec<Observation> {
        Vec::new()
    }

    fn behind(&self) -> Vec<PathBuf> {
        let behind = self.sessions.iter().filter(|(_, session)| session.behind);
        let mut paths: Vec<PathBuf> = behind.map(|(id, _)| self.log(id)).collect();
        paths.sort();
        paths
    }

    fn strange(&mut self) -> Strange {
        mem::take(&mut self.strange)
    }
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use super::*;
    use crate::fsm::Phase;
    use crate::queue::Key;
    use crate::source::fixture::{self, Replay};

    fn replay(name: &str) -> Replay {
        fixture::replay(Harness::Junie, name)
    }

    /// The phase the replay left its only session in.
    fn phase(replay: &Replay) -> Phase {
        let phases = replay.phases();
        assert_eq!(phases.len(), 1, "{phases:?}");
        phases.into_values().next().unwrap()
    }

    /// Seeds from the real Junie folder, reading it and changing nothing,
    /// and prints the phase of each session its files show running.
    #[test]
    #[ignore = "reads the real ~/.junie"]
    fn seeds_from_the_real_home() {
        let root = folder(std::env::var_os("JUNIE_HOME").as_deref());
        println!("Junie's folder: {}", root.display());
        let mut junie = Junie::new(&root);
        let mut queue = crate::queue::Queue::default();
        for o in fixture::printed(junie.seed(&liveness::System, &[]).unwrap()) {
            assert!(o.quiet);
            queue.apply(&o, 0);
        }
        println!(
            "{} sidecars, {} running sessions",
            junie.sidecars.len(),
            queue.sessions().len()
        );
        for session in queue.sessions() {
            println!(
                "{:<32}  {:<11}  {:<20}  turn {}",
                session.key.id,
                format!("{:?}", session.phase),
                session.label,
                session.turn.as_ref().map_or("-", |turn| turn.0.as_str())
            );
        }
    }

    /// Prints Junie's folder as this process finds it, for the test below,
    /// which runs it under another environment.
    #[test]
    #[ignore = "run by the_folder_is_junie_home_or_the_account_s_never_home"]
    fn prints_the_folder() {
        println!(
            "folder={}",
            folder(std::env::var_os("JUNIE_HOME").as_deref()).display()
        );
    }

    #[test]
    fn the_folder_is_junie_home_or_the_account_s_never_home() {
        let folder = |junie_home: Option<&str>| {
            let mut command = Command::new(std::env::current_exe().unwrap());
            command
                .args([
                    "--exact",
                    "source::junie::tests::prints_the_folder",
                    "--ignored",
                    "--nocapture",
                ])
                .env("HOME", "/nonexistent");
            match junie_home {
                Some(junie_home) => command.env("JUNIE_HOME", junie_home),
                None => command.env_remove("JUNIE_HOME"),
            };
            let output = command.output().unwrap();
            let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
            assert!(output.status.success(), "{stdout}");
            let line = stdout.lines().find_map(|line| line.strip_prefix("folder="));
            PathBuf::from(line.unwrap_or_else(|| panic!("{stdout}")))
        };
        assert_eq!(folder(None), account_home().join(".junie"));
        assert!(!folder(None).starts_with("/nonexistent"));
        assert_eq!(folder(Some("/tmp/junie")), Path::new("/tmp/junie"));
    }

    #[test]
    fn every_fixture_replays_as_it_expects() {
        for name in fixture::names(Harness::Junie) {
            replay(&name);
        }
    }

    #[test]
    fn a_daemon_started_after_any_fixture_seeds_the_phases_and_turns_it_reached() {
        for name in fixture::names(Harness::Junie) {
            let replay = replay(&name);
            let where_ = |queue: &crate::queue::Queue| -> Vec<(Key, Phase, Option<TurnKey>)> {
                let mut sessions: Vec<_> = queue
                    .sessions()
                    .iter()
                    .map(|session| (session.key.clone(), session.phase, session.turn.clone()))
                    .collect();
                sessions.sort_by(|a, b| a.0.cmp(&b.0));
                sessions
            };
            assert_eq!(
                where_(&fixture::seed(&replay)),
                where_(&replay.queue),
                "{name}"
            );
        }
    }

    #[test]
    fn completed_after_a_failure_is_an_error() {
        assert_eq!(
            phase(&replay("completed_after_a_failure_is_an_error")),
            Phase::Failed
        );
    }

    #[test]
    fn the_completed_replay_does_not_reopen_a_question() {
        let replay = replay("the_completed_replay_does_not_reopen_a_question");
        assert_eq!(phase(&replay), Phase::Stopped);
        let waits = replay
            .yielded
            .iter()
            .filter(|(o, _)| o.event.signals().contains(&Signal::QuestionAsked))
            .count();
        assert_eq!(waits, 1);
    }

    #[test]
    fn a_newer_sidecar_for_the_pid_ends_the_older_session() {
        let replay = replay("a_newer_sidecar_for_the_pid_ends_the_older_session");
        let ids: Vec<String> = replay.phases().into_keys().map(|key| key.id).collect();
        assert_eq!(ids, ["session-260830-194120-17p0"]);
    }

    #[test]
    fn deleting_the_newest_sidecar_for_a_pid_never_brings_an_older_one_back() {
        let replay = replay("a_newer_sidecar_for_the_pid_ends_the_older_session");
        let mut source = replay.source();
        source.seed(&replay.kernel, &[]).unwrap();
        let newest = replay
            .home
            .path()
            .join(".junie/processes/82188-session-260830-194120-17p0-1a81776c70f7.json");
        fs::remove_file(&newest).unwrap();
        let told: Vec<(String, BTreeSet<Signal>)> = source
            .changed(&replay.kernel, Some(&[newest]))
            .iter()
            .map(|o| (o.key.id.clone(), o.event.signals()))
            .collect();
        assert_eq!(
            told,
            [(
                "session-260830-194120-17p0".to_owned(),
                BTreeSet::from([Signal::Ended])
            )]
        );
    }

    #[test]
    fn a_task_s_turn_is_named_by_its_task_id() {
        let replay = replay("turn_ended.file");
        let session = &replay.queue.sessions()[0];
        assert_eq!(
            session.turn,
            Some(TurnKey("task-261115-104335-7yae".to_owned()))
        );
    }

    #[test]
    fn a_process_that_is_gone_is_not_seeded() {
        let replay = replay("ended.file");
        assert!(replay.phases().is_empty());
        // The sidecar stays behind; a daemon starting now ignores it.
        assert!(!fixture::seed(&replay).tracked());
    }

    #[test]
    fn a_resumed_session_starts_idle_whatever_its_log_left() {
        let replay = replay("a_resumed_session_starts_idle_whatever_its_log_left");
        let signals: Vec<BTreeSet<Signal>> = replay
            .yielded
            .iter()
            .map(|(o, _)| o.event.signals())
            .collect();
        // The killed process's wait is not told again for the one resuming.
        assert_eq!(
            signals,
            [
                Signal::Started,
                Signal::Prompted,
                Signal::Prompted,
                Signal::PermissionAsked,
                Signal::Ended,
                Signal::Started,
                Signal::Prompted
            ]
            .map(|signal| BTreeSet::from([signal]))
        );
        assert_eq!(phase(&replay), Phase::Working);
    }

    #[test]
    fn a_task_whose_start_is_beyond_the_seed_s_window_seeds_working() {
        let replay = replay("turn_ended.file");
        let log = replay
            .home
            .path()
            .join(".junie/sessions/session-261115-104243-j37r/events.jsonl");
        let line = serde_json::json!({
            "kind": "SessionA2uxEvent",
            "event": {
                "state": "IN_PROGRESS",
                "agentEvent": {
                    "kind": "TerminalBlockUpdatedEvent",
                    "stepId": "3e0adc81-026b-488e-a22a-2389704716ce",
                    "status": "IN_PROGRESS",
                    "output": "x".repeat(1 << 20)
                }
            },
            "taskId": "task-261115-104412-x9q2"
        });
        let mut file = fs::OpenOptions::new().append(true).open(&log).unwrap();
        for _ in 0..17 {
            std::io::Write::write_all(&mut file, format!("{line}\n").as_bytes()).unwrap();
        }
        let seeded = fixture::seed(&replay);
        let session = &seeded.sessions()[0];
        assert_eq!(session.phase, Phase::Working);
        assert_eq!(
            session.turn,
            Some(TurnKey("task-261115-104412-x9q2".to_owned()))
        );
    }

    #[test]
    fn a_log_left_partly_read_stays_behind_until_it_is_read_to_its_end() {
        let replay = replay("turn_ended.file");
        let home = replay.home.path();
        let log = home.join(".junie/sessions/session-261115-104243-j37r/events.jsonl");
        let mut source = replay.source();
        source.seed(&replay.kernel, &[]).unwrap();
        let line = format!(
            "{{\"kind\": \"SessionA2uxEvent\", \"output\": \"{}\"}}\n",
            "x".repeat(1 << 20)
        );
        let mut file = fs::OpenOptions::new().append(true).open(&log).unwrap();
        for _ in 0..9 {
            std::io::Write::write_all(&mut file, line.as_bytes()).unwrap();
        }
        source.changed(&replay.kernel, Some(&[log]));
        assert!(!source.behind().is_empty());
        source.changed(&replay.kernel, None);
        assert!(source.behind().is_empty());
    }

    #[test]
    fn a_seed_counts_what_a_log_holds_that_junie_was_not_seen_to_write() {
        let replay = replay("turn_ended.file");
        let log = replay
            .home
            .path()
            .join(".junie/sessions/session-261115-104243-j37r/events.jsonl");
        assert!(fixture::unread(&replay).is_empty());
        let lines = [
            r#"{"kind": "TaskPausedEvent", "timestampMs": 1787586140000}"#,
            r#"{"timestampMs": 1787586140001}"#,
            r#"{"kind": "SessionA2uxEvent", "event": {"state": "IN_PROGRESS", "agentEvent": {"kind": "PlanBlockUpdatedEvent"}}}"#,
            "not json",
            r#"{"kind": "SessionA2uxEvent", "event": {"state": "IN_PROGRESS", "agentEvent": {"kind": "PlanBlockUpdatedEvent"}}}"#,
        ];
        let mut file = fs::OpenOptions::new().append(true).open(&log).unwrap();
        std::io::Write::write_all(&mut file, (lines.join("\n") + "\n").as_bytes()).unwrap();
        let mut source = replay.source();
        let seed = source.seed(&replay.kernel, &[]).unwrap();
        assert!(seed.unread.is_empty());
        assert_eq!(
            source.strange().said(Harness::Junie).as_deref(),
            Some(
                "2 lines are not records it reads; records of kinds Junie was not seen to \
                 write: PlanBlockUpdatedEvent (2), TaskPausedEvent (1)"
            )
        );
        // What the next read finds is counted from then on.
        assert_eq!(source.strange().said(Harness::Junie), None);
        // What it did make sense of still seeds the session.
        assert_eq!(seed.observations.len(), 2);
    }

    #[test]
    fn a_file_that_cannot_be_read_leaves_nothing_behind() {
        fixture::a_read_that_fails_leaves_nothing_behind(
            &replay("turn_ended.file"),
            ".junie/sessions/session-261115-104243-j37r/events.jsonl",
        );
    }
}
