//! What opens at launch: the files given, else the windows open at the last quit, else
//! the welcome page; and the note of open files that the next launch reads.
use crate::host::{Host, Initial, Placement};
use serde_json::{json, Value};
use std::path::PathBuf;

/// The data folder's note of the files open at the last quit.
const OPEN_FILES: &str = "open-files.json";

impl Host {
    /// With "reopen documents" on, notes the saved files open in each window, in tab order,
    /// so the next launch without files opens them again. The focused window goes last so
    /// it reopens in front. Unsaved documents are left to draft recovery.
    pub fn remember_open_files(&self) {
        if !self.preferences.values.reopen_documents {
            return;
        }
        let focused = self
            .active
            .and_then(|id| self.tabs.get(&id))
            .map(|tab| tab.frame);
        let mut frames: Vec<_> = self.frames.iter().collect();
        frames.sort_by_key(|(id, _)| Some(**id) == focused);
        let windows: Vec<Vec<String>> = frames
            .into_iter()
            .map(|(_, frame)| {
                frame
                    .tabs
                    .iter()
                    .filter_map(|id| self.tabs.get(id))
                    .filter_map(|tab| {
                        match (
                            tab.reading.as_ref().or(tab.picture.as_ref()),
                            &tab.document.session,
                        ) {
                            (Some(file), _) => Some(file.to_string_lossy().into_owned()),
                            (None, Some(session)) => {
                                self.runtime.document_path(session).ok().flatten()
                            }
                            (None, None) => None,
                        }
                    })
                    .collect::<Vec<_>>()
            })
            .filter(|files| !files.is_empty())
            .collect();
        let bytes = serde_json::to_vec_pretty(&json!({ "windows": windows })).unwrap_or_default();
        if let Err(error) = std::fs::write(self.data.join(OPEN_FILES), bytes) {
            eprintln!("open files: {error}");
        }
    }
    /// The windows of files noted at the last quit, keeping only files that still exist,
    /// when reopening is on.
    fn last_open_windows(&self) -> Vec<Vec<PathBuf>> {
        if !self.preferences.values.reopen_documents {
            return vec![];
        }
        let Ok(bytes) = std::fs::read(self.data.join(OPEN_FILES)) else {
            return vec![];
        };
        let saved: Value = serde_json::from_slice(&bytes).unwrap_or_default();
        saved["windows"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|window| {
                window
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(PathBuf::from)
                    .filter(|path| path.is_file())
                    .collect::<Vec<_>>()
            })
            .filter(|files| !files.is_empty())
            .collect()
    }

    // MARK: Launch

    /// Lino has finished launching, so every file that asked to open has arrived: files
    /// from the command line or Finder open first. Without them, the windows open at the
    /// last quit come back when that is on, and a new document otherwise. Drafts kept
    /// from a session that did not end normally are offered either way.
    pub fn launch(&mut self, files: Vec<PathBuf>) {
        self.launched = true;
        let automated = self.options.verifying || self.options.snapshot.is_some();
        let requested = !files.is_empty() || !self.pending.is_empty();
        for file in files {
            self.open_at_launch(new_file(file));
        }
        if !automated {
            if !requested {
                for window in self.last_open_windows() {
                    for (index, file) in window.into_iter().enumerate() {
                        let placement = if index == 0 {
                            Placement::Window
                        } else {
                            Placement::Background
                        };
                        self.pending.push((placement, Initial::Open(file)));
                    }
                }
            }
            // Restored drafts join the window in front, after its files.
            self.offer_drafts();
        }
        if self.pending.is_empty() {
            self.pending.push((Placement::Tab, self.empty_start()));
        }
        self.check_for_updates_if_due();
    }
    /// What a window with nothing to open starts with, as chosen in Settings: the welcome
    /// page or a blank note.
    pub fn empty_start(&self) -> Initial {
        match self.preferences.values.start_with.as_str() {
            "blank" => Initial::New,
            _ => Initial::Welcome,
        }
    }
    /// A file to open while launching: the first opens in front and later ones keep their
    /// order behind it; a file asked for twice opens once.
    pub fn open_at_launch(&mut self, path: PathBuf) {
        let key = path.canonicalize().unwrap_or_else(|_| path.clone());
        let seen = self.pending.iter().any(|(_, initial)| match initial {
            Initial::Open(other) => other.canonicalize().unwrap_or_else(|_| other.clone()) == key,
            _ => false,
        });
        if seen {
            return;
        }
        let placement = if self.pending.is_empty() {
            Placement::Tab
        } else {
            Placement::Background
        };
        self.pending.push((placement, Initial::Open(path)));
    }
}

/// A file named on the command line that does not exist yet is one the writer means to
/// start, as `lino draft.md` does in a terminal: it is made empty, in a folder that exists,
/// so it opens under its own name rather than as an untitled document. Anything else is
/// passed on as given, and opening it reports why it cannot open.
fn new_file(path: PathBuf) -> PathBuf {
    let folder = match path.parent() {
        Some(parent) if parent.as_os_str().is_empty() => std::path::Path::new("."),
        Some(parent) => parent,
        None => return path,
    };
    if path.exists() || !folder.is_dir() || !lino_runtime::DocumentRuntime::edits(&path) {
        return path;
    }
    if let Err(error) = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        eprintln!("new file {}: {error}", path.display());
    }
    path
}
