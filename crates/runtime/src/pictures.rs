//! Pictures shown in a tab of their own (decision 0029): read whole and never written,
//! with the pictures beside them to step through.
use crate::{
    dispatch::{error, storage_error},
    external::DocumentWatch,
};
use lino_application::navigation::supported_picture_extension;
pub use lino_application::navigation::PICTURE_EXTENSIONS;
use lino_protocol::{ErrorCode, WireError};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

/// Larger files are left to the system's viewer.
const MAX_PICTURE_BYTES: u64 = 256 * 1024 * 1024;

/// Whether `path` opens as a picture.
pub fn viewable(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(supported_picture_extension)
}

/// The picture's bytes. Whether they make a picture is the page's to find out: it reads
/// more kinds than could be checked here.
pub fn read_picture(path: &Path) -> Result<Vec<u8>, WireError> {
    let failed = |cause: std::io::Error| error(ErrorCode::Io, &cause.to_string(), true);
    let meta = std::fs::metadata(path).map_err(failed)?;
    if !meta.is_file() {
        return Err(error(
            ErrorCode::UnsupportedFile,
            "This is not a file.",
            false,
        ));
    }
    if meta.len() > MAX_PICTURE_BYTES {
        return Err(error(
            ErrorCode::TooLarge,
            "This picture is larger than 256 MB and cannot be shown here.",
            false,
        ));
    }
    std::fs::read(path).map_err(failed)
}

/// The pictures in the folder `path` is in, itself among them, in the sidebar's name order.
pub fn pictures_beside(path: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = path
        .parent()
        .and_then(|folder| std::fs::read_dir(folder).ok())
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|entry| {
            viewable(entry)
                && !entry
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with('.'))
                && entry.is_file()
        })
        .collect();
    found.sort_by_cached_key(|entry| {
        let name = entry
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        (name.to_lowercase(), name)
    });
    found
}

/// Calls `changed` when the file at `path` is written, replaced or removed.
pub fn watch_picture(
    path: &Path,
    changed: Arc<dyn Fn() + Send + Sync>,
) -> Result<DocumentWatch, WireError> {
    DocumentWatch::new(path, changed).map_err(storage_error)
}
