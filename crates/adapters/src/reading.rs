//! PDFs read for the reader, whole and bounded. Reading never writes to a PDF; the
//! reader's state beside it goes through the atomic settings store.
use lino_application::{
    ports::StorageError,
    reading::{MAX_PDF_BYTES, SCHEMA_VERSION},
};
use std::{
    fs,
    io::{self, Read},
    path::Path,
};

fn io(error: io::Error) -> StorageError {
    match error.kind() {
        io::ErrorKind::NotFound => StorageError::NotFound,
        io::ErrorKind::PermissionDenied => StorageError::Denied,
        _ => StorageError::Io(error.to_string()),
    }
}

/// Writes a new note with `start`, unless a file of that name is already there, which is
/// left exactly as it is. Never replaces anything.
pub fn create_note(path: &Path, start: &[u8]) -> io::Result<()> {
    use std::io::Write;
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
    {
        Ok(mut file) => file.write_all(start).and_then(|_| file.sync_all()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error),
    }
}

/// The PDF's bytes: a regular file no larger than [`MAX_PDF_BYTES`] that starts as a PDF
/// does (within its first KiB, where readers look).
pub fn read_pdf(path: &Path) -> Result<Vec<u8>, StorageError> {
    // A folder is not a PDF; Windows refuses to open one at all, as if access were denied.
    if !fs::metadata(path).map_err(io)?.is_file() {
        return Err(StorageError::UnsupportedFile);
    }
    let file = fs::File::open(path).map_err(io)?;
    let metadata = file.metadata().map_err(io)?;
    if !metadata.is_file() {
        return Err(StorageError::UnsupportedFile);
    }
    if metadata.len() > MAX_PDF_BYTES {
        return Err(StorageError::LimitExceeded);
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_PDF_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(io)?;
    if bytes.len() as u64 > MAX_PDF_BYTES {
        return Err(StorageError::LimitExceeded);
    }
    let head = &bytes[..bytes.len().min(1024)];
    if !head.windows(5).any(|window| window == b"%PDF-") {
        return Err(StorageError::UnsupportedFile);
    }
    Ok(bytes)
}

/// The schema version a side file declares, read without trusting the rest of it.
pub fn side_file_version(bytes: &[u8]) -> Option<u64> {
    let text = std::str::from_utf8(bytes).ok()?;
    let at = text.find("\"schema_version\"")?;
    let rest = text[at + "\"schema_version\"".len()..].trim_start();
    let digits: String = rest
        .strip_prefix(':')?
        .trim_start()
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    digits.parse().ok()
}

/// Whether this build understands a side file of that version.
pub fn understood(version: u64) -> bool {
    version == u64::from(SCHEMA_VERSION)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_bounded_pdf_files_are_read() {
        let folder = tempfile::tempdir().unwrap();
        let pdf = folder.path().join("a.pdf");
        fs::write(&pdf, b"%PDF-1.7\n%...\n%%EOF\n").unwrap();
        assert_eq!(read_pdf(&pdf).unwrap()[..5], *b"%PDF-");
        let text = folder.path().join("b.pdf");
        fs::write(&text, b"not a pdf").unwrap();
        assert_eq!(read_pdf(&text), Err(StorageError::UnsupportedFile));
        assert_eq!(read_pdf(folder.path()), Err(StorageError::UnsupportedFile));
        assert_eq!(
            read_pdf(&folder.path().join("missing.pdf")),
            Err(StorageError::NotFound)
        );
    }

    #[test]
    fn side_file_version_is_found_without_parsing_the_rest() {
        assert_eq!(
            side_file_version(br#"{ "schema_version" : 2, "future": [1"#),
            Some(2)
        );
        assert_eq!(side_file_version(b"garbage"), None);
        assert!(understood(1) && !understood(2));
    }
}
