//! My Library's file for the hosts: creating one, naming a manager that rewrites it, and
//! copying a cited entry into a paper's own `.bib`. The chosen path itself is kept in
//! preferences.
use crate::{
    dispatch::{document_error, error, number, storage_error},
    DocumentRuntime,
};
pub use lino_application::library::{adopt, Adoption, LibraryKeeper};
use lino_application::ports::StoragePort;
use lino_document::SessionId;
use lino_protocol::{ErrorCode, WireError};
use std::path::{Path, PathBuf};

/// Creates an empty library, or adopts the file already at `path` unchanged.
pub fn create(path: &Path) -> Result<(), WireError> {
    lino_adapters::library::create(path)
        .map_err(|failure| error(ErrorCode::Io, &failure.to_string(), true))
}

/// The reference manager known to rewrite this file, whose next export replaces edits
/// made in Lino.
pub fn keeper(path: &Path) -> Option<LibraryKeeper> {
    lino_adapters::library::keeper(path)
}

impl DocumentRuntime {
    /// My Library's file, when one is set and still there.
    pub fn library_file(&self) -> Option<PathBuf> {
        let path = self.preferences().ok()?.values.library_path;
        (!path.is_empty())
            .then(|| Path::new(&path).canonicalize().ok())
            .flatten()
            .filter(|path| path.is_file())
    }

    /// A `.bib`'s text now: an open document's, with its unsaved edits, else the file's.
    pub fn bibliography_text(&self, path: &Path) -> Result<String, WireError> {
        if let Some(session) = self.file_session(path)? {
            let info = self
                .lock()?
                .info(SessionId(number(&session)?))
                .map_err(document_error)?;
            return Ok(info.snapshot.text().to_owned());
        }
        lino_adapters::project_files::read_text(path)
            .map(|(_, text)| text)
            .ok_or_else(|| {
                error(
                    ErrorCode::NotFound,
                    "The bibliography could not be read",
                    false,
                )
            })
    }

    /// Adds `text` to the end of a `.bib` that no document has open, with the same
    /// version-checked atomic replacement a save uses. An open `.bib` is changed through
    /// its editor instead, so the change joins its undo history and unsaved state.
    pub fn append_to_bibliography(&self, path: &Path, text: &str) -> Result<(), WireError> {
        let _gate = self
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        let (file, _) = self.resources.register(path).map_err(storage_error)?;
        let result = (|| {
            if self.lock()?.file_session(file).is_some() {
                return Err(error(
                    ErrorCode::InvalidMessage,
                    "The bibliography is open; change it in its editor",
                    false,
                ));
            }
            let loaded = self.resources.load(file).map_err(storage_error)?;
            let mut bytes = Vec::with_capacity(loaded.text.len() + text.len() + 3);
            if loaded.format.utf8_bom {
                bytes.extend_from_slice(&[0xef, 0xbb, 0xbf]);
            }
            bytes.extend_from_slice(loaded.text.as_bytes());
            bytes.extend_from_slice(text.as_bytes());
            self.resources
                .commit_bytes(file, Some(loaded.version), &bytes)
                .map(|_| ())
                .map_err(storage_error)
        })();
        self.release_unused_in_gate(Some(file));
        result
    }
}
