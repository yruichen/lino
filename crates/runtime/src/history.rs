//! Version history for saved documents: a copy is kept each time a document is saved
//! (see `lino_adapters::history`), and the editor can list and read them back.
use crate::{dispatch::error, DocumentRuntime};
use lino_adapters::history::FileHistory;
use lino_protocol::{ErrorCode, WireError};
use serde::Serialize;
use std::path::{Path, PathBuf};

pub use lino_adapters::history::MAX_VERSIONS;

/// A version as the editor lists it.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct VersionEntry {
    /// When it was saved, in milliseconds since 1970; also the version's id.
    pub saved: u64,
    pub bytes: u64,
}

impl DocumentRuntime {
    /// Keeps versions under `path`, in the app's data folder.
    pub fn configure_history(&self, path: &Path) -> Result<(), WireError> {
        let history = FileHistory::open(path)
            .map_err(|failure| error(ErrorCode::Internal, &failure.to_string(), false))?;
        if let Ok(mut slot) = self.history.lock() {
            *slot = Some(history);
        }
        Ok(())
    }

    /// Keeps `text` as a version of the file at `path`; a failure never fails the save.
    pub(crate) fn record_version(&self, path: &Path, text: &str) {
        if let Ok(slot) = self.history.lock() {
            if let Some(history) = slot.as_ref() {
                let _ = history.record(path, text);
            }
        }
    }

    fn history_path(&self, session_id: &str) -> Result<PathBuf, WireError> {
        self.document_path(session_id)?
            .map(PathBuf::from)
            .ok_or_else(|| error(ErrorCode::NotSaved, "This document isn't saved yet.", false))
    }

    /// The saved versions of a session's file, newest first; none for an unsaved document.
    pub fn versions(&self, session_id: &str) -> Result<Vec<VersionEntry>, WireError> {
        let Some(path) = self.document_path(session_id)?.map(PathBuf::from) else {
            return Ok(Vec::new());
        };
        let slot = self
            .history
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "History poisoned", false))?;
        Ok(slot
            .as_ref()
            .map(|history| history.versions(&path))
            .unwrap_or_default()
            .into_iter()
            .map(|version| VersionEntry {
                saved: version.saved,
                bytes: version.bytes,
            })
            .collect())
    }

    /// The text of one saved version of a session's file.
    pub fn read_version(&self, session_id: &str, saved: u64) -> Result<String, WireError> {
        let path = self.history_path(session_id)?;
        let slot = self
            .history
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "History poisoned", false))?;
        slot.as_ref()
            .ok_or_else(|| error(ErrorCode::NotFound, "No version history is kept.", false))?
            .read(&path, saved)
            .map_err(|_| {
                error(
                    ErrorCode::NotFound,
                    "This version is no longer kept.",
                    false,
                )
            })
    }
}
