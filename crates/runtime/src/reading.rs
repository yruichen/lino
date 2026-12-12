//! PDFs opened for reading, and the reader's place and bookmarks in a hidden file beside
//! each PDF (decision 0021). The PDF is only ever read. A side file this build cannot
//! read, such as one from a newer Lino, is reported and never written over.
use crate::{
    dispatch::{error, storage_error},
    DocumentRuntime,
};
use lino_adapters::{reading as files, settings::FileSettings};
use lino_application::{
    notes,
    reading::{self as rules, Bookmark, Highlight, Position, Rect},
};
use lino_protocol::{
    ErrorCode, ReadingBookmark, ReadingHighlight, ReadingPosition, ReadingRect, ReadingState,
    ReadingStatus, WireError,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Whether `path` opens for reading rather than editing.
pub fn readable(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(rules::readable_extension)
}

/// The PDF's bytes for the reader.
pub fn read_pdf(path: &Path) -> Result<Vec<u8>, WireError> {
    files::read_pdf(path).map_err(|failure| match failure {
        lino_application::ports::StorageError::UnsupportedFile => error(
            ErrorCode::UnsupportedFile,
            "This file is not a PDF that can be read.",
            false,
        ),
        lino_application::ports::StorageError::LimitExceeded => error(
            ErrorCode::TooLarge,
            "This PDF is larger than 512 MB and cannot be opened for reading.",
            false,
        ),
        other => storage_error(other),
    })
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SideFile {
    schema_version: u32,
    #[serde(default)]
    position: Option<ReadingPosition>,
    #[serde(default)]
    bookmarks: Vec<ReadingBookmark>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    highlights: Vec<ReadingHighlight>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    status: Option<ReadingStatus>,
}

fn status_model(status: ReadingStatus) -> rules::ReadingStatus {
    match status {
        ReadingStatus::ToRead => rules::ReadingStatus::ToRead,
        ReadingStatus::Finished => rules::ReadingStatus::Finished,
    }
}
fn status_wire(status: rules::ReadingStatus) -> ReadingStatus {
    match status {
        rules::ReadingStatus::ToRead => ReadingStatus::ToRead,
        rules::ReadingStatus::Finished => ReadingStatus::Finished,
    }
}

fn model(state: ReadingState) -> rules::ReadingState {
    rules::ReadingState {
        position: state.position.map(|position| Position {
            page: position.page,
            fraction: position.fraction,
        }),
        bookmarks: state
            .bookmarks
            .into_iter()
            .map(|bookmark| Bookmark {
                page: bookmark.page,
                label: bookmark.label,
            })
            .collect(),
        highlights: state
            .highlights
            .into_iter()
            .map(|highlight| Highlight {
                id: highlight.id,
                page: highlight.page,
                rects: highlight
                    .rects
                    .into_iter()
                    .map(|rect| Rect {
                        x: rect.x,
                        y: rect.y,
                        width: rect.width,
                        height: rect.height,
                    })
                    .collect(),
                text: highlight.text,
                comment: highlight.comment,
            })
            .collect(),
        status: state.status.map(status_model),
    }
}

fn wire(state: rules::ReadingState) -> ReadingState {
    ReadingState {
        position: state.position.map(|position| ReadingPosition {
            page: position.page,
            fraction: position.fraction,
        }),
        bookmarks: state
            .bookmarks
            .into_iter()
            .map(|bookmark| ReadingBookmark {
                page: bookmark.page,
                label: bookmark.label,
            })
            .collect(),
        highlights: state
            .highlights
            .into_iter()
            .map(|highlight| ReadingHighlight {
                id: highlight.id,
                page: highlight.page,
                rects: highlight
                    .rects
                    .into_iter()
                    .map(|rect| ReadingRect {
                        x: rect.x,
                        y: rect.y,
                        width: rect.width,
                        height: rect.height,
                    })
                    .collect(),
                text: highlight.text,
                comment: highlight.comment,
            })
            .collect(),
        status: state.status.map(status_wire),
    }
}

fn parse(bytes: &[u8]) -> Result<rules::ReadingState, String> {
    let version = files::side_file_version(bytes)
        .ok_or_else(|| "The reading notes beside this PDF cannot be read.".to_owned())?;
    if !files::understood(version) {
        return Err("The reading notes beside this PDF were made by a newer Lino.".into());
    }
    let saved: SideFile = serde_json::from_slice(bytes)
        .map_err(|_| "The reading notes beside this PDF cannot be read.".to_owned())?;
    let state = model(ReadingState {
        position: saved.position,
        bookmarks: saved.bookmarks,
        highlights: saved.highlights,
        status: saved.status,
    })
    .normalized();
    state.validate()?;
    Ok(state)
}

fn store(pdf: &Path) -> Result<FileSettings, WireError> {
    rules::side_file(pdf)
        .map(|path| FileSettings::new(&path))
        .ok_or_else(|| {
            error(
                ErrorCode::UnsupportedFile,
                "This PDF has no usable name.",
                false,
            )
        })
}

/// The reader's state for `pdf`, blank when there is none, and why it could not be read
/// when the file beside the PDF is unreadable; that file is then left untouched.
pub fn load_reading_state(pdf: &Path) -> (ReadingState, Option<String>) {
    let loaded = store(pdf).and_then(|store| {
        store
            .load()
            .map_err(|failure| error(ErrorCode::Io, &failure.to_string(), true))
    });
    match loaded {
        Ok(None) => (ReadingState::default(), None),
        Ok(Some(bytes)) => match parse(&bytes) {
            Ok(state) => (wire(state), None),
            Err(problem) => (ReadingState::default(), Some(problem)),
        },
        Err(failure) => (ReadingState::default(), Some(failure.message)),
    }
}

/// Keeps the reader's state beside `pdf`. A blank state creates no file; an existing file
/// this build cannot read is never replaced.
pub fn save_reading_state(pdf: &Path, state: ReadingState) -> Result<(), WireError> {
    let state = model(state).normalized();
    state
        .validate()
        .map_err(|message| error(ErrorCode::InvalidMessage, &message, false))?;
    let store = store(pdf)?;
    let io = |failure: std::io::Error| error(ErrorCode::Io, &failure.to_string(), true);
    match store.load().map_err(io)? {
        None if state.is_blank() => return Ok(()),
        Some(bytes) => {
            if let Err(problem) = parse(&bytes) {
                return Err(error(ErrorCode::UnsupportedFile, &problem, false));
            }
        }
        None => {}
    }
    let state = wire(state);
    let bytes = serde_json::to_vec_pretty(&SideFile {
        schema_version: rules::SCHEMA_VERSION,
        position: state.position,
        bookmarks: state.bookmarks,
        highlights: state.highlights,
        status: state.status,
    })
    .map_err(|failure| error(ErrorCode::Internal, &failure.to_string(), false))?;
    store.save(&bytes).map_err(io)?;
    Ok(())
}

/// Puts `pdf` on the reading list, marks it finished, or takes it off the list (None),
/// keeping its place, bookmarks and highlights. A side file this build cannot read is
/// left untouched.
pub fn set_reading_status(pdf: &Path, status: Option<ReadingStatus>) -> Result<(), WireError> {
    let (mut state, problem) = load_reading_state(pdf);
    if let Some(problem) = problem {
        return Err(error(ErrorCode::UnsupportedFile, &problem, false));
    }
    state.status = status;
    save_reading_state(pdf, state)
}

/// The paper's note beside `pdf`.
pub fn note_file(pdf: &Path) -> Option<PathBuf> {
    notes::note_file(pdf)
}

pub use notes::{linked_page, quote};

/// The note for `pdf`, made with the paper's name and a link to the PDF when there is
/// none yet. An existing file is used as it is.
pub fn ensure_note(pdf: &Path) -> Result<PathBuf, WireError> {
    let note = note_file(pdf).ok_or_else(|| {
        error(
            ErrorCode::UnsupportedFile,
            "This PDF has no usable name.",
            false,
        )
    })?;
    let name = pdf
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    files::create_note(&note, notes::note_start(&name).as_bytes())
        .map_err(|failure| error(ErrorCode::Io, &failure.to_string(), true))?;
    Ok(note)
}

impl DocumentRuntime {
    /// Adds a block to the end of a note no document has open, as its own paragraph, with
    /// the version-checked atomic replacement a save uses. An open note is changed through
    /// its editor instead, so the quote joins its undo history and unsaved state.
    pub fn append_to_note(&self, note: &Path, block: &str) -> Result<(), WireError> {
        self.append_to_closed_file(note, |existing| {
            format!("{}{block}", notes::separator(existing))
        })
    }
}

/// What is kept beside `pdf`, for a list of papers.
pub(crate) struct ReadingSummary {
    /// The page reading stopped at.
    pub page: Option<u32>,
    pub bookmarks: u32,
    pub highlights: u32,
    /// When that last changed, in seconds since 1970.
    pub read: Option<u64>,
    pub status: Option<ReadingStatus>,
}

/// What is kept beside `pdf`; None when nothing is kept or it cannot be read.
pub(crate) fn reading_summary(pdf: &Path) -> Option<ReadingSummary> {
    let side = rules::side_file(pdf)?;
    let modified = std::fs::metadata(&side)
        .ok()?
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|time| time.as_secs());
    let state = parse(&FileSettings::new(&side).load().ok()??).ok()?;
    Some(ReadingSummary {
        page: state.position.map(|position| position.page),
        bookmarks: state.bookmarks.len() as u32,
        highlights: state.highlights.len() as u32,
        read: modified,
        status: state.status.map(status_wire),
    })
}
