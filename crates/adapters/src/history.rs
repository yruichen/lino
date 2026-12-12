//! Version history: copies of a document as it was saved, kept in the app's data folder
//! so an earlier draft can be compared with or brought back. Each document has a folder
//! named by a hash of its path, holding that path and one file per version, named by the
//! time it was saved in milliseconds.

use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;

/// Saves closer together than this replace the newest version rather than adding one, so
/// autosave keeps one version for each stretch of writing instead of hundreds.
pub const COALESCE_MS: u64 = 10 * 60 * 1000;
/// The most versions kept for one document; the oldest go first.
pub const MAX_VERSIONS: usize = 100;
/// Larger documents are not copied.
pub const MAX_BYTES: usize = 4 * 1024 * 1024;

/// One saved version: when it was saved (milliseconds since 1970) and its size.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Version {
    pub saved: u64,
    pub bytes: u64,
}

pub struct FileHistory {
    root: PathBuf,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_millis() as u64)
        .unwrap_or_default()
}

impl FileHistory {
    pub fn open(root: &Path) -> std::io::Result<Self> {
        fs::create_dir_all(root)?;
        Ok(Self {
            root: root.to_path_buf(),
        })
    }

    /// The folder for `document`, and whether it belongs to that path (a hash collision,
    /// however unlikely, never shows one document's versions for another).
    fn folder(&self, document: &Path) -> (PathBuf, String) {
        let path = document.to_string_lossy().into_owned();
        let key = blake3::hash(path.as_bytes()).to_hex();
        (self.root.join(&key.as_str()[..32]), path)
    }

    fn owned_folder(&self, document: &Path) -> Option<PathBuf> {
        let (folder, path) = self.folder(document);
        (fs::read_to_string(folder.join("path.txt")).ok()? == path).then_some(folder)
    }

    /// The versions of `document`, newest first.
    pub fn versions(&self, document: &Path) -> Vec<Version> {
        let Some(folder) = self.owned_folder(document) else {
            return Vec::new();
        };
        let mut versions: Vec<Version> = fs::read_dir(&folder)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let saved = name.strip_suffix(".txt")?.parse::<u64>().ok()?;
                Some(Version {
                    saved,
                    bytes: entry.metadata().ok()?.len(),
                })
            })
            .collect();
        versions.sort_by_key(|version| std::cmp::Reverse(version.saved));
        versions
    }

    /// The text of the version of `document` saved at `saved`.
    pub fn read(&self, document: &Path, saved: u64) -> std::io::Result<String> {
        let folder = self
            .owned_folder(document)
            .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::NotFound))?;
        fs::read_to_string(folder.join(format!("{saved}.txt")))
    }

    /// Keeps `text` as the version of `document` saved now.
    pub fn record(&self, document: &Path, text: &str) -> std::io::Result<()> {
        self.record_at(document, text, now())
    }

    /// Keeps `text` as the version of `document` saved at `saved`: nothing when it matches
    /// the newest version, in place of the newest when that is under `COALESCE_MS` old.
    pub fn record_at(&self, document: &Path, text: &str, saved: u64) -> std::io::Result<()> {
        if text.len() > MAX_BYTES {
            return Ok(());
        }
        let (folder, path) = self.folder(document);
        match fs::read_to_string(folder.join("path.txt")) {
            Ok(owner) if owner == path => {}
            // Another path with the same hash keeps its folder.
            Ok(_) => return Ok(()),
            Err(_) => {
                fs::create_dir_all(&folder)?;
                fs::write(folder.join("path.txt"), &path)?;
            }
        }
        let versions = self.versions(document);
        if let Some(newest) = versions.first() {
            if fs::read_to_string(folder.join(format!("{}.txt", newest.saved)))
                .is_ok_and(|kept| kept == text)
            {
                return Ok(());
            }
        }
        let mut temp = NamedTempFile::new_in(&folder)?;
        temp.write_all(text.as_bytes())?;
        temp.as_file().sync_all()?;
        let saved = versions
            .first()
            .map_or(saved, |newest| saved.max(newest.saved + 1));
        temp.persist(folder.join(format!("{saved}.txt")))
            .map_err(|error| error.error)?;
        let replaced = versions
            .first()
            .filter(|newest| saved.saturating_sub(newest.saved) < COALESCE_MS);
        if let Some(newest) = replaced {
            let _ = fs::remove_file(folder.join(format!("{}.txt", newest.saved)));
        }
        let mut kept = versions.len() + 1 - usize::from(replaced.is_some());
        for old in versions.iter().rev() {
            if kept <= MAX_VERSIONS {
                break;
            }
            if replaced != Some(old) {
                let _ = fs::remove_file(folder.join(format!("{}.txt", old.saved)));
                kept -= 1;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_become_versions_spaced_out_and_capped() {
        let dir = tempfile::tempdir().unwrap();
        let history = FileHistory::open(&dir.path().join("History")).unwrap();
        let note = dir.path().join("Essay.md");
        assert!(history.versions(&note).is_empty());
        let minute = 60 * 1000;
        history.record_at(&note, "one", 1_000_000).unwrap();
        // The same text again keeps one version.
        history
            .record_at(&note, "one", 1_000_000 + 20 * minute)
            .unwrap();
        assert_eq!(history.versions(&note).len(), 1);
        // A save soon after replaces it; a later one adds a version.
        history
            .record_at(&note, "two", 1_000_000 + 3 * minute)
            .unwrap();
        let versions = history.versions(&note);
        assert_eq!(versions.len(), 1);
        assert_eq!(history.read(&note, versions[0].saved).unwrap(), "two");
        history
            .record_at(&note, "three", 1_000_000 + 30 * minute)
            .unwrap();
        let versions = history.versions(&note);
        assert_eq!(
            versions,
            vec![
                Version {
                    saved: 1_000_000 + 30 * minute,
                    bytes: 5
                },
                Version {
                    saved: 1_000_000 + 3 * minute,
                    bytes: 3
                },
            ]
        );
        // Another document has its own versions.
        assert!(history.versions(&dir.path().join("Other.md")).is_empty());
        assert!(history
            .read(&dir.path().join("Other.md"), versions[0].saved)
            .is_err());
        // At most MAX_VERSIONS are kept, the oldest dropped first.
        for step in 0..(MAX_VERSIONS as u64 + 5) {
            history
                .record_at(
                    &note,
                    &format!("draft {step}"),
                    10_000_000 + step * 11 * minute,
                )
                .unwrap();
        }
        let versions = history.versions(&note);
        assert_eq!(versions.len(), MAX_VERSIONS);
        assert_eq!(
            history.read(&note, versions[0].saved).unwrap(),
            format!("draft {}", MAX_VERSIONS + 4)
        );
        assert_eq!(
            history
                .read(&note, versions[MAX_VERSIONS - 1].saved)
                .unwrap(),
            "draft 5"
        );
        // A huge document isn't copied.
        let big = dir.path().join("Big.md");
        history.record(&big, &"x".repeat(MAX_BYTES + 1)).unwrap();
        assert!(history.versions(&big).is_empty());
    }

    #[test]
    fn a_clock_that_goes_back_never_overwrites_a_newer_version() {
        let dir = tempfile::tempdir().unwrap();
        let history = FileHistory::open(dir.path()).unwrap();
        let note = dir.path().join("Note.md");
        history.record_at(&note, "later", 5_000_000_000).unwrap();
        history.record_at(&note, "earlier clock", 1_000).unwrap();
        let versions = history.versions(&note);
        assert_eq!(
            versions.len(),
            1,
            "the newest is replaced, as for a quick save"
        );
        assert_eq!(
            history.read(&note, versions[0].saved).unwrap(),
            "earlier clock"
        );
        assert_eq!(versions[0].saved, 5_000_000_001);
    }
}
