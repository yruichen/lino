//! The literature library's own files: each PDF copied in a folder of its own, together
//! with what is kept beside it, so a copy never meets another of the same name.
use lino_application::{
    notes::note_file,
    ports::StorageError,
    reading::{side_file, MAX_PDF_BYTES},
};
use std::{
    fs,
    io::{self, BufReader, Read},
    path::{Path, PathBuf},
};

fn failed(error: io::Error) -> StorageError {
    match error.kind() {
        io::ErrorKind::NotFound => StorageError::NotFound,
        io::ErrorKind::PermissionDenied => StorageError::Denied,
        _ => StorageError::Io(error.to_string()),
    }
}

/// Whether `path` starts as a PDF does and is one the reader opens.
fn check(path: &Path) -> Result<(), StorageError> {
    let about = fs::metadata(path).map_err(failed)?;
    if !about.is_file() {
        return Err(StorageError::UnsupportedFile);
    }
    if about.len() > MAX_PDF_BYTES {
        return Err(StorageError::LimitExceeded);
    }
    let mut head = Vec::new();
    fs::File::open(path)
        .map_err(failed)?
        .take(1024)
        .read_to_end(&mut head)
        .map_err(failed)?;
    head.windows(5)
        .any(|window| window == b"%PDF-")
        .then_some(())
        .ok_or(StorageError::UnsupportedFile)
}

/// Copies `pdf`, with its reading state and its note if it has them, into a new folder in
/// `papers` named after it. The original is only read. Gives the copy.
pub fn copy_pdf(pdf: &Path, papers: &Path) -> Result<PathBuf, StorageError> {
    check(pdf)?;
    let name = pdf.file_name().ok_or(StorageError::UnsupportedFile)?;
    let stem = pdf
        .file_stem()
        .map(|stem| stem.to_string_lossy().trim_matches(['.', ' ']).to_owned())
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| "paper".into());
    fs::create_dir_all(papers).map_err(failed)?;
    let mut count = 1u32;
    let folder = loop {
        let folder = papers.join(match count {
            1 => stem.clone(),
            count => format!("{stem} {count}"),
        });
        match fs::create_dir(&folder) {
            Ok(()) => break folder,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => count += 1,
            Err(error) => return Err(failed(error)),
        }
    };
    let copy = folder.join(name);
    let copied = fs::copy(pdf, &copy).and_then(|_| {
        for beside in [side_file, note_file] {
            if let (Some(from), Some(to)) = (beside(pdf), beside(&copy)) {
                if from.is_file() {
                    fs::copy(from, to)?;
                }
            }
        }
        Ok(())
    });
    if let Err(error) = copied {
        // Only what was just made here.
        let _ = fs::remove_dir_all(&folder);
        return Err(failed(error));
    }
    Ok(copy)
}

/// Whether two files hold the same bytes; false when either cannot be read.
pub fn same_contents(one: &Path, other: &Path) -> bool {
    let compare = || -> io::Result<bool> {
        if fs::metadata(one)?.len() != fs::metadata(other)?.len() {
            return Ok(false);
        }
        let mut one = BufReader::with_capacity(1 << 16, fs::File::open(one)?);
        let mut other = BufReader::with_capacity(1 << 16, fs::File::open(other)?);
        let (mut a, mut b) = (vec![0; 1 << 16], vec![0; 1 << 16]);
        loop {
            let read = one.read(&mut a)?;
            if read == 0 {
                return Ok(true);
            }
            other.read_exact(&mut b[..read])?;
            if a[..read] != b[..read] {
                return Ok(false);
            }
        }
    };
    compare().unwrap_or(false)
}
