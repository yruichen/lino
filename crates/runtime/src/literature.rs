//! The literature library for the hosts (decision 0029). It is a folder the user can see:
//! `library.json` with every paper's details, collections and tags, and `Papers/` with a
//! copy of each PDF in a folder of its own, beside which the reader keeps highlights and
//! notes as it does for any PDF. Lino's data folder only remembers where that folder is;
//! it is made when the first paper is added.
//!
//! The library is read again only when its file changed, so one kept in a synced folder
//! follows changes made elsewhere. A file this build cannot read is never written over.
use crate::{
    dispatch::{error, storage_error},
    reading::{load_reading_state, note_file, reading_summary},
    DocumentRuntime,
};
use lino_adapters::{
    library as files,
    project_files::{stamp, Stamp},
    settings::FileSettings,
};
pub use lino_application::literature::{Detail, Refusal};
use lino_application::{
    literature::{records, Collection, Library, Paper, Record},
    lookup::Identifier,
    papers::find_identifier,
    projects::BibEntry,
};
use lino_protocol::{
    ErrorCode, HighlightList, HighlightRow, PaperCollection, PaperEntry, PaperIdentity, PaperList,
    PaperRow, WireError,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Component, Path, PathBuf},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

const SCHEMA_VERSION: u32 = 1;
const FILE: &str = "library.json";
const PAPERS: &str = "Papers";
/// The library file's largest size: some tens of thousands of papers.
const MAX_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Default)]
pub(crate) struct Literature {
    /// Where the folder's place is remembered, in Lino's data folder.
    place: Option<FileSettings>,
    /// Where a new library goes.
    usual: Option<PathBuf>,
    folder: Option<PathBuf>,
    read: Option<(PathBuf, Option<Stamp>, Arc<Shelf>)>,
}

/// The library as last read, and each of its papers as shown.
#[derive(Default)]
pub(crate) struct Shelf {
    folder: Option<PathBuf>,
    library: Library,
    shown: Vec<BibEntry>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Place {
    schema_version: u32,
    folder: PathBuf,
}

#[derive(Deserialize)]
struct Version {
    schema_version: u32,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SavedLibrary {
    schema_version: u32,
    next: u32,
    papers: Vec<SavedPaper>,
    collections: Vec<SavedCollection>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SavedPaper {
    id: u32,
    kind: String,
    key: String,
    fields: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    collections: Vec<u32>,
    added: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    file: Option<String>,
    identified: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SavedCollection {
    id: u32,
    name: String,
}

/// What adding did: the paper, and whether the library had it already.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Added {
    pub id: u32,
    pub present: bool,
}

fn io(failure: std::io::Error) -> WireError {
    error(ErrorCode::Io, &failure.to_string(), true)
}

fn unreadable(message: &str) -> WireError {
    error(ErrorCode::UnsupportedFile, message, false)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_secs())
}

/// A DOI as it is, an arXiv identifier as `arXiv:…`.
fn named(identifier: &Identifier) -> String {
    match identifier {
        Identifier::Doi(doi) => doi.clone(),
        Identifier::Arxiv(id) => format!("arXiv:{id}"),
    }
}

fn parse(bytes: &[u8]) -> Result<Library, WireError> {
    let damaged = |_| unreadable("The library's file is damaged and was left as it is.");
    let version: Version = serde_json::from_slice(bytes).map_err(damaged)?;
    if version.schema_version != SCHEMA_VERSION {
        return Err(unreadable("This library was made by a newer Lino."));
    }
    let saved: SavedLibrary = serde_json::from_slice(bytes).map_err(damaged)?;
    Ok(Library {
        next: saved.next,
        papers: saved
            .papers
            .into_iter()
            .map(|paper| Paper {
                id: paper.id,
                record: Record {
                    kind: paper.kind,
                    key: paper.key,
                    fields: paper.fields,
                },
                tags: paper.tags,
                collections: paper.collections,
                added: paper.added,
                file: paper.file,
                identified: paper.identified,
            })
            .collect(),
        collections: saved
            .collections
            .into_iter()
            .map(|collection| Collection {
                id: collection.id,
                name: collection.name,
            })
            .collect(),
    })
}

fn written(library: &Library) -> Result<Vec<u8>, WireError> {
    let saved = SavedLibrary {
        schema_version: SCHEMA_VERSION,
        next: library.next,
        papers: library
            .papers
            .iter()
            .map(|paper| SavedPaper {
                id: paper.id,
                kind: paper.record.kind.clone(),
                key: paper.record.key.clone(),
                fields: paper.record.fields.clone(),
                tags: paper.tags.clone(),
                collections: paper.collections.clone(),
                added: paper.added,
                file: paper.file.clone(),
                identified: paper.identified,
            })
            .collect(),
        collections: library
            .collections
            .iter()
            .map(|collection| SavedCollection {
                id: collection.id,
                name: collection.name.clone(),
            })
            .collect(),
    };
    let bytes = serde_json::to_vec(&saved)
        .map_err(|failure| error(ErrorCode::Internal, &failure.to_string(), false))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(error(ErrorCode::TooLarge, "The library is full.", false));
    }
    Ok(bytes)
}

impl Shelf {
    fn new(folder: Option<PathBuf>, library: Library) -> Self {
        Self {
            folder: folder.map(|folder| folder.canonicalize().unwrap_or(folder)),
            shown: library
                .papers
                .iter()
                .map(|paper| paper.record.shown())
                .collect(),
            library,
        }
    }

    /// A paper's PDF, if it names one inside the library's folder.
    fn pdf(&self, paper: &Paper) -> Option<PathBuf> {
        let file = Path::new(paper.file.as_ref()?);
        file.components()
            .all(|part| matches!(part, Component::Normal(_)))
            .then(|| self.folder.as_ref().map(|folder| folder.join(file)))
            .flatten()
    }

    fn entry(&self, at: usize) -> PaperEntry {
        let shown = &self.shown[at];
        PaperEntry {
            id: self.library.papers[at].id,
            key: shown.key.clone(),
            title: shown.title.clone(),
            author: shown.author.clone(),
            year: shown.year.clone(),
        }
    }

    fn row(&self, at: usize) -> PaperRow {
        let (paper, shown) = (&self.library.papers[at], &self.shown[at]);
        let pdf = self.pdf(paper);
        let name = pdf
            .as_ref()
            .and_then(|pdf| Some(pdf.file_name()?.to_string_lossy().into_owned()));
        let pdf = pdf.filter(|pdf| pdf.is_file());
        let kept = pdf.as_deref().and_then(reading_summary);
        PaperRow {
            id: paper.id,
            key: shown.key.clone(),
            title: shown.title.clone(),
            author: shown.author.clone(),
            authors: paper.record.authors(),
            year: shown.year.clone(),
            source: shown.source.clone(),
            identifier: paper.record.identifier().as_ref().map(named),
            tags: paper.tags.clone(),
            collections: paper.collections.clone(),
            added: paper.added,
            name,
            identified: paper.identified || pdf.is_none(),
            page: kept.as_ref().and_then(|kept| kept.page),
            bookmarks: kept.as_ref().map_or(0, |kept| kept.bookmarks),
            highlights: kept.as_ref().map_or(0, |kept| kept.highlights),
            note: pdf
                .as_deref()
                .and_then(note_file)
                .is_some_and(|note| note.is_file()),
            read: kept.as_ref().and_then(|kept| kept.read),
            status: kept.and_then(|kept| kept.status),
            path: pdf.map(|pdf| pdf.to_string_lossy().into_owned()),
        }
    }
}

impl DocumentRuntime {
    /// `place` is the file that remembers where the library is; `usual` is where one is
    /// made when there is none.
    pub fn configure_literature(&self, place: &Path, usual: Option<PathBuf>) {
        let Ok(mut state) = self.literature.lock() else {
            return;
        };
        let place = FileSettings::new(place);
        state.folder = place
            .load()
            .ok()
            .flatten()
            .and_then(|bytes| serde_json::from_slice::<Place>(&bytes).ok())
            .filter(|place| place.schema_version == SCHEMA_VERSION)
            .map(|place| place.folder);
        state.place = Some(place);
        state.usual = usual;
        state.read = None;
    }

    fn literature_state(&self) -> Result<std::sync::MutexGuard<'_, Literature>, WireError> {
        self.literature
            .lock()
            .map_err(|_| error(ErrorCode::Internal, "Library lock poisoned", false))
    }

    /// The library now. Before one is made, the entries of the `.bib` that earlier
    /// versions called My References stand in for it, and become its first papers.
    fn read_shelf(&self, state: &mut Literature) -> Result<Arc<Shelf>, WireError> {
        let Some(from) = state
            .folder
            .as_ref()
            .map(|folder| folder.join(FILE))
            .or_else(|| self.library_file())
        else {
            return Ok(Arc::default());
        };
        let now_at = stamp(&from);
        if let Some((_, _, shelf)) = state
            .read
            .as_ref()
            .filter(|(path, at, _)| *path == from && now_at.is_some() && *at == now_at)
        {
            return Ok(shelf.clone());
        }
        let bytes = FileSettings::new(&from)
            .load_up_to(MAX_BYTES)
            .map_err(io)?
            .ok_or_else(|| {
                error(
                    ErrorCode::NotFound,
                    &format!("The library is not at {}.", from.display()),
                    true,
                )
            })?;
        let library = if state.folder.is_some() {
            parse(&bytes)?
        } else {
            let mut library = Library::default();
            library.import(records(&String::from_utf8_lossy(&bytes)), now());
            library
        };
        let shelf = Arc::new(Shelf::new(state.folder.clone(), library));
        state.read = Some((from, now_at, shelf.clone()));
        Ok(shelf)
    }

    fn shelf(&self) -> Result<Arc<Shelf>, WireError> {
        self.read_shelf(&mut *self.literature_state()?)
    }

    fn remember_place(state: &mut Literature, folder: PathBuf) -> Result<(), WireError> {
        if let Some(place) = &state.place {
            let bytes = serde_json::to_vec(&Place {
                schema_version: SCHEMA_VERSION,
                folder: folder.clone(),
            })
            .map_err(|failure| error(ErrorCode::Internal, &failure.to_string(), false))?;
            place.save(&bytes).map_err(io)?;
        }
        state.folder = Some(folder);
        state.read = None;
        Ok(())
    }

    /// Finds a library already in the usual place, as after Lino's data was reset. Looked
    /// for only once the user is at the library, not when a document asks what to cite.
    fn settle(state: &mut Literature) -> Result<(), WireError> {
        match &state.usual {
            Some(usual) if state.folder.is_none() && usual.join(FILE).is_file() => {
                let usual = usual.clone();
                Self::remember_place(state, usual)
            }
            _ => Ok(()),
        }
    }

    /// Changes the library and saves it when that changed something, making its folder
    /// first if there is none.
    fn change_literature<T>(&self, change: impl FnOnce(&mut Library) -> T) -> Result<T, WireError> {
        let mut state = self.literature_state()?;
        Self::settle(&mut state)?;
        let shelf = self.read_shelf(&mut state)?;
        let mut library = shelf.library.clone();
        let done = change(&mut library);
        if library == shelf.library {
            return Ok(done);
        }
        let folder = Self::library_place(&state)?;
        let bytes = written(&library)?;
        let file = folder.join(FILE);
        FileSettings::new(&file).save(&bytes).map_err(io)?;
        if state.folder.is_none() {
            Self::remember_place(&mut state, folder.clone())?;
        }
        let shelf = Arc::new(Shelf::new(Some(folder), library));
        state.read = Some((file.clone(), stamp(&file), shelf));
        Ok(done)
    }

    fn library_place(state: &Literature) -> Result<PathBuf, WireError> {
        state
            .folder
            .clone()
            .or_else(|| state.usual.clone())
            .ok_or_else(|| {
                error(
                    ErrorCode::NotFound,
                    "There is no documents folder to keep the library in.",
                    false,
                )
            })
    }

    /// Where the library is, once it has been made.
    pub fn library_folder(&self) -> Option<PathBuf> {
        self.literature_state().ok()?.folder.clone()
    }

    /// Uses the library in `folder` from now on, or starts one there. The one used until
    /// now stays where it is.
    pub fn use_library_folder(&self, folder: &Path) -> Result<(), WireError> {
        let mut state = self.literature_state()?;
        let file = folder.join(FILE);
        match FileSettings::new(&file).load_up_to(MAX_BYTES).map_err(io)? {
            Some(bytes) => {
                parse(&bytes)?;
            }
            None => {
                let bytes = written(&Library::default())?;
                FileSettings::new(&file).save(&bytes).map_err(io)?;
            }
        }
        Self::remember_place(&mut state, folder.to_owned())
    }

    /// Uses the library in the `usual` folder, or starts one there. When the library there
    /// cannot be read it is left as it is, and a new one is started beside it.
    pub fn start_library(&self, usual: &Path) -> Result<(), WireError> {
        let unreadable = |folder: &PathBuf| {
            let file = folder.join(FILE);
            match FileSettings::new(&file).load_up_to(MAX_BYTES) {
                Ok(Some(bytes)) => parse(&bytes).is_err(),
                Ok(None) => false,
                Err(_) => file.exists(),
            }
        };
        let name = usual.file_name().unwrap_or_default().to_string_lossy();
        let folder = std::iter::once(usual.to_owned())
            .chain((2..100).map(|number| usual.with_file_name(format!("{name} {number}"))))
            .find(|folder| !unreadable(folder));
        self.use_library_folder(folder.as_deref().unwrap_or(usual))
    }

    /// Whether `path` is a PDF or note kept in the library's folder.
    pub fn in_library(&self, path: &Path) -> bool {
        let folder = self.library_folder().map(|folder| folder.join(PAPERS));
        folder
            .and_then(|folder| folder.canonicalize().ok())
            .zip(path.canonicalize().ok())
            .is_some_and(|(folder, path)| path.starts_with(folder))
    }

    /// Everything the Papers tab lists. Each PDF costs a look at what is beside it.
    pub fn paper_list(&self) -> PaperList {
        let read = self.literature_state().and_then(|mut state| {
            Self::settle(&mut state)?;
            Ok((state.folder.clone(), self.read_shelf(&mut state)))
        });
        let (folder, shelf) = match read {
            Ok(read) => read,
            Err(failure) => (None, Err(failure)),
        };
        let folder = folder.map(|folder| folder.to_string_lossy().into_owned());
        match shelf {
            Ok(shelf) => PaperList {
                papers: (0..shelf.shown.len()).map(|at| shelf.row(at)).collect(),
                collections: shelf
                    .library
                    .collections
                    .iter()
                    .map(|collection| PaperCollection {
                        id: collection.id,
                        name: collection.name.clone(),
                    })
                    .collect(),
                folder,
                problem: None,
            },
            Err(failure) => PaperList {
                folder,
                problem: Some(failure.message),
                ..PaperList::default()
            },
        }
    }

    /// Every highlight in the library, newest paper first and page by page within one. A
    /// side file that cannot be read adds none.
    pub fn highlight_list(&self) -> Result<HighlightList, WireError> {
        let shelf = self.shelf()?;
        let mut highlights = Vec::new();
        for (at, paper) in shelf.library.papers.iter().enumerate().rev() {
            let Some(pdf) = shelf.pdf(paper).filter(|pdf| pdf.is_file()) else {
                continue;
            };
            let (state, problem) = load_reading_state(&pdf);
            if problem.is_some() || state.highlights.is_empty() {
                continue;
            }
            let (path, entry) = (pdf.to_string_lossy().into_owned(), shelf.entry(at));
            let mut marks = state.highlights;
            marks.sort_by_key(|mark| mark.page);
            highlights.extend(marks.into_iter().map(|mark| HighlightRow {
                path: path.clone(),
                entry: entry.clone(),
                id: mark.id,
                page: mark.page,
                text: mark.text,
                comment: mark.comment,
            }));
        }
        Ok(HighlightList { highlights })
    }

    /// The library's papers as a document's completion lists them.
    pub(crate) fn library_entries(&self) -> Arc<Shelf> {
        self.shelf().unwrap_or_default()
    }

    /// The entry a document that cites `key` takes into its own `.bib`.
    pub fn library_entry(&self, key: &str) -> Option<String> {
        let shelf = self.shelf().ok()?;
        let paper = shelf
            .library
            .papers
            .iter()
            .find(|paper| paper.record.key.eq_ignore_ascii_case(key))?;
        Some(format!("{}\n", paper.record.bibtex()))
    }

    /// Which paper the PDF at `pdf` is: the library's own copy, or the one `text` (its
    /// metadata and first page) names.
    pub fn identify_paper(&self, pdf: &Path, text: &str) -> PaperIdentity {
        let found = find_identifier(text);
        let shelf = self.shelf().unwrap_or_default();
        let pdf = pdf.canonicalize().unwrap_or_else(|_| pdf.to_owned());
        let papers = &shelf.library.papers;
        let at = papers
            .iter()
            .position(|paper| paper.file.is_some() && shelf.pdf(paper).as_ref() == Some(&pdf))
            .or_else(|| {
                let id = shelf.library.find(found.as_ref()?)?.id;
                papers.iter().position(|paper| paper.id == id)
            });
        PaperIdentity {
            identifier: found
                .or_else(|| papers[at?].record.identifier())
                .as_ref()
                .map(named),
            entry: at.map(|at| shelf.entry(at)),
            kept: at
                .and_then(|at| shelf.pdf(&papers[at]))
                .is_some_and(|pdf| pdf.is_file()),
        }
    }

    /// Copies a PDF into the library, with its highlights and note. One whose contents the
    /// library has already is not copied again. The original is only read.
    pub fn add_pdf(&self, pdf: &Path) -> Result<Added, WireError> {
        let shelf = {
            let mut state = self.literature_state()?;
            Self::settle(&mut state)?;
            self.read_shelf(&mut state)?
        };
        let there = shelf.library.papers.iter().find(|paper| {
            shelf
                .pdf(paper)
                .is_some_and(|kept| files::same_contents(&kept, pdf))
        });
        if let Some(there) = there {
            return Ok(Added {
                id: there.id,
                present: true,
            });
        }
        let (copy, file) = self.copy_in(pdf)?;
        let name = pdf
            .file_stem()
            .map(|stem| stem.to_string_lossy().into_owned())
            .unwrap_or_default();
        self.change_literature(|library| library.add(Record::untitled(&name), Some(file), now()))
            .map(|id| Added { id, present: false })
            .inspect_err(|_| discard(&copy))
    }

    /// Gives a paper that has no PDF a copy of this one.
    pub fn attach_pdf(&self, id: u32, pdf: &Path) -> Result<Result<(), Refusal>, WireError> {
        let (copy, file) = self.copy_in(pdf)?;
        let done = self.change_literature(|library| library.attach(id, file));
        if !matches!(done, Ok(Ok(()))) {
            discard(&copy);
        }
        done
    }

    /// The copy, and its name from the library's folder.
    fn copy_in(&self, pdf: &Path) -> Result<(PathBuf, String), WireError> {
        let folder = Self::library_place(&*self.literature_state()?)?;
        let copy = files::copy_pdf(pdf, &folder.join(PAPERS)).map_err(storage_error)?;
        let name = |part: Option<&std::ffi::OsStr>| {
            part.map(|part| part.to_string_lossy().into_owned())
                .unwrap_or_default()
        };
        let file = format!(
            "{PAPERS}/{}/{}",
            name(copy.parent().and_then(Path::file_name)),
            name(copy.file_name())
        );
        Ok((copy, file))
    }

    /// The bytes of a paper's PDF, for the page to read what it names.
    pub fn paper_pdf(&self, id: u32) -> Option<PathBuf> {
        let shelf = self.shelf().ok()?;
        let paper = shelf.library.paper(id)?;
        shelf.pdf(paper).filter(|pdf| pdf.is_file())
    }

    /// A paper's PDF was read as `text`, empty when it could not be. Which paper it is
    /// now, and what to look its details up by.
    pub fn paper_read(&self, id: u32, text: &str) -> Result<(u32, Option<String>), WireError> {
        let found = find_identifier(text);
        self.change_literature(|library| {
            let id = library.identified(id, found.as_ref()).unwrap_or(id);
            let known = library
                .paper(id)
                .is_none_or(|paper| !paper.record.authors().is_empty());
            (id, found.filter(|_| !known).as_ref().map(named))
        })
    }

    /// Fills in the details that were looked up for a paper.
    pub fn describe_paper(&self, id: u32, entry: &str) -> Result<Result<(), Refusal>, WireError> {
        let Some(record) = records(entry).into_iter().next() else {
            return Ok(Ok(()));
        };
        self.change_literature(|library| library.describe(id, record))
    }

    /// Adds a looked-up paper that has no PDF yet.
    pub fn add_entry(&self, entry: &str) -> Result<Option<Added>, WireError> {
        let Some(record) = records(entry).into_iter().next() else {
            return Ok(None);
        };
        self.change_literature(|library| {
            let there = record
                .identifier()
                .and_then(|identifier| library.find(&identifier))
                .map(|paper| paper.id);
            Some(match there {
                Some(id) => Added { id, present: true },
                None => Added {
                    id: library.add(record, None, now()),
                    present: false,
                },
            })
        })
    }

    /// Adds the entries of a `.bib`: how many are new, and how many the library had.
    pub fn import_bibliography(&self, bib: &Path) -> Result<(usize, usize), WireError> {
        let bytes = FileSettings::new(bib)
            .load_up_to(MAX_BYTES)
            .map_err(io)?
            .ok_or_else(|| error(ErrorCode::NotFound, "The file is no longer there.", false))?;
        let found = records(&String::from_utf8_lossy(&bytes));
        self.change_literature(|library| library.import(found, now()))
    }

    /// Writes the papers of a collection, or all of them, as a `.bib` at `path`.
    pub fn export_bibliography(
        &self,
        path: &Path,
        collection: Option<u32>,
    ) -> Result<(), WireError> {
        let text = self.shelf()?.library.bibtex(collection);
        FileSettings::new(path)
            .save(text.as_bytes())
            .map(|_| ())
            .map_err(io)
    }

    pub fn edit_paper(
        &self,
        id: u32,
        detail: Detail,
        value: &str,
    ) -> Result<Result<(), Refusal>, WireError> {
        self.change_literature(|library| library.edit(id, detail, value))
    }

    pub fn tag_paper(&self, id: u32, tags: &[String]) -> Result<Result<(), Refusal>, WireError> {
        self.change_literature(|library| library.tag(id, tags))
    }

    /// Makes a collection; none for a blank name.
    pub fn add_collection(&self, name: &str) -> Result<Option<u32>, WireError> {
        self.change_literature(|library| library.collect(name))
    }

    pub fn rename_collection(&self, id: u32, name: &str) -> Result<(), WireError> {
        self.change_literature(|library| library.rename_collection(id, name))
    }

    /// Takes a collection away; its papers stay in the library.
    pub fn remove_collection(&self, id: u32) -> Result<(), WireError> {
        self.change_literature(|library| library.remove_collection(id))
    }

    pub fn place_paper(
        &self,
        id: u32,
        collection: u32,
        inside: bool,
    ) -> Result<Result<(), Refusal>, WireError> {
        self.change_literature(|library| library.place(id, collection, inside))
    }

    /// The library's folder for one paper: its PDF, highlights and note.
    pub fn paper_folder(&self, id: u32) -> Option<PathBuf> {
        let shelf = self.shelf().ok()?;
        let pdf = shelf.pdf(shelf.library.paper(id)?)?;
        let folder = pdf.parent()?;
        // Never the library's own folder, whatever its file says.
        (folder.parent()? == shelf.folder.as_ref()?.join(PAPERS) && folder.is_dir())
            .then(|| folder.to_owned())
    }

    /// Takes a paper out of the library, moving its folder to the Trash first.
    pub fn remove_paper(&self, id: u32) -> Result<(), WireError> {
        if let Some(folder) = self.paper_folder(id) {
            lino_adapters::workspace::trash_path(&folder).map_err(storage_error)?;
        }
        self.change_literature(|library| library.remove(id))
    }
}

/// Takes back a copy just made for a paper that could not be added.
fn discard(copy: &Path) {
    if let Some(folder) = copy.parent() {
        let _ = std::fs::remove_dir_all(folder);
    }
}

impl Shelf {
    /// The papers as a completion shows them.
    pub(crate) fn entries(&self) -> &[BibEntry] {
        &self.shown
    }
}
