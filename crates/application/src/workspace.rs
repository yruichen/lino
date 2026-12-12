//! Workspace queries operate on granted roots and relative paths, never UI state.
use crate::ports::StorageError;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

#[derive(Clone, Debug)]
pub struct Entry {
    pub path: String,
    pub name: String,
    pub directory: bool,
    pub bytes: u64,
    pub modified: u64,
}
#[derive(Clone, Debug)]
pub struct Listing {
    pub entries: Vec<Entry>,
    pub truncated: bool,
}
#[derive(Clone, Debug)]
pub struct Hit {
    pub path: String,
    pub line: u64,
    pub preview: String,
}
#[derive(Clone, Debug)]
pub struct SearchResult {
    pub hits: Vec<Hit>,
    pub truncated: bool,
    pub skipped: u64,
    pub cancelled: bool,
}
#[derive(Clone, Debug)]
pub enum Mutation {
    NewFile,
    NewDirectory,
    Copy,
    Move,
}
#[derive(Clone, Debug)]
pub struct SearchOptions {
    pub text: String,
    pub content: bool,
    pub case_sensitive: bool,
    pub regex: bool,
    pub whole_word: bool,
    pub include_hidden: bool,
}

pub trait WorkspacePort: Send + Sync {
    fn list(&self, path: &str, include_hidden: bool) -> Result<Listing, StorageError>;
    fn read(&self, path: &str) -> Result<String, StorageError>;
    /// Return a cheap identity used to reject hits produced from a changed file.
    fn fingerprint(&self, path: &str) -> Result<(u64, u32, u64), StorageError>;
    fn mutate(&self, operation: Mutation, source: &str, target: &str) -> Result<(), StorageError>;
}
pub trait SearchMatcher: Send + Sync {
    fn matches(&self, text: &str) -> bool;
}

/// Files a note link can name: Markdown, but not plain text.
pub const NOTE_EXTENSIONS: &[&str] = &["md", "markdown", "mdown", "mkd"];

/// A note link's name without a Markdown extension it already ends with.
pub fn note_stem(name: &str) -> &str {
    let name = name.trim();
    NOTE_EXTENSIONS
        .iter()
        .find_map(|extension| {
            let at = name.len().checked_sub(extension.len() + 1)?;
            let ending = name.get(at..)?;
            (at > 0 && ending.eq_ignore_ascii_case(&format!(".{extension}"))).then(|| &name[..at])
        })
        .unwrap_or(name)
}

/// A note link's name as `find_note` compares it: lower case, `/` between folders, with
/// no extension, no leading `./` or `/`, and no `..`. None when nothing is left.
pub fn note_key(name: &str) -> Option<String> {
    let mut key = name.trim().replace('\\', "/").to_lowercase();
    for extension in NOTE_EXTENSIONS {
        if let Some(stem) = key.strip_suffix(&format!(".{extension}")) {
            key = stem.to_owned();
            break;
        }
    }
    let parts: Vec<&str> = key
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect();
    if parts.is_empty() || parts.contains(&"..") || key.contains('\0') {
        return None;
    }
    Some(parts.join("/"))
}

/// The most notes a note link's suggestions offer.
pub const MAX_NOTES: usize = 5_000;

/// The most PDFs a folder's paper list holds.
pub const MAX_PAPERS: usize = 10_000;

pub struct Workspace {
    port: Arc<dyn WorkspacePort>,
}
impl Workspace {
    pub fn new(port: Arc<dyn WorkspacePort>) -> Self {
        Self { port }
    }
    pub fn list(&self, path: &str, hidden: bool) -> Result<Listing, StorageError> {
        self.port.list(path, hidden)
    }
    pub fn mutate(
        &self,
        operation: Mutation,
        source: &str,
        target: &str,
    ) -> Result<(), StorageError> {
        self.port.mutate(operation, source, target)
    }
    /// The PDFs under the root, hidden folders left out, in listing order: at most
    /// `MAX_PAPERS`, from at most 50 000 entries and 64 levels down. True when more
    /// were left out, or a folder could not be read.
    pub fn pdfs(&self, cancelled: &AtomicBool) -> Result<(Vec<Entry>, bool), StorageError> {
        let mut found = Vec::new();
        let mut truncated = false;
        let mut pending = vec![(String::new(), 0)];
        let mut visited = 0usize;
        while let Some((directory, depth)) = pending.pop() {
            if cancelled.load(Ordering::Relaxed) {
                return Ok((found, true));
            }
            let listing = match self.port.list(&directory, false) {
                Ok(listing) => listing,
                Err(_) if !directory.is_empty() => {
                    truncated = true;
                    continue;
                }
                Err(error) => return Err(error),
            };
            truncated |= listing.truncated;
            for entry in listing.entries {
                visited += 1;
                if visited > 50_000 || found.len() >= MAX_PAPERS {
                    return Ok((found, true));
                }
                if entry.directory {
                    if depth < 64 {
                        pending.push((entry.path, depth + 1));
                    } else {
                        truncated = true;
                    }
                } else if std::path::Path::new(&entry.name)
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .is_some_and(crate::reading::readable_extension)
                {
                    found.push(entry);
                }
            }
        }
        Ok((found, truncated))
    }
    /// Calls `visit` with each Markdown note under the root, as a path from the root, and
    /// its depth. Hidden folders are left out, and the walk stops after 50 000 entries or
    /// 64 levels, or when `visit` returns false. True when notes may have been left out.
    fn each_note(
        &self,
        cancelled: &AtomicBool,
        mut visit: impl FnMut(String, usize) -> bool,
    ) -> Result<bool, StorageError> {
        let mut pending = vec![(String::new(), 0usize)];
        let mut visited = 0usize;
        let mut truncated = false;
        while let Some((directory, depth)) = pending.pop() {
            if cancelled.load(Ordering::Relaxed) {
                return Ok(true);
            }
            let listing = match self.port.list(&directory, false) {
                Ok(listing) => listing,
                Err(_) if !directory.is_empty() => {
                    truncated = true;
                    continue;
                }
                Err(error) => return Err(error),
            };
            truncated |= listing.truncated;
            for entry in listing.entries {
                visited += 1;
                if visited > 50_000 {
                    return Ok(true);
                }
                if entry.directory {
                    if depth < 64 {
                        pending.push((entry.path, depth + 1));
                    } else {
                        truncated = true;
                    }
                    continue;
                }
                let markdown = std::path::Path::new(&entry.path)
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .is_some_and(|extension| {
                        NOTE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
                    });
                if markdown && !visit(entry.path, depth) {
                    return Ok(true);
                }
            }
        }
        Ok(truncated)
    }
    /// The Markdown note a note link such as `[[Plan]]` names, as a path from the root.
    /// `name` is a file name without its extension, or a path from the root such as
    /// `Projects/Plan`; case is ignored. The match nearest the root wins, then the first
    /// by path, so the answer doesn't depend on listing order.
    pub fn find_note(
        &self,
        name: &str,
        cancelled: &AtomicBool,
    ) -> Result<Option<String>, StorageError> {
        let Some(wanted) = note_key(name) else {
            return Ok(None);
        };
        let suffix = format!("/{wanted}");
        let mut best: Option<(usize, String)> = None;
        self.each_note(cancelled, |path, depth| {
            let stem = note_stem(&path).to_lowercase();
            if stem == wanted || stem.ends_with(&suffix) {
                let candidate = (depth, path);
                if best.as_ref().is_none_or(|current| candidate < *current) {
                    best = Some(candidate);
                }
            }
            true
        })?;
        Ok(best.map(|(_, path)| path))
    }
    /// Every Markdown note under the root, as paths from the root without their
    /// extensions, sorted: at most `MAX_NOTES`. True when some were left out.
    pub fn notes(&self, cancelled: &AtomicBool) -> Result<(Vec<String>, bool), StorageError> {
        let mut notes = Vec::new();
        let truncated = self.each_note(cancelled, |path, _| {
            notes.push(note_stem(&path).to_owned());
            notes.len() < MAX_NOTES
        })?;
        notes.sort_by_key(|note| note.to_lowercase());
        Ok((notes, truncated))
    }
    pub fn search(
        &self,
        options: &SearchOptions,
        matcher: &dyn SearchMatcher,
        cancelled: &AtomicBool,
    ) -> Result<SearchResult, StorageError> {
        let mut result = SearchResult {
            hits: Vec::new(),
            truncated: false,
            skipped: 0,
            cancelled: false,
        };
        let mut pending = vec![(String::new(), 0)];
        let mut visited = 0usize;
        let mut read_bytes = 0usize;
        while let Some((directory, depth)) = pending.pop() {
            if cancelled.load(Ordering::Relaxed) {
                result.cancelled = true;
                break;
            }
            let listing = match self.port.list(&directory, options.include_hidden) {
                Ok(listing) => listing,
                Err(_) if !directory.is_empty() => {
                    result.skipped += 1;
                    continue;
                }
                Err(error) => return Err(error),
            };
            result.truncated |= listing.truncated;
            for entry in listing.entries {
                if cancelled.load(Ordering::Relaxed) {
                    result.cancelled = true;
                    return Ok(result);
                }
                visited += 1;
                if visited > 50_000 || result.hits.len() >= 1000 {
                    result.truncated = true;
                    return Ok(result);
                }
                if entry.directory {
                    if depth < 64 {
                        pending.push((entry.path, depth + 1));
                    } else {
                        result.truncated = true;
                    }
                    continue;
                }
                if !options.content {
                    if matcher.matches(&entry.path) {
                        result.hits.push(Hit {
                            path: entry.path,
                            line: 1,
                            preview: String::new(),
                        });
                    }
                    continue;
                }
                if entry.bytes > 4 * 1024 * 1024 {
                    result.skipped += 1;
                    continue;
                }
                read_bytes += entry.bytes as usize;
                if read_bytes > 128 * 1024 * 1024 {
                    result.truncated = true;
                    return Ok(result);
                }
                let before = match self.port.fingerprint(&entry.path) {
                    Ok(value) => value,
                    Err(_) => {
                        result.skipped += 1;
                        continue;
                    }
                };
                let text = match self.port.read(&entry.path) {
                    Ok(text) => text,
                    Err(_) => {
                        result.skipped += 1;
                        continue;
                    }
                };
                let hit_start = result.hits.len();
                for (n, line) in text.lines().enumerate() {
                    if cancelled.load(Ordering::Relaxed) {
                        result.cancelled = true;
                        return Ok(result);
                    }
                    if matcher.matches(line) {
                        result.hits.push(Hit {
                            path: entry.path.clone(),
                            line: n as u64 + 1,
                            preview: line.chars().take(180).collect(),
                        });
                        if result.hits.len() >= 1000 {
                            result.truncated = true;
                            break;
                        }
                    }
                }
                if self.port.fingerprint(&entry.path).ok() != Some(before) {
                    result.hits.truncate(hit_start);
                    result.skipped += 1;
                }
                if result.hits.len() >= 1000 {
                    return Ok(result);
                }
            }
        }
        Ok(result)
    }
}

#[cfg(test)]
mod note_tests {
    use super::note_key;

    #[test]
    fn note_names_normalize() {
        assert_eq!(note_key(" Plan ").as_deref(), Some("plan"));
        assert_eq!(
            note_key("./Projects/Plan.md").as_deref(),
            Some("projects/plan")
        );
        assert_eq!(note_key("/a//b").as_deref(), Some("a/b"));
        assert_eq!(note_key("Notes\\Plan").as_deref(), Some("notes/plan"));
        assert_eq!(note_key("v1.2 Draft").as_deref(), Some("v1.2 draft"));
        assert_eq!(note_key("../secret"), None);
        assert_eq!(note_key("  "), None);
        assert_eq!(super::note_stem(" Plan.MD "), "Plan");
        assert_eq!(super::note_stem("Plan.markdown"), "Plan");
        assert_eq!(super::note_stem(".md"), ".md");
        assert_eq!(super::note_stem("笔记"), "笔记");
        assert_eq!(super::note_stem("v1.2"), "v1.2");
    }
}
