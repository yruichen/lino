//! Which paper each PDF is, and its entry in My References (decisions 0023 and 0024). A page
//! reads a PDF's metadata and first page; identifying it and finding its entry happen
//! here, offline. What a PDF was found to be is remembered in the data folder by its path,
//! size and time, so a folder's papers are read once: a cache that can be deleted
//! without losing anything, never written beside the PDFs. Adding a paper My References
//! lacks looks it up online only when the reader asks.
use crate::{
    dispatch::error,
    reading::{load_reading_state, note_file, reading_summary},
    workspace::WorkspaceRuntime,
    DocumentRuntime,
};
use lino_adapters::settings::FileSettings;
use lino_application::{
    lookup::{identify, Identifier},
    notes,
    papers::{self, LibraryIndex},
    projects::{bib_entries, BibEntry},
};
use lino_protocol::{
    ErrorCode, HighlightList, HighlightRow, PaperEntry, PaperIdentity, PaperList, PaperRow,
    WireError,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::atomic::AtomicBool,
};

/// The most PDFs remembered; past it, new ones are identified but not remembered.
const MAX_REMEMBERED: usize = 20_000;
/// The cache file's largest size.
const MAX_CACHE_BYTES: u64 = 8 * 1024 * 1024;
/// Identifications held before the cache is written; the rest are written when the
/// list's reading pauses or Lino quits.
const WRITE_EVERY: usize = 200;
const SCHEMA_VERSION: u32 = 1;

#[derive(Default)]
pub(crate) struct PaperCache {
    store: Option<FileSettings>,
    known: BTreeMap<String, Known>,
    unwritten: usize,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Known {
    bytes: u64,
    modified: u64,
    /// As shown: a DOI, or `arXiv:` and the identifier. None when the PDF names none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    identifier: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CacheFile {
    schema_version: u32,
    papers: BTreeMap<String, Known>,
}

fn shown(identifier: &Identifier) -> String {
    match identifier {
        Identifier::Doi(doi) => doi.clone(),
        Identifier::Arxiv(id) => format!("arXiv:{id}"),
    }
}

/// The PDF's size and time (seconds since 1970), as folder listings give them.
fn stamp(path: &Path) -> Option<(u64, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs();
    Some((meta.len(), modified))
}

fn entry(entry: &BibEntry) -> PaperEntry {
    PaperEntry {
        key: entry.key.clone(),
        title: entry.title.clone(),
        author: entry.author.clone(),
        year: entry.year.clone(),
    }
}

impl DocumentRuntime {
    /// Where identifications are remembered. A file this build cannot read is set aside
    /// in memory: nothing is remembered and the file is left as it is.
    pub fn configure_papers(&self, path: &Path) {
        let Ok(mut cache) = self.papers.lock() else {
            return;
        };
        let store = FileSettings::new(path);
        match store.load_up_to(MAX_CACHE_BYTES) {
            Ok(None) => cache.store = Some(store),
            Ok(Some(bytes)) => {
                if let Ok(file) = serde_json::from_slice::<CacheFile>(&bytes) {
                    if file.schema_version == SCHEMA_VERSION {
                        cache.known = file.papers;
                        cache.store = Some(store);
                    }
                }
            }
            Err(_) => {}
        }
    }

    /// Writes what was identified since the cache was last written.
    pub fn keep_papers(&self) {
        let Ok(mut cache) = self.papers.lock() else {
            return;
        };
        if cache.unwritten == 0 {
            return;
        }
        let Some(store) = cache.store.as_ref() else {
            return;
        };
        let file = CacheFile {
            schema_version: SCHEMA_VERSION,
            papers: cache.known.clone(),
        };
        if let Ok(bytes) = serde_json::to_vec(&file) {
            if bytes.len() as u64 <= MAX_CACHE_BYTES && store.save(&bytes).is_ok() {
                cache.unwritten = 0;
            }
        }
    }

    /// What `pdf` was found to be, when it has not changed since: the identifier, if it
    /// names one.
    fn remembered(&self, pdf: &str, bytes: u64, modified: u64) -> Option<Option<String>> {
        let cache = self.papers.lock().ok()?;
        let known = cache.known.get(pdf)?;
        (known.bytes == bytes && known.modified == modified).then(|| known.identifier.clone())
    }

    fn remember(&self, pdf: &Path, identifier: Option<&Identifier>) {
        let Some((bytes, modified)) = stamp(pdf) else {
            return;
        };
        let write = {
            let Ok(mut cache) = self.papers.lock() else {
                return;
            };
            let key = pdf.to_string_lossy().into_owned();
            if cache.known.len() >= MAX_REMEMBERED && !cache.known.contains_key(&key) {
                return;
            }
            cache.known.insert(
                key,
                Known {
                    bytes,
                    modified,
                    identifier: identifier.map(shown),
                },
            );
            cache.unwritten += 1;
            cache.unwritten >= WRITE_EVERY
        };
        if write {
            self.keep_papers();
        }
    }

    /// My References' file name and its entries by paper, read with any unsaved edits.
    fn library_index(&self) -> (Option<String>, Option<LibraryIndex>) {
        let library = self.library_file();
        let name = library
            .as_ref()
            .and_then(|path| Some(path.file_name()?.to_string_lossy().into_owned()));
        let index = library
            .and_then(|path| self.bibliography_text(&path).ok())
            .map(|bib| LibraryIndex::new(&bib));
        (name, index)
    }

    /// The paper `text` (a PDF's metadata and first page) names, and My References' entry
    /// for it. What the PDF at `pdf` was found to be is remembered.
    pub fn identify_paper(&self, pdf: &Path, text: &str) -> PaperIdentity {
        let identifier = papers::find_identifier(text);
        self.remember(pdf, identifier.as_ref());
        let (library, index) = self.library_index();
        PaperIdentity {
            entry: identifier
                .as_ref()
                .and_then(|identifier| index?.find(identifier).map(entry)),
            identifier: identifier.as_ref().map(shown),
            library,
        }
    }

    /// What `pdf` is, when it was read since it last changed.
    pub fn remembered_paper(&self, pdf: &Path) -> Option<PaperIdentity> {
        let (bytes, modified) = stamp(pdf)?;
        let identifier = self.remembered(&pdf.to_string_lossy(), bytes, modified)?;
        let identifier = identifier.as_deref().and_then(identify);
        let (library, index) = self.library_index();
        Some(PaperIdentity {
            entry: identifier
                .as_ref()
                .and_then(|identifier| index?.find(identifier).map(entry)),
            identifier: identifier.as_ref().map(shown),
            library,
        })
    }

    /// Records that `pdf` could not be read for its identifier, so it is not read again
    /// until it changes.
    pub fn paper_unreadable(&self, pdf: &Path) {
        self.remember(pdf, None);
    }

    /// The PDFs under `folder`: what is kept beside each, and which paper each is when
    /// it was read since it last changed. One pass over the folder and one over My
    /// Library; each PDF costs a look at its side file and note.
    pub fn paper_list(
        &self,
        folder: &WorkspaceRuntime,
        cancelled: &AtomicBool,
    ) -> Result<PaperList, WireError> {
        let (found, truncated) = folder.pdfs(cancelled)?;
        let root = PathBuf::from(folder.root());
        let (library, index) = self.library_index();
        let papers = found
            .into_iter()
            .map(|file| {
                let path = root.join(&file.path);
                let key = path.to_string_lossy().into_owned();
                let remembered = self.remembered(&key, file.bytes, file.modified);
                let identifier = remembered.clone().flatten().as_deref().and_then(identify);
                let summary = reading_summary(&path);
                PaperRow {
                    folder: Path::new(&file.path)
                        .parent()
                        .map(|parent| parent.to_string_lossy().into_owned())
                        .unwrap_or_default(),
                    note: note_file(&path).is_some_and(|note| note.is_file()),
                    identified: remembered.is_some(),
                    entry: identifier
                        .as_ref()
                        .and_then(|identifier| index.as_ref()?.find(identifier).map(entry)),
                    identifier: identifier.as_ref().map(shown),
                    name: file.name,
                    path: key,
                    page: summary.as_ref().and_then(|kept| kept.page),
                    bookmarks: summary.as_ref().map_or(0, |kept| kept.bookmarks),
                    highlights: summary.as_ref().map_or(0, |kept| kept.highlights),
                    read: summary.as_ref().and_then(|kept| kept.read),
                    status: summary.and_then(|kept| kept.status),
                }
            })
            .collect();
        Ok(PaperList {
            papers,
            truncated,
            library,
        })
    }

    /// Every highlight kept beside the folder's PDFs, paper by paper in the list's order
    /// and page by page within a paper. A side file that cannot be read adds none.
    pub fn highlight_list(
        &self,
        folder: &WorkspaceRuntime,
        cancelled: &AtomicBool,
    ) -> Result<HighlightList, WireError> {
        let list = self.paper_list(folder, cancelled)?;
        let mut highlights = Vec::new();
        for paper in list.papers.into_iter().filter(|paper| paper.highlights > 0) {
            let (state, problem) = load_reading_state(Path::new(&paper.path));
            if problem.is_some() {
                continue;
            }
            let mut marks = state.highlights;
            marks.sort_by_key(|mark| mark.page);
            highlights.extend(marks.into_iter().map(|mark| HighlightRow {
                path: paper.path.clone(),
                name: paper.name.clone(),
                entry: paper.entry.clone(),
                id: mark.id,
                page: mark.page,
                text: mark.text,
                comment: mark.comment,
            }));
        }
        Ok(HighlightList {
            highlights,
            truncated: list.truncated,
        })
    }

    /// A looked-up entry as it goes into My References: its key made unique there, and the
    /// text to add at the library's end, starting with what separates it from the entry
    /// before. Reads the library with any unsaved edits.
    pub fn library_addition(&self, entry: &str, key: &str) -> Result<(String, String), WireError> {
        let library = self.library_file().ok_or_else(|| {
            error(
                ErrorCode::NotFound,
                "Set up My References first (File ▸ My References).",
                false,
            )
        })?;
        let current = self.bibliography_text(&library)?;
        let taken: Vec<String> = bib_entries(&current)
            .into_iter()
            .map(|entry| entry.key)
            .collect();
        let key = papers::unique_key(key, &taken);
        let text = papers::with_key(entry.trim_end(), &key);
        Ok((key, format!("{}{text}\n", notes::separator(&current))))
    }
}
