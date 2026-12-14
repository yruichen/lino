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
use lino_protocol::{EntryLookup, ErrorCode, LookupFailure, WireError};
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

    /// Names `engine`, such as "uplatex", in the `% !TEX program` line of a main file no
    /// document has open, so the project compiles with it wherever it is opened.
    pub fn set_latex_program(&self, path: &Path, engine: &str) -> Result<(), WireError> {
        use lino_application::compile::CompileProfile;
        let Some(profile) = CompileProfile::from_engine(engine) else {
            return Err(error(
                ErrorCode::InvalidMessage,
                "Unsupported LaTeX engine",
                false,
            ));
        };
        self.rewrite_closed_file(path, |text| {
            CompileProfile::with_program(text, profile.engine())
        })
    }

    /// Adds `text` to the end of a `.bib` that no document has open, with the same
    /// version-checked atomic replacement a save uses. An open `.bib` is changed through
    /// its editor instead, so the change joins its undo history and unsaved state.
    pub fn append_to_bibliography(&self, path: &Path, text: &str) -> Result<(), WireError> {
        self.append_to_closed_file(path, |_| text.to_owned())
    }

    /// Adds what `addition` makes of the current text to the end of a file no document
    /// has open.
    pub(crate) fn append_to_closed_file(
        &self,
        path: &Path,
        addition: impl FnOnce(&str) -> String,
    ) -> Result<(), WireError> {
        self.rewrite_closed_file(path, |text| format!("{text}{}", addition(text)))
    }

    /// Replaces the text of a file no document has open with what `change` makes of it,
    /// keeping its byte order mark, with a save's version-checked atomic replacement.
    pub(crate) fn rewrite_closed_file(
        &self,
        path: &Path,
        change: impl FnOnce(&str) -> String,
    ) -> Result<(), WireError> {
        let _gate = self
            .file_gate
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "File gate poisoned", false))?;
        let (file, _) = self.resources.register(path).map_err(storage_error)?;
        let result = (|| {
            if self.lock()?.file_session(file).is_some() {
                return Err(error(
                    ErrorCode::InvalidMessage,
                    "The file is open; change it in its editor",
                    false,
                ));
            }
            let loaded = self.resources.load(file).map_err(storage_error)?;
            let text = change(&loaded.text);
            let mut bytes = Vec::with_capacity(text.len() + 3);
            if loaded.format.utf8_bom {
                bytes.extend_from_slice(&[0xef, 0xbb, 0xbf]);
            }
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

/// Looks up a DOI or arXiv identifier and gives its entry tidied for a library. It goes
/// online, so the host calls it off the window thread and only when the user asks.
pub fn look_up(input: &str) -> EntryLookup {
    use lino_adapters::doi::{bibtex, FetchError};
    use lino_application::{lookup, projects::bib_entries};
    let failed = |reason| EntryLookup::Failed { reason };
    let Some(identifier) = lookup::identify(input) else {
        return failed(LookupFailure::NotAnIdentifier);
    };
    let sent = match bibtex(&identifier.doi()) {
        Ok(sent) => sent,
        Err(FetchError::NotFound) => return failed(LookupFailure::NotFound),
        Err(FetchError::Unreachable) => return failed(LookupFailure::Unreachable),
        Err(FetchError::Unreadable) => return failed(LookupFailure::Unreadable),
    };
    let Some(entry) = lookup::tidy(&sent, &identifier) else {
        return failed(LookupFailure::Unreadable);
    };
    let shown = bib_entries(&entry.text).into_iter().next();
    EntryLookup::Found {
        key: entry.key,
        doi: entry.doi,
        title: shown.as_ref().and_then(|shown| shown.title.clone()),
        author: shown.as_ref().and_then(|shown| shown.author.clone()),
        year: shown.and_then(|shown| shown.year),
        text: entry.text,
    }
}
