//! Citations in Markdown, written the way Pandoc reads them: `[@key]`, `[see @key, p. 4]`,
//! `[@one; @two]`. The editor asks for the entries a document can cite: those of the
//! bibliographies its front matter names, else of the `.bib` files beside it, then the
//! literature library's papers that those lack.
use crate::DocumentRuntime;
use lino_application::projects::{bib_entries, BibEntry};
use lino_protocol::WireError;
use serde::Serialize;
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

/// At most this many `.bib` files beside a document are read, and this many entries kept.
const MAX_FILES: usize = 8;
const MAX_ENTRIES: usize = 20_000;

/// One entry a citation can name.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct CitationEntry {
    pub key: String,
    pub title: Option<String>,
    /// Short: `Lamport`, `Knuth & Lamport`, `Lamport et al.`.
    pub author: Option<String>,
    pub year: Option<String>,
    /// Everyone who wrote it, for a reference list: `Knuth, Donald E., and Kurt Gödel`.
    pub names: Option<String>,
    /// The journal, book or publisher.
    pub source: Option<String>,
    /// The `.bib` it is in, as its file name; empty for the literature library.
    pub file: String,
    pub line: u32,
    /// Only in the literature library, not in the document's bibliographies.
    pub library: bool,
}

/// The entries, and whether they are every entry the document's bibliographies hold, so a
/// key they lack is not defined anywhere.
#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct CitationList {
    pub entries: Vec<CitationEntry>,
    pub complete: bool,
}

/// The bibliographies of a document at `document`: those named (relative to its folder,
/// or absolute) when any are, else the `.bib` files beside it, by name.
pub fn bibliographies(document: &Path, named: &[String]) -> (Vec<PathBuf>, bool) {
    let folder = document.parent().unwrap_or(Path::new(""));
    if !named.is_empty() {
        let files: Vec<PathBuf> = named
            .iter()
            .map(|name| folder.join(name.trim()))
            .take(MAX_FILES)
            .collect();
        let complete = named.len() <= MAX_FILES && files.iter().all(|file| file.is_file());
        return (
            files.into_iter().filter(|file| file.is_file()).collect(),
            complete,
        );
    }
    let mut files: Vec<PathBuf> = std::fs::read_dir(folder)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .filter(|path| {
                    path.is_file()
                        && path
                            .extension()
                            .is_some_and(|extension| extension.eq_ignore_ascii_case("bib"))
                })
                .collect()
        })
        .unwrap_or_default();
    files.sort();
    let complete = files.len() <= MAX_FILES;
    files.truncate(MAX_FILES);
    (files, complete)
}

impl DocumentRuntime {
    /// The entries the document of `session_id` can cite. An unsaved document has no
    /// folder, so only the library's papers are offered, and the list is never complete.
    pub fn markdown_citations(
        &self,
        session_id: &str,
        named: &[String],
    ) -> Result<CitationList, WireError> {
        let document = self.document_path(session_id)?.map(PathBuf::from);
        let (files, mut complete) = match &document {
            Some(document) => bibliographies(document, named),
            None => (Vec::new(), false),
        };
        let mut list = CitationList::default();
        let mut keys = HashSet::new();
        let mut add = |list: &mut CitationList, found: &[BibEntry], file: &str, library: bool| {
            for entry in found {
                if list.entries.len() >= MAX_ENTRIES {
                    return false;
                }
                if keys.insert(entry.key.clone()) {
                    list.entries.push(CitationEntry {
                        key: entry.key.clone(),
                        title: entry.title.clone(),
                        author: entry.author.clone(),
                        year: entry.year.clone(),
                        names: entry.names.clone(),
                        source: entry.source.clone(),
                        file: file.to_owned(),
                        line: entry.line,
                        library,
                    });
                }
            }
            true
        };
        for file in &files {
            let Ok(text) = self.bibliography_text(file) else {
                complete = false;
                continue;
            };
            let name = file
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            if !add(&mut list, &bib_entries(&text), &name, false) {
                complete = false;
                break;
            }
        }
        add(&mut list, self.library_entries().entries(), "", true);
        // With no bibliography of its own the document's keys may live anywhere, so none
        // is called missing.
        list.complete = complete && !files.is_empty();
        Ok(list)
    }
}
