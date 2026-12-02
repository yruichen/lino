//! Reads a LaTeX project's files for the project view: bounded text reads, with the size
//! and time that tell when a reading kept from before is out of date, and the `.tex`
//! files a folder holds.
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    time::SystemTime,
};

/// A source larger than this is a generated file, not one a person writes.
const MAX_SOURCE_BYTES: u64 = 8 * 1024 * 1024;

/// A file's size and modification time: a reading with the same stamp is still true.
pub type Stamp = (u64, Option<SystemTime>);

/// The stamp of a regular file; none for folders, missing files and links to nowhere.
pub fn stamp(path: &Path) -> Option<Stamp> {
    let metadata = fs::metadata(path)
        .ok()
        .filter(|metadata| metadata.is_file())?;
    Some((metadata.len(), metadata.modified().ok()))
}

/// A file's text, with invalid UTF-8 replaced; a file too large reads as empty.
pub fn read_text(path: &Path) -> Option<(Stamp, String)> {
    let stamp = stamp(path)?;
    if stamp.0 > MAX_SOURCE_BYTES {
        return Some((stamp, String::new()));
    }
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(MAX_SOURCE_BYTES)
        .read_to_end(&mut bytes)
        .ok()?;
    Some((stamp, String::from_utf8_lossy(&bytes).into_owned()))
}

/// The `.tex` files directly in a folder, by name; hidden files are left out.
pub fn tex_files(folder: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut found: Vec<PathBuf> = entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .map(|entry| entry.path())
        .filter(|path| {
            path.extension().is_some_and(|extension| extension == "tex")
                && !path
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with('.'))
        })
        .collect();
    found.sort();
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sources_read_with_their_stamp_and_folders_list_their_tex_files() {
        let folder = tempfile::tempdir().unwrap();
        fs::write(folder.path().join("b.tex"), "\\section{B}").unwrap();
        fs::write(folder.path().join("a.tex"), [0xff, b'x']).unwrap();
        fs::write(folder.path().join(".hidden.tex"), "").unwrap();
        fs::write(folder.path().join("notes.md"), "").unwrap();
        fs::create_dir(folder.path().join("dir.tex")).unwrap();
        let (stamp, text) = read_text(&folder.path().join("a.tex")).unwrap();
        assert_eq!(stamp.0, 2);
        assert_eq!(text, "\u{fffd}x");
        assert!(read_text(&folder.path().join("missing.tex")).is_none());
        assert!(stamp_of_folder_is_none(folder.path()));
        let names: Vec<_> = tex_files(folder.path())
            .iter()
            .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["a.tex", "b.tex"]);
    }

    fn stamp_of_folder_is_none(path: &Path) -> bool {
        stamp(path).is_none()
    }
}
